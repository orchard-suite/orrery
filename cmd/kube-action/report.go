package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

// reporter says what the job does on its own run, and logs the same. With no
// run it only logs, as when the job is tried by hand.
type reporter struct {
	url, run, token string
	http            *http.Client
	log             *slog.Logger
	outputs         map[string]any
}

func newReporter(url, run, token string, log *slog.Logger) *reporter {
	return &reporter{url: strings.TrimRight(url, "/"), run: run, token: token, http: &http.Client{Timeout: 15 * time.Second}, log: log, outputs: map[string]any{}}
}

// send posts one report. A report that cannot be sent is logged and the work
// goes on: the starter still reads how the job ended.
func (r *reporter) send(body map[string]any) {
	if r.run == "" || r.url == "" {
		return
	}
	b, _ := json.Marshal(body)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.url+"/v1/action-runs/"+r.run+"/report", bytes.NewReader(b))
	if err != nil {
		return
	}
	req.Header.Set("authorization", "Bearer "+r.token)
	req.Header.Set("content-type", "application/json")
	res, err := r.http.Do(req)
	if err != nil {
		r.log.Warn("could not report to the hub", "reason", err.Error())
		return
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		said, _ := io.ReadAll(io.LimitReader(res.Body, 512))
		r.log.Warn("the hub refused a report", "status", res.StatusCode, "said", string(said))
	}
}

// step starts a step, with its first line.
func (r *reporter) step(name, line string) {
	r.log.Info(line, "step", name)
	r.send(map[string]any{"step": name, "log": []string{line}})
}

func (r *reporter) say(format string, args ...any) {
	line := fmt.Sprintf(format, args...)
	r.log.Info(line)
	r.send(map[string]any{"log": []string{line}})
}

// output sets what the run ended with; it is sent with the summary.
func (r *reporter) output(name string, value any) { r.outputs[name] = value }

func (r *reporter) done(summary string) {
	r.log.Info("Done", "summary", summary)
	r.send(map[string]any{"summary": summary, "outputs": r.outputs})
}

func (r *reporter) fail(reason, summary string) {
	r.log.Error(reason, "summary", summary)
	body := map[string]any{"summary": summary, "log": []string{reason}}
	if len(r.outputs) > 0 {
		body["outputs"] = r.outputs
	}
	r.send(body)
}

// read reads the job's own run, as the hub checked it.
func (r *reporter) read(ctx context.Context, into any) error {
	if r.run == "" || r.url == "" {
		return fmt.Errorf("the job was handed no run to read")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.url+"/v1/action-runs/"+r.run, nil)
	if err != nil {
		return err
	}
	req.Header.Set("authorization", "Bearer "+r.token)
	res, err := r.http.Do(req)
	if err != nil {
		return fmt.Errorf("reading the run: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("reading the run: the hub answered %d", res.StatusCode)
	}
	return json.NewDecoder(res.Body).Decode(into)
}
