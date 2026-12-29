// Command report-say writes a report's narrative from its numbers alone: the
// block's instruction is a template, and the sentence is the template filled
// in from the data the hub hands a writer. No model reads anything, so every
// number it says is one the edition holds. A template that names a data set,
// a column, or a headline number the edition lacks is an error, never a blank.
//
// Usage:
//
//	report-say
//
// The template is Go's text/template between [[ and ]], since a layout and an
// action keep {{ and }} for themselves. [[ .period.name ]] names the period.
// Its functions:
//
//	headline NAME          a headline number of the edition
//	last SET COLUMN        the column's value in the set's last row
//	before SET COLUMN      the same in the row before the last, or nothing
//	first SET COLUMN       the column's value in the set's first row
//	rows SET               how many rows the set holds
//	usd NUMBER             $1,234, or $0.42 under ten dollars
//	percent PART WHOLE     12%
//	change NOW BEFORE WORDS  "up 12% WORDS", "down 3% WORDS", "level WORDS",
//	                       or nothing where there is no number before
//
// Environment:
//
//	INSTRUCTION  the template.
//	DATA         the writer's data, as the hub sends it.
//
// It prints the text to stdout. It exits 0 when it wrote one, 1 when the
// data lacks what the template names, and 2 when it was asked wrongly.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"strconv"
	"strings"
	"text/template"
)

var version = "dev"

type set struct {
	Error string           `json:"error"`
	Rows  []map[string]any `json:"rows"`
	Total int              `json:"total"`
}

type data struct {
	Period   map[string]string   `json:"period"`
	Headline map[string]*float64 `json:"headline"`
	Data     map[string]set      `json:"data"`
}

func main() {
	os.Exit(run(os.Args[1:], os.Getenv("INSTRUCTION"), os.Getenv("DATA"), os.Stdout, os.Stderr))
}

func run(args []string, instruction, given string, out, errOut io.Writer) int {
	wrong := func(why string) int {
		fmt.Fprintf(errOut, "%s\nreport-say %s: set INSTRUCTION to a template and DATA to the report's data\n", why, version)
		return 2
	}
	if len(args) != 0 {
		return wrong(fmt.Sprintf("unexpected argument %q", args[0]))
	}
	if strings.TrimSpace(instruction) == "" {
		return wrong("INSTRUCTION is empty")
	}
	var d data
	if err := json.Unmarshal([]byte(given), &d); err != nil {
		return wrong("DATA is not a report's data: " + err.Error())
	}
	t, err := template.New("say").Delims("[[", "]]").Option("missingkey=error").Funcs(d.funcs()).Parse(instruction)
	if err != nil {
		return wrong("INSTRUCTION is not a template: " + err.Error())
	}
	var text strings.Builder
	if err := t.Execute(&text, map[string]any{"period": d.Period}); err != nil {
		fmt.Fprintln(errOut, err.Error())
		return 1
	}
	said := strings.TrimSpace(text.String())
	if said == "" {
		fmt.Fprintln(errOut, "the template said nothing")
		return 1
	}
	fmt.Fprintln(out, said)
	return 0
}

func (d data) funcs() template.FuncMap {
	return template.FuncMap{
		"headline": func(name string) (float64, error) {
			v, ok := d.Headline[name]
			if !ok || v == nil {
				return 0, fmt.Errorf("the edition has no headline number %q", name)
			}
			return *v, nil
		},
		"last":  func(name, column string) (any, error) { return d.cell(name, column, -1) },
		"first": func(name, column string) (any, error) { return d.cell(name, column, 0) },
		"before": func(name, column string) (any, error) {
			rows, err := d.rows(name)
			if err != nil || len(rows) < 2 {
				return nil, err
			}
			return d.cell(name, column, -2)
		},
		"rows": func(name string) (int, error) {
			_, err := d.rows(name)
			return d.Data[name].Total, err
		},
		"usd":     usd,
		"percent": percent,
		"change":  change,
	}
}

func (d data) rows(name string) ([]map[string]any, error) {
	s, ok := d.Data[name]
	if !ok {
		return nil, fmt.Errorf("the narrative names no data set %q", name)
	}
	if s.Error != "" {
		return nil, fmt.Errorf("data set %q could not be read: %s", name, s.Error)
	}
	return s.Rows, nil
}

// cell is a column's value in one row; a row below zero counts from the last
// one, which stands only where the hub sent every row.
func (d data) cell(name, column string, row int) (any, error) {
	rows, err := d.rows(name)
	if err != nil {
		return nil, err
	}
	if row < 0 {
		if d.Data[name].Total > len(rows) {
			return nil, fmt.Errorf("data set %q came cut to %d of %d rows, so its last row is not here", name, len(rows), d.Data[name].Total)
		}
		row += len(rows)
	}
	if row < 0 || row >= len(rows) {
		return nil, fmt.Errorf("data set %q has no such row", name)
	}
	v, ok := rows[row][column]
	if !ok || v == nil {
		return nil, fmt.Errorf("data set %q holds no %q there", name, column)
	}
	return v, nil
}

func number(v any) (float64, error) {
	if n, ok := v.(float64); ok {
		return n, nil
	}
	return 0, fmt.Errorf("%v is not a number", v)
}

func usd(v any) (string, error) {
	n, err := number(v)
	if err != nil {
		return "", err
	}
	places := 0
	if math.Abs(n) < 10 && n != math.Trunc(n) {
		places = 2
	}
	digits := strconv.FormatFloat(math.Abs(n), 'f', places, 64)
	whole, rest, _ := strings.Cut(digits, ".")
	for i := len(whole) - 3; i > 0; i -= 3 {
		whole = whole[:i] + "," + whole[i:]
	}
	if rest != "" {
		whole += "." + rest
	}
	if n < 0 {
		whole = "-$" + whole
	} else {
		whole = "$" + whole
	}
	return whole, nil
}

func percent(part, whole any) (string, error) {
	p, err := number(part)
	if err != nil {
		return "", err
	}
	w, err := number(whole)
	if err != nil {
		return "", err
	}
	if w == 0 {
		return "", errors.New("a percent of nothing")
	}
	return fmt.Sprintf("%.0f%%", 100*p/w), nil
}

func change(now, before any, words string) (string, error) {
	n, err := number(now)
	if err != nil {
		return "", err
	}
	if before == nil {
		return "", nil
	}
	b, err := number(before)
	if err != nil || b == 0 {
		return "", err
	}
	by := math.Round(100 * (n - b) / b)
	switch {
	case by > 0:
		return fmt.Sprintf("up %.0f%% %s", by, words), nil
	case by < 0:
		return fmt.Sprintf("down %.0f%% %s", -by, words), nil
	}
	return "level " + words, nil
}
