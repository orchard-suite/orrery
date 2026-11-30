package main

// A Cloudflare account's audit log: every change to its zones, records,
// tunnels, Access apps, and settings, from the dashboard or the API, with who
// made it. It reads with an API token that holds the account's audit log
// read and nothing else.
//
// Environment:
//
//	CLOUDFLARE_ACCOUNT_ID  the account to read
//	CLOUDFLARE_API_TOKEN   a token holding Account Audit Logs: Read alone
//	CLOUDFLARE_API_URL     optional; defaults to https://api.cloudflare.com/client/v4

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/orchard-suite/orrery/v3/sdk"
)

// Cloudflare reads one account's audit log.
type Cloudflare struct {
	Account string
	Token   string
	Base    string
	HTTP    *http.Client
}

func CloudflareFromEnv(env func(string) string) (*Cloudflare, error) {
	c := &Cloudflare{Account: env("CLOUDFLARE_ACCOUNT_ID"), Token: env("CLOUDFLARE_API_TOKEN"), Base: strings.TrimSuffix(env("CLOUDFLARE_API_URL"), "/"), HTTP: &http.Client{Timeout: 60 * time.Second}}
	if c.Account == "" || c.Token == "" {
		return nil, errors.New("CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set")
	}
	if c.Base == "" {
		c.Base = "https://api.cloudflare.com/client/v4"
	}
	return c, nil
}

// auditEntry is the part of an audit log entry the reader keeps: never its
// metadata or the old and new values it may carry.
type auditEntry struct {
	ID     string    `json:"id"`
	When   time.Time `json:"when"`
	Action struct {
		Type   string `json:"type"`
		Result bool   `json:"result"`
	} `json:"action"`
	Actor struct {
		ID    string `json:"id"`
		Email string `json:"email"`
		Type  string `json:"type"`
	} `json:"actor"`
	Resource struct {
		ID   string `json:"id"`
		Type string `json:"type"`
	} `json:"resource"`
	Zone struct {
		Name string `json:"name"`
	} `json:"zone"`
}

// perPage is the most entries Cloudflare answers a page with.
const perPage = 1000

func (c *Cloudflare) Read(ctx context.Context, from, to time.Time) ([]sdk.LogWrite, error) {
	var out []sdk.LogWrite
	for page := 1; ; page++ {
		q := url.Values{"since": {from.UTC().Format(time.RFC3339)}, "before": {to.UTC().Format(time.RFC3339)}, "per_page": {fmt.Sprint(perPage)}, "page": {fmt.Sprint(page)}, "direction": {"asc"}}
		u := fmt.Sprintf("%s/accounts/%s/audit_logs?%s", c.Base, url.PathEscape(c.Account), q.Encode())
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+c.Token)
		res, err := c.HTTP.Do(req)
		if err != nil {
			return nil, err
		}
		var body struct {
			Success bool         `json:"success"`
			Result  []auditEntry `json:"result"`
			Errors  []struct {
				Message string `json:"message"`
			} `json:"errors"`
		}
		if res.StatusCode != http.StatusOK {
			b, _ := io.ReadAll(io.LimitReader(res.Body, 500))
			res.Body.Close()
			return nil, fmt.Errorf("audit log answered %d: %s", res.StatusCode, strings.TrimSpace(string(b)))
		}
		err = json.NewDecoder(res.Body).Decode(&body)
		res.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("audit log: %w", err)
		}
		if !body.Success {
			return nil, fmt.Errorf("audit log refused the read: %v", body.Errors)
		}
		for _, e := range body.Result {
			if w, ok := CloudflareWrite(e); ok {
				out = append(out, w)
			}
		}
		if len(body.Result) < perPage {
			return out, nil
		}
	}
}

// notAWrite is an audit entry that changes nothing: a sign-in, a view.
var notAWrite = regexp.MustCompile(`(?i)^(login|logout|view|read|get|list)`)

// CloudflareWrite is the write one audit entry records, or false when it is
// no write that went through. The resource is its kind and id, under the
// zone it is in when it is in one.
func CloudflareWrite(e auditEntry) (sdk.LogWrite, bool) {
	if !e.Action.Result || e.ID == "" || e.Action.Type == "" || notAWrite.MatchString(e.Action.Type) {
		return sdk.LogWrite{}, false
	}
	parts := []string{"cloudflare"}
	if e.Zone.Name != "" {
		parts = append(parts, e.Zone.Name)
	}
	kind := e.Resource.Type
	if kind == "" {
		kind = "account"
	}
	parts = append(parts, kind)
	if e.Resource.ID != "" {
		parts = append(parts, e.Resource.ID)
	}
	actor := sdk.LogWriteActor{Kind: "system", ID: e.Actor.ID}
	switch {
	case strings.EqualFold(e.Actor.Type, "user") && e.Actor.Email != "":
		actor = sdk.LogWriteActor{Kind: "person", ID: strings.ToLower(e.Actor.Email)}
	case e.Actor.ID == "":
		actor.ID = strings.ToLower(e.Actor.Type)
	}
	if actor.ID == "" {
		actor.ID = "unknown"
	}
	return sdk.LogWrite{Ref: e.ID, At: e.When.UTC(), Operation: kind + "." + strings.ToLower(e.Action.Type), Resource: strings.Join(parts, "/"), Type: kind, Actor: actor}, true
}
