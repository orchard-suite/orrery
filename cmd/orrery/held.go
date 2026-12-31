package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"time"
)

// heldFor is the longest a run whose answer is revealed is waited for: past
// the longest the hub waits for its backend, so the hub is the one to say how
// it ended.
const heldFor = 12 * time.Minute

// eventStream is the form the hub answers a slow run in: comments that keep
// the connection from falling silent, `progress` frames, and one `answer`.
const eventStream = "text/event-stream"

// askHeld asks for a run whose answer is revealed and waits for it on this
// one request, which has no time limit but heldFor. Each step the backend
// tells is handed to step.
func (p *person) askHeld(ctx context.Context, path string, body any, step func(string)) (actionRun, error) {
	ctx, cancel := context.WithTimeout(ctx, heldFor)
	defer cancel()
	patient := *p.http
	patient.Timeout = 0
	var run actionRun
	res, err := (&person{hub: p.hub, token: p.token, agent: p.agent, http: &patient}).send(ctx, http.MethodPost, path, nil, body, "application/json, "+eventStream)
	if err != nil {
		return run, err
	}
	defer res.Body.Close()
	if !strings.HasPrefix(res.Header.Get("content-type"), eventStream) {
		return run, read(res, &run)
	}
	lines := bufio.NewReader(res.Body)
	event, data := "", ""
	for {
		line, err := lines.ReadString('\n')
		if err != nil {
			if !errors.Is(err, io.EOF) {
				return run, errors.Join(errors.New("the connection to the hub dropped before the answer came, so it is gone: run it again to read it"), err)
			}
			return run, errors.New("the hub closed the connection before the answer came, so it is gone: run it again to read it")
		}
		line = strings.TrimRight(line, "\r\n")
		switch {
		case strings.HasPrefix(line, "event:"):
			event = strings.TrimSpace(line[len("event:"):])
		case strings.HasPrefix(line, "data:"):
			data += strings.TrimPrefix(line[len("data:"):], " ")
		case line == "":
			switch event {
			case "progress":
				var said struct {
					Message string `json:"message"`
				}
				if json.Unmarshal([]byte(data), &said) == nil && said.Message != "" {
					step(said.Message)
				}
			case "answer":
				var answer struct {
					Status int             `json:"status"`
					Body   json.RawMessage `json:"body"`
				}
				if err := json.Unmarshal([]byte(data), &answer); err != nil {
					return run, err
				}
				if answer.Status >= 400 {
					return run, refusal(answer.Status, answer.Body)
				}
				return run, json.Unmarshal(answer.Body, &run)
			}
			event, data = "", ""
		}
	}
}
