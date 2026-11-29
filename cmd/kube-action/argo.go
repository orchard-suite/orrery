package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"strings"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
)

var applications = schema.GroupVersionResource{Group: "argoproj.io", Version: "v1alpha1", Resource: "applications"}

func (c cluster) syncCmd(ctx context.Context, args []string, askedBy string) (string, error) {
	var wait time.Duration
	_, ref, err := flags("sync-app", args, true, func(fs *flag.FlagSet) { fs.DurationVar(&wait, "wait", 10*time.Minute, "") })
	if err != nil {
		return "", err
	}
	ns, name, ok := strings.Cut(ref, "/")
	if !ok || !kubeName.MatchString(ns) || !kubeName.MatchString(name) {
		return "", fmt.Errorf("%w: %q is not <namespace>/<application>", errAsked, ref)
	}
	by := "orrery"
	if askedBy != "" {
		by = "orrery:" + askedBy
	}
	at := c.clock()
	c.rep.step("Sync", fmt.Sprintf("Asking Argo CD to sync %s", name))
	patch, _ := json.Marshal(map[string]any{"operation": map[string]any{"initiatedBy": map[string]any{"username": by}, "sync": map[string]any{"syncStrategy": map[string]any{"hook": map[string]any{}}}}})
	if _, err := c.dyn.Resource(applications).Namespace(ns).Patch(ctx, name, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return "", fmt.Errorf("the sync of %s was refused: %w", name, err)
	}
	c.rep.step("Verify", fmt.Sprintf("Waiting for %s's sync to end", name))
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	for {
		app, err := c.dyn.Resource(applications).Namespace(ns).Get(ctx, name, metav1.GetOptions{})
		if err != nil {
			return "", err
		}
		phase, message, revision, ended := syncEnded(*app, at)
		if ended {
			if revision != "" {
				c.rep.output("revision", revision)
			}
			if phase != "Succeeded" {
				return "", fmt.Errorf("the sync of %s ended %s: %s", name, strings.ToLower(phase), message)
			}
			return fmt.Sprintf("Synced %s to %s.", name, short(revision)), nil
		}
		select {
		case <-ctx.Done():
			return "", fmt.Errorf("the sync of %s did not end within %s", name, wait)
		case <-time.After(every):
		}
	}
}

// syncEnded reads the application's last operation: whether one started at
// or after `since` has ended, how, and at which revision.
func syncEnded(app unstructured.Unstructured, since time.Time) (phase, message, revision string, ended bool) {
	if op, _, _ := unstructured.NestedMap(app.Object, "operation"); op != nil {
		return "", "", "", false
	}
	phase, _, _ = unstructured.NestedString(app.Object, "status", "operationState", "phase")
	message, _, _ = unstructured.NestedString(app.Object, "status", "operationState", "message")
	revision, _, _ = unstructured.NestedString(app.Object, "status", "operationState", "syncResult", "revision")
	started, _, _ := unstructured.NestedString(app.Object, "status", "operationState", "startedAt")
	at, err := time.Parse(time.RFC3339, started)
	if err != nil || at.Before(since.Truncate(time.Second)) {
		return phase, message, revision, false
	}
	return phase, message, revision, phase == "Succeeded" || phase == "Failed" || phase == "Error"
}

func short(revision string) string {
	if len(revision) > 8 {
		return revision[:8]
	}
	if revision == "" {
		return "its target"
	}
	return revision
}
