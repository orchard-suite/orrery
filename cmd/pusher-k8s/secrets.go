package main

import (
	"github.com/orchard-suite/orrery/v3/cmd/internal/secretkeys"
	"github.com/orchard-suite/orrery/v3/sdk"
)

// shapeKeys turns each key the cluster's ExternalSecrets read into a key,
// keyed by the cluster, the store's address, and its name, with the workloads
// that hold it. A store whose provider has no address gives no keys.
func shapeKeys(c Cluster, clusterKey string, workloads []workload) []sdk.Entity {
	held := make([]secretkeys.Workload, 0, len(workloads))
	for _, w := range workloads {
		held = append(held, secretkeys.Workload{Key: w.key, Namespace: w.namespace, Spec: w.spec})
	}
	var out []sdk.Entity
	for _, k := range secretkeys.Keys(c.ExternalSecrets, c.SecretStores, c.ClusterSecretStores, held) {
		namespaces := map[string]bool{}
		for _, r := range k.Reads {
			namespaces[clusterKey+"/"+r.Namespace] = true
		}
		out = append(out, sdk.Entity{
			Blueprint: "sec_key", Key: clusterKey + "/" + k.Store.Address + "/" + k.Name, Title: k.Name,
			Fields:    map[string]any{"name": k.Name, "store": k.Store.Address, "provider": k.Store.Provider, "rotation": k.Rotate},
			Relations: map[string]any{"holders": k.Holders, "namespaces": sortedKeys(namespaces), "cluster": clusterKey},
		})
	}
	return out
}
