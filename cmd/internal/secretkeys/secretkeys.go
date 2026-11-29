// Package secretkeys reads the keys a cluster's workloads hold from a secret
// store through the External Secrets Operator: which store each ExternalSecret
// reads, the keys it reads there, the Secret it fills, and which workloads'
// pods read that Secret. The k8s pusher puts each key in the catalog with its
// holders, and a rotation reads the same answer live, so the two agree on
// what a new value cuts.
package secretkeys

import (
	"net/url"
	"sort"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

// The External Secrets Operator's objects this package reads.
var (
	ExternalSecrets     = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "externalsecrets"}
	SecretStores        = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "secretstores"}
	ClusterSecretStores = schema.GroupVersionResource{Group: "external-secrets.io", Version: "v1", Resource: "clustersecretstores"}
)

// RotateAnnotation on an ExternalSecret lists, comma-separated, the keys it
// reads whose values the estate makes itself, so a new random value may
// replace one. A key some reader does not list is not rotated: one another
// party issues, such as a provider's client secret, never is.
const RotateAnnotation = "orrery/rotate"

// Generate is how a key every reader lists may be rotated.
const Generate = "generate"

// Store is where a store's keys live: its provider and an address that is
// the same for every store, in any namespace, that points at the same place.
type Store struct {
	Provider string
	Address  string
}

// StoreOf reads a SecretStore or ClusterSecretStore's spec. Its address is
// the vault's host for Azure Key Vault, the server and path for HashiCorp
// Vault, the project for Google, and the region and service for AWS. A
// provider it does not know has no address.
func StoreOf(s unstructured.Unstructured) Store {
	provider, _, _ := unstructured.NestedMap(s.Object, "spec", "provider")
	for name, raw := range provider {
		p, _ := raw.(map[string]any)
		str := func(k string) string { v, _ := p[k].(string); return v }
		switch name {
		case "azurekv":
			return Store{Provider: name, Address: host(str("vaultUrl"))}
		case "vault":
			return Store{Provider: name, Address: strings.TrimRight(host(str("server"))+"/"+strings.Trim(str("path"), "/"), "/")}
		case "gcpsm":
			return Store{Provider: name, Address: "gcp/" + str("projectID")}
		case "aws":
			return Store{Provider: name, Address: "aws/" + str("region") + "/" + strings.ToLower(str("service"))}
		default:
			return Store{Provider: name}
		}
	}
	return Store{}
}

func host(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	return strings.ToLower(u.Host)
}

// Read is what one ExternalSecret reads: the store it names, the keys, the
// Secret it fills, and how its keys may be rotated.
type Read struct {
	Namespace, Name string
	// StoreKind is SecretStore or ClusterSecretStore.
	StoreKind, StoreName string
	Target               string
	Keys                 []string
	// Generated is the keys its RotateAnnotation lists.
	Generated map[string]bool
}

// ReadOf reads an ExternalSecret.
func ReadOf(es unstructured.Unstructured) Read {
	r := Read{Namespace: es.GetNamespace(), Name: es.GetName(), Generated: map[string]bool{}}
	for _, k := range strings.Split(es.GetAnnotations()[RotateAnnotation], ",") {
		if k = strings.TrimSpace(k); k != "" {
			r.Generated[k] = true
		}
	}
	r.StoreKind, _, _ = unstructured.NestedString(es.Object, "spec", "secretStoreRef", "kind")
	if r.StoreKind == "" {
		r.StoreKind = "SecretStore"
	}
	r.StoreName, _, _ = unstructured.NestedString(es.Object, "spec", "secretStoreRef", "name")
	r.Target, _, _ = unstructured.NestedString(es.Object, "spec", "target", "name")
	if r.Target == "" {
		r.Target = es.GetName()
	}
	seen := map[string]bool{}
	data, _, _ := unstructured.NestedSlice(es.Object, "spec", "data")
	for _, d := range data {
		if k, _, _ := unstructured.NestedString(asMap(d), "remoteRef", "key"); k != "" && !seen[k] {
			seen[k] = true
			r.Keys = append(r.Keys, k)
		}
	}
	from, _, _ := unstructured.NestedSlice(es.Object, "spec", "dataFrom")
	for _, d := range from {
		if k, _, _ := unstructured.NestedString(asMap(d), "extract", "key"); k != "" && !seen[k] {
			seen[k] = true
			r.Keys = append(r.Keys, k)
		}
	}
	return r
}

func asMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

// Reads says whether a pod spec reads the Secret by name: as an environment
// value, every value of it as the environment, or as a volume.
func Reads(spec corev1.PodSpec, secret string) bool {
	containers := append(append([]corev1.Container{}, spec.InitContainers...), spec.Containers...)
	for _, c := range containers {
		for _, e := range c.EnvFrom {
			if e.SecretRef != nil && e.SecretRef.Name == secret {
				return true
			}
		}
		for _, e := range c.Env {
			if e.ValueFrom != nil && e.ValueFrom.SecretKeyRef != nil && e.ValueFrom.SecretKeyRef.Name == secret {
				return true
			}
		}
	}
	for _, v := range spec.Volumes {
		if v.Secret != nil && v.Secret.SecretName == secret {
			return true
		}
		if v.Projected != nil {
			for _, s := range v.Projected.Sources {
				if s.Secret != nil && s.Secret.Name == secret {
					return true
				}
			}
		}
	}
	return false
}

// Workload is a pod template the cluster runs, by the key its catalog entity has.
type Workload struct {
	Key, Namespace string
	Spec           corev1.PodSpec
}

// Key is one key in one store, every ExternalSecret that reads it, and the
// workloads whose pods read a Secret one of those fills.
type Key struct {
	Store   Store
	Name    string
	Reads   []Read
	Holders []string
	// Rotate is how it may be rotated: Generate when every ExternalSecret
	// that reads it lists it, and empty otherwise.
	Rotate string
}

// Keys gathers every key the ExternalSecrets read, from stores that have an
// address, in order of store and name. A namespaced store is looked up in its
// ExternalSecret's own namespace.
func Keys(externalSecrets, stores, clusterStores []unstructured.Unstructured, workloads []Workload) []Key {
	byStore := map[string]Store{}
	for _, s := range stores {
		byStore["SecretStore/"+s.GetNamespace()+"/"+s.GetName()] = StoreOf(s)
	}
	for _, s := range clusterStores {
		byStore["ClusterSecretStore//"+s.GetName()] = StoreOf(s)
	}
	keys := map[string]*Key{}
	holders := map[string]map[string]bool{}
	for _, es := range externalSecrets {
		r := ReadOf(es)
		ns := r.Namespace
		if r.StoreKind == "ClusterSecretStore" {
			ns = ""
		}
		store, ok := byStore[r.StoreKind+"/"+ns+"/"+r.StoreName]
		if !ok || store.Address == "" {
			continue
		}
		for _, name := range r.Keys {
			id := store.Address + "/" + name
			k := keys[id]
			if k == nil {
				k = &Key{Store: store, Name: name}
				keys[id] = k
				holders[id] = map[string]bool{}
			}
			k.Reads = append(k.Reads, r)
			for _, w := range workloads {
				if w.Namespace == r.Namespace && Reads(w.Spec, r.Target) {
					holders[id][w.Key] = true
				}
			}
		}
	}
	out := make([]Key, 0, len(keys))
	for id, k := range keys {
		for h := range holders[id] {
			k.Holders = append(k.Holders, h)
		}
		sort.Strings(k.Holders)
		k.Rotate = Generate
		for _, r := range k.Reads {
			if !r.Generated[k.Name] {
				k.Rotate = ""
			}
		}
		out = append(out, *k)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Store.Address != out[j].Store.Address {
			return out[i].Store.Address < out[j].Store.Address
		}
		return out[i].Name < out[j].Name
	})
	return out
}
