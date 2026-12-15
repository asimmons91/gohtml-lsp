package scan

import "testing"

func TestParseActionsAndTrimMarkers(t *testing.T) {
	text := `<!doctype html>
<h1>{{- .User.Name -}}</h1>
{{if .Active}}on{{else}}off{{end}}
{{range .Items}}{{.Title}}{{end}}
{{/* a comment with }} inside */}}
{{printf "%s}}" .User.Name}}
`
	res := Parse(text)
	if len(res.Diagnostics) != 0 {
		t.Fatalf("unexpected diagnostics: %+v", res.Diagnostics)
	}
	want := []struct {
		kind string
		kw   string
		raw  string
	}{
		{"expression", "", "{{- .User.Name -}}"},
		{"block", "if", "{{if .Active}}"},
		{"block", "else", "{{else}}"},
		{"block", "end", "{{end}}"},
		{"block", "range", "{{range .Items}}"},
		{"expression", "", "{{.Title}}"},
		{"block", "end", "{{end}}"},
		{"comment", "", "{{/* a comment with }} inside */}}"},
		{"expression", "", `{{printf "%s}}" .User.Name}}`},
	}
	if len(res.Actions) != len(want) {
		t.Fatalf("got %d actions, want %d", len(res.Actions), len(want))
	}
	for i, w := range want {
		a := res.Actions[i]
		if a.Kind != w.kind || a.Keyword != w.kw || a.Raw != w.raw {
			t.Errorf("action %d = kind=%q keyword=%q raw=%q; want kind=%q keyword=%q raw=%q", i, a.Kind, a.Keyword, a.Raw, w.kind, w.kw, w.raw)
		}
	}
	// The printf action contains a quoted "}}" and must not close early.
	last := res.Actions[len(res.Actions)-1]
	if !last.Terminated || last.Raw != `{{printf "%s}}" .User.Name}}` {
		t.Fatalf("printf action parsed incorrectly: %+v", last)
	}
}

func TestParseIncompleteAction(t *testing.T) {
	text := "<h1>{{.User."
	res := Parse(text)
	if len(res.Actions) != 1 {
		t.Fatalf("got %d actions, want 1", len(res.Actions))
	}
	a := res.Actions[0]
	if a.Terminated {
		t.Fatal("action should be unterminated")
	}
	if len(res.Diagnostics) != 1 || res.Diagnostics[0].Code != "template/parse" {
		t.Fatalf("unexpected diagnostics: %+v", res.Diagnostics)
	}
	if FindActionAt(res.Actions, len(text)) == nil {
		t.Fatal("EOF inside unterminated action should count as inside")
	}
	if FindActionAt(res.Actions, 0) != nil {
		t.Fatal("start of file should not be inside action")
	}
}

func TestFindActionAtBoundaries(t *testing.T) {
	text := `<h1>{{.User.Name}}</h1>`
	res := Parse(text)
	a := res.Actions[0]
	open := a.StartByte
	contentEnd := a.ContentEndByte
	closeEnd := a.EndByte
	if FindActionAt(res.Actions, open) != nil {
		t.Error("offset at {{ should be outside")
	}
	if FindActionAt(res.Actions, open+1) == nil {
		t.Error("offset after first { should be inside")
	}
	if FindActionAt(res.Actions, contentEnd) == nil {
		t.Error("offset before }} should be inside")
	}
	if FindActionAt(res.Actions, closeEnd) != nil {
		t.Error("offset after }} should be outside")
	}
}

func TestTrimmedContent(t *testing.T) {
	text := `{{- /* c */ -}}`
	_, _, got := TrimmedContent(text, 2, len(text)-2)
	if got != "/* c */" {
		t.Fatalf("got %q", got)
	}
}

func TestTrimmedContentReversedBounds(t *testing.T) {
	start, end, got := TrimmedContent("{{.User.}}", 2, 1)
	if got != "" || start != end {
		t.Fatalf("got start=%d end=%d text=%q, want empty range", start, end, got)
	}
}

func TestParseWithCustomDelimiters(t *testing.T) {
	text := `<div>[[with .User -]][[.Name]][[- /* note ]] inside */ -]][[if .Flag]][[.Title`
	res := ParseWithDelims(text, "[[", "]]")
	if len(res.Actions) == 0 {
		t.Fatal("expected custom delimiter actions")
	}
	if res.Actions[0].Raw != "[[with .User -]]" {
		t.Fatalf("first action raw = %q", res.Actions[0].Raw)
	}
	if res.Actions[1].Raw != "[[.Name]]" {
		t.Fatalf("second action raw = %q", res.Actions[1].Raw)
	}
	// The final action is unterminated and should produce parse diagnostics.
	if res.Actions[len(res.Actions)-1].Terminated {
		t.Fatalf("expected final action to be unterminated: %+v", res.Actions[len(res.Actions)-1])
	}
	if len(res.Diagnostics) == 0 || res.Diagnostics[0].Code != "template/parse" {
		t.Fatalf("expected parse diagnostic, got %+v", res.Diagnostics)
	}
	// Strings containing the closing delimiter must not end the action early.
	quoted := ParseWithDelims(`[[printf "]]" .]]`, "[[", "]]")
	if len(quoted.Actions) != 1 || quoted.Actions[0].Raw != `[[printf "]]" .]]` {
		t.Fatalf("quoted delimiter action = %+v", quoted.Actions)
	}
}
