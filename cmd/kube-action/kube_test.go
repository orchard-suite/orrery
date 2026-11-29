package main

import (
	"context"
	"fmt"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/orchard-suite/orrery/v3/cmd/internal/secretkeys"
	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes/fake"
)

var when = time.Date(2026, 11, 29, 12, 0, 0, 0, time.UTC)

// ready is a Deployment whose every copy runs its newest template.
func ready(ns, name string, spec corev1.PodSpec) *appsv1.Deployment {
	one := int32(1)
	return &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns, Generation: 1},
		Spec:       appsv1.DeploymentSpec{Replicas: &one, Template: corev1.PodTemplateSpec{Spec: spec}},
		Status:     appsv1.DeploymentStatus{ObservedGeneration: 1, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1, AvailableReplicas: 1},
	}
}

func eso(objects ...runtime.Object) *dynfake.FakeDynamicClient {
	lists := map[schema.GroupVersionResource]string{secretkeys.ExternalSecrets: "ExternalSecretList", secretkeys.SecretStores: "SecretStoreList", secretkeys.ClusterSecretStores: "ClusterSecretStoreList", applications: "ApplicationList"}
	return dynfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), lists, objects...)
}

func u(apiVersion, kind, ns, name string, annotations map[string]any, spec, status map[string]any) *unstructured.Unstructured {
	meta := map[string]any{"name": name, "namespace": ns}
	if annotations != nil {
		meta["annotations"] = annotations
	}
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": apiVersion, "kind": kind, "metadata": meta, "spec": spec, "status": status}}
}

func testCluster(kube *fake.Clientset, dyn *dynfake.FakeDynamicClient) cluster {
	return cluster{kube: kube, dyn: dyn, rep: newReporter("", "", "", slog.New(slog.DiscardHandler)), now: func() time.Time { return when }}
}

func TestARestartRollsTheWorkloadAndWaitsForIt(t *testing.T) {
	kube := fake.NewSimpleClientset(ready("acme", "api", corev1.PodSpec{}))
	c := testCluster(kube, eso())
	said, err := c.restartCmd(context.Background(), []string{"--kind", "Deployment", "home/acme/api"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(said, "Restarted deployment acme/api") {
		t.Errorf("summary: %s", said)
	}
	d, _ := kube.AppsV1().Deployments("acme").Get(context.Background(), "api", metav1.GetOptions{})
	if d.Spec.Template.Annotations["kubectl.kubernetes.io/restartedAt"] != "2026-11-29T12:00:00Z" {
		t.Errorf("not restarted: %v", d.Spec.Template.Annotations)
	}
	if _, err := c.restartCmd(context.Background(), []string{"--kind", "CronJob", "home/acme/api"}); err == nil || !strings.Contains(err.Error(), "only a Deployment") {
		t.Errorf("a CronJob is not restarted: %v", err)
	}
	if _, err := c.restartCmd(context.Background(), []string{"--kind", "Deployment", "acme/api"}); err == nil {
		t.Error("a key without a cluster is refused")
	}
}

func TestASettingIsWrittenToItsConfigMapAndTheWorkloadRestarts(t *testing.T) {
	cm := &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "api-settings", Namespace: "acme"}, Data: map[string]string{"other": "kept"}}
	kube := fake.NewSimpleClientset(ready("acme", "api", corev1.PodSpec{}), cm)
	c := testCluster(kube, eso())
	if _, err := c.setSettingCmd(context.Background(), []string{"--kind", "Deployment", "--config-map", "api-settings", "--setting", "mode", "home/acme/api"}, "fast"); err != nil {
		t.Fatal(err)
	}
	got, _ := kube.CoreV1().ConfigMaps("acme").Get(context.Background(), "api-settings", metav1.GetOptions{})
	if got.Data["mode"] != "fast" || got.Data["other"] != "kept" {
		t.Errorf("settings: %v", got.Data)
	}
	if _, err := c.setSettingCmd(context.Background(), []string{"--kind", "Deployment", "--config-map", "api-settings", "--setting", "a b", "home/acme/api"}, "x"); err == nil {
		t.Error("a setting name with a space is refused")
	}
}

func TestAKeyNamesTheWorkloadAPairOfKindsShares(t *testing.T) {
	got, err := targetOf("home/acme/api.statefulset", "StatefulSet")
	if err != nil || got != (target{Namespace: "acme", Kind: "StatefulSet", Name: "api"}) {
		t.Errorf("got %+v, %v", got, err)
	}
	if got, _ := targetOf("home/acme/web.v2", "Deployment"); got.Name != "web.v2" {
		t.Errorf("a dotted name is kept: %+v", got)
	}
}

func TestAJobRunByHandIsTheCronJobsOwn(t *testing.T) {
	cj := &batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Name: "pusher", Namespace: "acme", UID: "u-1"}, Spec: batchv1.CronJobSpec{JobTemplate: batchv1.JobTemplateSpec{ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "pusher"}}}}}
	job := jobFrom(cj, when)
	if job.Name != fmt.Sprintf("pusher-now-%d", when.Unix()) || job.Labels["app"] != "pusher" || job.OwnerReferences[0].UID != "u-1" || *job.Spec.TTLSecondsAfterFinished != jobTTL {
		t.Errorf("job: %+v", job.ObjectMeta)
	}
	long := &batchv1.CronJob{ObjectMeta: metav1.ObjectMeta{Name: strings.Repeat("a", 60), Namespace: "acme"}}
	if n := jobFrom(long, when).Name; len(n) > 63 {
		t.Errorf("name too long: %d", len(n))
	}
}

func TestASyncEndsOnlyWithAnOperationStartedAfterItWasAsked(t *testing.T) {
	app := func(op map[string]any, started, phase string) unstructured.Unstructured {
		a := *u("argoproj.io/v1alpha1", "Application", "argocd", "web", nil, map[string]any{}, map[string]any{"operationState": map[string]any{"phase": phase, "startedAt": started, "syncResult": map[string]any{"revision": "abc"}}})
		if op != nil {
			a.Object["operation"] = op
		}
		return a
	}
	if _, _, _, ended := syncEnded(app(map[string]any{"sync": map[string]any{}}, "2026-11-29T12:00:05Z", "Succeeded"), when); ended {
		t.Error("an operation still asked for has not ended")
	}
	if _, _, _, ended := syncEnded(app(nil, "2026-11-29T11:00:00Z", "Succeeded"), when); ended {
		t.Error("an earlier operation is not this sync")
	}
	if phase, _, rev, ended := syncEnded(app(nil, "2026-11-29T12:00:05Z", "Succeeded"), when); !ended || phase != "Succeeded" || rev != "abc" {
		t.Errorf("got %s %s %v", phase, rev, ended)
	}
}

func TestARotationWritesANewValueOnlyWhenTheStatementNamesEveryHolder(t *testing.T) {
	env := corev1.PodSpec{Containers: []corev1.Container{{EnvFrom: []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "api-secret"}}}}}}}
	store := u("external-secrets.io/v1", "SecretStore", "acme", "vault", nil, map[string]any{"provider": map[string]any{"azurekv": map[string]any{"vaultUrl": "https://acme.vault.azure.net"}}}, nil)
	fresh := map[string]any{"refreshTime": "2026-11-29T12:00:01Z", "conditions": []any{map[string]any{"type": "Ready", "status": "True"}}}
	es := u("external-secrets.io/v1", "ExternalSecret", "acme", "api-secret", map[string]any{secretkeys.RotateAnnotation: "acme-token"}, map[string]any{"secretStoreRef": map[string]any{"name": "vault"}, "data": []any{map[string]any{"remoteRef": map[string]any{"key": "acme-token"}}}}, fresh)
	at := secretkeys.Store{Provider: "azurekv", Address: "acme.vault.azure.net"}
	stating := func(keys ...string) statement {
		var s statement
		for _, k := range keys {
			e := s.Effects
			e = append(e, struct {
				Kind    string `json:"kind"`
				Subject struct {
					Blueprint string `json:"blueprint"`
					Key       string `json:"key"`
				} `json:"subject"`
			}{Kind: "cuts"})
			e[len(e)-1].Subject.Blueprint, e[len(e)-1].Subject.Key = "k8s_workload", k
			s.Effects = e
		}
		return s
	}
	var wrote []string
	write := func(_ context.Context, store, name, value string) error {
		wrote = append(wrote, store+"/"+name)
		if len(value) < 40 {
			t.Errorf("a weak value: %d characters", len(value))
		}
		return nil
	}

	kube := fake.NewSimpleClientset(ready("acme", "api", env))
	c := testCluster(kube, eso(store, es))
	if _, err := c.rotate(context.Background(), "home", at, "acme-token", stating("home/acme/api", "home/acme/gone"), write, time.Minute); err == nil || !strings.Contains(err.Error(), "nothing was changed") {
		t.Fatalf("a statement that names a holder the cluster lacks is refused: %v", err)
	}
	if len(wrote) != 0 || c.rep.outputs[checkOutput] != "differed" {
		t.Fatalf("refused, it wrote %v and checked %v", wrote, c.rep.outputs[checkOutput])
	}

	c = testCluster(kube, eso(store, es))
	said, err := c.rotate(context.Background(), "home", at, "acme-token", stating("home/acme/api"), write, time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	if len(wrote) != 1 || wrote[0] != "acme.vault.azure.net/acme-token" || c.rep.outputs[checkOutput] != "matched" {
		t.Errorf("wrote %v, checked %v", wrote, c.rep.outputs[checkOutput])
	}
	if !strings.Contains(said, "1 of its 1 holders restarted") {
		t.Errorf("summary: %s", said)
	}
	got, _ := c.dyn.Resource(secretkeys.ExternalSecrets).Namespace("acme").Get(context.Background(), "api-secret", metav1.GetOptions{})
	if got.GetAnnotations()[forceSync] == "" {
		t.Error("the ExternalSecret was not asked to read it again")
	}
	d, _ := kube.AppsV1().Deployments("acme").Get(context.Background(), "api", metav1.GetOptions{})
	if d.Spec.Template.Annotations["kubectl.kubernetes.io/restartedAt"] == "" {
		t.Error("the holder was not restarted")
	}

	unmarked := u("external-secrets.io/v1", "ExternalSecret", "acme", "api-secret", nil, es.Object["spec"].(map[string]any), fresh)
	c = testCluster(fake.NewSimpleClientset(ready("acme", "api", env)), eso(store, unmarked))
	if _, err := c.rotate(context.Background(), "home", at, "acme-token", stating("home/acme/api"), write, time.Minute); err == nil || !strings.Contains(err.Error(), "not marked") {
		t.Errorf("a key not marked to be rotated is refused: %v", err)
	}
}
