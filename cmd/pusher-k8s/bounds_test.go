package main

import (
	"context"
	"log/slog"
	"os"
	"reflect"
	"slices"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
	"sigs.k8s.io/yaml"
)

func both(cpu, mem string) corev1.ResourceList {
	out := corev1.ResourceList{}
	if cpu != "" {
		out[corev1.ResourceCPU] = resource.MustParse(cpu)
	}
	if mem != "" {
		out[corev1.ResourceMemory] = resource.MustParse(mem)
	}
	return out
}

func TestUnbounded(t *testing.T) {
	spec := corev1.PodSpec{
		InitContainers: []corev1.Container{
			{Name: "migrate", Resources: corev1.ResourceRequirements{Requests: both("10m", "")}},
		},
		Containers: []corev1.Container{
			{Name: "app", Resources: corev1.ResourceRequirements{Requests: both("100m", "64Mi"), Limits: both("1", "256Mi")}},
			{Name: "limited", Resources: corev1.ResourceRequirements{Limits: both("1", "256Mi")}},
			{Name: "requested", Resources: corev1.ResourceRequirements{Requests: both("100m", "64Mi"), Limits: both("", "64Mi")}},
			{Name: "bare"},
		},
	}
	if got, want := unbounded(spec, false), []string{"migrate", "bare"}; !reflect.DeepEqual(got, want) {
		t.Errorf("no requests = %v, want %v (a limit alone is a request)", got, want)
	}
	if got, want := unbounded(spec, true), []string{"migrate", "requested", "bare"}; !reflect.DeepEqual(got, want) {
		t.Errorf("no limits = %v, want %v", got, want)
	}
	if got := unbounded(corev1.PodSpec{Containers: []corev1.Container{{Name: "app", Resources: corev1.ResourceRequirements{Requests: both("1", "1Gi"), Limits: both("1", "1Gi")}}}}, true); got == nil || len(got) != 0 {
		t.Errorf("a bounded pod = %#v, want an empty list", got)
	}
}

func TestBudgeted(t *testing.T) {
	pods := map[string]string{"app": "web", "tier": "front"}
	pdb := func(ns string, sel *metav1.LabelSelector) policyv1.PodDisruptionBudget {
		return policyv1.PodDisruptionBudget{ObjectMeta: metav1.ObjectMeta{Namespace: ns, Name: "pdb"}, Spec: policyv1.PodDisruptionBudgetSpec{Selector: sel}}
	}
	for _, c := range []struct {
		name string
		pdb  policyv1.PodDisruptionBudget
		want bool
	}{
		{"selects its pods", pdb("shop", &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}), true},
		{"selects other pods", pdb("shop", &metav1.LabelSelector{MatchLabels: map[string]string{"app": "api"}}), false},
		{"another namespace", pdb("other", &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}), false},
		{"an empty selector selects every pod", pdb("shop", &metav1.LabelSelector{}), true},
		{"no selector selects none", pdb("shop", nil), false},
	} {
		if got := budgeted([]policyv1.PodDisruptionBudget{c.pdb}, "shop", pods); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestSpread(t *testing.T) {
	own := &metav1.LabelSelector{MatchLabels: map[string]string{"app": "web"}}
	other := &metav1.LabelSelector{MatchLabels: map[string]string{"app": "api"}}
	tmpl := func(spec corev1.PodSpec) corev1.PodTemplateSpec {
		return corev1.PodTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "web"}}, Spec: spec}
	}
	anti := func(terms ...corev1.PodAffinityTerm) corev1.PodSpec {
		return corev1.PodSpec{Affinity: &corev1.Affinity{PodAntiAffinity: &corev1.PodAntiAffinity{RequiredDuringSchedulingIgnoredDuringExecution: terms}}}
	}
	nsLabels := map[string]labels.Set{"shop": {"team": "retail"}}
	for _, c := range []struct {
		name string
		spec corev1.PodSpec
		want bool
	}{
		{"nothing asked", corev1.PodSpec{}, false},
		{"spread on the hostname", corev1.PodSpec{TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{TopologyKey: HostnameKey, LabelSelector: own}}}, true},
		{"spread on the zone only", corev1.PodSpec{TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{TopologyKey: "topology.kubernetes.io/zone", LabelSelector: own}}}, false},
		{"spread of other pods", corev1.PodSpec{TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{TopologyKey: HostnameKey, LabelSelector: other}}}, false},
		{"required anti-affinity", anti(corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: own}), true},
		{"anti-affinity to other pods", anti(corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: other}), false},
		{"anti-affinity in another namespace", anti(corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: own, Namespaces: []string{"other"}}), false},
		{"anti-affinity naming its namespace", anti(corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: own, Namespaces: []string{"other", "shop"}}), true},
		{"anti-affinity by namespace labels", anti(corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: own, NamespaceSelector: &metav1.LabelSelector{MatchLabels: map[string]string{"team": "retail"}}}), true},
		{"preferred anti-affinity", corev1.PodSpec{Affinity: &corev1.Affinity{PodAntiAffinity: &corev1.PodAntiAffinity{PreferredDuringSchedulingIgnoredDuringExecution: []corev1.WeightedPodAffinityTerm{{Weight: 100, PodAffinityTerm: corev1.PodAffinityTerm{TopologyKey: HostnameKey, LabelSelector: own}}}}}}, true},
	} {
		if got := spread(tmpl(c.spec), "shop", nsLabels); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

// TestBoundsOnWorkloads holds each kind of workload to the bounds it says.
func TestBoundsOnWorkloads(t *testing.T) {
	three := int32(3)
	podLabels := map[string]string{"app": "db"}
	template := corev1.PodTemplateSpec{
		ObjectMeta: metav1.ObjectMeta{Labels: podLabels},
		Spec: corev1.PodSpec{
			Containers: []corev1.Container{{Name: "db", Resources: corev1.ResourceRequirements{Requests: both("1", "1Gi"), Limits: both("1", "1Gi")}}},
			Volumes: []corev1.Volume{
				{Name: "a", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "backups"}}},
				{Name: "b", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "backups"}}},
				{Name: "scratch", VolumeSource: corev1.VolumeSource{Ephemeral: &corev1.EphemeralVolumeSource{}}},
			},
			TopologySpreadConstraints: []corev1.TopologySpreadConstraint{{TopologyKey: HostnameKey, LabelSelector: &metav1.LabelSelector{MatchLabels: podLabels}}},
		},
	}
	c := Cluster{
		Name:       "c",
		Namespaces: []corev1.Namespace{{ObjectMeta: metav1.ObjectMeta{Name: "data"}}},
		StatefulSets: []appsv1.StatefulSet{{
			ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "data"},
			Spec:       appsv1.StatefulSetSpec{Replicas: &three, Template: template, VolumeClaimTemplates: []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Name: "data"}}}},
		}},
		DaemonSets: []appsv1.DaemonSet{{ObjectMeta: metav1.ObjectMeta{Name: "agent", Namespace: "data"}, Spec: appsv1.DaemonSetSpec{Template: corev1.PodTemplateSpec{Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "agent"}}}}}}},
		Jobs:       []batchv1.Job{{ObjectMeta: metav1.ObjectMeta{Name: "once", Namespace: "data"}, Spec: batchv1.JobSpec{Template: template}}},
		DisruptionBudgets: []policyv1.PodDisruptionBudget{{
			ObjectMeta: metav1.ObjectMeta{Name: "db", Namespace: "data"},
			Spec:       policyv1.PodDisruptionBudgetSpec{Selector: &metav1.LabelSelector{MatchLabels: podLabels}},
		}},
		BudgetsRead: true,
	}
	fields := func(c Cluster) map[string]map[string]any {
		out := map[string]map[string]any{}
		for _, e := range Shape(c, slog.Default()) {
			if e.Blueprint == "k8s_workload" {
				out[e.Key] = e.Fields
			}
		}
		return out
	}
	got := fields(c)
	db, agent, once := got["c/data/db"], got["c/data/agent"], got["c/data/once"]
	if db["persistent_volumes"] != 2 || db["disruption_budget"] != true || db["spread"] != true || len(db["no_requests"].([]string)) != 0 || len(db["no_limits"].([]string)) != 0 {
		t.Errorf("statefulset = %v", db)
	}
	if agent["disruption_budget"] != false || agent["persistent_volumes"] != 0 || !reflect.DeepEqual(agent["no_limits"], []string{"agent"}) {
		t.Errorf("daemonset = %v", agent)
	}
	if _, ok := agent["spread"]; ok {
		t.Errorf("a daemonset says spread: %v", agent["spread"])
	}
	for _, f := range []string{"spread", "disruption_budget"} {
		if _, ok := once[f]; ok {
			t.Errorf("a job says %s: %v", f, once[f])
		}
	}
	if once["persistent_volumes"] != 1 {
		t.Errorf("job persistent_volumes = %v, want 1", once["persistent_volumes"])
	}
	c.BudgetsRead = false
	if v, ok := fields(c)["c/data/db"]["disruption_budget"]; ok {
		t.Errorf("unread budgets still say %v", v)
	}
}

// TestRoleCoversReads holds the shipped role to every list the pusher makes.
func TestRoleCoversReads(t *testing.T) {
	raw, err := os.ReadFile("rbac.yaml")
	if err != nil {
		t.Fatal(err)
	}
	var role rbacv1.ClusterRole
	if err := yaml.Unmarshal(raw, &role); err != nil {
		t.Fatal(err)
	}
	allows := func(group, res string) bool {
		for _, r := range role.Rules {
			if slices.Contains(r.APIGroups, group) && slices.Contains(r.Resources, res) && slices.Contains(r.Verbs, "list") && slices.Contains(r.Verbs, "watch") {
				return true
			}
		}
		return false
	}
	kube := fake.NewClientset()
	lists := map[schema.GroupVersionResource]string{}
	for _, r := range []schema.GroupVersionResource{
		{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"},
		gatewaysResource, httpRoutesResource,
		{Group: "cilium.io", Version: "v2", Resource: "ciliumnetworkpolicies"},
		{Group: "cilium.io", Version: "v2", Resource: "ciliumclusterwidenetworkpolicies"},
		{Group: "longhorn.io", Version: "v1beta2", Resource: "replicas"},
		{Group: "external-secrets.io", Version: "v1", Resource: "externalsecrets"},
		{Group: "external-secrets.io", Version: "v1", Resource: "secretstores"},
		{Group: "external-secrets.io", Version: "v1", Resource: "clustersecretstores"},
	} {
		lists[r] = r.Resource + "List"
	}
	dyn := dynfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), lists)
	in, err := collect(context.Background(), kube, dyn, "", "c", true, slog.Default())
	if err != nil {
		t.Fatal(err)
	}
	if !in.BudgetsRead {
		t.Error("disruption budgets were not read")
	}
	seen := 0
	for _, a := range slices.Concat(kube.Actions(), dyn.Actions()) {
		if a.GetVerb() != "list" {
			continue
		}
		seen++
		r := a.GetResource()
		if !allows(r.Group, r.Resource) {
			t.Errorf("the pusher lists %s.%s, which rbac.yaml does not allow", r.Resource, r.Group)
		}
	}
	if seen < 20 {
		t.Errorf("saw %d lists; the fakes record fewer than the pusher makes", seen)
	}
}
