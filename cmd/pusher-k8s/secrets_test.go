package main

import (
	"log/slog"
	"reflect"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestAWorkloadNamesItsSettingsAndHoldsTheKeysItReads(t *testing.T) {
	pod := corev1.PodSpec{Containers: []corev1.Container{{EnvFrom: []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: "api-secret"}}}}}}}
	c := Cluster{
		Name: "home",
		Deployments: []appsv1.Deployment{
			{ObjectMeta: metav1.ObjectMeta{Name: "api", Namespace: "acme", Annotations: map[string]string{SettingsAnnotation: "api-settings"}}, Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{Spec: pod}}},
			{ObjectMeta: metav1.ObjectMeta{Name: "web", Namespace: "acme"}},
		},
		SecretStores: []unstructured.Unstructured{{Object: map[string]any{"metadata": map[string]any{"name": "vault", "namespace": "acme"}, "spec": map[string]any{"provider": map[string]any{"azurekv": map[string]any{"vaultUrl": "https://acme.vault.azure.net"}}}}}},
		ExternalSecrets: []unstructured.Unstructured{{Object: map[string]any{
			"metadata": map[string]any{"name": "api-secret", "namespace": "acme", "annotations": map[string]any{"orrery/rotate": "acme-token"}},
			"spec":     map[string]any{"secretStoreRef": map[string]any{"name": "vault"}, "data": []any{map[string]any{"remoteRef": map[string]any{"key": "acme-token"}}}},
		}}},
	}
	var key, api, web map[string]any
	var keyRel map[string]any
	for _, e := range Shape(c, slog.Default()) {
		switch e.ID() {
		case "sec_key:home/acme.vault.azure.net/acme-token":
			key, keyRel = e.Fields, e.Relations
		case "k8s_workload:home/acme/api":
			api = e.Fields
		case "k8s_workload:home/acme/web":
			web = e.Fields
		}
	}
	if api["settings"] != "api-settings" {
		t.Errorf("api settings: %v", api["settings"])
	}
	if _, ok := web["settings"]; ok {
		t.Errorf("web names no settings, got %v", web["settings"])
	}
	want := map[string]any{"name": "acme-token", "store": "acme.vault.azure.net", "provider": "azurekv", "rotation": "generate"}
	if !reflect.DeepEqual(key, want) {
		t.Errorf("key fields: %v", key)
	}
	if !reflect.DeepEqual(keyRel["holders"], []string{"home/acme/api"}) || !reflect.DeepEqual(keyRel["namespaces"], []string{"home/acme"}) {
		t.Errorf("key relations: %v", keyRel)
	}
}
