package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
)

// cluster is what each operation changes the cluster through.
type cluster struct {
	kube kubernetes.Interface
	dyn  dynamic.Interface
	rep  *reporter
	http *http.Client
	// now is the clock; tests set it.
	now func() time.Time
}

func (c cluster) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// A Kubernetes name, and a ConfigMap key.
var (
	kubeName   = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$`)
	settingKey = regexp.MustCompile(`^[-._a-zA-Z0-9]{1,253}$`)
)

// target is one workload, read from its catalog key and its own fields.
type target struct {
	Namespace, Kind, Name string
}

func (t target) String() string {
	return fmt.Sprintf("%s %s/%s", strings.ToLower(t.Kind), t.Namespace, t.Name)
}

// targetOf reads <cluster>/<namespace>/<name> with the workload's kind and
// name, which the catalog keeps apart from the key.
func targetOf(key, kind, name string) (target, error) {
	parts := strings.SplitN(key, "/", 3)
	if len(parts) != 3 || !kubeName.MatchString(parts[1]) {
		return target{}, fmt.Errorf("%w: %q is not a workload key, <cluster>/<namespace>/<name>", errAsked, key)
	}
	if !kubeName.MatchString(name) {
		return target{}, fmt.Errorf("%w: %q is not a Kubernetes name", errAsked, name)
	}
	return target{Namespace: parts[1], Kind: kind, Name: name}, nil
}

// flags parses an operation's flags and its one argument, when it takes one.
func flags(name string, args []string, positional bool, set func(*flag.FlagSet)) (*flag.FlagSet, string, error) {
	fs := flag.NewFlagSet(name, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	set(fs)
	if err := fs.Parse(args); err != nil {
		return nil, "", fmt.Errorf("%w: %v", errAsked, err)
	}
	want := 0
	if positional {
		want = 1
	}
	if fs.NArg() != want {
		return nil, "", fmt.Errorf("%w: %s takes %d argument, not %d", errAsked, name, want, fs.NArg())
	}
	return fs, fs.Arg(0), nil
}

func (c cluster) restartCmd(ctx context.Context, args []string) (string, error) {
	var kind, name string
	var wait time.Duration
	_, key, err := flags("restart", args, true, func(fs *flag.FlagSet) {
		fs.StringVar(&kind, "kind", "", "")
		fs.StringVar(&name, "name", "", "")
		fs.DurationVar(&wait, "wait", 10*time.Minute, "")
	})
	if err != nil {
		return "", err
	}
	t, err := targetOf(key, kind, name)
	if err != nil {
		return "", err
	}
	took, err := c.restart(ctx, t, wait)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("Restarted %s: every copy is new and ready, %s after it was asked.", t, took), nil
}

// restart rolls a workload's pods, as `kubectl rollout restart` does, and
// waits until every copy runs the new template and is ready.
func (c cluster) restart(ctx context.Context, t target, wait time.Duration) (time.Duration, error) {
	at := c.clock()
	patch, _ := json.Marshal(map[string]any{"spec": map[string]any{"template": map[string]any{"metadata": map[string]any{"annotations": map[string]string{"kubectl.kubernetes.io/restartedAt": at.UTC().Format(time.RFC3339)}}}}})
	c.rep.step("Restart", fmt.Sprintf("Restarting %s", t))
	var err error
	switch t.Kind {
	case "Deployment":
		_, err = c.kube.AppsV1().Deployments(t.Namespace).Patch(ctx, t.Name, types.StrategicMergePatchType, patch, metav1.PatchOptions{})
	case "StatefulSet":
		_, err = c.kube.AppsV1().StatefulSets(t.Namespace).Patch(ctx, t.Name, types.StrategicMergePatchType, patch, metav1.PatchOptions{})
	case "DaemonSet":
		_, err = c.kube.AppsV1().DaemonSets(t.Namespace).Patch(ctx, t.Name, types.StrategicMergePatchType, patch, metav1.PatchOptions{})
	default:
		return 0, fmt.Errorf("%w: a %s is not restarted; only a Deployment, a StatefulSet, or a DaemonSet", errAsked, t.Kind)
	}
	if err != nil {
		return 0, fmt.Errorf("the restart of %s was refused: %w", t, err)
	}
	c.rep.step("Verify", fmt.Sprintf("Waiting for every copy of %s to be new and ready", t))
	ctx, cancel := context.WithTimeout(ctx, wait)
	defer cancel()
	for {
		done, said, err := c.rolledOut(ctx, t)
		if err != nil {
			return 0, err
		}
		if done {
			return c.clock().Sub(at).Round(time.Second), nil
		}
		select {
		case <-ctx.Done():
			return 0, fmt.Errorf("%s did not roll out within %s: %s", t, wait, said)
		case <-time.After(every):
		}
	}
}

// rolledOut says whether every copy of a workload runs its newest template and is ready, and how it stands.
func (c cluster) rolledOut(ctx context.Context, t target) (bool, string, error) {
	switch t.Kind {
	case "Deployment":
		d, err := c.kube.AppsV1().Deployments(t.Namespace).Get(ctx, t.Name, metav1.GetOptions{})
		if err != nil {
			return false, "", err
		}
		want := int32(1)
		if d.Spec.Replicas != nil {
			want = *d.Spec.Replicas
		}
		s := d.Status
		return s.ObservedGeneration >= d.Generation && s.UpdatedReplicas == want && s.Replicas == want && s.ReadyReplicas == want && s.AvailableReplicas == want,
			fmt.Sprintf("%d of %d new, %d ready", s.UpdatedReplicas, want, s.ReadyReplicas), nil
	case "StatefulSet":
		ss, err := c.kube.AppsV1().StatefulSets(t.Namespace).Get(ctx, t.Name, metav1.GetOptions{})
		if err != nil {
			return false, "", err
		}
		want := int32(1)
		if ss.Spec.Replicas != nil {
			want = *ss.Spec.Replicas
		}
		s := ss.Status
		return s.ObservedGeneration >= ss.Generation && s.UpdatedReplicas == want && s.ReadyReplicas == want && s.CurrentRevision == s.UpdateRevision,
			fmt.Sprintf("%d of %d new, %d ready", s.UpdatedReplicas, want, s.ReadyReplicas), nil
	default:
		ds, err := c.kube.AppsV1().DaemonSets(t.Namespace).Get(ctx, t.Name, metav1.GetOptions{})
		if err != nil {
			return false, "", err
		}
		s := ds.Status
		return s.ObservedGeneration >= ds.Generation && s.UpdatedNumberScheduled == s.DesiredNumberScheduled && s.NumberAvailable == s.DesiredNumberScheduled,
			fmt.Sprintf("%d of %d new, %d available", s.UpdatedNumberScheduled, s.DesiredNumberScheduled, s.NumberAvailable), nil
	}
}

func (c cluster) setSettingCmd(ctx context.Context, args []string, value string) (string, error) {
	var kind, name, configMap, setting string
	var wait time.Duration
	_, key, err := flags("set-setting", args, true, func(fs *flag.FlagSet) {
		fs.StringVar(&kind, "kind", "", "")
		fs.StringVar(&name, "name", "", "")
		fs.StringVar(&configMap, "config-map", "", "")
		fs.StringVar(&setting, "setting", "", "")
		fs.DurationVar(&wait, "wait", 10*time.Minute, "")
	})
	if err != nil {
		return "", err
	}
	t, err := targetOf(key, kind, name)
	if err != nil {
		return "", err
	}
	if !kubeName.MatchString(configMap) {
		return "", fmt.Errorf("%w: %s names no settings ConfigMap", errAsked, t)
	}
	if !settingKey.MatchString(setting) {
		return "", fmt.Errorf("%w: %q is not a setting's name: letters, digits, -, _, and .", errAsked, setting)
	}
	c.rep.step("Set", fmt.Sprintf("Setting %s in %s/%s", setting, t.Namespace, configMap))
	patch, _ := json.Marshal(map[string]any{"data": map[string]string{setting: value}})
	if _, err := c.kube.CoreV1().ConfigMaps(t.Namespace).Patch(ctx, configMap, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return "", fmt.Errorf("setting %s in %s/%s was refused: %w", setting, t.Namespace, configMap, err)
	}
	took, err := c.restart(ctx, t, wait)
	if err != nil {
		return "", fmt.Errorf("%s is set, but %w", setting, err)
	}
	return fmt.Sprintf("Set %s on %s, and restarted it to read it: every copy is new and ready, %s after it was asked.", setting, t, took), nil
}

func (c cluster) runCronJobCmd(ctx context.Context, args []string) (string, error) {
	var name string
	_, key, err := flags("run-cronjob", args, true, func(fs *flag.FlagSet) { fs.StringVar(&name, "name", "", "") })
	if err != nil {
		return "", err
	}
	t, err := targetOf(key, "CronJob", name)
	if err != nil {
		return "", err
	}
	c.rep.step("Start", fmt.Sprintf("Starting a job of cronjob %s/%s now", t.Namespace, t.Name))
	cj, err := c.kube.BatchV1().CronJobs(t.Namespace).Get(ctx, t.Name, metav1.GetOptions{})
	if err != nil {
		return "", fmt.Errorf("reading cronjob %s/%s: %w", t.Namespace, t.Name, err)
	}
	job := jobFrom(cj, c.clock())
	made, err := c.kube.BatchV1().Jobs(t.Namespace).Create(ctx, job, metav1.CreateOptions{})
	if err != nil {
		return "", fmt.Errorf("starting a job of cronjob %s/%s was refused: %w", t.Namespace, t.Name, err)
	}
	c.rep.output("job", made.Name)
	return fmt.Sprintf("Started job %s/%s from its cronjob.", t.Namespace, made.Name), nil
}

// How long a job run by hand stays after it ends, when its template says nothing.
const jobTTL = int32(3600)

// jobFrom is the job a CronJob would start, named <cronjob>-now-<unix
// seconds> and owned by the CronJob, as `kubectl create job --from=cronjob/`.
func jobFrom(cj *batchv1.CronJob, now time.Time) *batchv1.Job {
	suffix := fmt.Sprintf("-now-%d", now.Unix())
	base := cj.Name
	if len(base) > 63-len(suffix) {
		base = base[:63-len(suffix)]
	}
	meta := *cj.Spec.JobTemplate.ObjectMeta.DeepCopy()
	meta.Name = strings.TrimRight(base, "-") + suffix
	meta.Namespace = cj.Namespace
	if meta.Annotations == nil {
		meta.Annotations = map[string]string{}
	}
	meta.Annotations["cronjob.kubernetes.io/instantiate"] = "manual"
	yes := true
	meta.OwnerReferences = []metav1.OwnerReference{{APIVersion: "batch/v1", Kind: "CronJob", Name: cj.Name, UID: cj.UID, Controller: &yes}}
	spec := *cj.Spec.JobTemplate.Spec.DeepCopy()
	if spec.TTLSecondsAfterFinished == nil {
		ttl := jobTTL
		spec.TTLSecondsAfterFinished = &ttl
	}
	return &batchv1.Job{ObjectMeta: meta, Spec: spec}
}
