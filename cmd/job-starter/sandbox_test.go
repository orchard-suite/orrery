package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
)

// The estate's SandboxTemplate: its own pod, runtime class, and service.
func sandboxTemplate(name, runtimeClass, image string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "extensions.agents.x-k8s.io/v1beta1",
		"kind":       "SandboxTemplate",
		"metadata":   map[string]any{"name": name, "namespace": "agents"},
		"spec": map[string]any{
			"service":       true,
			"networkPolicy": map[string]any{"egress": []any{}},
			"podTemplate": map[string]any{
				"metadata": map[string]any{"labels": map[string]any{"app": "agent"}},
				"spec": map[string]any{
					"enableServiceLinks": false,
					"runtimeClassName":   runtimeClass,
					"containers": []any{map[string]any{
						"name":      "agent",
						"image":     image,
						"env":       []any{map[string]any{"name": "MODE", "value": "sandbox"}},
						"resources": map[string]any{"limits": map[string]any{"memory": "1Gi"}},
					}},
				},
			},
		},
	}}
}

func warmPool(name, template string) *unstructured.Unstructured {
	return &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "extensions.agents.x-k8s.io/v1beta1",
		"kind":       "SandboxWarmPool",
		"metadata":   map[string]any{"name": name, "namespace": "agents"},
		"spec":       map[string]any{"replicas": int64(2), "sandboxTemplateRef": map[string]any{"name": template}},
	}}
}

// allowed is the agent-sandbox controller's check of a label in a claim's
// additionalPodMetadata: its domain is in the allowlist, whose default, and
// the AKS extension's, is sandbox.users.io with its subdomains.
func allowed(key string) bool {
	domain, _, ok := strings.Cut(key, "/")
	return ok && (domain == "sandbox.users.io" || strings.HasSuffix(domain, ".sandbox.users.io"))
}

// starterPodLabels is what the starter put on a pod, by name, failing on any
// label of the objects' domain, which the controller refuses.
func starterPodLabels(t *testing.T, labels map[string]string) map[string]string {
	t.Helper()
	own := map[string]string{}
	for k, v := range labels {
		if strings.HasPrefix(k, "orrery/") {
			t.Fatalf("pod label %q is outside the controller's allowlist: %v", k, labels)
		}
		if domain, name, _ := strings.Cut(k, "/"); domain == PodLabelDomain && allowed(k) {
			own[name] = v
		}
	}
	if own["starter"] != "sandboxes-estate" || own["run"] != "5Db7e019c2fa" || own["try"] != "1" || own["template"] != "desk" {
		t.Fatalf("pod labels %v", labels)
	}
	return own
}

// sandboxes is the platform over a fake cluster holding the estate's template and pool.
func sandboxes(t *testing.T, templates map[string]Template) (Sandboxes, *dynamicfake.FakeDynamicClient, *fake.Clientset) {
	t.Helper()
	lists := map[schema.GroupVersionResource]string{
		sandboxesGVR: "SandboxList", claimsGVR: "SandboxClaimList", sandboxTemplatesGVR: "SandboxTemplateList",
		warmPoolsGVR: "SandboxWarmPoolList", triggersGVR: "PodSnapshotManualTriggerList", snapshotsGVR: "PodSnapshotList", podMetricsGVR: "PodMetricsList",
	}
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), lists,
		sandboxTemplate("agent", "kata-vm-isolation-v2", "registry.example.com/agents/desk:2.1.0"),
		warmPool("agent-pool", "agent"),
	)
	for name, tpl := range templates {
		tpl.Name = name
		templates[name] = tpl
	}
	kube := fake.NewClientset()
	return Sandboxes{Kube: kube, Dynamic: dyn, Config: Config{Platform: PlatformSandboxes, Templates: templates}, Starter: "sandboxes@estate", HubURL: "https://orrery-ingest.example.com"}, dyn, kube
}

var (
	madeTemplate    = Template{Images: []string{"registry.example.com/agents/"}, Namespace: "agents", SandboxTemplate: "agent", RuntimeClass: "kata-vm-isolation-v2", Credential: CredentialNone, Port: 8080}
	suspendTemplate = Template{Images: []string{"registry.example.com/agents/"}, Namespace: "agents", SandboxTemplate: "agent", RuntimeClass: "kata-vm-isolation-v2", Credential: CredentialNone, SnapshotPolicy: "agent-snapshots", Port: 8080}
	poolTemplate    = Template{Images: []string{"registry.example.com/agents/"}, Namespace: "agents", WarmPool: "agent-pool", RuntimeClass: "kata-vm-isolation-v2", Credential: CredentialNone, SnapshotPolicy: "agent-snapshots"}
)

func session(template string) Job {
	return Job{Run: "5Db7e019c2fa", Action: "agent_session", Try: 1, Template: template, Image: "registry.example.com/agents/desk:2.1.0", Command: []string{"desk", "serve"}, Args: []string{"--item", "PLAN-7"}, Env: map[string]string{"ITEM": "PLAN-7"}, Token: "orr_run_s3cret", CeilingMs: (7 * 24 * time.Hour).Milliseconds()}
}

func get(t *testing.T, dyn *dynamicfake.FakeDynamicClient, gvr schema.GroupVersionResource, name string) *unstructured.Unstructured {
	t.Helper()
	o, err := dyn.Resource(gvr).Namespace("agents").Get(context.Background(), name, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("%s %s: %v", gvr.Resource, name, err)
	}
	return o
}

func count(t *testing.T, dyn *dynamicfake.FakeDynamicClient, gvr schema.GroupVersionResource) int {
	t.Helper()
	list, err := dyn.Resource(gvr).Namespace("agents").List(context.Background(), metav1.ListOptions{})
	if err != nil {
		t.Fatal(err)
	}
	return len(list.Items)
}

// stands sets what the platform's controllers say of an object.
func stands(t *testing.T, dyn *dynamicfake.FakeDynamicClient, gvr schema.GroupVersionResource, name string, status map[string]any) {
	t.Helper()
	o := get(t, dyn, gvr, name)
	o.Object["status"] = status
	if _, err := dyn.Resource(gvr).Namespace("agents").Update(context.Background(), o, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
}

func ready(extra map[string]any) map[string]any {
	status := map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True", "reason": "DependenciesReady"}}}
	for k, v := range extra {
		status[k] = v
	}
	return status
}

func only(t *testing.T, p Sandboxes) Seen {
	t.Helper()
	seen, err := p.Seen(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(seen) != 1 {
		t.Fatalf("seen %+v", seen)
	}
	return seen[0]
}

func sandboxEnv(t *testing.T, box *unstructured.Unstructured) map[string]corev1.EnvVar {
	t.Helper()
	containers, _, _ := unstructured.NestedSlice(box.Object, "spec", "podTemplate", "spec", "containers")
	raw, _ := json.Marshal(containers[0].(map[string]any)["env"])
	var env []corev1.EnvVar
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatal(err)
	}
	out := map[string]corev1.EnvVar{}
	for _, e := range env {
		out[e.Name] = e
	}
	return out
}

func TestSandboxIsMadeFromTheEstatesTemplateUnderItsRuntimeClassAndHoldsNoCredential(t *testing.T) {
	loose := sandboxTemplate("agent", "runc", "registry.example.com/agents/desk:2.1.0")
	p, dyn, kube := sandboxes(t, map[string]Template{"desk": madeTemplate})
	if _, err := dyn.Resource(sandboxTemplatesGVR).Namespace("agents").Update(context.Background(), loose, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	ref, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk"))
	if err != nil {
		t.Fatal(err)
	}
	if ref != "agents/orrery-5db7e019c2fa-1" {
		t.Fatalf("ref %q", ref)
	}
	box := get(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1")
	if l := box.GetLabels(); l[LabelStarter] != "sandboxes-estate" || l[LabelRun] != "5Db7e019c2fa" || l[LabelTry] != "1" || l[LabelTemplate] != "desk" {
		t.Fatalf("labels %v", l)
	}
	pod, _, _ := unstructured.NestedMap(box.Object, "spec", "podTemplate")
	// The starter's template names the runtime class, whatever the SandboxTemplate says.
	if class, _, _ := unstructured.NestedString(pod, "spec", "runtimeClassName"); class != "kata-vm-isolation-v2" {
		t.Fatalf("runtime class %q", class)
	}
	if labels, _, _ := unstructured.NestedStringMap(pod, "metadata", "labels"); labels["app"] != "agent" || starterPodLabels(t, labels) == nil {
		t.Fatalf("pod labels %v", labels)
	}
	c, _ := container(pod, p.Config.Templates["desk"])
	if c["image"] != "registry.example.com/agents/desk:2.1.0" || c["resources"] == nil {
		t.Fatalf("container %v", c)
	}
	if cmd, _, _ := unstructured.NestedStringSlice(c, "command"); strings.Join(cmd, " ") != "desk serve" {
		t.Fatalf("command %v", cmd)
	}
	env := sandboxEnv(t, box)
	if env["MODE"].Value != "sandbox" || env["ITEM"].Value != "PLAN-7" || env[EnvRun].Value != "5Db7e019c2fa" || env[EnvAction].Value != "agent_session" {
		t.Fatalf("env %v", env)
	}
	// credential: none: no credential, and no hub to reach with one.
	if _, has := env[EnvToken]; has {
		t.Fatalf("a credential reached the sandbox: %v", env[EnvToken])
	}
	if _, has := env[EnvURL]; has {
		t.Fatalf("the hub's address reached the sandbox: %v", env[EnvURL])
	}
	raw, _ := json.Marshal(box.Object)
	if strings.Contains(string(raw), "orr_run_") {
		t.Fatalf("the credential is in the sandbox: %s", raw)
	}
	if secrets, _ := kube.CoreV1().Secrets("agents").List(context.Background(), metav1.ListOptions{}); len(secrets.Items) != 0 {
		t.Fatalf("secrets %v", secrets.Items)
	}
	// The template's service stands; its network policy is the namespace's to hold.
	if service, _, _ := unstructured.NestedBool(box.Object, "spec", "service"); !service {
		t.Fatal("service dropped")
	}
	if _, has, _ := unstructured.NestedFieldNoCopy(box.Object, "spec", "networkPolicy"); has {
		t.Fatal("networkPolicy is no field of a Sandbox")
	}
	// Asked again, it makes nothing more.
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil || count(t, dyn, sandboxesGVR) != 1 {
		t.Fatalf("again: %v, %d", err, count(t, dyn, sandboxesGVR))
	}
}

func TestSandboxThatHoldsTheCredentialReadsItFromASecretItOwns(t *testing.T) {
	holds := madeTemplate
	holds.Credential = ""
	p, dyn, kube := sandboxes(t, map[string]Template{"desk": holds})
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	box := get(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1")
	env := sandboxEnv(t, box)
	if ref := env[EnvToken].ValueFrom; ref == nil || ref.SecretKeyRef == nil || ref.SecretKeyRef.Name != "orrery-5db7e019c2fa-1" || env[EnvURL].Value != "https://orrery-ingest.example.com" {
		t.Fatalf("env %v", env)
	}
	secret, err := kube.CoreV1().Secrets("agents").Get(context.Background(), "orrery-5db7e019c2fa-1", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if secret.StringData[tokenKey] != "orr_run_s3cret" || len(secret.OwnerReferences) != 1 || secret.OwnerReferences[0].Kind != "Sandbox" {
		t.Fatalf("secret %+v", secret)
	}
}

func TestSandboxIsClaimedFromAWarmPoolThatRunsTheImageUnderTheRuntimeClass(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": poolTemplate})
	j := session("desk")
	j.Command, j.Args = nil, nil
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], j); err != nil {
		t.Fatal(err)
	}
	claim := get(t, dyn, claimsGVR, "orrery-5db7e019c2fa-1")
	if pool, _, _ := unstructured.NestedString(claim.Object, "spec", "warmPoolRef", "name"); pool != "agent-pool" {
		t.Fatalf("pool %q", pool)
	}
	// The controller refuses the whole claim for one label outside its allowlist.
	labels, _, _ := unstructured.NestedStringMap(claim.Object, "spec", "additionalPodMetadata", "labels")
	for k := range labels {
		if !allowed(k) {
			t.Fatalf("the controller refuses pod label %q: %v", k, labels)
		}
	}
	starterPodLabels(t, labels)
	// The claim itself is found by the objects' labels.
	if l := claim.GetLabels(); l[LabelStarter] != "sandboxes-estate" || l[LabelRun] != "5Db7e019c2fa" {
		t.Fatalf("claim labels %v", l)
	}
	env, _, _ := unstructured.NestedSlice(claim.Object, "spec", "env")
	if len(env) != 1 || env[0].(map[string]any)["name"] != "ITEM" || env[0].(map[string]any)["containerName"] != "agent" {
		t.Fatalf("env %v", env)
	}
	if raw, _ := json.Marshal(claim.Object); strings.Contains(string(raw), "orr_run_") {
		t.Fatal("the credential is in the claim")
	}
	for name, tc := range map[string]struct {
		change func(*Job, *Template)
		want   string
	}{
		"a command":               {func(j *Job, _ *Template) { j.Command = []string{"sh"} }, "a run names no command"},
		"another image":           {func(j *Job, _ *Template) { j.Image = "registry.example.com/agents/desk:9" }, `runs the image "registry.example.com/agents/desk:2.1.0", and the run asks for "registry.example.com/agents/desk:9"`},
		"another runtime class":   {func(_ *Job, t *Template) { t.RuntimeClass = "runc" }, `under runtime class "kata-vm-isolation-v2", and template desk names "runc"`},
		"a pool the estate lacks": {func(_ *Job, t *Template) { t.WarmPool = "nope" }, "warm pool nope"},
	} {
		t.Run(name, func(t *testing.T) {
			q, _, _ := sandboxes(t, map[string]Template{"desk": poolTemplate})
			j, tpl := session("desk"), q.Config.Templates["desk"]
			j.Command, j.Args = nil, nil
			j.Run = "other"
			tc.change(&j, &tpl)
			if _, err := q.Start(context.Background(), tpl, j); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err %v", err)
			}
		})
	}
}

func TestSandboxSeenSaysWhereItStandsAndItsAddress(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": madeTemplate})
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	s := only(t, p)
	if s.Sandbox != SandboxStarting || s.Started || s.Phase != Active || s.Ref != "agents/orrery-5db7e019c2fa-1" || s.Template != "desk" {
		t.Fatalf("seen %+v", s)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"serviceFQDN": "orrery-5db7e019c2fa-1.agents.svc.cluster.local", "podIPs": []any{"10.4.0.7"}}))
	s = only(t, p)
	if s.Sandbox != SandboxReady || !s.Started || s.Address != "orrery-5db7e019c2fa-1.agents.svc.cluster.local:8080" {
		t.Fatalf("seen %+v", s)
	}
	// With no service, its pod's address.
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"podIPs": []any{"fd00::7"}}))
	if s = only(t, p); s.Address != "[fd00::7]:8080" {
		t.Fatalf("address %q", s.Address)
	}
	// A pod that reached its end ends the run as it did.
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", map[string]any{"conditions": []any{map[string]any{"type": "Finished", "status": "True", "reason": "PodFailed", "message": "exit 137", "lastTransitionTime": "2030-01-02T11:00:00Z"}}})
	if s = only(t, p); s.Phase != Failed || s.Why != "PodFailed: exit 137" || s.Ended.IsZero() {
		t.Fatalf("seen %+v", s)
	}
}

func TestASandboxNoTemplateSuspendsNeedsNoRightToSnapshots(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": madeTemplate})
	// A cluster with no snapshot extension, where the starter holds no
	// right to its kind, answers a list of it as forbidden.
	dyn.PrependReactor("list", "podsnapshotmanualtriggers", func(k8stesting.Action) (bool, runtime.Object, error) {
		return true, nil, apierrors.NewForbidden(triggersGVR.GroupResource(), "", nil)
	})
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	if s := only(t, p); s.Sandbox != SandboxStarting || s.Template != "desk" {
		t.Fatalf("seen %+v", s)
	}
	// Where a template suspends, the starter needs that right and says so.
	p.Config.Templates["desk"] = suspendTemplate
	var unread Unread
	if _, err := p.Seen(context.Background()); !errors.As(err, &unread) || !apierrors.IsForbidden(errors.Unwrap(unread["desk"])) {
		t.Fatalf("seen with no right to snapshots: %v", err)
	}
}

func TestSandboxClaimedIsSeenThroughTheSandboxItWasGiven(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": poolTemplate})
	j := session("desk")
	j.Command, j.Args = nil, nil
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], j); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, claimsGVR, "orrery-5db7e019c2fa-1", map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "False", "reason": "Pending", "message": "no sandbox free"}}})
	if s := only(t, p); s.Sandbox != SandboxStarting || s.Why != "Pending: no sandbox free" {
		t.Fatalf("seen %+v", s)
	}
	pooled := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "agents.x-k8s.io/v1beta1", "kind": "Sandbox", "metadata": map[string]any{"name": "agent-pool-x7k2p", "namespace": "agents"}, "spec": map[string]any{"podTemplate": map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"name": "agent", "image": "registry.example.com/agents/desk:2.1.0"}}}}}, "status": ready(map[string]any{"podIPs": []any{"10.4.0.9"}})}}
	if _, err := dyn.Resource(sandboxesGVR).Namespace("agents").Create(context.Background(), pooled, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, claimsGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"sandbox": map[string]any{"name": "agent-pool-x7k2p"}}))
	if s := only(t, p); s.Sandbox != SandboxReady || s.Address != "10.4.0.9" {
		t.Fatalf("seen %+v", s)
	}
}

// suspended takes a ready sandbox through the Pod snapshot extension's suspend: a trigger, a snapshot made ready, the sandbox deleted.
func suspended(t *testing.T, p Sandboxes, dyn *dynamicfake.FakeDynamicClient, n int) {
	t.Helper()
	ctx := context.Background()
	s := only(t, p)
	if err := p.Suspend(ctx, s); err != nil {
		t.Fatal(err)
	}
	trigger := get(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s"+string(rune('0'+n)))
	if s = only(t, p); s.Sandbox != SandboxSuspending || s.Address != "" {
		t.Fatalf("seen %+v", s)
	}
	// Until its snapshot is ready, the sandbox stays.
	if err := p.Suspend(ctx, s); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, sandboxesGVR) == 0 {
		t.Fatal("deleted before its snapshot was ready")
	}
	snap := "orrery-5db7e019c2fa-1-snap" + string(rune('0'+n))
	stands(t, dyn, triggersGVR, trigger.GetName(), map[string]any{"conditions": []any{map[string]any{"type": "Triggered", "status": "True"}}, "snapshotCreated": map[string]any{"name": snap}})
	made := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "podsnapshot.aks.azure.com/v1alpha1", "kind": "PodSnapshot", "metadata": map[string]any{"name": snap, "namespace": "agents"}, "status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}}}
	if _, err := dyn.Resource(snapshotsGVR).Namespace("agents").Create(ctx, made, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	if s = only(t, p); s.Sandbox != SandboxSuspended || !s.Started || s.Phase != Active {
		t.Fatalf("seen %+v", s)
	}
}

func TestSandboxIsSuspendedByASnapshotAndTheSameOneIsBroughtBack(t *testing.T) {
	ctx := context.Background()
	p, dyn, kube := sandboxes(t, map[string]Template{"desk": suspendTemplate})
	if !p.Suspends(p.Config.Templates["desk"]) || p.Suspends(madeTemplate) {
		t.Fatal("only a template with a snapshot policy suspends")
	}
	if _, err := p.Start(ctx, p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"serviceFQDN": "orrery-5db7e019c2fa-1.agents.svc.cluster.local"}))
	suspended(t, p, dyn, 1)
	trigger := get(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1")
	if pod, _, _ := unstructured.NestedString(trigger.Object, "spec", "targetPod"); pod != "orrery-5db7e019c2fa-1" {
		t.Fatalf("target %q", pod)
	}
	if policy, _, _ := unstructured.NestedString(trigger.Object, "spec", "policyName"); policy != "agent-snapshots" {
		t.Fatalf("policy %q", policy)
	}
	if l := trigger.GetLabels(); l[LabelRun] != "5Db7e019c2fa" || l[LabelSuspend] != "1" {
		t.Fatalf("labels %v", l)
	}
	if count(t, dyn, sandboxesGVR) != 0 {
		t.Fatal("a suspended sandbox still holds its pod")
	}

	// Brought back once its pod is gone, under the same name, restored from its snapshot.
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "orrery-5db7e019c2fa-1", Namespace: "agents"}}
	if _, err := kube.CoreV1().Pods("agents").Create(ctx, pod, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := p.Resume(ctx, only(t, p)); err != nil || count(t, dyn, sandboxesGVR) != 0 {
		t.Fatalf("made while its old pod was there: %v", err)
	}
	if err := kube.CoreV1().Pods("agents").Delete(ctx, pod.Name, metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	// A spec kept by a starter before the pod's labels moved domain is brought back under the new one.
	var kept map[string]any
	if err := json.Unmarshal([]byte(trigger.GetAnnotations()[annotationSpec]), &kept); err != nil {
		t.Fatal(err)
	}
	if err := unstructured.SetNestedStringMap(kept, map[string]string{"app": "agent", LabelStarter: "sandboxes-estate", LabelRun: "5Db7e019c2fa", LabelTry: "1", LabelTemplate: "desk"}, "podTemplate", "metadata", "labels"); err != nil {
		t.Fatal(err)
	}
	raw, _ := json.Marshal(kept)
	trigger.SetAnnotations(map[string]string{annotationSpec: string(raw)})
	if _, err := dyn.Resource(triggersGVR).Namespace("agents").Update(ctx, trigger, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := p.Resume(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	back := get(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1")
	podTemplate, _, _ := unstructured.NestedMap(back.Object, "spec", "podTemplate")
	if labels, _, _ := unstructured.NestedStringMap(podTemplate, "metadata", "labels"); labels[labelRestore] != "true" || labels["app"] != "agent" || starterPodLabels(t, labels) == nil {
		t.Fatalf("pod labels %v", labels)
	}
	if from, _, _ := unstructured.NestedString(podTemplate, "metadata", "annotations", annotationRestore); from != "orrery-5db7e019c2fa-1-snap1" {
		t.Fatalf("restore from %q", from)
	}
	if c, _ := container(podTemplate, p.Config.Templates["desk"]); c["image"] != "registry.example.com/agents/desk:2.1.0" {
		t.Fatalf("container %v", c)
	}
	if service, _, _ := unstructured.NestedBool(back.Object, "spec", "service"); !service {
		t.Fatal("service dropped")
	}
	if s := only(t, p); s.Sandbox != SandboxResuming || s.Started {
		t.Fatalf("seen %+v", s)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"serviceFQDN": "orrery-5db7e019c2fa-1.agents.svc.cluster.local"}))
	if s := only(t, p); s.Sandbox != SandboxReady || s.Address != "orrery-5db7e019c2fa-1.agents.svc.cluster.local:8080" {
		t.Fatalf("seen %+v", s)
	}
	// Asked again, it is suspended again, from the sandbox brought back.
	suspended(t, p, dyn, 2)
}

func TestSandboxClaimedIsSuspendedAndBroughtBackAsASandboxOfItsOwn(t *testing.T) {
	ctx := context.Background()
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": poolTemplate})
	j := session("desk")
	j.Command, j.Args = nil, nil
	if _, err := p.Start(ctx, p.Config.Templates["desk"], j); err != nil {
		t.Fatal(err)
	}
	pooled := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "agents.x-k8s.io/v1beta1", "kind": "Sandbox", "metadata": map[string]any{"name": "agent-pool-x7k2p", "namespace": "agents"}, "spec": map[string]any{"podTemplate": map[string]any{"spec": map[string]any{"containers": []any{map[string]any{"name": "agent", "image": "registry.example.com/agents/desk:2.1.0"}}}}}, "status": ready(nil)}}
	if _, err := dyn.Resource(sandboxesGVR).Namespace("agents").Create(ctx, pooled, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, claimsGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"sandbox": map[string]any{"name": "agent-pool-x7k2p"}}))
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	if pod, _, _ := unstructured.NestedString(get(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1").Object, "spec", "targetPod"); pod != "agent-pool-x7k2p" {
		t.Fatalf("target %q", pod)
	}
	stands(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1", map[string]any{"snapshotCreated": map[string]any{"name": "snap"}})
	made := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "podsnapshot.aks.azure.com/v1alpha1", "kind": "PodSnapshot", "metadata": map[string]any{"name": "snap", "namespace": "agents"}, "status": map[string]any{"conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}}}
	if _, err := dyn.Resource(snapshotsGVR).Namespace("agents").Create(ctx, made, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	// The claim goes, and the claimed sandbox with it.
	if count(t, dyn, claimsGVR) != 0 {
		t.Fatal("claim kept")
	}
	if err := dyn.Resource(sandboxesGVR).Namespace("agents").Delete(ctx, "agent-pool-x7k2p", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if s := only(t, p); s.Sandbox != SandboxSuspended {
		t.Fatalf("seen %+v", s)
	}
	if err := p.Resume(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	back := get(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1")
	if from := restoredFrom(back); from != "snap" {
		t.Fatalf("restored from %q", from)
	}
	if s := only(t, p); s.Sandbox != SandboxResuming {
		t.Fatalf("seen %+v", s)
	}
}

func TestSandboxResumedBeforeItsSuspendIsDoneCallsTheSuspendOff(t *testing.T) {
	ctx := context.Background()
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": suspendTemplate})
	if _, err := p.Start(ctx, p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(nil))
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	if err := p.Resume(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, triggersGVR) != 0 || count(t, dyn, sandboxesGVR) != 1 {
		t.Fatalf("triggers %d, sandboxes %d", count(t, dyn, triggersGVR), count(t, dyn, sandboxesGVR))
	}
	if s := only(t, p); s.Sandbox != SandboxReady {
		t.Fatalf("seen %+v", s)
	}
}

func TestSandboxWhoseSnapshotFailsSaysWhyAtOnceKeepsRunningAndLeavesNoSnapshot(t *testing.T) {
	ctx := context.Background()
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": suspendTemplate})
	if _, err := p.Start(ctx, p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(nil))
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	why := "attempt 3: Kata snapshot request failed: duplicate variable HOME"
	stands(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1", map[string]any{"conditions": []any{map[string]any{"type": "Triggered", "status": "False", "reason": "Failed", "message": why}}})
	// The extension began a snapshot and never finished it; only its annotation names the trigger.
	for name, by := range map[string]string{"ps-begun": "orrery-5db7e019c2fa-1-s1", "ps-other": "orrery-aa11bb22cc33-1-s1"} {
		begun := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "podsnapshot.aks.azure.com/v1alpha1", "kind": "PodSnapshot", "metadata": map[string]any{"name": name, "namespace": "agents", "annotations": map[string]any{annotationTriggeredBy: by}}}}
		if _, err := dyn.Resource(snapshotsGVR).Namespace("agents").Create(ctx, begun, metav1.CreateOptions{}); err != nil {
			t.Fatal(err)
		}
	}
	s := only(t, p)
	if s.Sandbox != SandboxSuspendFailed || !strings.Contains(s.Why, why) {
		t.Fatalf("seen %+v", s)
	}
	// Asked again, the suspend is given up: the trigger and its snapshot go, the sandbox stays.
	if err := p.Suspend(ctx, s); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, triggersGVR) != 0 || count(t, dyn, sandboxesGVR) != 1 || count(t, dyn, snapshotsGVR) != 1 {
		t.Fatalf("triggers %d, sandboxes %d, snapshots %d", count(t, dyn, triggersGVR), count(t, dyn, sandboxesGVR), count(t, dyn, snapshotsGVR))
	}
	get(t, dyn, snapshotsGVR, "ps-other")
	s = only(t, p)
	if s.Sandbox != SandboxSuspendFailed || !strings.Contains(s.Why, why) {
		t.Fatalf("seen %+v", s)
	}
	// Not asked again while whoever asked still wants it suspended.
	if err := p.Suspend(ctx, s); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, triggersGVR) != 0 {
		t.Fatal("the failed suspend was asked again")
	}
	// Brought back, it is ready, and a later suspend is asked afresh.
	if err := p.Resume(ctx, s); err != nil {
		t.Fatal(err)
	}
	if s = only(t, p); s.Sandbox != SandboxReady {
		t.Fatalf("seen %+v", s)
	}
	if err := p.Suspend(ctx, s); err != nil {
		t.Fatal(err)
	}
	if s = only(t, p); s.Sandbox != SandboxSuspending {
		t.Fatalf("seen %+v", s)
	}
}

func TestSandboxThatCannotBeSuspendedSaysSo(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": madeTemplate})
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(nil))
	if err := p.Suspend(context.Background(), only(t, p)); err == nil || !strings.Contains(err.Error(), "names no snapshot policy") {
		t.Fatalf("err %v", err)
	}
	if count(t, dyn, triggersGVR) != 0 {
		t.Fatal("a trigger was made")
	}
}

func TestSandboxStoppedTakesEverythingOfItsTryAndNothingElse(t *testing.T) {
	ctx := context.Background()
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": suspendTemplate})
	if _, err := p.Start(ctx, p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	other := session("desk")
	other.Run = "aa11bb22cc33"
	if _, err := p.Start(ctx, p.Config.Templates["desk"], other); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(nil))
	seen, _ := p.Seen(ctx)
	var mine Seen
	for _, s := range seen {
		if s.Run == "5Db7e019c2fa" {
			mine = s
		}
	}
	if err := p.Suspend(ctx, mine); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1", map[string]any{"snapshotCreated": map[string]any{"name": "snap"}})
	made := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "podsnapshot.aks.azure.com/v1alpha1", "kind": "PodSnapshot", "metadata": map[string]any{"name": "snap", "namespace": "agents"}}}
	if _, err := dyn.Resource(snapshotsGVR).Namespace("agents").Create(ctx, made, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := p.Stop(ctx, mine); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, triggersGVR) != 0 || count(t, dyn, snapshotsGVR) != 0 {
		t.Fatalf("triggers %d, snapshots %d", count(t, dyn, triggersGVR), count(t, dyn, snapshotsGVR))
	}
	list, _ := dyn.Resource(sandboxesGVR).Namespace("agents").List(ctx, metav1.ListOptions{})
	if len(list.Items) != 1 || list.Items[0].GetName() != "orrery-aa11bb22cc33-1" {
		t.Fatalf("sandboxes %v", list.Items)
	}
	// Stopping again is no error.
	if err := p.Stop(ctx, mine); err != nil {
		t.Fatal(err)
	}
}

func TestAReadySandboxSaysWhatItsPodUses(t *testing.T) {
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": madeTemplate})
	if _, err := p.Start(context.Background(), p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(map[string]any{"serviceFQDN": "orrery-5db7e019c2fa-1.agents.svc.cluster.local"}))
	metrics := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": "metrics.k8s.io/v1beta1", "kind": "PodMetrics",
		"metadata": map[string]any{"name": "orrery-5db7e019c2fa-1", "namespace": "agents", "labels": map[string]any{
			PodLabelDomain + "/starter": labelValue(p.Starter), PodLabelDomain + "/run": "5Db7e019c2fa", PodLabelDomain + "/try": "1"}},
		"containers": []any{
			map[string]any{"name": "workspace", "usage": map[string]any{"memory": "256Mi", "cpu": "250m"}},
			map[string]any{"name": "engine", "usage": map[string]any{"memory": "768Mi", "cpu": "1500000000n"}},
		},
	}}
	if _, err := dyn.Resource(podMetricsGVR).Namespace("agents").Create(context.Background(), metrics, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	s := only(t, p)
	if s.Usage == nil || s.Usage.MemoryBytes != 1<<30 || s.Usage.CPUMillicores != 1750 {
		t.Fatalf("usage %+v", s.Usage)
	}
}

func TestARunsPeakOnlyRises(t *testing.T) {
	j := Seen{Run: "r", Try: 1, Phase: Active, Usage: &Usage{MemoryBytes: 512, CPUMillicores: 900}}
	held := Run{Run: "r", Try: 1, State: "running", Outputs: map[string]any{OutputPeakMemory: float64(1024), OutputPeakCPU: float64(300)}}
	got := standing(held, j).Outputs
	if len(got) != 1 || got[OutputPeakCPU] != int64(900) {
		t.Fatalf("a higher cpu and a lower memory: %v", got)
	}
	if got := standing(Run{Run: "r", Try: 1, State: "running"}, j).Outputs; got[OutputPeakMemory] != int64(512) || got[OutputPeakCPU] != int64(900) {
		t.Fatalf("a first sample: %v", got)
	}
	if got := standing(held, Seen{Run: "r", Try: 1, Phase: Active}).Outputs; got != nil {
		t.Fatalf("nothing measured: %v", got)
	}
}

func TestASandboxStoppedAfterItsTemplateStoppedSuspendingStillLosesItsSnapshots(t *testing.T) {
	ctx := context.Background()
	p, dyn, _ := sandboxes(t, map[string]Template{"desk": suspendTemplate, "pool": poolTemplate})
	if _, err := p.Start(ctx, p.Config.Templates["desk"], session("desk")); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, sandboxesGVR, "orrery-5db7e019c2fa-1", ready(nil))
	if err := p.Suspend(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	stands(t, dyn, triggersGVR, "orrery-5db7e019c2fa-1-s1", map[string]any{"snapshotCreated": map[string]any{"name": "snap"}})
	made := &unstructured.Unstructured{Object: map[string]any{"apiVersion": "podsnapshot.aks.azure.com/v1alpha1", "kind": "PodSnapshot", "metadata": map[string]any{"name": "snap", "namespace": "agents"}}}
	if _, err := dyn.Resource(snapshotsGVR).Namespace("agents").Create(ctx, made, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	// The estate stops suspending this template while the run waits.
	p.Config.Templates["desk"] = madeTemplate
	if err := p.Stop(ctx, only(t, p)); err != nil {
		t.Fatal(err)
	}
	if count(t, dyn, triggersGVR) != 0 || count(t, dyn, snapshotsGVR) != 0 {
		t.Fatalf("left behind: triggers %d, snapshots %d", count(t, dyn, triggersGVR), count(t, dyn, snapshotsGVR))
	}
}
