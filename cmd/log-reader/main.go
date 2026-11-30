// Command log-reader reads one of an estate's activity logs and posts every
// write it recorded to an Orrery hub, which resolves each to the thing it
// touched, matches it to the gated run that made it, and records the rest as
// changes nobody stated (ORC-6006). It reads only writes: a read is never a
// change. It names things and who made them, and drops every value a log row
// carries.
//
// It keeps no state. Each pass reads the log from LOOKBACK ago until now and
// posts what it found; the hub keeps each write once, so a row read again is
// a duplicate, and a log that writes a row late is read on a later pass. A
// pass tells the hub when the log was read, which is the source's last run.
//
// Environment:
//
//	ORRERY_URL    the hub's ingest host, e.g. https://orrery-ingest.example.org
//	ORRERY_TOKEN  a source token for the source an admin gave this log
//	LOG_KIND      the adapter: azure-activity, cloudflare-audit, or kubernetes-audit
//	LOOKBACK      how far back each pass reads, e.g. 3h; default 3h
//	INTERVAL      run forever on this interval, e.g. 5m; unset runs once and exits
//	DRY_RUN       set to read once and print the writes as JSON lines, with no hub
//
// Each adapter's own settings are in its file: azure.go, cloudflare.go, and
// kubernetes.go.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/orchard-suite/orrery/v3/sdk"
)

var version = "dev"

// Reader reads the writes one kind of log recorded between two moments.
type Reader interface {
	Read(ctx context.Context, from, to time.Time) ([]sdk.LogWrite, error)
}

// readerOf builds the adapter LOG_KIND names from its settings.
func readerOf(kind string, env func(string) string, log *slog.Logger) (Reader, error) {
	switch kind {
	case "azure-activity":
		return AzureFromEnv(env)
	case "cloudflare-audit":
		return CloudflareFromEnv(env)
	case "kubernetes-audit":
		return KubernetesFromEnv(env, log)
	case "":
		return nil, errors.New("LOG_KIND must be set: azure-activity, cloudflare-audit, or kubernetes-audit")
	}
	return nil, fmt.Errorf("LOG_KIND %q is no adapter: azure-activity, cloudflare-audit, or kubernetes-audit", kind)
}

func main() {
	dry := os.Getenv("DRY_RUN") != ""
	out := os.Stdout
	if dry {
		out = os.Stderr
	}
	kind := os.Getenv("LOG_KIND")
	log := slog.New(slog.NewJSONHandler(out, nil)).With("component", "log-reader", "version", version, "log", kind)
	fail := func(err error) {
		log.Error("config", "error", err)
		os.Exit(2)
	}
	lookback, err := span(os.Getenv("LOOKBACK"), 3*time.Hour)
	if err != nil {
		fail(fmt.Errorf("LOOKBACK: %w", err))
	}
	interval, err := span(os.Getenv("INTERVAL"), 0)
	if err != nil {
		fail(fmt.Errorf("INTERVAL: %w", err))
	}
	reader, err := readerOf(kind, os.Getenv, log)
	if err != nil {
		fail(err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	if dry {
		now := time.Now().UTC()
		writes, err := reader.Read(ctx, now.Add(-lookback), now)
		if err != nil {
			log.Error("read failed", "error", err)
			os.Exit(1)
		}
		enc := json.NewEncoder(os.Stdout)
		for _, w := range writes {
			if err := enc.Encode(w); err != nil {
				log.Error("write", "error", err)
				os.Exit(1)
			}
		}
		log.Info("dry run done", "writes", len(writes))
		return
	}

	client, err := sdk.FromEnv(sdk.WithLogger(log))
	if err != nil {
		fail(err)
	}
	once := func() error {
		now := time.Now().UTC()
		start := time.Now()
		writes, err := reader.Read(ctx, now.Add(-lookback), now)
		if err != nil {
			return fmt.Errorf("read: %w", err)
		}
		var sum sdk.WritesTaken
		for i := 0; i == 0 || i < len(writes); i += sdk.MaxLogWrites {
			batch := writes[i:min(i+sdk.MaxLogWrites, len(writes))]
			taken, err := client.PostWrites(ctx, now, batch)
			if err != nil {
				return fmt.Errorf("post: %w", err)
			}
			for _, r := range taken.Refused {
				log.Warn("hub refused a write", "ref", batch[r.Index].Ref, "operation", batch[r.Index].Operation, "reason", r.Reason)
			}
			sum.Kept += taken.Kept
			sum.Duplicate += taken.Duplicate
			sum.Matched += taken.Matched
			sum.Unstated += taken.Unstated
			sum.Unresolved += taken.Unresolved
			sum.Refused = append(sum.Refused, taken.Refused...)
		}
		log.Info("log read", "through", now, "writes", len(writes), "kept", sum.Kept, "duplicate", sum.Duplicate, "matched", sum.Matched, "unstated", sum.Unstated, "unresolved", sum.Unresolved, "refused", len(sum.Refused), "duration_ms", time.Since(start).Milliseconds())
		return nil
	}
	if interval == 0 {
		if err := once(); err != nil {
			log.Error("pass failed", "error", err)
			os.Exit(1)
		}
		return
	}
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		if err := once(); err != nil {
			log.Error("pass failed", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// span reads a setting such as 5m, or gives def when it is unset.
func span(v string, def time.Duration) (time.Duration, error) {
	if v == "" {
		return def, nil
	}
	d, err := time.ParseDuration(v)
	if err != nil || d < 0 {
		return 0, fmt.Errorf("%q is not a span such as 5m", v)
	}
	return d, nil
}
