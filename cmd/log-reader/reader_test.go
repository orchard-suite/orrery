package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/orchard-suite/orrery/v3/sdk"
)

const site = "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/acme/providers/Microsoft.Web/sites/acme-api"

func activity(op, status, caller string, claims map[string]string) activityEvent {
	var e activityEvent
	e.EventDataID = "e-" + op + status
	e.EventTimestamp = time.Date(2026, 11, 28, 15, 2, 11, 0, time.UTC)
	e.Caller = caller
	e.Claims = claims
	e.Category.Value = "Administrative"
	e.OperationName.Value = op
	e.ResourceID = site
	e.ResourceType.Value = "Microsoft.Web/sites"
	e.Status.Value = status
	return e
}

// Only a write that succeeded is a write: never a read-like action, a step
// before the end, or a row of another category.
func TestAzureWritesOnly(t *testing.T) {
	cases := []struct {
		e  activityEvent
		ok bool
	}{
		{activity("Microsoft.Web/sites/config/write", "Succeeded", "user@example.com", nil), true},
		{activity("Microsoft.Web/sites/restart/action", "Succeeded", "user@example.com", nil), true},
		{activity("Microsoft.Web/sites/delete", "Succeeded", "user@example.com", nil), true},
		{activity("Microsoft.Web/sites/config/write", "Started", "user@example.com", nil), false},
		{activity("Microsoft.Storage/storageAccounts/listKeys/action", "Succeeded", "user@example.com", nil), false},
		{activity("Microsoft.Web/sites/read", "Succeeded", "user@example.com", nil), false},
	}
	policy := activity("Microsoft.Web/sites/config/write", "Succeeded", "user@example.com", nil)
	policy.Category.Value = "Policy"
	cases = append(cases, struct {
		e  activityEvent
		ok bool
	}{policy, false})
	for _, c := range cases {
		if _, ok := AzureWrite(c.e, nil); ok != c.ok {
			t.Errorf("%s %s %s: write %v, want %v", c.e.Category.Value, c.e.OperationName.Value, c.e.Status.Value, ok, c.ok)
		}
	}
}

// A person is named by how they sign in; an app by its id.
func TestAzureActor(t *testing.T) {
	agents := map[string]bool{"99999999-0000-0000-0000-000000000000": true}
	w, _ := AzureWrite(activity("Microsoft.Web/sites/config/write", "Succeeded", "User@Example.com", map[string]string{"idtyp": "user", "appid": "04b07795-0000-0000-0000-000000000000"}), agents)
	if w.Actor != (sdk.LogWriteActor{Kind: "person", ID: "user@example.com"}) {
		t.Errorf("person: %+v", w.Actor)
	}
	w, _ = AzureWrite(activity("Microsoft.Web/sites/config/write", "Succeeded", "User@Example.com", map[string]string{"idtyp": "user", "appid": "99999999-0000-0000-0000-000000000000"}), agents)
	if w.Actor != (sdk.LogWriteActor{Kind: "agent", ID: "99999999-0000-0000-0000-000000000000", OnBehalfOf: "user@example.com"}) {
		t.Errorf("an agent for its person: %+v", w.Actor)
	}
	w, _ = AzureWrite(activity("Microsoft.Web/sites/config/write", "Succeeded", "11111111-2222-3333-4444-555555555555", map[string]string{"idtyp": "app", "appid": "AAAAAAAA-2222-3333-4444-555555555555"}), agents)
	if w.Actor != (sdk.LogWriteActor{Kind: "system", ID: "aaaaaaaa-2222-3333-4444-555555555555"}) {
		t.Errorf("app: %+v", w.Actor)
	}
	if w.Resource != site || w.Type != "Microsoft.Web/sites" || w.Ref == "" {
		t.Errorf("names: %+v", w)
	}
}

// The reader pages through each subscription's log and keeps only writes.
func TestAzureReadPages(t *testing.T) {
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok" || !strings.Contains(r.URL.RawQuery, "eventTimestamp") {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		page := map[string]any{"value": []activityEvent{activity("Microsoft.Web/sites/config/write", "Succeeded", "user@example.com", nil)}}
		if r.URL.Query().Get("page") == "" {
			page["value"] = []activityEvent{activity("Microsoft.Web/sites/read", "Succeeded", "user@example.com", nil), activity("Microsoft.Web/sites/delete", "Succeeded", "user@example.com", nil)}
			page["nextLink"] = srv.URL + r.URL.Path + "?page=2&$filter=eventTimestamp"
		}
		_ = json.NewEncoder(w).Encode(page)
	}))
	defer srv.Close()
	a := &Azure{Subscriptions: []string{"00000000-0000-0000-0000-000000000000"}, Base: srv.URL, Token: func(context.Context) (string, error) { return "tok", nil }, HTTP: srv.Client()}
	got, err := a.Read(context.Background(), time.Now().Add(-time.Hour), time.Now())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Operation != "Microsoft.Web/sites/delete" || got[1].Operation != "Microsoft.Web/sites/config/write" {
		t.Errorf("writes: %+v", got)
	}
}

// An audit entry names its kind and id under its zone, and a person by
// their address; a sign-in and a failure are no writes.
func TestCloudflareWrite(t *testing.T) {
	var e auditEntry
	if err := json.Unmarshal([]byte(`{"id":"a1","when":"2026-11-28T15:02:11.123Z","action":{"type":"rec_set","result":true},"actor":{"id":"u1","email":"User@Example.com","type":"user"},"resource":{"id":"r1","type":"DNS_record"},"zone":{"name":"example.com"},"metadata":{"content":"192.0.2.1"}}`), &e); err != nil {
		t.Fatal(err)
	}
	w, ok := CloudflareWrite(e)
	if !ok || w.Resource != "cloudflare/example.com/DNS_record/r1" || w.Operation != "DNS_record.rec_set" || w.Actor != (sdk.LogWriteActor{Kind: "person", ID: "user@example.com"}) {
		t.Errorf("write %v: %+v", ok, w)
	}
	if strings.Contains(w.Resource+w.Operation, "192.0.2.1") {
		t.Error("a value leaked into the write")
	}
	e.Action.Type = "login"
	if _, ok := CloudflareWrite(e); ok {
		t.Error("a sign-in is no write")
	}
	e.Action.Type, e.Action.Result = "rec_set", false
	if _, ok := CloudflareWrite(e); ok {
		t.Error("a write that failed changed nothing")
	}
}

// Both forms of an audit line read to the same write, and what changes
// nothing a person runs is passed over.
func TestKubernetesLines(t *testing.T) {
	k := &Kubernetes{Cluster: "prod", Clusters: map[string]string{"c-m-abc": "prod"}}
	k8s := `{"kind":"Event","auditID":"k1","stage":"ResponseComplete","verb":"patch","user":{"username":"user@example.com"},"objectRef":{"resource":"deployments","namespace":"shop","name":"acme-api","apiGroup":"apps"},"responseStatus":{"code":200},"stageTimestamp":"2026-11-28T15:02:11Z","requestObject":{"spec":{"replicas":3}}}`
	proxied := `{"auditID":"r1","requestURI":"/k8s/clusters/c-m-abc/apis/apps/v1/namespaces/shop/deployments/acme-api?timeout=10s","user":{"name":"u-abc12","extra":{"username":[""]}},"method":"PATCH","responseCode":200,"requestTimestamp":"2026-11-28T15:02:11Z","responseTimestamp":"2026-11-28T15:02:12Z"}`
	for _, line := range []string{k8s, proxied} {
		w, ok, err := k.Write([]byte(line))
		if err != nil || !ok || w.Resource != "prod/shop/acme-api" || w.Type != "deployments" || w.Operation != "apps/deployments/patch" {
			t.Errorf("%s: %v %v %+v", line[:20], ok, err, w)
		}
		if strings.Contains(w.Operation+w.Resource, "replicas") {
			t.Error("a value leaked into the write")
		}
	}
	skipped := []string{
		`{"auditID":"r2","requestURI":"/k8s/clusters/c-m-abc/api/v1/nodes/n1/status","user":{"name":"u-abc12"},"method":"PATCH","responseCode":200,"requestTimestamp":"2026-11-28T15:02:11Z"}`,
		`{"auditID":"r3","requestURI":"/k8s/clusters/c-m-abc/api/v1/nodes/n1","user":{"name":"u-abc12"},"method":"GET","responseCode":200,"requestTimestamp":"2026-11-28T15:02:11Z"}`,
		`{"auditID":"r4","requestURI":"/k8s/clusters/c-m-abc/apis/coordination.k8s.io/v1/namespaces/kube-system/leases/x","user":{"name":"u-abc12"},"method":"PUT","responseCode":200,"requestTimestamp":"2026-11-28T15:02:11Z"}`,
		`{"auditID":"r5","requestURI":"/k8s/clusters/c-m-abc/api/v1/namespaces/shop/configmaps/x","user":{"name":"u-abc12"},"method":"PUT","responseCode":403,"requestTimestamp":"2026-11-28T15:02:11Z"}`,
	}
	for _, line := range skipped {
		if _, ok, err := k.Write([]byte(line)); ok || err != nil {
			t.Errorf("%s: kept %v, %v", line[:20], ok, err)
		}
	}
	k.Agents = map[string]string{"u-abc12": "user@example.com"}
	if w, _, _ := k.Write([]byte(proxied)); w.Actor != (sdk.LogWriteActor{Kind: "agent", ID: "u-abc12", OnBehalfOf: "user@example.com"}) {
		t.Errorf("an agent for its person: %+v", w.Actor)
	}
	k.Skip = regexp.MustCompile(`^u-abc`)
	if _, ok, _ := k.Write([]byte(proxied)); ok {
		t.Error("an actor the settings skip is passed over")
	}
}

// The reader reads every file the glob matches, in the window.
func TestKubernetesReadsFiles(t *testing.T) {
	dir := t.TempDir()
	line := func(id, at string) string {
		return `{"auditID":"` + id + `","requestURI":"/k8s/clusters/c-m-abc/api/v1/namespaces/shop/configmaps/x","user":{"name":"u-abc12"},"method":"PUT","responseCode":200,"requestTimestamp":"` + at + `","responseTimestamp":"` + at + `"}`
	}
	_ = os.WriteFile(filepath.Join(dir, "audit.log"), []byte(line("a", "2026-11-28T15:00:00Z")+"\n"+line("b", "2026-11-28T13:00:00Z")+"\nnot json\n"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "audit.log.1"), []byte(line("c", "2026-11-28T14:30:00Z")+"\n"), 0o600)
	k := &Kubernetes{Files: filepath.Join(dir, "audit.log*"), Clusters: map[string]string{}}
	got, err := k.Read(context.Background(), time.Date(2026, 11, 28, 14, 0, 0, 0, time.UTC), time.Date(2026, 11, 28, 16, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	refs := []string{}
	for _, w := range got {
		refs = append(refs, w.Ref)
	}
	if strings.Join(refs, ",") != "a,c" {
		t.Errorf("read %v", refs)
	}
}
