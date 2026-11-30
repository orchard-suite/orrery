package main

// The Azure activity log: every write to a subscription's resources through
// Resource Manager, from any tool or person, with who made it. It reads the
// administrative events that succeeded, as the workload identity, which
// needs read on the activity log and nothing else (a role holding
// Microsoft.Insights/eventtypes/values/read).
//
// Environment:
//
//	AZURE_SUBSCRIPTIONS         the subscriptions to read, comma-separated
//	AZURE_TENANT_ID             the tenant they are in
//	AZURE_CLIENT_ID             the identity it signs in as
//	AZURE_FEDERATED_TOKEN_FILE  the projected service account token Entra trusts
//	AZURE_AUTHORITY_HOST        optional; defaults to https://login.microsoftonline.com/
//	AZURE_MANAGEMENT_URL        optional; defaults to https://management.azure.com
//	AZURE_AGENT_APPS            optional, comma-separated: the app ids people's agents sign in
//	                            through, so a write made through one is the agent's, for its person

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

	"github.com/orchard-suite/orrery/v3/cmd/internal/workload"
	"github.com/orchard-suite/orrery/v3/sdk"
)

// Azure reads the activity log of one or more subscriptions.
type Azure struct {
	Subscriptions []string
	// Agents are the app ids people's agents sign in through, lower case.
	Agents map[string]bool
	Base   string
	Token  func(ctx context.Context) (string, error)
	HTTP   *http.Client
}

func AzureFromEnv(env func(string) string) (*Azure, error) {
	var subs []string
	for _, s := range strings.Split(env("AZURE_SUBSCRIPTIONS"), ",") {
		if s = strings.TrimSpace(s); s != "" {
			subs = append(subs, s)
		}
	}
	if len(subs) == 0 {
		return nil, errors.New("AZURE_SUBSCRIPTIONS must name at least one subscription")
	}
	id, err := workload.FromEnv()
	if err != nil {
		return nil, err
	}
	agents := map[string]bool{}
	for _, a := range strings.Split(env("AZURE_AGENT_APPS"), ",") {
		if a = strings.ToLower(strings.TrimSpace(a)); a != "" {
			agents[a] = true
		}
	}
	base := strings.TrimSuffix(env("AZURE_MANAGEMENT_URL"), "/")
	if base == "" {
		base = "https://management.azure.com"
	}
	return &Azure{
		Subscriptions: subs,
		Agents:        agents,
		Base:          base,
		Token:         func(ctx context.Context) (string, error) { return id.Token(ctx, id.TenantID, base+"/.default") },
		HTTP:          &http.Client{Timeout: 60 * time.Second},
	}, nil
}

// activityEvent is the part of an activity log row the reader keeps: no
// property, request body, or claim beyond who made it.
type activityEvent struct {
	EventDataID    string            `json:"eventDataId"`
	EventTimestamp time.Time         `json:"eventTimestamp"`
	Caller         string            `json:"caller"`
	Claims         map[string]string `json:"claims"`
	Category       struct {
		Value string `json:"value"`
	} `json:"category"`
	OperationName struct {
		Value string `json:"value"`
	} `json:"operationName"`
	ResourceID   string `json:"resourceId"`
	ResourceType struct {
		Value string `json:"value"`
	} `json:"resourceType"`
	Status struct {
		Value string `json:"value"`
	} `json:"status"`
}

const activityFields = "eventDataId,eventTimestamp,caller,claims,category,operationName,resourceId,resourceType,status"

func (a *Azure) Read(ctx context.Context, from, to time.Time) ([]sdk.LogWrite, error) {
	token, err := a.Token(ctx)
	if err != nil {
		return nil, fmt.Errorf("sign in: %w", err)
	}
	var out []sdk.LogWrite
	for _, sub := range a.Subscriptions {
		filter := fmt.Sprintf("eventTimestamp ge '%s' and eventTimestamp le '%s'", from.UTC().Format(time.RFC3339), to.UTC().Format(time.RFC3339))
		next := fmt.Sprintf("%s/subscriptions/%s/providers/Microsoft.Insights/eventtypes/management/values?api-version=2015-04-01&$filter=%s&$select=%s", a.Base, url.PathEscape(sub), url.QueryEscape(filter), activityFields)
		for next != "" {
			var page struct {
				Value    []activityEvent `json:"value"`
				NextLink string          `json:"nextLink"`
			}
			if err := a.get(ctx, token, next, &page); err != nil {
				return nil, fmt.Errorf("subscription %s: %w", sub, err)
			}
			for _, e := range page.Value {
				if w, ok := AzureWrite(e, a.Agents); ok {
					out = append(out, w)
				}
			}
			next = page.NextLink
		}
	}
	return out, nil
}

func (a *Azure) get(ctx context.Context, token, u string, into any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := a.HTTP.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 500))
		return fmt.Errorf("activity log answered %d: %s", res.StatusCode, strings.TrimSpace(string(b)))
	}
	return json.NewDecoder(res.Body).Decode(into)
}

// readLike is an action that only reads, though Resource Manager names it an
// action: listing keys, checking a name, validating a deployment.
var readLike = regexp.MustCompile(`(?i)/(list[a-z]*|get[a-z]*|read|check[a-z]*|validate[a-z]*|query[a-z]*|export[a-z]*|generate[a-z]*token[a-z]*)/action$`)

// guid is an id Entra gives an app or a principal.
var guid = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// AzureWrite is the write one activity log row records, or false when the
// row is no write that succeeded: a read, a policy evaluation, a health
// event, a step of an operation before it ended. agents are the app ids
// people's agents sign in through.
func AzureWrite(e activityEvent, agents map[string]bool) (sdk.LogWrite, bool) {
	op := e.OperationName.Value
	lower := strings.ToLower(op)
	write := strings.HasSuffix(lower, "/write") || strings.HasSuffix(lower, "/delete") || (strings.HasSuffix(lower, "/action") && !readLike.MatchString(lower))
	if !strings.EqualFold(e.Category.Value, "Administrative") || !strings.EqualFold(e.Status.Value, "Succeeded") || !write || e.EventDataID == "" || e.ResourceID == "" {
		return sdk.LogWrite{}, false
	}
	return sdk.LogWrite{
		Ref:       e.EventDataID,
		At:        e.EventTimestamp.UTC(),
		Operation: op,
		Resource:  e.ResourceID,
		Type:      e.ResourceType.Value,
		Actor:     azureActor(e, agents),
	}, true
}

// azureActor is who made a write: an app by its id, or a person by the name
// they sign in with. A person acting through a tool, such as a command line
// or the portal, is still the person; one acting through an agent's app is
// that agent, for the person.
func azureActor(e activityEvent, agents map[string]bool) sdk.LogWriteActor {
	caller := strings.TrimSpace(e.Caller)
	app := strings.EqualFold(e.Claims["idtyp"], "app") || (caller != "" && guid.MatchString(caller))
	if app {
		id := e.Claims["appid"]
		if id == "" {
			id = caller
		}
		return sdk.LogWriteActor{Kind: "system", ID: strings.ToLower(id)}
	}
	if caller == "" {
		caller = e.Claims["http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn"]
	}
	if caller == "" {
		return sdk.LogWriteActor{Kind: "system", ID: "unknown"}
	}
	if app := strings.ToLower(e.Claims["appid"]); agents[app] {
		return sdk.LogWriteActor{Kind: "agent", ID: app, OnBehalfOf: strings.ToLower(caller)}
	}
	return sdk.LogWriteActor{Kind: "person", ID: strings.ToLower(caller)}
}
