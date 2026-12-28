package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
)

// The Kubernetes agent-sandbox API, and the AKS Pod snapshot extension's,
// which suspends a sandbox and brings it back.
var (
	sandboxesGVR        = schema.GroupVersionResource{Group: "agents.x-k8s.io", Version: "v1beta1", Resource: "sandboxes"}
	claimsGVR           = schema.GroupVersionResource{Group: "extensions.agents.x-k8s.io", Version: "v1beta1", Resource: "sandboxclaims"}
	sandboxTemplatesGVR = schema.GroupVersionResource{Group: "extensions.agents.x-k8s.io", Version: "v1beta1", Resource: "sandboxtemplates"}
	warmPoolsGVR        = schema.GroupVersionResource{Group: "extensions.agents.x-k8s.io", Version: "v1beta1", Resource: "sandboxwarmpools"}
	triggersGVR         = schema.GroupVersionResource{Group: "podsnapshot.aks.azure.com", Version: "v1alpha1", Resource: "podsnapshotmanualtriggers"}
	snapshotsGVR        = schema.GroupVersionResource{Group: "podsnapshot.aks.azure.com", Version: "v1alpha1", Resource: "podsnapshots"}
)

const (
	// LabelSuspend numbers the snapshot triggers of one try, from 1.
	LabelSuspend = "orrery/suspend"
	// annotationSpec keeps, on a snapshot trigger, the spec of the sandbox it
	// captured, so the same sandbox is made again from it on resume.
	annotationSpec = "orrery/sandbox-spec"
	// annotationSuspendFailed says, on a live sandbox, why the suspend asked
	// of it failed; it stays until whoever asked no longer wants it suspended.
	annotationSuspendFailed = "orrery/suspend-failed"
	// annotationTriggeredBy names, on a pod snapshot, the trigger that made it.
	annotationTriggeredBy = "podsnapshot.aks.azure.com/triggered-by"
	// What asks the Pod snapshot extension to restore a pod, on its template.
	labelRestore      = "podsnapshot.aks.azure.com/restore"
	annotationRestore = "podsnapshot.aks.azure.com/restore-from"
	// The legacy name of a warm pool sandbox's pod; a new sandbox's pod has the sandbox's name.
	annotationPodName = "agents.x-k8s.io/pod-name"
	// PodLabelDomain is the domain of the labels a sandbox's pod carries. The
	// agent-sandbox controller refuses a claim whose pod labels are of a
	// domain outside its allowlist, which by default, and always on the AKS
	// extension, is sandbox.users.io and its subdomains.
	PodLabelDomain = "orrery.sandbox.users.io"
)

// Sandboxes starts each run as one agent sandbox (ORY-4005): a SandboxClaim
// from the template's warm pool, or a Sandbox made from its SandboxTemplate,
// in the template's namespace and under its runtime class. Where a template
// names a snapshot policy it suspends a sandbox by a snapshot of its pod and
// brings the same sandbox back from it. It holds one right there: create,
// read, suspend, resume, and delete.
type Sandboxes struct {
	Kube    kubernetes.Interface
	Dynamic dynamic.Interface
	Config  Config
	Starter string
	// HubURL is the hub's address as a sandbox that holds its credential reaches it.
	HubURL string
}

func (Sandboxes) Noun() string { return "sandbox" }

// Suspends says a template's sandboxes are suspended only under the snapshot policy it names.
func (Sandboxes) Suspends(t Template) bool { return t.SnapshotPolicy != "" }

func (p Sandboxes) labels(t Template, run string, try int) map[string]string {
	return map[string]string{LabelStarter: labelValue(p.Starter), LabelRun: labelValue(run), LabelTry: strconv.Itoa(try), LabelTemplate: labelValue(t.Name)}
}

// podLabels is what a try's pod carries, claimed, made, or brought back
// alike: its labels under PodLabelDomain, laid over the pod's own, from which
// the same labels under the objects' domain, as a sandbox made before kept
// them, are taken off. The starter finds what it made by its objects'
// labels, never by its pods'.
func (p Sandboxes) podLabels(pod map[string]string, t Template, run string, try int) map[string]string {
	out := map[string]string{}
	for k, v := range pod {
		out[k] = v
	}
	for k, v := range p.labels(t, run, try) {
		delete(out, k)
		out[podLabel(k)] = v
	}
	return out
}

// podLabel is the label a sandbox's pod carries for one of the objects' own.
func podLabel(label string) string {
	_, name, _ := strings.Cut(label, "/")
	return PodLabelDomain + "/" + name
}

// Start claims a sandbox from the template's warm pool, or makes one from its
// SandboxTemplate. Asked again for the same try, it makes nothing more.
func (p Sandboxes) Start(ctx context.Context, t Template, j Job) (string, error) {
	name := jobName(j.Run, j.Try)
	var err error
	if t.WarmPool != "" {
		err = p.claim(ctx, t, j, name)
	} else {
		err = p.make(ctx, t, j, name)
	}
	if err != nil {
		return "", err
	}
	return t.Namespace + "/" + name, nil
}

// claim makes a SandboxClaim from the warm pool, once the pool's template runs
// the run's image under the template's runtime class. A pool's sandbox is
// already running, so a run names no command for it.
func (p Sandboxes) claim(ctx context.Context, t Template, j Job, name string) error {
	if len(j.Command) > 0 || len(j.Args) > 0 {
		return fmt.Errorf("template %s claims from warm pool %s, whose sandboxes already run: a run names no command or arguments for one", t.Name, t.WarmPool)
	}
	pool, err := p.Dynamic.Resource(warmPoolsGVR).Namespace(t.Namespace).Get(ctx, t.WarmPool, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("warm pool %s: %w", t.WarmPool, err)
	}
	from, _, _ := unstructured.NestedString(pool.Object, "spec", "sandboxTemplateRef", "name")
	pod, err := p.templatePod(ctx, t.Namespace, from)
	if err != nil {
		return err
	}
	if class, _, _ := unstructured.NestedString(pod, "spec", "runtimeClassName"); class != t.RuntimeClass {
		return fmt.Errorf("warm pool %s runs its sandboxes under runtime class %q, and template %s names %q", t.WarmPool, class, t.Name, t.RuntimeClass)
	}
	c, err := container(pod, t)
	if err != nil {
		return err
	}
	if image, _, _ := unstructured.NestedString(c, "image"); image != j.Image {
		return fmt.Errorf("warm pool %s runs the image %q, and the run asks for %q", t.WarmPool, image, j.Image)
	}
	labels := p.labels(t, j.Run, j.Try)
	spec := map[string]any{
		"warmPoolRef":           map[string]any{"name": t.WarmPool},
		"additionalPodMetadata": map[string]any{"labels": toAny(p.podLabels(nil, t, j.Run, j.Try))},
	}
	// Only the action's own environment, which the pool's template must let in; the run is known by its labels.
	if len(j.Env) > 0 {
		containerName, _, _ := unstructured.NestedString(c, "name")
		names := make([]string, 0, len(j.Env))
		for name := range j.Env {
			names = append(names, name)
		}
		sort.Strings(names)
		env := make([]any, 0, len(names))
		for _, name := range names {
			env = append(env, map[string]any{"name": name, "value": j.Env[name], "containerName": containerName})
		}
		spec["env"] = env
	}
	claim := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "extensions.agents.x-k8s.io/v1beta1",
		"kind":       "SandboxClaim",
		"metadata":   map[string]any{"name": name, "namespace": t.Namespace, "labels": toAny(labels), "annotations": map[string]any{"orrery/action": j.Action}},
		"spec":       spec,
	}}
	_, err = p.Dynamic.Resource(claimsGVR).Namespace(t.Namespace).Create(ctx, claim, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// make makes a Sandbox from the template's SandboxTemplate: its pod, with the
// run's image, command, arguments, and environment on its container, under
// the template's runtime class. The run's credential, when the template hands
// one, is in a Secret the Sandbox owns.
func (p Sandboxes) make(ctx context.Context, t Template, j Job, name string) error {
	tpl, err := p.Dynamic.Resource(sandboxTemplatesGVR).Namespace(t.Namespace).Get(ctx, t.SandboxTemplate, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("sandbox template %s: %w", t.SandboxTemplate, err)
	}
	box, err := p.Build(t, j, tpl)
	if err != nil {
		return err
	}
	boxes := p.Dynamic.Resource(sandboxesGVR).Namespace(t.Namespace)
	made, err := boxes.Create(ctx, box, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		made, err = boxes.Get(ctx, name, metav1.GetOptions{})
	}
	if err != nil {
		return err
	}
	if !t.Holds() {
		return nil
	}
	owned := true
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: t.Namespace, Labels: p.labels(t, j.Run, j.Try), OwnerReferences: []metav1.OwnerReference{{APIVersion: "agents.x-k8s.io/v1beta1", Kind: "Sandbox", Name: made.GetName(), UID: made.GetUID(), Controller: &owned}}},
		Type:       corev1.SecretTypeOpaque,
		StringData: map[string]string{tokenKey: j.Token},
	}
	if _, err := p.Kube.CoreV1().Secrets(t.Namespace).Create(ctx, secret, metav1.CreateOptions{}); err != nil && !apierrors.IsAlreadyExists(err) {
		// A sandbox with no credential would wait for one for ever: it goes, and the run is told why.
		_ = boxes.Delete(ctx, name, metav1.DeleteOptions{})
		return fmt.Errorf("the sandbox's credential could not be stored: %w", err)
	}
	return nil
}

// Build is the Sandbox of one try of a run, from the estate's SandboxTemplate.
// Whatever the template says of the pod stands, but its runtime class, which
// is the starter's template's.
func (p Sandboxes) Build(t Template, j Job, tpl *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	spec, _, _ := unstructured.NestedMap(tpl.Object, "spec")
	pod, _, _ := unstructured.NestedMap(spec, "podTemplate")
	if pod == nil {
		return nil, fmt.Errorf("sandbox template %s has no podTemplate", t.SandboxTemplate)
	}
	name := jobName(j.Run, j.Try)
	labels := p.labels(t, j.Run, j.Try)
	podLabels, _, _ := unstructured.NestedStringMap(pod, "metadata", "labels")
	if err := unstructured.SetNestedStringMap(pod, p.podLabels(podLabels, t, j.Run, j.Try), "metadata", "labels"); err != nil {
		return nil, err
	}
	if err := unstructured.SetNestedField(pod, t.RuntimeClass, "spec", "runtimeClassName"); err != nil {
		return nil, err
	}
	containers, _, _ := unstructured.NestedSlice(pod, "spec", "containers")
	at, err := containerAt(containers, t)
	if err != nil {
		return nil, err
	}
	c := containers[at].(map[string]any)
	c["image"] = j.Image
	if len(j.Command) > 0 {
		c["command"] = toAnySlice(j.Command)
	}
	if len(j.Args) > 0 {
		c["args"] = toAnySlice(j.Args)
	}
	var env []corev1.EnvVar
	if raw, ok := c["env"].([]any); ok {
		for _, v := range raw {
			var e corev1.EnvVar
			if b, err := json.Marshal(v); err == nil && json.Unmarshal(b, &e) == nil {
				env = append(env, e)
			}
		}
	}
	for _, e := range p.env(t, j) {
		env = setEnv(env, e)
	}
	if t.Holds() {
		env = setEnv(env, corev1.EnvVar{Name: EnvToken, ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: name}, Key: tokenKey}}})
	}
	raw, err := json.Marshal(env)
	if err != nil {
		return nil, err
	}
	var envAny []any
	if err := json.Unmarshal(raw, &envAny); err != nil {
		return nil, err
	}
	c["env"] = envAny
	containers[at] = c
	if err := unstructured.SetNestedSlice(pod, containers, "spec", "containers"); err != nil {
		return nil, err
	}
	out := map[string]any{"podTemplate": pod}
	for _, key := range []string{"volumeClaimTemplates", "service", "failedPodPolicy"} {
		if v, ok := spec[key]; ok {
			out[key] = v
		}
	}
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "agents.x-k8s.io/v1beta1",
		"kind":       "Sandbox",
		"metadata":   map[string]any{"name": name, "namespace": t.Namespace, "labels": toAny(labels), "annotations": map[string]any{"orrery/action": j.Action}},
		"spec":       out,
	}}, nil
}

// env is what a run's sandbox is handed beside the action's own environment:
// the run's names, and the hub's address only where it holds the credential.
func (p Sandboxes) env(t Template, j Job) []corev1.EnvVar {
	names := make([]string, 0, len(j.Env))
	for name := range j.Env {
		names = append(names, name)
	}
	sort.Strings(names)
	var out []corev1.EnvVar
	for _, name := range names {
		out = append(out, corev1.EnvVar{Name: name, Value: j.Env[name]})
	}
	out = append(out, corev1.EnvVar{Name: EnvRun, Value: j.Run}, corev1.EnvVar{Name: EnvAction, Value: j.Action})
	if t.Holds() {
		out = append(out, corev1.EnvVar{Name: EnvURL, Value: p.HubURL})
	}
	return out
}

// templatePod is a SandboxTemplate's pod.
func (p Sandboxes) templatePod(ctx context.Context, ns, name string) (map[string]any, error) {
	tpl, err := p.Dynamic.Resource(sandboxTemplatesGVR).Namespace(ns).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("sandbox template %s: %w", name, err)
	}
	pod, _, _ := unstructured.NestedMap(tpl.Object, "spec", "podTemplate")
	if pod == nil {
		return nil, fmt.Errorf("sandbox template %s has no podTemplate", name)
	}
	return pod, nil
}

// container is the pod's container the template names, or its first.
func container(pod map[string]any, t Template) (map[string]any, error) {
	containers, _, _ := unstructured.NestedSlice(pod, "spec", "containers")
	at, err := containerAt(containers, t)
	if err != nil {
		return nil, err
	}
	return containers[at].(map[string]any), nil
}

func containerAt(containers []any, t Template) (int, error) {
	if len(containers) == 0 {
		return 0, fmt.Errorf("template %s: its sandbox's pod has no container", t.Name)
	}
	if t.Container == "" {
		return 0, nil
	}
	for i, c := range containers {
		if m, ok := c.(map[string]any); ok && m["name"] == t.Container {
			return i, nil
		}
	}
	return 0, fmt.Errorf("template %s: its sandbox's pod has no container %q", t.Name, t.Container)
}

// held is what the platform shows of one try of a run: its claim, the
// sandbox that is live (claimed, made, or brought back), and the snapshot
// triggers of its suspends, oldest first.
type held struct {
	ns, run, template string
	try               int
	claim             *unstructured.Unstructured
	// sandbox is the live sandbox, nil while there is none.
	sandbox *unstructured.Unstructured
	// leaving is a sandbox of this try still being deleted.
	leaving  bool
	triggers []*unstructured.Unstructured
	// snapshot is the latest trigger's snapshot, and ready whether it can be restored from.
	snapshot string
	ready    bool
	why      string
	// failed says the latest trigger failed: the extension made no snapshot.
	failed bool
}

// latest is the newest snapshot trigger, or nil.
func (h held) latest() *unstructured.Unstructured {
	if len(h.triggers) == 0 {
		return nil
	}
	return h.triggers[len(h.triggers)-1]
}

// pending says the newest suspend has not yet been brought back: the live
// sandbox, when there is one, was not restored from its snapshot.
func (h held) pending() bool {
	if h.latest() == nil {
		return false
	}
	if h.sandbox == nil {
		return true
	}
	from := restoredFrom(h.sandbox)
	return from == "" || from != h.snapshot
}

func restoredFrom(box *unstructured.Unstructured) string {
	from, _, _ := unstructured.NestedString(box.Object, "spec", "podTemplate", "metadata", "annotations", annotationRestore)
	return from
}

// spaces is each namespace the templates name, and whether it suspends: a
// namespace suspends when one of its templates does. A run's snapshots are
// read by its namespace, not its template, so a run that suspended under a
// template that no longer does still has them found and deleted.
func (p Sandboxes) spaces() map[string]bool {
	out := map[string]bool{}
	for _, t := range p.Config.Templates {
		out[t.Namespace] = out[t.Namespace] || p.Suspends(t)
	}
	return out
}

// Seen lists every sandbox, claim, and suspend this starter made in every
// namespace its templates name, one for each try of a run.
func (p Sandboxes) Seen(ctx context.Context) ([]Seen, error) {
	var out []Seen
	unread := Unread{}
	in := func(ns string) []string {
		var names []string
		for name, t := range p.Config.Templates {
			if t.Namespace == ns {
				names = append(names, name)
			}
		}
		return names
	}
	for ns, suspends := range p.spaces() {
		all, err := p.look(ctx, ns, LabelStarter+"="+labelValue(p.Starter), suspends)
		if err != nil {
			unread.miss(in(ns), err)
			continue
		}
		usage, err := usageIn(ctx, p.Dynamic, ns, podLabel(LabelStarter)+"="+labelValue(p.Starter), podLabel(LabelRun), podLabel(LabelTry))
		if err != nil {
			unread.miss(in(ns), err)
			continue
		}
		for _, h := range all {
			s := p.seen(h)
			if u, ok := usage[h.run+"/"+strconv.Itoa(h.try)]; ok && s.Sandbox == SandboxReady {
				s.Usage = &u
			}
			out = append(out, s)
		}
	}
	return out, unread.or()
}

// look reads what the platform holds in one namespace under a label selector,
// gathered by run and try. It reads snapshot triggers only where a template
// suspends: a cluster with no snapshot extension grants no right to them,
// and its API answers a list of them as forbidden, not as missing.
func (p Sandboxes) look(ctx context.Context, ns, selector string, suspends bool) ([]*held, error) {
	opts := metav1.ListOptions{LabelSelector: selector}
	claims, err := p.Dynamic.Resource(claimsGVR).Namespace(ns).List(ctx, opts)
	if err != nil {
		return nil, fmt.Errorf("sandbox claims in %s: %w", ns, err)
	}
	boxes, err := p.Dynamic.Resource(sandboxesGVR).Namespace(ns).List(ctx, opts)
	if err != nil {
		return nil, fmt.Errorf("sandboxes in %s: %w", ns, err)
	}
	triggers := &unstructured.UnstructuredList{}
	if suspends {
		triggers, err = p.Dynamic.Resource(triggersGVR).Namespace(ns).List(ctx, opts)
		if apierrors.IsNotFound(err) {
			triggers, err = &unstructured.UnstructuredList{}, nil
		}
		if err != nil {
			return nil, fmt.Errorf("snapshot triggers in %s: %w", ns, err)
		}
	}
	byTry := map[string]*held{}
	var order []string
	of := func(o *unstructured.Unstructured) *held {
		l := o.GetLabels()
		try, err := strconv.Atoi(l[LabelTry])
		if err != nil || l[LabelRun] == "" {
			return nil
		}
		key := l[LabelRun] + "/" + l[LabelTry]
		if h, ok := byTry[key]; ok {
			return h
		}
		h := &held{ns: ns, run: l[LabelRun], try: try, template: l[LabelTemplate]}
		byTry[key] = h
		order = append(order, key)
		return h
	}
	for i := range claims.Items {
		c := &claims.Items[i]
		if h := of(c); h != nil && c.GetDeletionTimestamp() == nil {
			h.claim = c
			// The claimed sandbox is the pool's, under its own name.
			if name, _, _ := unstructured.NestedString(c.Object, "status", "sandbox", "name"); name != "" {
				box, err := p.Dynamic.Resource(sandboxesGVR).Namespace(ns).Get(ctx, name, metav1.GetOptions{})
				if err == nil && box.GetDeletionTimestamp() == nil {
					h.sandbox = box
				} else if err != nil && !apierrors.IsNotFound(err) {
					return nil, fmt.Errorf("sandbox %s/%s: %w", ns, name, err)
				}
			}
		}
	}
	for i := range boxes.Items {
		b := &boxes.Items[i]
		if h := of(b); h != nil {
			if b.GetDeletionTimestamp() != nil {
				h.leaving = true
			} else if h.claim == nil {
				h.sandbox = b
			}
		}
	}
	if triggers != nil {
		for i := range triggers.Items {
			if h := of(&triggers.Items[i]); h != nil {
				h.triggers = append(h.triggers, &triggers.Items[i])
			}
		}
	}
	out := make([]*held, 0, len(order))
	for _, key := range order {
		h := byTry[key]
		sort.SliceStable(h.triggers, func(a, b int) bool { return suspendNumber(h.triggers[a]) < suspendNumber(h.triggers[b]) })
		if last := h.latest(); last != nil {
			h.snapshot, _, _ = unstructured.NestedString(last.Object, "status", "snapshotCreated", "name")
			if h.snapshot == "" {
				h.why = conditionWhy(last, "Triggered")
				h.failed = triggerFailed(last)
			} else if snap, err := p.Dynamic.Resource(snapshotsGVR).Namespace(ns).Get(ctx, h.snapshot, metav1.GetOptions{}); err == nil {
				h.ready = conditionTrue(snap, "Ready")
				if !h.ready {
					h.why = conditionWhy(snap, "Ready")
				}
			} else if !apierrors.IsNotFound(err) {
				return nil, fmt.Errorf("pod snapshot %s/%s: %w", ns, h.snapshot, err)
			}
		}
		out = append(out, h)
	}
	return out, nil
}

func suspendNumber(o *unstructured.Unstructured) int {
	n, _ := strconv.Atoi(o.GetLabels()[LabelSuspend])
	return n
}

// seen is how one try's sandbox stands, as the starter judges it.
func (p Sandboxes) seen(h *held) Seen {
	s := Seen{Run: h.run, Try: h.try, Ref: h.ns + "/" + jobName(h.run, h.try), Template: h.template, Phase: Active}
	live := h.sandbox
	switch {
	case live == nil && h.claim != nil:
		// A claim not yet given its sandbox.
		s.Sandbox, s.Created = SandboxStarting, h.claim.GetCreationTimestamp().Time
		s.Why = conditionWhy(h.claim, "Ready")
	case live == nil && h.latest() != nil:
		s.Started, s.Created = true, h.latest().GetCreationTimestamp().Time
		s.Sandbox = SandboxSuspending
		if h.ready {
			s.Sandbox = SandboxSuspended
		} else {
			s.Why = h.why
		}
	case live == nil:
		// Only a sandbox on its way out: nothing carries the run.
		s.Sandbox, s.Created = SandboxStarting, time.Time{}
	default:
		s.Created = live.GetCreationTimestamp().Time
		if h.claim != nil {
			s.Created = h.claim.GetCreationTimestamp().Time
		}
		ready := conditionTrue(live, "Ready")
		s.Started = ready || h.latest() != nil
		switch {
		case h.pending() && h.failed:
			s.Sandbox, s.Why = SandboxSuspendFailed, h.why
		case h.pending():
			s.Sandbox, s.Why = SandboxSuspending, h.why
		case live.GetAnnotations()[annotationSuspendFailed] != "":
			s.Sandbox, s.Why = SandboxSuspendFailed, live.GetAnnotations()[annotationSuspendFailed]
		case ready:
			s.Sandbox, s.Address = SandboxReady, p.address(h.template, live)
		case restoredFrom(live) != "":
			s.Sandbox, s.Why = SandboxResuming, conditionWhy(live, "Ready")
			s.Started = false
		default:
			s.Sandbox, s.Why = SandboxStarting, conditionWhy(live, "Ready")
		}
		// A sandbox's pod that reached its end ends the run as the pod did.
		if c := condition(live, "Finished"); c != nil && c["status"] == "True" {
			reason, _ := c["reason"].(string)
			message, _ := c["message"].(string)
			at, _ := time.Parse(time.RFC3339, fmt.Sprint(c["lastTransitionTime"]))
			s.Ended = at
			if reason == "PodSucceeded" {
				s.Phase = Succeeded
			} else {
				s.Phase, s.Why = Failed, strings.Trim(reason+": "+message, ": ")
			}
		}
	}
	return s
}

// address is where a ready sandbox is reached: its service's name, or else
// its pod's first address, with the template's port.
func (p Sandboxes) address(template string, box *unstructured.Unstructured) string {
	host, _, _ := unstructured.NestedString(box.Object, "status", "serviceFQDN")
	if host == "" {
		if ips, _, _ := unstructured.NestedStringSlice(box.Object, "status", "podIPs"); len(ips) > 0 {
			host = ips[0]
			if strings.Contains(host, ":") {
				host = "[" + host + "]"
			}
		}
	}
	if host == "" {
		return ""
	}
	if t, ok := p.Config.Templates[template]; ok && t.Port > 0 {
		return host + ":" + strconv.Itoa(t.Port)
	}
	return host
}

// one reads the try a Seen names.
func (p Sandboxes) one(ctx context.Context, s Seen) (*held, Template, error) {
	ns, _, ok := strings.Cut(s.Ref, "/")
	if !ok {
		return nil, Template{}, fmt.Errorf("%q is not a sandbox of this platform", s.Ref)
	}
	t, ok := p.Config.Templates[s.Template]
	if !ok {
		return nil, Template{}, fmt.Errorf("sandbox %s: the starter has no template %q", s.Ref, s.Template)
	}
	all, err := p.look(ctx, ns, fmt.Sprintf("%s=%s,%s=%s,%s=%d", LabelStarter, labelValue(p.Starter), LabelRun, labelValue(s.Run), LabelTry, s.Try), p.spaces()[ns])
	if err != nil {
		return nil, t, err
	}
	if len(all) == 0 {
		return &held{ns: ns, run: s.Run, try: s.Try, template: s.Template}, t, nil
	}
	return all[0], t, nil
}

// Suspend moves a sandbox toward suspended, a step a pass: it asks the Pod
// snapshot extension for a snapshot of the sandbox's pod under the template's
// policy, keeping the sandbox's spec beside it, and once that snapshot is
// ready, deletes the sandbox, so it holds no compute while suspended.
func (p Sandboxes) Suspend(ctx context.Context, s Seen) error {
	h, t, err := p.one(ctx, s)
	if err != nil {
		return err
	}
	if !p.Suspends(t) {
		return fmt.Errorf("template %s names no snapshot policy, so its sandboxes are not suspended", t.Name)
	}
	if h.sandbox == nil || h.sandbox.GetAnnotations()[annotationSuspendFailed] != "" {
		return nil
	}
	if h.pending() {
		if h.failed {
			return p.failSuspend(ctx, h)
		}
		if !h.ready {
			return nil
		}
		return p.drop(ctx, h)
	}
	spec, _, _ := unstructured.NestedMap(h.sandbox.Object, "spec")
	delete(spec, "operatingMode")
	delete(spec, "shutdownTime")
	delete(spec, "shutdownPolicy")
	kept, err := json.Marshal(spec)
	if err != nil {
		return err
	}
	pod := h.sandbox.GetName()
	if legacy := h.sandbox.GetAnnotations()[annotationPodName]; legacy != "" {
		pod = legacy
	}
	n := 1
	if last := h.latest(); last != nil {
		n = suspendNumber(last) + 1
	}
	labels := p.labels(t, h.run, h.try)
	labels[LabelSuspend] = strconv.Itoa(n)
	trigger := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "podsnapshot.aks.azure.com/v1alpha1",
		"kind":       "PodSnapshotManualTrigger",
		"metadata":   map[string]any{"name": fmt.Sprintf("%s-s%d", jobName(h.run, h.try), n), "namespace": h.ns, "labels": toAny(labels), "annotations": map[string]any{annotationSpec: string(kept)}},
		"spec":       map[string]any{"targetPod": pod, "policyName": t.SnapshotPolicy},
	}}
	_, err = p.Dynamic.Resource(triggersGVR).Namespace(h.ns).Create(ctx, trigger, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// failSuspend gives up a suspend whose trigger failed. The sandbox keeps
// running and says why on itself, so the suspend is not asked again until
// whoever asked brings it back; the trigger and any snapshot it began go,
// which stops the extension trying again.
func (p Sandboxes) failSuspend(ctx context.Context, h *held) error {
	why := h.why
	if why == "" {
		why = "the snapshot trigger failed"
	}
	if err := p.annotate(ctx, h, why); err != nil {
		return err
	}
	return p.forget(ctx, h.ns, h.latest())
}

// annotate sets, or with an empty why takes off, the failed suspend's
// reason on the live sandbox.
func (p Sandboxes) annotate(ctx context.Context, h *held, why string) error {
	var value any
	if why != "" {
		value = why
	}
	patch, err := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]any{annotationSuspendFailed: value}}})
	if err != nil {
		return err
	}
	_, err = p.Dynamic.Resource(sandboxesGVR).Namespace(h.ns).Patch(ctx, h.sandbox.GetName(), types.MergePatchType, patch, metav1.PatchOptions{})
	return err
}

// drop deletes the live sandbox: its claim, which takes the claimed sandbox
// with it, or the sandbox itself.
func (p Sandboxes) drop(ctx context.Context, h *held) error {
	background := metav1.DeletePropagationBackground
	opts := metav1.DeleteOptions{PropagationPolicy: &background}
	var err error
	if h.claim != nil {
		err = p.Dynamic.Resource(claimsGVR).Namespace(h.ns).Delete(ctx, h.claim.GetName(), opts)
	} else {
		err = p.Dynamic.Resource(sandboxesGVR).Namespace(h.ns).Delete(ctx, h.sandbox.GetName(), opts)
	}
	if apierrors.IsNotFound(err) {
		return nil
	}
	return err
}

// Resume moves a sandbox toward running again, a step a pass. A suspend not
// yet done is called off. A suspended sandbox is made again under its own
// name from the spec kept beside its snapshot, asking the Pod snapshot
// extension to restore its pod from that snapshot, once the old one is gone.
func (p Sandboxes) Resume(ctx context.Context, s Seen) error {
	h, _, err := p.one(ctx, s)
	if err != nil {
		return err
	}
	if h.sandbox != nil && h.sandbox.GetAnnotations()[annotationSuspendFailed] != "" {
		if err := p.annotate(ctx, h, ""); err != nil {
			return err
		}
	}
	last := h.latest()
	if last == nil || !h.pending() {
		return nil
	}
	if h.sandbox != nil {
		return p.forget(ctx, h.ns, last)
	}
	if !h.ready {
		return nil
	}
	name := jobName(h.run, h.try)
	// The same name is made again only once the sandbox and its pod are gone.
	if h.leaving {
		return nil
	}
	if _, err := p.Kube.CoreV1().Pods(h.ns).Get(ctx, name, metav1.GetOptions{}); err == nil {
		return nil
	} else if !apierrors.IsNotFound(err) {
		return err
	}
	var spec map[string]any
	if err := json.Unmarshal([]byte(last.GetAnnotations()[annotationSpec]), &spec); err != nil || spec["podTemplate"] == nil {
		return fmt.Errorf("snapshot trigger %s/%s keeps no sandbox spec to bring it back from", h.ns, last.GetName())
	}
	t := p.Config.Templates[h.template]
	labels := p.labels(t, h.run, h.try)
	pod := spec["podTemplate"].(map[string]any)
	podLabels, _, _ := unstructured.NestedStringMap(pod, "metadata", "labels")
	restore := p.podLabels(podLabels, t, h.run, h.try)
	restore[labelRestore] = "true"
	if err := unstructured.SetNestedStringMap(pod, restore, "metadata", "labels"); err != nil {
		return err
	}
	annotations, _, _ := unstructured.NestedStringMap(pod, "metadata", "annotations")
	if err := unstructured.SetNestedStringMap(pod, merged(annotations, map[string]string{annotationRestore: h.snapshot}), "metadata", "annotations"); err != nil {
		return err
	}
	box := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "agents.x-k8s.io/v1beta1",
		"kind":       "Sandbox",
		"metadata":   map[string]any{"name": name, "namespace": h.ns, "labels": toAny(labels)},
		"spec":       spec,
	}}
	_, err = p.Dynamic.Resource(sandboxesGVR).Namespace(h.ns).Create(ctx, box, metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// forget deletes a snapshot trigger and every snapshot it made: the one its
// status names, and any the extension began and never finished, which name
// the trigger only in their annotation.
func (p Sandboxes) forget(ctx context.Context, ns string, trigger *unstructured.Unstructured) error {
	made := map[string]bool{}
	if snap, _, _ := unstructured.NestedString(trigger.Object, "status", "snapshotCreated", "name"); snap != "" {
		made[snap] = true
	}
	snaps, err := p.Dynamic.Resource(snapshotsGVR).Namespace(ns).List(ctx, metav1.ListOptions{})
	// A starter its Role does not let list them leaves them to the estate.
	if err != nil && !apierrors.IsNotFound(err) && !apierrors.IsForbidden(err) {
		return fmt.Errorf("pod snapshots in %s: %w", ns, err)
	}
	if snaps != nil {
		for _, snap := range snaps.Items {
			if snap.GetAnnotations()[annotationTriggeredBy] == trigger.GetName() {
				made[snap.GetName()] = true
			}
		}
	}
	for snap := range made {
		if err := p.Dynamic.Resource(snapshotsGVR).Namespace(ns).Delete(ctx, snap, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
			return err
		}
	}
	err = p.Dynamic.Resource(triggersGVR).Namespace(ns).Delete(ctx, trigger.GetName(), metav1.DeleteOptions{})
	if apierrors.IsNotFound(err) {
		return nil
	}
	return err
}

// Stop deletes everything of one try: its claim, its sandboxes, and every
// snapshot of it, so nothing a run held outlives it.
func (p Sandboxes) Stop(ctx context.Context, s Seen) error {
	h, _, err := p.one(ctx, s)
	if err != nil {
		return err
	}
	var errs []error
	for _, trigger := range h.triggers {
		errs = append(errs, p.forget(ctx, h.ns, trigger))
	}
	background := metav1.DeletePropagationBackground
	opts := metav1.DeleteOptions{PropagationPolicy: &background}
	selector := metav1.ListOptions{LabelSelector: fmt.Sprintf("%s=%s,%s=%s,%s=%d", LabelStarter, labelValue(p.Starter), LabelRun, labelValue(s.Run), LabelTry, s.Try)}
	for _, gvr := range []schema.GroupVersionResource{claimsGVR, sandboxesGVR} {
		list, err := p.Dynamic.Resource(gvr).Namespace(h.ns).List(ctx, selector)
		if err != nil {
			errs = append(errs, err)
			continue
		}
		for _, o := range list.Items {
			if err := p.Dynamic.Resource(gvr).Namespace(h.ns).Delete(ctx, o.GetName(), opts); err != nil && !apierrors.IsNotFound(err) {
				errs = append(errs, err)
			}
		}
	}
	return errors.Join(errs...)
}

func condition(o *unstructured.Unstructured, kind string) map[string]any {
	conditions, _, _ := unstructured.NestedSlice(o.Object, "status", "conditions")
	for _, c := range conditions {
		if m, ok := c.(map[string]any); ok && m["type"] == kind {
			return m
		}
	}
	return nil
}

// triggerFailed says the Pod snapshot extension gave a trigger up: its
// Triggered condition is false for the reason Failed. The extension tries
// such a trigger again and again, and it never succeeds by itself.
func triggerFailed(o *unstructured.Unstructured) bool {
	c := condition(o, "Triggered")
	return c != nil && c["status"] == "False" && c["reason"] == "Failed"
}

func conditionTrue(o *unstructured.Unstructured, kind string) bool {
	c := condition(o, kind)
	return c != nil && c["status"] == "True"
}

// conditionWhy is a condition's reason and message, when it is not true.
func conditionWhy(o *unstructured.Unstructured, kind string) string {
	c := condition(o, kind)
	if c == nil || c["status"] == "True" {
		return ""
	}
	reason, _ := c["reason"].(string)
	message, _ := c["message"].(string)
	return strings.Trim(reason+": "+message, ": ")
}

func toAny(m map[string]string) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func toAnySlice(s []string) []any {
	out := make([]any, len(s))
	for i, v := range s {
		out[i] = v
	}
	return out
}
