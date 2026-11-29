// Command kube-action makes one change to a Kubernetes cluster for a
// self-service action's job: restart a workload, set one of its settings,
// rotate a key its workloads hold, sync an Argo CD application, or run a
// CronJob's job now. It runs as the job's own service account, whose role
// holds that one operation and nothing else (docs/actions.md, Changing a
// Kubernetes cluster); the hub decides who may ask for what.
//
// Usage:
//
//	kube-action restart     --kind <kind> [--wait 10m] <workload key>
//	kube-action set-setting --kind <kind> --config-map <name> --setting <name> [--wait 10m] <workload key>
//	kube-action rotate-key  --provider <provider> --store <address> --name <name> --cluster <cluster> [--wait 10m]
//	kube-action sync-app    [--wait 10m] <application key>
//	kube-action run-cronjob <workload key>
//
// A key is the catalog's, <cluster>/<namespace>/<name>, so the thing changed
// is the one the run is on, never a name a field could be edited to. A setting's
// value is read from SETTING_VALUE, never an argument. A rotation reads its
// run's change statement, holds it to the holders it finds live, and refuses
// when they differ; its vault is written as the job's Azure workload identity
// (AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_FEDERATED_TOKEN_FILE).
//
// It reports on its own run (ORRERY_URL, ORRERY_RUN, ORRERY_TOKEN, which the
// job is handed) and writes the same lines to stdout. It exits 0 when the
// change was made and took, 1 when it failed or was refused, and 2 when it
// was asked wrongly.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

var version = "dev"

// How often a change is looked at while it takes.
var every = 3 * time.Second

// errAsked is a run asked for wrongly: it exits 2.
var errAsked = errors.New("asked wrongly")

func main() {
	log := slog.New(slog.NewJSONHandler(os.Stdout, nil)).With("component", "kube-action", "version", version)
	os.Exit(run(context.Background(), os.Args[1:], log))
}

func run(ctx context.Context, args []string, log *slog.Logger) int {
	rep := newReporter(os.Getenv("ORRERY_URL"), os.Getenv("ORRERY_RUN"), os.Getenv("ORRERY_TOKEN"), log)
	if len(args) == 0 {
		rep.fail("kube-action needs an operation: restart, set-setting, rotate-key, sync-app, or run-cronjob", "The change was asked for wrongly")
		return 2
	}
	cfg, err := rest.InClusterConfig()
	if err != nil {
		rep.fail(err.Error(), "The job has no cluster identity to change it with")
		return 2
	}
	kube, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		rep.fail(err.Error(), "The job could not reach the cluster")
		return 1
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		rep.fail(err.Error(), "The job could not reach the cluster")
		return 1
	}
	ctx, stop := signal.NotifyContext(ctx, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	c := cluster{kube: kube, dyn: dyn, rep: rep, http: &http.Client{Timeout: 30 * time.Second}}
	var summary string
	switch args[0] {
	case "restart":
		summary, err = c.restartCmd(ctx, args[1:])
	case "set-setting":
		summary, err = c.setSettingCmd(ctx, args[1:], os.Getenv("SETTING_VALUE"))
	case "rotate-key":
		summary, err = c.rotateCmd(ctx, args[1:])
	case "sync-app":
		summary, err = c.syncCmd(ctx, args[1:], os.Getenv("ASKED_BY"))
	case "run-cronjob":
		summary, err = c.runCronJobCmd(ctx, args[1:])
	default:
		err = fmt.Errorf("%w: %q is not an operation", errAsked, args[0])
	}
	switch {
	case errors.Is(err, errAsked):
		rep.fail(err.Error(), "The change was asked for wrongly: "+err.Error())
		return 2
	case err != nil:
		rep.fail(err.Error(), err.Error())
		return 1
	}
	rep.done(summary)
	return 0
}
