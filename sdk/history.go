package sdk

import (
	"context"
	"net/http"
	"time"
)

// Observation is what a source knew of one entity at a moment before the
// hub kept its history: its title, the fields it held then, what it linked
// to, and whether it was there. Leave State empty for an entity that was
// there.
//
// Relations maps a relation to its targets then, each a key or
// "blueprint:key": the whole relation at that moment, so a target it does
// not name was not linked then, and an empty list says nothing was. The hub
// takes links only for a moment before it began keeping them.
type Observation struct {
	Blueprint string              `json:"blueprint"`
	Key       string              `json:"key"`
	At        time.Time           `json:"at"`
	Title     string              `json:"title,omitempty"`
	Fields    map[string]any      `json:"fields,omitempty"`
	Relations map[string][]string `json:"relations,omitempty"`
	State     string              `json:"state,omitempty"`
}

// Backfilled is what the hub made of a post of observations: how many it
// kept, how many values and links they gave, and each one it refused, by its index in
// the post.
type Backfilled struct {
	Kept   int `json:"kept"`
	Points int `json:"points"`
	Errors []struct {
		Index int `json:"index"`
		WriteError
	} `json:"errors"`
}

// MaxObservations is the most observations one post carries.
const MaxObservations = 5000

// Backfill posts dated observations of entities this source writes, so a
// read of an earlier moment finds them (POST /v1/ingest/history). The hub
// keeps each as what the source said then, marked backfilled: it never
// changes the entity as it is now, nor a point the hub kept itself, and
// posting one again replaces it.
func (c *Client) Backfill(ctx context.Context, observations []Observation) (Backfilled, error) {
	if observations == nil {
		observations = []Observation{}
	}
	for i := range observations {
		observations[i].At = observations[i].At.UTC()
	}
	var out Backfilled
	err := c.do(ctx, http.MethodPost, "/v1/ingest/history", struct {
		Observations []Observation `json:"observations"`
	}{observations}, &out)
	return out, err
}
