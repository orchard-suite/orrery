package sdk

import (
	"context"
	"net/http"
	"time"
)

// LogWrite is one write an activity log recorded, as a log's reader posts
// it: the log's own reference for the row, when it was made, the operation
// as the log names it, the provider's id and kind of what it touched, and
// who made it. It names things and never carries a value.
type LogWrite struct {
	Ref       string        `json:"ref"`
	At        time.Time     `json:"at"`
	Operation string        `json:"operation"`
	Resource  string        `json:"resource"`
	Type      string        `json:"type,omitempty"`
	Actor     LogWriteActor `json:"actor"`
}

// LogWriteActor is who made a write: a person, an agent, or a system, and
// for whom an agent or a system acted when the log says so.
type LogWriteActor struct {
	Kind       string `json:"kind"`
	ID         string `json:"id"`
	OnBehalfOf string `json:"on_behalf_of,omitempty"`
}

// WritesTaken is what the hub made of a post of writes.
type WritesTaken struct {
	Kept       int `json:"kept"`
	Duplicate  int `json:"duplicate"`
	Matched    int `json:"matched"`
	Unstated   int `json:"unstated"`
	Unresolved int `json:"unresolved"`
	Refused    []struct {
		Index  int    `json:"index"`
		Reason string `json:"reason"`
	} `json:"refused"`
}

// MaxLogWrites is the most writes one post carries.
const MaxLogWrites = 500

// PostWrites posts writes the source's activity log recorded, with the
// newest moment the log has been read up to (POST /v1/ingest/writes). The
// source must be one an admin gave that log. The hub keeps each write once.
func (c *Client) PostWrites(ctx context.Context, through time.Time, writes []LogWrite) (WritesTaken, error) {
	if writes == nil {
		writes = []LogWrite{}
	}
	body := struct {
		Read struct {
			Through time.Time `json:"through"`
		} `json:"read"`
		Writes []LogWrite `json:"writes"`
	}{Writes: writes}
	body.Read.Through = through.UTC()
	var out WritesTaken
	err := c.do(ctx, http.MethodPost, "/v1/ingest/writes", body, &out)
	return out, err
}
