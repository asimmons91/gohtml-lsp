package engine

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

func fixtureRoot(t *testing.T) string {
	t.Helper()
	dir, err := filepath.Abs("../../../fixtures/phase1")
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestBuildIndexDiscoversSetsGraphAndFuncs(t *testing.T) {
	root := fixtureRoot(t)
	cfg := configFromSettings(protocol.ProjectSettings{
		TemplateExtensions: []string{".gotmpl", ".gohtml", ".tmpl"},
		TemplateRoots:      []string{"."},
	})
	idx, err := buildIndex(root, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("candidates=%v loaded=%d errors=%v sets=%d", idx.CandidateDirs, idx.PackagesLoaded, idx.LoadErrors, len(idx.Sets))
	if idx.PackagesLoaded == 0 {
		t.Fatalf("no packages loaded; errors=%v", idx.LoadErrors)
	}
	page := filepath.Join(root, "page.gotmpl")
	partials := filepath.Join(root, "partials.gotmpl")
	var pageSet *TemplateSet
	for _, set := range idx.Sets {
		t.Logf("set files=%v complete=%v funcsComplete=%v primary=%s defs=%v calls=%d", set.Files, set.Complete, set.FuncMapComplete, set.PrimaryFile, defNames(set.Graph), len(set.Graph.Calls))
		if containsPath(set.Files, page) && containsPath(set.Files, partials) {
			pageSet = set
		}
	}
	if pageSet == nil {
		t.Fatalf("no multi-file set found for page.gotmpl + partials.gotmpl")
	}
	if !pageSet.Complete || !pageSet.FuncMapComplete {
		t.Fatalf("page set should be complete: complete=%v funcMapComplete=%v", pageSet.Complete, pageSet.FuncMapComplete)
	}
	for _, name := range []string{"upper", "formatName"} {
		if pageSet.Funcs[name] == nil {
			t.Errorf("missing FuncMap entry %q in %+v", name, pageSet.Funcs)
		}
	}
	for _, name := range []string{"card", "badge"} {
		if len(pageSet.Graph.Definitions[name]) == 0 {
			t.Errorf("missing definition %q; defs=%v", name, defNames(pageSet.Graph))
		}
	}
	site := chooseSite(idx.SitesByFile[page], page)
	if site == nil || site.RootType == nil || !strings.Contains(typeString(site.RootType), "PageData") {
		t.Fatalf("page root type not discovered: %+v", site)
	}
}

func defNames(g *TemplateGraph) []string {
	if g == nil {
		return nil
	}
	var names []string
	for n := range g.Definitions {
		names = append(names, n)
	}
	return names
}

func containsPath(list []string, s string) bool {
	for _, v := range list {
		if filepath.Clean(v) == filepath.Clean(s) {
			return true
		}
	}
	return false
}

func waitReady(t *testing.T, m *Manager, rootUri string) protocol.ProjectStatusResult {
	t.Helper()
	deadline := time.Now().Add(15 * time.Second)
	for time.Now().Before(deadline) {
		st := m.Status(rootUri)
		if st.State == "ready" || st.State == "error" {
			t.Logf("project status: state=%s candidates=%d indexed=%d error=%q", st.State, st.CandidatePackages, st.IndexedPackages, st.Error)
			return st
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("workspace did not become ready")
	return protocol.ProjectStatusResult{}
}

func TestManagerFlow(t *testing.T) {
	root := fixtureRoot(t)
	rootUri := fileURI(root)
	m := NewManager(nil)
	m.Configure(rootUri, protocol.ProjectSettings{
		TemplateExtensions: []string{".gotmpl", ".gohtml", ".tmpl"},
		TemplateRoots:      []string{"."},
	})
	st := waitReady(t, m, rootUri)
	if st.State != "ready" {
		t.Fatalf("workspace state=%s error=%s", st.State, st.Error)
	}
	page := filepath.Join(root, "page.gotmpl")
	data, err := os.ReadFile(page)
	if err != nil {
		t.Fatal(err)
	}
	text := string(data)
	pos := posAt(t, text, ".User.}}", len(".User."))
	res := m.Complete(fileURI(page), text, pos)
	t.Logf("complete: %+v", res)
	if res.Status != "ok" {
		t.Fatalf("completion status=%q reason=%q", res.Status, res.Reason)
	}
	labels := map[string]bool{}
	for _, it := range res.Items {
		labels[it.Label] = true
	}
	for _, want := range []string{"Name", "Email", "Role"} {
		if !labels[want] {
			t.Errorf("missing completion %q; got %+v", want, res.Items)
		}
	}

	// Hover on a FuncMap function.
	fnPos := posAt(t, text, "{{upper .User.Name}}", len("{{upper"))
	hover := m.Hover(fileURI(page), text, fnPos)
	t.Logf("hover upper: %+v", hover)
	if hover.Status != "ok" || hover.Contents == "" {
		t.Fatalf("expected hover for upper: %+v", hover)
	}
	def := m.Definition(fileURI(page), text, fnPos)
	t.Logf("definition upper: %+v", def)
	if len(def.Locations) == 0 {
		t.Fatalf("expected definition for upper: %+v", def)
	}

	// Definition on the template name "card" jumps to partials.gotmpl.
	cardPos := posAt(t, text, `{{template "card" .}}`, len(`{{template "card`))
	cardDef := m.Definition(fileURI(page), text, cardPos)
	t.Logf("definition card: %+v", cardDef)
	if len(cardDef.Locations) == 0 || !strings.HasSuffix(cardDef.Locations[0].Uri, "partials.gotmpl") {
		t.Fatalf("expected card definition in partials.gotmpl: %+v", cardDef)
	}

	// Hover + definition on a template variable.
	varPos := posAt(t, text, "Role: {{$role}}", len("Role: {{$role"))
	varHover := m.Hover(fileURI(page), text, varPos)
	t.Logf("hover $role: %+v", varHover)
	if varHover.Status != "ok" || !strings.Contains(varHover.Contents, "$role") {
		t.Fatalf("expected variable hover: %+v", varHover)
	}
	varDef := m.Definition(fileURI(page), text, varPos)
	if len(varDef.Locations) == 0 {
		t.Fatalf("expected variable definition: %+v", varDef)
	}

	// Diagnostics: no false undefined template/function diagnostics on page.gotmpl.
	diags := m.Diagnostics(fileURI(page), text)
	for _, d := range diags.Diagnostics {
		if d.Code == "template/undefined" || d.Code == "template/undefined-function" {
			t.Errorf("unexpected undefined diagnostic: %+v", d)
		}
	}
}

func writeTempProject(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	if _, ok := files["go.mod"]; !ok {
		files["go.mod"] = "module example.com/t\n\ngo 1.25.0\n"
	}
	for name, content := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func baseSettings() protocol.ProjectSettings {
	return protocol.ProjectSettings{TemplateExtensions: []string{".gotmpl", ".gohtml", ".tmpl"}, TemplateRoots: []string{"."}}
}

func TestUndefinedTemplateAndFunctionDiagnosticsAndSuppression(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Title string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, Data{})
}
`,
		"page.gotmpl": `<h1>{{.Title}}</h1>{{template "missing" .}}{{doesNotExist .Title}}`,
	})
	idx, err := buildIndex(root, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	text, _ := os.ReadFile(page)
	set := primarySetForFile(idx, page)
	if set == nil || !set.Complete || !set.FuncMapComplete {
		t.Fatalf("expected complete static set, got %+v", set)
	}
	m := NewManager(nil)
	// Use the built index directly through a ready workspace for diagnostics.
	ws := &workspace{Root: root, Config: configFromSettings(baseSettings()), State: "ready", Index: idx, started: true}
	m.workspaces[root] = ws
	diags := m.Diagnostics(fileURI(page), string(text))
	codes := map[string]int{}
	for _, d := range diags.Diagnostics {
		codes[d.Code]++
		t.Logf("diag %s: %s", d.Code, d.Message)
		if d.Severity != 2 {
			t.Errorf("expected warning severity, got %d", d.Severity)
		}
	}
	if codes["template/undefined"] != 1 {
		t.Errorf("expected 1 undefined template diagnostic, got %d (%v)", codes["template/undefined"], codes)
	}
	if codes["template/undefined-function"] != 1 {
		t.Errorf("expected 1 undefined function diagnostic, got %d (%v)", codes["template/undefined-function"], codes)
	}

	// error severity setting
	cfg := configFromSettings(baseSettings())
	cfg.UndefinedDiagnosticSeverity = "error"
	idx2, _ := buildIndex(root, cfg)
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx2, started: true}
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Severity != 1 {
			t.Errorf("expected error severity, got %d for %s", d.Severity, d.Code)
		}
	}
	// off setting
	cfg.UndefinedDiagnosticSeverity = "off"
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx2, started: true}
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Code == "template/undefined" || d.Code == "template/undefined-function" {
			t.Errorf("undefined diagnostics should be off: %+v", d)
		}
	}
}

func TestCommentsDoNotProduceUndefinedFunctionDiagnostics(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Title string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, Data{})
}
`,
		"page.gotmpl": `<p>{{.Title}}</p>`,
	})
	settings := baseSettings()
	cfg := configFromSettings(settings)
	idx, err := buildIndex(root, cfg)
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx, started: true}
	for _, text := range []string{
		`{{/* hello world */}}<p>{{.Title}}</p>`,
		`{{- /* another comment */ -}}<p>{{.Title}}</p>`,
	} {
		for _, d := range m.Diagnostics(fileURI(page), text).Diagnostics {
			if d.Code == "template/undefined-function" {
				t.Fatalf("comment %q produced diagnostic: %+v", text, d)
			}
		}
	}
}

func TestDynamicFuncMapSuppressesUndefinedFunction(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Title string }

func render(fm template.FuncMap) error {
	tmpl := template.Must(template.New("x").Funcs(fm).ParseFiles("page.gotmpl"))
	return tmpl.Execute(os.Stdout, Data{})
}

func main() { _ = render(template.FuncMap{}) }
`,
		"page.gotmpl": `<h1>{{.Title}}</h1>{{maybeMissing .Title}}`,
	})
	idx, err := buildIndex(root, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	text, _ := os.ReadFile(page)
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(baseSettings()), State: "ready", Index: idx, started: true}
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Code == "template/undefined-function" {
			t.Fatalf("dynamic FuncMap must suppress undefined-function diagnostics: %+v", d)
		}
	}
}

func TestParseFSWithEmbedAndFuncMap(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"embed"
	"html/template"
	"os"
	"strings"
)

//go:embed templates
var templates embed.FS

type Data struct{ Title string }

func main() {
	tmpl := template.Must(template.New("page").Funcs(template.FuncMap{"upper": strings.ToUpper}).ParseFS(templates, "templates/*.gotmpl"))
	_ = tmpl.ExecuteTemplate(os.Stdout, "page.gotmpl", Data{Title: "x"})
}
`,
		"templates/page.gotmpl": `<h1>{{upper .Title}}</h1>{{template "part" .}}`,
		"templates/part.gotmpl": `{{define "part"}}<p>{{.Title}}</p>{{end}}`,
	})
	idx, err := buildIndex(root, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	if idx.PackagesLoaded == 0 {
		t.Fatalf("package did not load: %v", idx.LoadErrors)
	}
	page := filepath.Join(root, "templates", "page.gotmpl")
	var found *TemplateSet
	for _, set := range idx.Sets {
		t.Logf("set files=%v complete=%v funcs=%v", set.Files, set.Complete, funcNames(set.Funcs))
		if containsPath(set.Files, page) && !strings.HasPrefix(set.ID, "singleton:") {
			found = set
		}
	}
	if found == nil {
		t.Fatalf("ParseFS set not discovered: sites=%v errors=%v", idx.SetsByFile[page], idx.LoadErrors)
	}
	if !found.Complete || len(found.Files) != 2 {
		t.Fatalf("ParseFS set incomplete: %+v", found)
	}
	if found.Funcs["upper"] == nil {
		t.Fatalf("FuncMap upper missing: %v", funcNames(found.Funcs))
	}
	text, _ := os.ReadFile(page)
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(baseSettings()), State: "ready", Index: idx, started: true}
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Code == "template/undefined" || d.Code == "template/undefined-function" {
			t.Errorf("unexpected undefined diagnostic: %+v", d)
		}
	}
}

func funcNames(funcs map[string]*FuncInfo) []string {
	var names []string
	for n := range funcs {
		names = append(names, n)
	}
	return names
}

func TestConfigTemplateSetAndDataTypeOverrides(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ User struct{ Name string } }

func main() {
	path := "page.gotmpl"
	tmpl := template.Must(template.ParseFiles(path))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": `<p>{{.User.}}</p>`,
	})
	settings := baseSettings()
	settings.TemplateSets = []protocol.TemplateSetOverride{{Files: []string{"page.gotmpl"}, DataType: "PageData"}}
	idx, err := buildIndex(root, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	text, _ := os.ReadFile(page)
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	// Override set is complete; dynamic discovered set should not cause false undefined errors.
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Code == "template/undefined" || d.Code == "template/undefined-function" {
			t.Errorf("unexpected diagnostic: %+v", d)
		}
	}
	site := chooseSite(idx.SitesByFile[page], page)
	if site == nil || site.RootType == nil || !strings.Contains(typeString(site.RootType), "PageData") {
		t.Fatalf("override root type not applied: %+v", site)
	}
	res := m.Complete(fileURI(page), string(text), posAt(t, string(text), "{{.User.}}", len("{{.User.")))
	if res.Status != "ok" || len(res.Items) != 1 || res.Items[0].Label != "Name" {
		t.Fatalf("completion with override failed: %+v", res)
	}
}

func TestDataTypeOnlyOverride(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ User struct{ Name string } }

func main() {
	name := os.Args[1]
	tmpl := template.Must(template.ParseFiles(name))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": `<p>{{.User.}}</p>{{template "missing" .}}`,
	})
	settings := baseSettings()
	settings.DataTypes = map[string]string{"page.gotmpl": "PageData"}
	cfg := configFromSettings(settings)
	idx, err := buildIndex(root, cfg)
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	text, _ := os.ReadFile(page)
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx, started: true}
	res := m.Complete(fileURI(page), string(text), posAt(t, string(text), "{{.User.}}", len("{{.User.")))
	if res.Status != "ok" || len(res.Items) != 1 || res.Items[0].Label != "Name" {
		t.Fatalf("dataTypes override completion failed: %+v", res)
	}
	// A dataTypes-only override is a type hint, not a complete template set, so
	// undefined-template diagnostics must stay suppressed.
	for _, d := range m.Diagnostics(fileURI(page), string(text)).Diagnostics {
		if d.Code == "template/undefined" {
			t.Fatalf("dataTypes-only override must not mark set complete: %+v", d)
		}
	}
}

func TestFormatTemplate(t *testing.T) {
	input := "<div>\n<p>\n{{if .Active}}\n<span>{{.Title}}</span>\n{{end}}\n</p>\n</div>\n"
	res := FormatTemplate(input, protocol.FormatOptions{TabWidth: 2})
	if !res.Changed {
		t.Fatalf("expected formatting changes: %+v", res)
	}
	want := "<div>\n  <p>\n    {{if .Active}}\n      <span>{{.Title}}</span>\n    {{end}}\n  </p>\n</div>\n"
	if res.Text != want {
		t.Fatalf("formatted text mismatch:\n--- got ---\n%s\n--- want ---\n%s", res.Text, want)
	}
	again := FormatTemplate(res.Text, protocol.FormatOptions{TabWidth: 2})
	if again.Changed || again.Text != res.Text {
		t.Fatalf("formatter is not idempotent: %+v", again)
	}
	if !actionsPreservedForTest(input, res.Text) {
		t.Fatalf("actions changed by formatter")
	}
	// CRLF preserved.
	crlfIn := "<div>\r\n<p>{{.Title}}</p>\r\n</div>\r\n"
	crlfOut := FormatTemplate(crlfIn, protocol.FormatOptions{TabWidth: 2})
	if !strings.Contains(crlfOut.Text, "\r\n") || strings.Contains(strings.ReplaceAll(crlfOut.Text, "\r\n", ""), "\n") {
		t.Fatalf("CRLF not preserved: %q", crlfOut.Text)
	}
	// Raw blocks untouched.
	rawIn := "<div>\n<script>\nconst x = 1;\n   const y = 2;\n</script>\n</div>\n"
	rawOut := FormatTemplate(rawIn, protocol.FormatOptions{TabWidth: 2})
	if !strings.Contains(rawOut.Text, "const x = 1;\n   const y = 2;") {
		t.Fatalf("raw script body changed: %q", rawOut.Text)
	}
	// Parse errors produce no edit.
	bad := "<div>{{.Title}</div>"
	badOut := FormatTemplate(bad, protocol.FormatOptions{TabWidth: 2})
	if badOut.Changed || badOut.Reason != "parse-error" {
		t.Fatalf("parse-error format should be a no-op: %+v", badOut)
	}
}

func TestFormatSingleLineRawElementsPreserveDepth(t *testing.T) {
	input := "<div>\n<section>\n<script>const x = 1;</script>\n<pre>  raw  </pre>\n<p>hi</p>\n</section>\n</div>\n"
	want := "<div>\n  <section>\n    <script>const x = 1;</script>\n    <pre>  raw  </pre>\n    <p>hi</p>\n  </section>\n</div>\n"
	res := FormatTemplate(input, protocol.FormatOptions{TabWidth: 2})
	if res.Text != want {
		t.Fatalf("formatted text mismatch:\n--- got ---\n%s--- want ---\n%s", res.Text, want)
	}
	if !actionsPreservedForTest(input, res.Text) {
		t.Fatalf("actions changed by formatter")
	}
	again := FormatTemplate(res.Text, protocol.FormatOptions{TabWidth: 2})
	if again.Changed || again.Text != res.Text {
		t.Fatalf("formatter is not idempotent: %+v", again)
	}
}

func TestFormatTemplateProperty(t *testing.T) {
	fragments := []string{
		`<div>`, `</div>`, `<p class="{{if .A}}x{{end}}">`, `{{if .A}}`, `{{else}}`, `{{end}}`,
		`{{.Title}}`, `{{/* note */}}`, `<script>const x = 1;</script>`, `<pre>  raw  </pre>`,
		`<span>ok</span>`, `plain text`,
	}
	var seed uint32 = 0x12345678
	rand := func() float64 {
		seed = seed*1664525 + 1013904223
		return float64(seed) / 4294967296
	}
	pick := func() string {
		return fragments[int(rand()*float64(len(fragments)))]
	}
	for iter := 0; iter < 80; iter++ {
		eol := "\n"
		if iter%2 == 1 {
			eol = "\r\n"
		}
		count := 3 + int(rand()*8)
		parts := make([]string, 0, count)
		for i := 0; i < count; i++ {
			parts = append(parts, pick())
		}
		input := strings.Join(parts, eol)
		res := FormatTemplate(input, protocol.FormatOptions{TabWidth: 2})
		if res.Reason == "parse-error" {
			if res.Changed || res.Text != input {
				t.Fatalf("parse-error format changed input: %q -> %+v", input, res)
			}
			continue
		}
		if !actionsPreservedForTest(input, res.Text) {
			t.Fatalf("formatter changed actions:\nbefore=%q\nafter=%q", input, res.Text)
		}
		again := FormatTemplate(res.Text, protocol.FormatOptions{TabWidth: 2})
		if again.Changed || again.Text != res.Text {
			t.Fatalf("formatter is not idempotent:\ninput=%q\nonce=%q\ntwice=%q", input, res.Text, again.Text)
		}
		if strings.Contains(input, "\r\n") && strings.Contains(strings.ReplaceAll(res.Text, "\r\n", ""), "\n") {
			t.Fatalf("formatter lost CRLF line endings: %q", res.Text)
		}
	}
}

func actionsPreservedForTest(before, after string) bool {
	a := scan.Parse(before).Actions
	b := scan.Parse(after).Actions
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].Raw != b[i].Raw {
			return false
		}
	}
	return true
}

func TestIndexingWorkspaceDegradesFast(t *testing.T) {
	root := fixtureRoot(t)
	page := filepath.Join(root, "page.gotmpl")
	textBytes, err := os.ReadFile(page)
	if err != nil {
		t.Fatal(err)
	}
	text := string(textBytes)
	m := NewManager(nil)
	// Simulate a cold workspace whose background index is still running.
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(baseSettings()), State: "indexing", started: true, generation: 1, Index: nil}
	start := time.Now()
	res := m.Complete(fileURI(page), text, posAt(t, text, ".User.}}", len(".User.")))
	elapsed := time.Since(start)
	if elapsed > 100*time.Millisecond {
		t.Fatalf("cold completion blocked for %s", elapsed)
	}
	if res.Status != "indexing" || !res.Indexing {
		t.Fatalf("expected fast degraded indexing status, got %+v", res)
	}
	if len(res.Items) != 0 {
		t.Fatalf("cold degraded completion must not fabricate items: %+v", res.Items)
	}
	hover := m.Hover(fileURI(page), text, posAt(t, text, "{{upper .User.Name}}", len("{{upper")))
	if hover.Status != "indexing" || !hover.Indexing {
		t.Fatalf("expected indexing hover status, got %+v", hover)
	}
	diags := m.Diagnostics(fileURI(page), "<h1>{{.Title}</h1>")
	if !diags.Indexing || len(diags.Diagnostics) == 0 {
		t.Fatalf("expected parse diagnostics with indexing=true, got %+v", diags)
	}
}

func TestScopedCandidateScanAndWorkspaceRootRelativePaths(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"cmd/app/main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Name string }

func main() {
	tmpl := template.Must(template.ParseFiles("templates/page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, Data{})
}
`,
		"pkg/noop/noop.go":      "package noop\n\nfunc Nop() {}\n",
		"templates/page.gotmpl": "<p>{{.Name}}</p>",
	})
	idx, err := buildIndex(root, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	if len(idx.CandidateDirs) != 1 || idx.CandidateDirs[0] != "cmd/app" {
		t.Fatalf("candidate dirs = %v, want [cmd/app]", idx.CandidateDirs)
	}
	if idx.PackagesLoaded != 1 {
		t.Fatalf("loaded %d packages, want only the candidate package", idx.PackagesLoaded)
	}
	page := filepath.Join(root, "templates", "page.gotmpl")
	found := false
	for _, set := range idx.Sets {
		if containsPath(set.Files, page) && !strings.HasPrefix(set.ID, "singleton:") {
			found = true
			if !set.Complete {
				t.Fatalf("set should be complete: %+v", set)
			}
		}
	}
	if !found {
		t.Fatalf("workspace-root-relative template not discovered: sets=%v", idx.Sets)
	}
}

func TestNearestModuleRootFallsBackToStartingDirectory(t *testing.T) {
	root := t.TempDir()
	standalone := filepath.Join(root, "standalone")
	if err := os.MkdirAll(standalone, 0o755); err != nil {
		t.Fatal(err)
	}
	// Avoid false failures on hosts that happen to have a go.mod above TempDir.
	for dir := root; ; dir = filepath.Dir(dir) {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			t.Skipf("go.mod found above test temp directory at %s", dir)
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
	}
	if got := nearestModuleRoot(standalone); got != standalone {
		t.Fatalf("nearestModuleRoot(%q) = %q, want starting directory", standalone, got)
	}
	m := NewManager(nil)
	ws := m.workspaceForFile(filepath.Join(standalone, "page.gotmpl"))
	if ws.Root != standalone {
		t.Fatalf("workspace root = %q, want %q", ws.Root, standalone)
	}
	m.mu.Lock()
	if ws.cancel != nil {
		ws.cancel()
	}
	m.mu.Unlock()
}

func TestCompleteBeforeActionContentDoesNotPanic(t *testing.T) {
	m := NewManager(nil)
	for _, tc := range []struct {
		text      string
		character int
	}{
		{"{{.User.}}", 1},
		{"{{- .User.}}", 2},
	} {
		res := m.Complete("file:///tmp/x.gotmpl", tc.text, protocol.Position{Line: 0, Character: tc.character})
		if res.Status != "unsupported" {
			t.Fatalf("%q @ %d: status = %q, want unsupported (%s)", tc.text, tc.character, res.Status, res.Reason)
		}
		if len(res.Items) != 0 {
			t.Fatalf("%q @ %d: expected no items, got %+v", tc.text, tc.character, res.Items)
		}
	}
}

func posAt(t *testing.T, text, needle string, extra int) protocol.Position {
	t.Helper()
	idx := strings.Index(text, needle)
	if idx < 0 {
		t.Fatalf("needle not found: %q", needle)
	}
	p := position.NewIndex(text).PositionAt(idx + extra)
	return protocol.Position{Line: p.Line, Character: p.Character}
}
