package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/orchard-suite/orrery/v3/cmd/internal/secretkeys"
	"github.com/orchard-suite/orrery/v3/cmd/internal/workload"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
)

// The outputs a statement's applier reports its check with (docs/actions.md, A change statement).
const (
	checkOutput   = "statement_check"
	differsOutput = "statement_differs"
)

// A vault's host and a key's name, as Azure Key Vault takes them.
var (
	vaultHost = regexp.MustCompile(`^[a-z0-9-]{3,24}\.vault\.(azure\.net|azure\.cn|usgovcloudapi\.net)$`)
	vaultKey  = regexp.MustCompile(`^[0-9a-zA-Z-]{1,127}$`)
)

// ForceSync is the annotation that has the External Secrets Operator read an
// ExternalSecret's keys again now.
const forceSync = "force-sync"

// statedRun is what a rotation reads of its own run: the statement it was asked with.
type statedRun struct {
	Inputs map[string]json.RawMessage `json:"inputs"`
}

type statement struct {
	Effects []struct {
		Kind    string `json:"kind"`
		Subject struct {
			Blueprint string `json:"blueprint"`
			Key       string `json:"key"`
		} `json:"subject"`
	} `json:"effects"`
}

// vault writes a key's new value where the store keeps it.
type vault func(ctx context.Context, store, name, value string) error

func (c cluster) rotateCmd(ctx context.Context, args []string) (string, error) {
	var provider, store, name, clusterName, input string
	var wait time.Duration
	_, _, err := flags("rotate-key", args, false, func(fs *flag.FlagSet) {
		fs.StringVar(&provider, "provider", "", "")
		fs.StringVar(&store, "store", "", "")
		fs.StringVar(&name, "name", "", "")
		fs.StringVar(&clusterName, "cluster", "", "")
		fs.StringVar(&input, "change-input", "change", "")
		fs.DurationVar(&wait, "wait", 10*time.Minute, "")
	})
	if err != nil {
		return "", err
	}
	if provider != "azurekv" {
		return "", fmt.Errorf("%w: a key in a %q store is not rotated here; only Azure Key Vault (azurekv)", errAsked, provider)
	}
	if !vaultHost.MatchString(store) || !vaultKey.MatchString(name) || clusterName == "" {
		return "", fmt.Errorf("%w: %q in %q is not a Key Vault key of a cluster", errAsked, name, store)
	}
	var run statedRun
	if err := c.rep.read(ctx, &run); err != nil {
		return "", err
	}
	var s statement
	if err := json.Unmarshal(run.Inputs[input], &s); err != nil || run.Inputs[input] == nil {
		return "", fmt.Errorf("%w: the run states no change in %q", errAsked, input)
	}
	write := func(ctx context.Context, store, name, value string) error {
		id, err := workload.FromEnv()
		if err != nil {
			return err
		}
		token, err := id.Token(ctx, id.TenantID, "https://vault.azure.net/.default")
		if err != nil {
			return err
		}
		return putSecret(ctx, c.http, "https://"+store, name, value, token)
	}
	return c.rotate(ctx, clusterName, secretkeys.Store{Provider: provider, Address: store}, name, s, write, wait)
}

// rotate gives a key a new value: it holds the run's statement to the holders
// it finds live and refuses when they differ, writes a new random value to the
// vault, has every ExternalSecret that reads the key read it again, and
// restarts each holder that runs, so each reads the new value.
func (c cluster) rotate(ctx context.Context, clusterName string, store secretkeys.Store, name string, s statement, write vault, wait time.Duration) (string, error) {
	c.rep.step("Check", fmt.Sprintf("Finding what holds %s now", name))
	key, holders, err := c.live(ctx, clusterName, store, name)
	if err != nil {
		return "", err
	}
	if key.Rotate != secretkeys.Generate {
		return "", fmt.Errorf("%w: %s is not marked to be rotated with a generated value (listed in %s on every ExternalSecret that reads it)", errAsked, name, secretkeys.RotateAnnotation)
	}
	stated := map[string]bool{}
	for _, e := range s.Effects {
		if e.Kind == "cuts" && e.Subject.Blueprint == "k8s_workload" {
			stated[e.Subject.Key] = true
		}
	}
	live := map[string]bool{}
	for _, h := range key.Holders {
		live[h] = true
	}
	if missing, extra := differ(stated, live); len(missing)+len(extra) > 0 {
		c.rep.output(checkOutput, "differed")
		c.rep.output(differsOutput, "effects")
		return "", fmt.Errorf("the statement names holders the cluster does not have (%s) or misses ones it has (%s): nothing was changed", strings.Join(missing, ", "), strings.Join(extra, ", "))
	}
	c.rep.output(checkOutput, "matched")
	c.rep.say("The statement names every holder: %d", len(key.Holders))

	c.rep.step("Rotate", fmt.Sprintf("Writing a new value of %s to %s", name, store.Address))
	value, err := generated()
	if err != nil {
		return "", err
	}
	if err := write(ctx, store.Address, name, value); err != nil {
		return "", fmt.Errorf("writing the new value of %s was refused: %w", name, err)
	}

	c.rep.step("Refresh", fmt.Sprintf("Having %d ExternalSecrets read %s again", len(key.Reads), name))
	at := c.clock()
	for _, r := range key.Reads {
		if err := c.refresh(ctx, r, at, wait); err != nil {
			return "", fmt.Errorf("%s has its new value, but %w", name, err)
		}
	}
	restarted := 0
	for _, t := range holders {
		if t.Kind == "CronJob" || t.Kind == "Job" {
			c.rep.say("%s reads the new value at its next run", t)
			continue
		}
		if _, err := c.restart(ctx, t, wait); err != nil {
			return "", fmt.Errorf("%s has its new value, but %w", name, err)
		}
		restarted++
	}
	return fmt.Sprintf("Rotated %s: %d ExternalSecrets read the new value, and %d of its %d holders restarted to read it.", name, len(key.Reads), restarted, len(holders)), nil
}

// live reads the key and its holders as the cluster has them now, the way the
// k8s pusher reads them for the catalog.
func (c cluster) live(ctx context.Context, clusterName string, store secretkeys.Store, name string) (secretkeys.Key, []target, error) {
	list := func(r interface {
		List(context.Context, metav1.ListOptions) (*unstructured.UnstructuredList, error)
	}) ([]unstructured.Unstructured, error) {
		l, err := r.List(ctx, metav1.ListOptions{})
		if err != nil {
			return nil, err
		}
		return l.Items, nil
	}
	ess, err := list(c.dyn.Resource(secretkeys.ExternalSecrets))
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the ExternalSecrets: %w", err)
	}
	stores, err := list(c.dyn.Resource(secretkeys.SecretStores))
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the SecretStores: %w", err)
	}
	clusterStores, _ := list(c.dyn.Resource(secretkeys.ClusterSecretStores))
	var held []secretkeys.Workload
	kinds := map[string]target{}
	add := func(kind string, items []metav1.ObjectMeta, specs []secretkeys.Workload) {
		for i, m := range items {
			key := clusterName + "/" + m.Namespace + "/" + m.Name
			kinds[key] = target{Namespace: m.Namespace, Kind: kind, Name: m.Name}
			specs[i].Key = key
			held = append(held, specs[i])
		}
	}
	deploys, err := c.kube.AppsV1().Deployments("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the workloads: %w", err)
	}
	sets, err := c.kube.AppsV1().StatefulSets("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the workloads: %w", err)
	}
	daemons, err := c.kube.AppsV1().DaemonSets("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the workloads: %w", err)
	}
	crons, err := c.kube.BatchV1().CronJobs("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return secretkeys.Key{}, nil, fmt.Errorf("reading the workloads: %w", err)
	}
	var metas []metav1.ObjectMeta
	var specs []secretkeys.Workload
	for _, d := range deploys.Items {
		metas, specs = append(metas, d.ObjectMeta), append(specs, secretkeys.Workload{Namespace: d.Namespace, Spec: d.Spec.Template.Spec})
	}
	add("Deployment", metas, specs)
	metas, specs = nil, nil
	for _, s := range sets.Items {
		metas, specs = append(metas, s.ObjectMeta), append(specs, secretkeys.Workload{Namespace: s.Namespace, Spec: s.Spec.Template.Spec})
	}
	add("StatefulSet", metas, specs)
	metas, specs = nil, nil
	for _, d := range daemons.Items {
		metas, specs = append(metas, d.ObjectMeta), append(specs, secretkeys.Workload{Namespace: d.Namespace, Spec: d.Spec.Template.Spec})
	}
	add("DaemonSet", metas, specs)
	metas, specs = nil, nil
	for _, j := range crons.Items {
		metas, specs = append(metas, j.ObjectMeta), append(specs, secretkeys.Workload{Namespace: j.Namespace, Spec: j.Spec.JobTemplate.Spec.Template.Spec})
	}
	add("CronJob", metas, specs)
	for _, k := range secretkeys.Keys(ess, stores, clusterStores, held) {
		if k.Store.Address == store.Address && k.Name == name {
			out := make([]target, 0, len(k.Holders))
			for _, h := range k.Holders {
				out = append(out, kinds[h])
			}
			return k, out, nil
		}
	}
	return secretkeys.Key{}, nil, fmt.Errorf("%w: no ExternalSecret in the cluster reads %s from %s", errAsked, name, store.Address)
}

// refresh has an ExternalSecret read its keys again, and waits until it says it did after `at`.
func (c cluster) refresh(ctx context.Context, r secretkeys.Read, at time.Time, wait time.Duration) error {
	patch, _ := json.Marshal(map[string]any{"metadata": map[string]any{"annotations": map[string]string{forceSync: strconv.FormatInt(at.Unix(), 10)}}})
	res := c.dyn.Resource(secretkeys.ExternalSecrets).Namespace(r.Namespace)
	if _, err := res.Patch(ctx, r.Name, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return fmt.Errorf("ExternalSecret %s/%s could not be asked to read it again: %w", r.Namespace, r.Name, err)
	}
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	for {
		es, err := res.Get(ctx, r.Name, metav1.GetOptions{})
		if err != nil {
			return err
		}
		if synced(*es, at) {
			c.rep.say("ExternalSecret %s/%s read it again", r.Namespace, r.Name)
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("ExternalSecret %s/%s did not read it again within %s", r.Namespace, r.Name, wait)
		case <-time.After(every):
		}
	}
}

// synced says whether an ExternalSecret is ready and last read its keys at or after `at`.
func synced(es unstructured.Unstructured, at time.Time) bool {
	refreshed, _, _ := unstructured.NestedString(es.Object, "status", "refreshTime")
	when, err := time.Parse(time.RFC3339, refreshed)
	if err != nil || when.Before(at.Truncate(time.Second)) {
		return false
	}
	conditions, _, _ := unstructured.NestedSlice(es.Object, "status", "conditions")
	for _, raw := range conditions {
		cond, _ := raw.(map[string]any)
		if cond["type"] == "Ready" {
			return cond["status"] == "True"
		}
	}
	return false
}

// differ is what the statement names and the cluster does not hold, and what it holds and the statement misses.
func differ(stated, live map[string]bool) (missing, extra []string) {
	for k := range stated {
		if !live[k] {
			missing = append(missing, k)
		}
	}
	for k := range live {
		if !stated[k] {
			extra = append(extra, k)
		}
	}
	sort.Strings(missing)
	sort.Strings(extra)
	return missing, extra
}

// generated is a new value: 32 random bytes, as URL-safe base64.
func generated() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

// putSecret writes a new version of a Key Vault secret.
func putSecret(ctx context.Context, h *http.Client, vaultURL, name, value, token string) error {
	body, _ := json.Marshal(map[string]string{"value": value})
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, strings.TrimRight(vaultURL, "/")+"/secrets/"+url.PathEscape(name)+"?api-version=7.4", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "Bearer "+token)
	req.Header.Set("content-type", "application/json")
	res, err := h.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		said, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		var e struct {
			Error struct {
				Code, Message string
			} `json:"error"`
		}
		if json.Unmarshal(said, &e) == nil && e.Error.Code != "" {
			return fmt.Errorf("Key Vault answered %d: %s", res.StatusCode, e.Error.Code)
		}
		return fmt.Errorf("Key Vault answered %d", res.StatusCode)
	}
	return nil
}
