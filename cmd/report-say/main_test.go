package main

import (
	"strings"
	"testing"
)

const given = `{"period":{"name":"Week 50"},"headline":{"spent":1234.5,"none":null},"data":{
 "weeks":{"total":2,"columns":[],"rows":[{"usd":1000,"small":0.42},{"usd":1250,"small":8}]},
 "one":{"total":1,"rows":[{"usd":7}]},"cut":{"total":9,"rows":[{"usd":7}]},"gone":{"error":"no answer"}}}`

func TestSay(t *testing.T) {
	for _, c := range []struct {
		name, say, want string
		code            int
	}{
		{"numbers", `[[ .period.name ]]: [[ usd (headline "spent") ]], [[ change (last "weeks" "usd") (before "weeks" "usd") "from last week" ]], [[ usd (first "weeks" "small") ]], [[ percent (first "weeks" "usd") (last "weeks" "usd") ]].`, "Week 50: $1,234, up 25% from last week, $0.42, 80%.", 0},
		{"no row before", `It cost [[ usd (last "one" "usd") ]][[ with change (last "one" "usd") (before "one" "usd") "from last week" ]], [[ . ]][[ end ]].`, "It cost $7.", 0},
		{"a number the edition lacks", `[[ headline "other" ]]`, "", 1},
		{"a number not read", `[[ headline "none" ]]`, "", 1},
		{"a column that is not there", `[[ last "weeks" "other" ]]`, "", 1},
		{"a set not read", `[[ last "gone" "usd" ]]`, "", 1},
		{"the last row of a cut set", `[[ last "cut" "usd" ]]`, "", 1},
		{"no template", `[[ nothing ]]`, "", 2},
	} {
		var out, errOut strings.Builder
		code := run(nil, c.say, given, &out, &errOut)
		if code != c.code || strings.TrimSpace(out.String()) != c.want {
			t.Errorf("%s: %d %q, want %d %q (%s)", c.name, code, out.String(), c.code, c.want, errOut.String())
		}
	}
}
