package main

// A cluster's audit log: every request to a Kubernetes API, with who made it.
// It reads the log's files, the current one and those rotated beside it, as
// JSON lines, in either of two forms: the API server's own audit events
// (audit.k8s.io/v1 Event), or a cluster manager's log of the requests it
// proxies to its clusters, which names a method and a request path. It reads
// the files and nothing else: mount them read only.
//
// Only writes that succeeded count: create, update, patch, and delete. A
// status report, a lease, an event, and a review of access change nothing a
// person runs, and are passed over; so are the actors K8S_SKIP_ACTORS names,
// the controllers that write all day.
//
// Environment:
//
//	K8S_AUDIT_FILES  a glob of the log's files, e.g. /var/log/audit/*.log*
//	K8S_CLUSTER      the catalog's key of the cluster an API server's log is of
//	K8S_CLUSTERS     for a cluster manager's log: its id of each cluster, and the
//	                 catalog's key for it, e.g. c-m-abc=prod,local=manager
//	K8S_SKIP_ACTORS  a regular expression of actors whose writes are passed over,
//	                 e.g. ^system:(node|serviceaccount:kube-system):
//	K8S_AGENTS       the users that are people's agents, and the person each acts for,
//	                 e.g. agent-laptop=user@example.com

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/orchard-suite/orrery/v3/sdk"
)

// Kubernetes reads a cluster's audit log from its files.
type Kubernetes struct {
	Files    string
	Cluster  string
	Clusters map[string]string
	Skip     *regexp.Regexp
	// Agents are the users that are people's agents, to the person each acts for.
	Agents map[string]string
	Log    *slog.Logger
}

func KubernetesFromEnv(env func(string) string, log *slog.Logger) (*Kubernetes, error) {
	k := &Kubernetes{Files: env("K8S_AUDIT_FILES"), Cluster: env("K8S_CLUSTER"), Clusters: map[string]string{}, Agents: map[string]string{}, Log: log}
	if k.Files == "" {
		return nil, errors.New("K8S_AUDIT_FILES must be set")
	}
	for _, pair := range strings.Split(env("K8S_CLUSTERS"), ",") {
		if pair = strings.TrimSpace(pair); pair == "" {
			continue
		}
		id, key, ok := strings.Cut(pair, "=")
		if !ok || id == "" || key == "" {
			return nil, fmt.Errorf("K8S_CLUSTERS: %q is not id=key", pair)
		}
		k.Clusters[id] = key
	}
	for _, pair := range strings.Split(env("K8S_AGENTS"), ",") {
		if pair = strings.TrimSpace(pair); pair == "" {
			continue
		}
		agent, person, ok := strings.Cut(pair, "=")
		if !ok || agent == "" || person == "" {
			return nil, fmt.Errorf("K8S_AGENTS: %q is not agent=person", pair)
		}
		k.Agents[agent] = person
	}
	if v := env("K8S_SKIP_ACTORS"); v != "" {
		re, err := regexp.Compile(v)
		if err != nil {
			return nil, fmt.Errorf("K8S_SKIP_ACTORS: %w", err)
		}
		k.Skip = re
	}
	return k, nil
}

func (k *Kubernetes) Read(ctx context.Context, from, to time.Time) ([]sdk.LogWrite, error) {
	files, err := filepath.Glob(k.Files)
	if err != nil {
		return nil, err
	}
	if len(files) == 0 {
		return nil, fmt.Errorf("no audit log file matches %s", k.Files)
	}
	var out []sdk.LogWrite
	for _, f := range files {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// A file last written before the window holds nothing in it.
		if st, err := os.Stat(f); err != nil || st.ModTime().Before(from) {
			continue
		}
		got, err := k.readFile(f, from, to)
		if err != nil {
			return nil, err
		}
		out = append(out, got...)
	}
	return out, nil
}

func (k *Kubernetes) readFile(name string, from, to time.Time) ([]sdk.LogWrite, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var out []sdk.LogWrite
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64<<10), 4<<20)
	bad := 0
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 || line[0] != '{' {
			continue
		}
		w, ok, err := k.Write(line)
		if err != nil {
			bad++
			continue
		}
		if ok && !w.At.Before(from) && !w.At.After(to) {
			out = append(out, w)
		}
	}
	if bad > 0 && k.Log != nil {
		k.Log.Warn("audit lines that are no audit event were passed over", "file", name, "lines", bad)
	}
	return out, sc.Err()
}

// auditLine is either form of an audit log line, as far as the reader reads
// it: never a request or a response body, or a header.
type auditLine struct {
	AuditID string `json:"auditID"`
	// The API server's own form.
	Verb      string `json:"verb"`
	Stage     string `json:"stage"`
	ObjectRef *struct {
		Resource    string `json:"resource"`
		Namespace   string `json:"namespace"`
		Name        string `json:"name"`
		Subresource string `json:"subresource"`
		APIGroup    string `json:"apiGroup"`
	} `json:"objectRef"`
	ResponseStatus *struct {
		Code int `json:"code"`
	} `json:"responseStatus"`
	StageTimestamp   time.Time  `json:"stageTimestamp"`
	ImpersonatedUser *auditUser `json:"impersonatedUser"`
	// A cluster manager's form.
	Method            string    `json:"method"`
	RequestURI        string    `json:"requestURI"`
	ResponseCode      int       `json:"responseCode"`
	RequestTimestamp  time.Time `json:"requestTimestamp"`
	ResponseTimestamp time.Time `json:"responseTimestamp"`
	// Both.
	User auditUser `json:"user"`
}

type auditUser struct {
	Username string              `json:"username"`
	Name     string              `json:"name"`
	Extra    map[string][]string `json:"extra"`
}

var methodVerb = map[string]string{"POST": "create", "PUT": "update", "PATCH": "patch", "DELETE": "delete"}

// passedOver are the resources whose writes change nothing a person runs.
var passedOver = map[string]bool{"leases": true, "events": true, "tokenreviews": true, "subjectaccessreviews": true, "selfsubjectaccessreviews": true, "selfsubjectrulesreviews": true, "localsubjectaccessreviews": true, "selfsubjectreviews": true}

// Write is the write one audit line records, or false when it is no write
// that succeeded, or a write the reader passes over.
func (k *Kubernetes) Write(line []byte) (sdk.LogWrite, bool, error) {
	var a auditLine
	if err := json.Unmarshal(line, &a); err != nil {
		return sdk.LogWrite{}, false, err
	}
	var (
		verb, cluster string
		obj           objectRef
		code          int
		at            time.Time
		user          = a.User
	)
	switch {
	case a.ObjectRef != nil:
		if a.Stage != "" && a.Stage != "ResponseComplete" {
			return sdk.LogWrite{}, false, nil
		}
		verb, cluster, at = a.Verb, k.Cluster, a.StageTimestamp
		obj = objectRef{group: a.ObjectRef.APIGroup, resource: a.ObjectRef.Resource, namespace: a.ObjectRef.Namespace, name: a.ObjectRef.Name, sub: a.ObjectRef.Subresource}
		if a.ResponseStatus != nil {
			code = a.ResponseStatus.Code
		}
		if a.ImpersonatedUser != nil {
			user = *a.ImpersonatedUser
		}
	case a.Method != "":
		verb = methodVerb[strings.ToUpper(a.Method)]
		var id string
		id, obj = parsePath(a.RequestURI)
		cluster = k.Clusters[id]
		if cluster == "" {
			cluster = id
		}
		code, at = a.ResponseCode, a.ResponseTimestamp
		if at.IsZero() {
			at = a.RequestTimestamp
		}
	default:
		return sdk.LogWrite{}, false, errors.New("neither an audit event nor a proxied request")
	}
	switch verb {
	case "create", "update", "patch", "delete", "deletecollection":
	default:
		return sdk.LogWrite{}, false, nil
	}
	if code < 200 || code > 299 || obj.resource == "" || passedOver[obj.resource] || obj.sub == "status" || a.AuditID == "" {
		return sdk.LogWrite{}, false, nil
	}
	actor := k8sActor(user)
	if person, ok := k.Agents[actor.ID]; ok {
		actor = sdk.LogWriteActor{Kind: "agent", ID: actor.ID, OnBehalfOf: person}
	}
	if k.Skip != nil && k.Skip.MatchString(actor.ID) {
		return sdk.LogWrite{}, false, nil
	}
	parts := []string{cluster}
	if obj.namespace != "" {
		parts = append(parts, obj.namespace)
	}
	if obj.name != "" {
		parts = append(parts, obj.name)
	}
	op := obj.resource
	if obj.group != "" {
		op = obj.group + "/" + op
	}
	if obj.sub != "" {
		op += "/" + obj.sub
	}
	return sdk.LogWrite{Ref: a.AuditID, At: at.UTC(), Operation: op + "/" + verb, Resource: strings.Join(parts, "/"), Type: obj.resource, Actor: actor}, true, nil
}

type objectRef struct{ group, resource, namespace, name, sub string }

// parsePath reads a proxied request's path: the cluster it went to, and the
// object it named. /k8s/clusters/<id>/api/v1/namespaces/<ns>/<resource>/<name>
// goes to a cluster; a path with no cluster prefix is the manager's own.
func parsePath(uri string) (string, objectRef) {
	u, err := url.Parse(uri)
	if err != nil {
		return "", objectRef{}
	}
	segs := strings.Split(strings.Trim(u.Path, "/"), "/")
	cluster := "local"
	if len(segs) >= 3 && segs[0] == "k8s" && segs[1] == "clusters" {
		cluster, segs = segs[2], segs[3:]
	}
	var o objectRef
	switch {
	case len(segs) >= 2 && segs[0] == "api":
		segs = segs[2:]
	case len(segs) >= 3 && segs[0] == "apis":
		o.group, segs = segs[1], segs[3:]
	default:
		return cluster, objectRef{}
	}
	if len(segs) >= 2 && segs[0] == "namespaces" {
		if len(segs) == 2 {
			return cluster, objectRef{resource: "namespaces", name: segs[1]}
		}
		o.namespace, segs = segs[1], segs[2:]
	}
	if len(segs) >= 1 {
		o.resource = segs[0]
	}
	if len(segs) >= 2 {
		o.name = segs[1]
	}
	if len(segs) >= 3 {
		o.sub = segs[2]
	}
	return cluster, o
}

// k8sActor is who made a request: a person by the name they signed in as,
// or a system for a service account, a node, or a controller.
func k8sActor(u auditUser) sdk.LogWriteActor {
	name := u.Username
	if name == "" {
		name = u.Name
	}
	if v := u.Extra["username"]; len(v) > 0 && v[0] != "" {
		name = v[0]
	}
	if name == "" {
		return sdk.LogWriteActor{Kind: "system", ID: "unknown"}
	}
	if strings.HasPrefix(name, "system:") {
		return sdk.LogWriteActor{Kind: "system", ID: name}
	}
	return sdk.LogWriteActor{Kind: "person", ID: name}
}
