package escape

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func analyzeSingle(text string) []Diagnostic {
	return Analyze([]File{{Path: "/tmp/t.gotmpl", Text: text}}, Delimiters{Left: "{{", Right: "}}"}, []string{"t.gotmpl"})
}

func TestAnalyzeCleanContexts(t *testing.T) {
	cases := []string{
		`<div>{{.Title}}</div>`,
		`<a href="{{.URL}}">link</a>`,
		`<a href="/search?q={{.Q}}">search</a>`,
		`<script>var x = {{.X}}; var s = "{{.S}}";</script>`,
		`<style>.a { color: {{.Color}}; }</style>`,
		`<button onclick="go({{.X}})">x</button>`,
		`<div class="x">hello</div>`,
	}
	for _, text := range cases {
		if got := analyzeSingle(text); len(got) != 0 {
			t.Errorf("clean template %q produced diagnostics %+v", text, got)
		}
	}
}

func TestAnalyzeStdlibCompatibleErrors(t *testing.T) {
	cases := []struct {
		text string
		code ErrorCode
	}{
		{`<div title="unterminated>`, ErrEndContext},
		{`<script>var x = [{{range .}}'{{.}},{{end}}]</script>`, ErrRangeLoopReentry},
		{`<script>alert("\{{.X}}")</script>`, ErrPartialEscape},
		{`<script>var pattern = /foo[{{.Chars}}]/</script>`, ErrPartialCharset},
		{`<div class={{. | html}}>Hello</div>`, ErrPredefinedEscaper},
		{`<a href="{{if .C}}/path/{{else}}/search?q={{end}}{{.X}}">`, ErrAmbigContext},
	}
	for _, tc := range cases {
		got := analyzeSingle(tc.text)
		found := false
		for _, d := range got {
			if d.ErrorCode == tc.code {
				found = true
			}
		}
		if !found {
			t.Errorf("template %q: want error %v, got %+v", tc.text, tc.code, got)
		}
	}
}

func TestAnalyzeTemplateCallCrossFileAndCustomDelimiters(t *testing.T) {
	files := []File{
		{Path: "/tmp/page.gotmpl", Text: `{{define "u"}}{{.URL}}{{end}}<a href="{{template "u" .}}">x</a>`},
		{Path: "/tmp/page2.gotmpl", Text: `[[define "u"]][[.URL]][[end]]<a href="[[template "u" .]]">x</a>`},
	}
	diags := Analyze(files[:1], Delimiters{Left: "{{", Right: "}}"}, []string{"page.gotmpl"})
	if len(diags) != 0 {
		t.Fatalf("cross-file clean call produced diagnostics: %+v", diags)
	}
	diags = Analyze(files[1:], Delimiters{Left: "[[", Right: "]]"}, []string{"page2.gotmpl"})
	if len(diags) != 0 {
		t.Fatalf("custom-delimiter clean template produced diagnostics: %+v", diags)
	}
	if got := analyzeSingle(`<div>{{.Title}}</div>`); len(got) != 0 {
		t.Fatalf("unexpected: %+v", got)
	}
}

func TestDiagnosticCodeStable(t *testing.T) {
	got := analyzeSingle(`<div class={{. | html}}>x</div>`)
	if len(got) == 0 {
		t.Fatal("expected diagnostic")
	}
	if !strings.HasPrefix(got[0].Code, "template/context/") {
		t.Fatalf("unexpected diagnostic code: %q", got[0].Code)
	}
}

func TestDifferentialStdlibFixtures(t *testing.T) {
	data, err := os.ReadFile("testdata/escaping_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var suite struct {
		Cases []struct {
			Name     string `json:"name"`
			Template string `json:"template"`
			Error    string `json:"error"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(data, &suite); err != nil {
		t.Fatal(err)
	}
	for _, tc := range suite.Cases {
		diags := analyzeSingle(tc.Template)
		if tc.Error == "" {
			if len(diags) != 0 {
				t.Errorf("%s: clean case produced %+v", tc.Name, diags)
			}
			continue
		}
		found := false
		for _, d := range diags {
			if d.ErrorCode.String() == tc.Error {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: want %s, got %+v", tc.Name, tc.Error, diags)
		}
	}
}

func TestDiagnosticsUseOverridingDefinitionFile(t *testing.T) {
	files := []File{
		{Path: "/tmp/a.gotmpl", Text: `{{define "card"}}<p>{{.X}}</p>{{end}}`},
		{Path: "/tmp/b.gotmpl", Text: `{{define "card"}}<div title="unterminated>{{end}}{{template "card" .}}`},
	}
	diags := Analyze(files, Delimiters{Left: "{{", Right: "}}"}, []string{"a.gotmpl", "b.gotmpl"})
	found := false
	bFile := filepath.Clean("/tmp/b.gotmpl")
	aFile := filepath.Clean("/tmp/a.gotmpl")
	for _, d := range diags {
		if d.File == bFile && d.ErrorCode == ErrEndContext {
			found = true
		}
		if d.File == aFile && d.ErrorCode == ErrEndContext {
			t.Fatalf("overriding definition diagnostic attributed to a.gotmpl: %+v", d)
		}
	}
	if !found {
		t.Fatalf("expected ErrEndContext on b.gotmpl, got %+v", diags)
	}
}
