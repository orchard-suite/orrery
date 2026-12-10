package main

import (
	"slices"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
)

// HostnameKey is the node label a spread across nodes is keyed on.
const HostnameKey = "kubernetes.io/hostname"

// bounding is what a workload's bounds are read against: the cluster's
// disruption budgets and its namespaces' labels.
type bounding struct {
	// budgets is nil when the cluster's disruption budgets could not be
	// read; then no workload says whether one covers it.
	budgets  []policyv1.PodDisruptionBudget
	nsLabels map[string]labels.Set
}

// bounds puts on a workload's fields how it bounds itself: the containers
// with no cpu or memory request or limit, whether a disruption budget
// covers its pods, whether it asks to be spread across nodes, and how many
// volume claims its pods mount. claimTemplates is a StatefulSet's count of
// volume claim templates.
func (b bounding) bounds(fields map[string]any, kind, ns string, tmpl corev1.PodTemplateSpec, claimTemplates int) {
	fields["no_requests"] = unbounded(tmpl.Spec, false)
	fields["no_limits"] = unbounded(tmpl.Spec, true)
	fields["persistent_volumes"] = claimTemplates + claims(tmpl.Spec)
	switch kind {
	case "CronJob", "Job":
		return
	}
	if b.budgets != nil {
		fields["disruption_budget"] = budgeted(b.budgets, ns, tmpl.Labels)
	}
	if kind != "DaemonSet" {
		fields["spread"] = spread(tmpl, ns, b.nsLabels)
	}
}

// unbounded names, in order, the init and regular containers that set no
// cpu or no memory limit, or, with limits false, request. A limit alone
// counts as a request: Kubernetes makes the request the limit.
func unbounded(spec corev1.PodSpec, limits bool) []string {
	out := []string{}
	for _, c := range slices.Concat(spec.InitContainers, spec.Containers) {
		for _, r := range []corev1.ResourceName{corev1.ResourceCPU, corev1.ResourceMemory} {
			_, limited := c.Resources.Limits[r]
			_, requested := c.Resources.Requests[r]
			if !limited && (limits || !requested) {
				out = append(out, c.Name)
				break
			}
		}
	}
	return out
}

// claims counts the distinct volume claims a pod template mounts by name.
// An ephemeral volume's claim goes with its pod, so it is not counted.
func claims(spec corev1.PodSpec) int {
	seen := map[string]bool{}
	for _, v := range spec.Volumes {
		if v.PersistentVolumeClaim != nil {
			seen[v.PersistentVolumeClaim.ClaimName] = true
		}
	}
	return len(seen)
}

// budgeted says whether a disruption budget in the namespace selects pods
// with these labels. A budget with an empty selector selects every pod of
// its namespace; one with none selects none.
func budgeted(budgets []policyv1.PodDisruptionBudget, ns string, podLabels labels.Set) bool {
	for _, p := range budgets {
		if p.Namespace != ns {
			continue
		}
		if sel, err := labelSelector(p.Spec.Selector); err == nil && sel.Matches(podLabels) {
			return true
		}
	}
	return false
}

// spread says whether a pod template asks the scheduler to put its replicas
// on different nodes: a topology spread constraint on the hostname, or a
// required or preferred pod anti-affinity on it, that selects its own pods.
func spread(tmpl corev1.PodTemplateSpec, ns string, nsLabels map[string]labels.Set) bool {
	own := labels.Set(tmpl.Labels)
	for _, c := range tmpl.Spec.TopologySpreadConstraints {
		if c.TopologyKey == HostnameKey && selects(c.LabelSelector, own) {
			return true
		}
	}
	a := tmpl.Spec.Affinity
	if a == nil || a.PodAntiAffinity == nil {
		return false
	}
	terms := slices.Clone(a.PodAntiAffinity.RequiredDuringSchedulingIgnoredDuringExecution)
	for _, w := range a.PodAntiAffinity.PreferredDuringSchedulingIgnoredDuringExecution {
		terms = append(terms, w.PodAffinityTerm)
	}
	for _, t := range terms {
		if t.TopologyKey == HostnameKey && selects(t.LabelSelector, own) && coversNamespace(t, ns, nsLabels) {
			return true
		}
	}
	return false
}

// selects reads a label selector as Kubernetes reads one in a spread
// constraint or an affinity term: none selects nothing.
func selects(s *metav1.LabelSelector, set labels.Set) bool {
	sel, err := labelSelector(s)
	return err == nil && sel.Matches(set)
}

// coversNamespace says whether an affinity term looks at pods of the
// workload's own namespace: with no namespaces and no selector it does.
func coversNamespace(t corev1.PodAffinityTerm, ns string, nsLabels map[string]labels.Set) bool {
	if len(t.Namespaces) == 0 && t.NamespaceSelector == nil {
		return true
	}
	if slices.Contains(t.Namespaces, ns) {
		return true
	}
	return t.NamespaceSelector != nil && selects(t.NamespaceSelector, nsLabels[ns])
}
