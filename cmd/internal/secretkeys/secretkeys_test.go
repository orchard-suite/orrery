package secretkeys

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func obj(kind, ns, name string, annotations map[string]any, spec map[string]any) unstructured.Unstructured {
	meta := map[string]any{"name": name, "namespace": ns}
	if annotations != nil {
		meta["annotations"] = annotations
	}
	return unstructured.Unstructured{Object: map[string]any{"kind": kind, "metadata": meta, "spec": spec}}
}

func store(ns, name, vault string) unstructured.Unstructured {
	return obj("SecretStore", ns, name, nil, map[string]any{"provider": map[string]any{"azurekv": map[string]any{"vaultUrl": vault}}})
}

func external(ns, name, target string, generated string, keys ...string) unstructured.Unstructured {
	data := []any{}
	for _, k := range keys {
		data = append(data, map[string]any{"secretKey": k, "remoteRef": map[string]any{"key": k}})
	}
	var ann map[string]any
	if generated != "" {
		ann = map[string]any{RotateAnnotation: generated}
	}
	spec := map[string]any{"secretStoreRef": map[string]any{"name": "vault", "kind": "SecretStore"}, "data": data}
	if target != "" {
		spec["target"] = map[string]any{"name": target}
	}
	return obj("ExternalSecret", ns, name, ann, spec)
}

func envFrom(secret string) corev1.PodSpec {
	return corev1.PodSpec{Containers: []corev1.Container{{EnvFrom: []corev1.EnvFromSource{{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: secret}}}}}}}
}

func TestOneKeyReadInTwoNamespacesIsOneKeyWithEveryHolder(t *testing.T) {
	stores := []unstructured.Unstructured{store("api", "vault", "https://acme.vault.azure.net"), store("web", "vault", "https://ACME.vault.azure.net/"), obj("SecretStore", "odd", "vault", nil, map[string]any{"provider": map[string]any{"fake": map[string]any{}}})}
	ess := []unstructured.Unstructured{
		external("api", "api-secret", "", "acme-token", "acme-token", "acme-db"),
		external("web", "web-env", "web-secret", " acme-token,other ", "acme-token"),
		external("odd", "odd", "", "acme-token", "acme-token"),
	}
	volume := corev1.PodSpec{Volumes: []corev1.Volume{{Name: "s", VolumeSource: corev1.VolumeSource{Secret: &corev1.SecretVolumeSource{SecretName: "web-secret"}}}}}
	workloads := []Workload{
		{Key: "c/api/api", Namespace: "api", Spec: envFrom("api-secret")},
		{Key: "c/web/web", Namespace: "web", Spec: volume},
		{Key: "c/web/other", Namespace: "web", Spec: envFrom("api-secret")},
	}
	keys := Keys(ess, stores, nil, workloads)
	if len(keys) != 2 {
		t.Fatalf("want 2 keys, got %+v", keys)
	}
	db, token := keys[0], keys[1]
	if db.Name != "acme-db" || len(db.Holders) != 1 || db.Holders[0] != "c/api/api" || db.Rotate != "" {
		t.Errorf("acme-db: %+v", db)
	}
	if token.Store != (Store{Provider: "azurekv", Address: "acme.vault.azure.net"}) || token.Rotate != "generate" {
		t.Errorf("acme-token store or rotation: %+v", token)
	}
	if got := token.Holders; len(got) != 2 || got[0] != "c/api/api" || got[1] != "c/web/web" {
		t.Errorf("acme-token holders: %v", got)
	}
}

func TestAKeyIsRotatedOnlyWhenEveryReaderSaysSo(t *testing.T) {
	stores := []unstructured.Unstructured{store("a", "vault", "https://acme.vault.azure.net"), store("b", "vault", "https://acme.vault.azure.net")}
	keys := Keys([]unstructured.Unstructured{external("a", "x", "", "k", "k"), external("b", "y", "", "", "k")}, stores, nil, nil)
	if len(keys) != 1 || keys[0].Rotate != "" {
		t.Fatalf("want one key that is not rotated, got %+v", keys)
	}
}

func TestReadsFindsEverySecretAPodReads(t *testing.T) {
	ref := corev1.PodSpec{InitContainers: []corev1.Container{{Env: []corev1.EnvVar{{Name: "T", ValueFrom: &corev1.EnvVarSource{SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "one"}, Key: "t"}}}}}}}
	projected := corev1.PodSpec{Volumes: []corev1.Volume{{VolumeSource: corev1.VolumeSource{Projected: &corev1.ProjectedVolumeSource{Sources: []corev1.VolumeProjection{{Secret: &corev1.SecretProjection{LocalObjectReference: corev1.LocalObjectReference{Name: "two"}}}}}}}}}
	for _, c := range []struct {
		spec   corev1.PodSpec
		secret string
		want   bool
	}{{ref, "one", true}, {ref, "two", false}, {projected, "two", true}, {envFrom("three"), "three", true}, {envFrom("three"), "one", false}} {
		if got := Reads(c.spec, c.secret); got != c.want {
			t.Errorf("Reads(%s) = %v, want %v", c.secret, got, c.want)
		}
	}
}
