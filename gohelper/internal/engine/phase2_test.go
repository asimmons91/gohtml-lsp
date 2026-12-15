package engine

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"gohtml-lsp/gohelper/internal/protocol"
)

func completionResultAt(t *testing.T, m *Manager, file, text string, offset int) protocol.CompletionResult {
	t.Helper()
	res := m.Complete(fileURI(file), text, flowPos(text, offset))
	if res.Status != "ok" {
		t.Fatalf("completion @ %d status=%q reason=%q", offset, res.Status, res.Reason)
	}
	return res
}

func TestPhase2CompletionCategoriesAndSignatureHelp(t *testing.T) {
	pageText := strings.Join([]string{
		`{{template "card" .}}`,
		`{{$role := .User.Role}}{{$role}}`,
		`{{upper .User.Name}}`,
		`{{printf "%s" .User.Name}}`,
		`{{define "card"}}<article>{{.User.Name}}</article>{{end}}`,
	}, "\n")
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
	"strings"
)

type User struct{ Name, Role string }
type PageData struct{ User User }

func main() {
	tmpl := template.Must(template.New("page").Funcs(template.FuncMap{"upper": strings.ToUpper}).ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")

	// Template-name string completion.
	off := strings.Index(pageText, `{{template "card"`) + len(`{{template "ca`)
	res := completionResultAt(t, m, pageFile, pageText, off)
	if !hasAllLabels(labelsOf(res.Items), "card") {
		t.Fatalf("template-name completions = %+v", res.Items)
	}

	// Lexical variable completion and type detail.
	off = strings.Index(pageText, "{{$role}}") + len("{{$ro")
	res = completionResultAt(t, m, pageFile, pageText, off)
	if !hasAllLabels(labelsOf(res.Items), "$role") {
		t.Fatalf("variable completions = %+v", res.Items)
	}
	for _, item := range res.Items {
		if item.Label == "$role" && item.Detail != "string" {
			t.Fatalf("$role detail = %q, want string", item.Detail)
		}
	}

	// FuncMap and builtin function completion.
	off = strings.Index(pageText, "{{upper") + len("{{up")
	res = completionResultAt(t, m, pageFile, pageText, off)
	if !hasAllLabels(labelsOf(res.Items), "upper") {
		t.Fatalf("function completions = %+v", res.Items)
	}

	// Dot completion inside a function call argument.
	off = strings.Index(pageText, `{{printf "%s" .User.Name}}`) + len(`{{printf "%s" .User.`)
	res = completionResultAt(t, m, pageFile, pageText, off)
	if !hasAllLabels(labelsOf(res.Items), "Name", "Role") {
		t.Fatalf("call-arg dot completions = %+v", res.Items)
	}

	// Keyword completion at the start of an expression action.
	off = strings.Index(pageText, "{{define") + len("{{de")
	res = completionResultAt(t, m, pageFile, pageText, off)
	if !hasAllLabels(labelsOf(res.Items), "define") {
		t.Fatalf("keyword completions = %+v", res.Items)
	}

	// Signature help for FuncMap and builtin.
	off = strings.Index(pageText, `{{printf "%s" .User.Name}}`) + len(`{{printf `)
	sig := m.SignatureHelp(fileURI(pageFile), pageText, flowPos(pageText, off))
	if sig.Status != "ok" || len(sig.Signatures) == 0 || !strings.Contains(sig.Signatures[0].Label, "printf") || sig.ActiveParameter != 0 {
		t.Fatalf("printf signature help = %+v", sig)
	}
	off = strings.Index(pageText, "{{upper .User.Name}}") + len("{{upper ")
	sig = m.SignatureHelp(fileURI(pageFile), pageText, flowPos(pageText, off))
	if sig.Status != "ok" || len(sig.Signatures) == 0 || !strings.Contains(sig.Signatures[0].Label, "upper") {
		t.Fatalf("upper signature help = %+v", sig)
	}
}

func TestPhase2ReferencesRenameSymbolsFoldingLinksAndCodeActions(t *testing.T) {
	pageText := `{{template "card" .}}`
	partialsText := `{{define "card"}}<article>{{.Name}}</article>{{end}}{{define "other"}}<p>other</p>{{end}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
	"strings"
)

type PageData struct{ Name string }

func main() {
	tmpl := template.Must(template.New("page").Funcs(template.FuncMap{"upper": strings.ToUpper}).ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl":     pageText,
		"partials.gotmpl": partialsText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	partialsFile := filepath.Join(root, "partials.gotmpl")

	callOff := strings.Index(pageText, `"card"`) + 2
	refs := m.References(fileURI(pageFile), pageText, flowPos(pageText, callOff), true)
	if refs.Status != "ok" || len(refs.Locations) < 2 {
		t.Fatalf("template references = %+v", refs)
	}
	prep := m.PrepareRename(fileURI(pageFile), pageText, flowPos(pageText, callOff))
	if prep.Status != "ok" || prep.Placeholder != "card" {
		t.Fatalf("prepare rename = %+v", prep)
	}
	rename := m.Rename(fileURI(pageFile), pageText, flowPos(pageText, callOff), "panel")
	if rename.Status != "ok" || len(rename.Edits) != 2 {
		t.Fatalf("rename template = %+v", rename)
	}
	for _, edit := range rename.Edits {
		if edit.NewText != "panel" {
			t.Fatalf("rename edit newText = %q", edit.NewText)
		}
	}
	// Conflict: renaming card to an existing duplicate/target name fails.
	conflict := m.Rename(fileURI(pageFile), pageText, flowPos(pageText, callOff), "other")
	if conflict.Status == "ok" {
		t.Fatalf("renaming to an existing template name should be refused: %+v", conflict)
	}

	// Variable references/rename in one file.
	varPage := `{{$x := .Name}}{{$x}} {{with .Name}}{{$x}}{{end}}`
	varRoot, vm := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Name string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": varPage,
	})
	varFile := filepath.Join(varRoot, "page.gotmpl")
	varOff := strings.LastIndex(varPage, "{{$x}}") + len("{{$x")
	refs = vm.References(fileURI(varFile), varPage, flowPos(varPage, varOff), true)
	if refs.Status != "ok" || len(refs.Locations) < 2 {
		t.Fatalf("variable references = %+v", refs)
	}
	rename = vm.Rename(fileURI(varFile), varPage, flowPos(varPage, varOff), "$renamed")
	if rename.Status != "ok" || len(rename.Edits) == 0 {
		t.Fatalf("variable rename = %+v", rename)
	}
	for _, edit := range rename.Edits {
		if edit.NewText != "$renamed" {
			t.Fatalf("variable edit = %+v", edit)
		}
	}

	// FuncMap references and rename only edit templates, never Go source.
	fnPage := `{{upper .Name}} {{upper .Name}}`
	fnRoot, fm := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
	"strings"
)

type PageData struct{ Name string }

func main() {
	tmpl := template.Must(template.New("page").Funcs(template.FuncMap{"upper": strings.ToUpper}).ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": fnPage,
	})
	fnFile := filepath.Join(fnRoot, "page.gotmpl")
	fnOff := strings.Index(fnPage, "{{upper") + len("{{up")
	fnRefs := fm.References(fileURI(fnFile), fnPage, flowPos(fnPage, fnOff), true)
	if fnRefs.Status != "ok" || len(fnRefs.Locations) < 2 {
		t.Fatalf("function references = %+v", fnRefs)
	}
	templateRefCount := 0
	for _, loc := range fnRefs.Locations {
		if strings.HasSuffix(loc.Uri, "page.gotmpl") {
			templateRefCount++
		}
	}
	if templateRefCount < 2 {
		t.Fatalf("expected both template references, got %+v", fnRefs.Locations)
	}
	fnRename := fm.Rename(fileURI(fnFile), fnPage, flowPos(fnPage, fnOff), "shout")
	if fnRename.Status != "ok" || len(fnRename.Edits) != 2 {
		t.Fatalf("function rename = %+v", fnRename)
	}
	for _, edit := range fnRename.Edits {
		if strings.HasSuffix(edit.Uri, ".go") {
			t.Fatalf("function rename must not edit Go source: %+v", edit)
		}
	}

	// Symbols/folding/links on page and partials.
	syms := m.DocumentSymbols(fileURI(pageFile), pageText)
	if syms.Status != "ok" || len(syms.Symbols) == 0 {
		t.Fatalf("document symbols = %+v", syms)
	}
	psyms := m.DocumentSymbols(fileURI(partialsFile), partialsText)
	if psyms.Status != "ok" || len(psyms.Symbols) == 0 {
		t.Fatalf("partial document symbols = %+v", psyms)
	}
	foldText := "{{if .Name}}\n{{range .Name}}<span>{{.}}</span>{{end}}\n{{end}}"
	fold := m.FoldingRanges(fileURI(pageFile), foldText)
	if fold.Status != "ok" || len(fold.Ranges) == 0 {
		t.Fatalf("folding ranges = %+v", fold)
	}
	links := m.DocumentLinks(fileURI(pageFile), pageText)
	if links.Status != "ok" || len(links.Links) == 0 {
		t.Fatalf("document links = %+v", links)
	}

	// Missing association quick fix edits .gohtml-lsp.json.
	orphanText := `<p>{{.Title}}</p>`
	orphanRoot := writeTempProject(t, map[string]string{
		"go.mod":      "module example.com/orphan\n\ngo 1.25.0\n",
		"page.gotmpl": orphanText,
	})
	cfg := configFromSettings(baseSettings())
	idx, err := buildIndex(orphanRoot, cfg)
	if err != nil {
		t.Fatal(err)
	}
	om := NewManager(nil)
	om.workspaces[orphanRoot] = &workspace{Root: orphanRoot, Config: cfg, State: "ready", Index: idx, started: true}
	actions := om.CodeActions(fileURI(filepath.Join(orphanRoot, "page.gotmpl")), orphanText, protocol.Position{}, protocol.Position{})
	if actions.Status != "ok" || len(actions.Actions) == 0 || len(actions.Actions[0].Edits) == 0 {
		t.Fatalf("code actions = %+v", actions)
	}
	if !strings.HasSuffix(actions.Actions[0].Edits[0].Uri, ".gohtml-lsp.json") {
		t.Fatalf("code action should edit config file: %+v", actions.Actions[0].Edits)
	}
	// Go dot field remains read-only for rename.
	dotOff := strings.Index(partialsText, "{{.Name}}") + len("{{.N")
	fieldRename := m.Rename(fileURI(partialsFile), partialsText, flowPos(partialsText, dotOff), "X")
	if fieldRename.Status != "refused" {
		t.Fatalf("dot field rename should be refused: %+v", fieldRename)
	}
}

func TestPhase2DynamicDiscoveryWrappersAndStaticStrings(t *testing.T) {
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"fmt"
	"html/template"
	"os"
	"strings"
)

type PageData struct{ Title, Email string }

const dir = "templates"
var pageFile = dir + "/" + "page.gotmpl"
var files = map[string]string{"home": fmt.Sprintf("%s/%s", dir, "page.gotmpl")}

func loadTemplate(name string) *template.Template {
	return template.Must(template.New("page").Funcs(template.FuncMap{"upper": strings.ToUpper}).ParseFiles(name))
}

func renderTemplate(w *os.File, name string, data any) {
	tmpl := loadTemplate(name)
	_ = tmpl.Execute(w, data)
}

func main() {
	renderTemplate(os.Stdout, files["home"], PageData{})
	_ = pageFile
}
`,
		"templates/page.gotmpl": `<h1>{{.Title}}</h1>{{upper .Email}}`,
	})
	settings := baseSettings()
	idx, err := buildIndex(root, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "templates", "page.gotmpl")
	var found *TemplateSet
	for _, set := range idx.Sets {
		if containsPath(set.Files, page) && !strings.HasPrefix(set.ID, "singleton:") {
			found = set
		}
	}
	if found == nil || !found.Complete {
		for _, set := range idx.Sets {
			t.Logf("set id=%q files=%v complete=%v sites=%d", set.ID, set.Files, set.Complete, len(set.Sites))
		}
		t.Logf("sitesByFile=%v candidates=%v loaded=%d rawSites=%d", idx.SitesByFile, idx.CandidateDirs, idx.PackagesLoaded, len(idx.sites))
		t.Fatalf("wrapper/static string discovery failed: sets=%+v errors=%v", idx.Sets, idx.LoadErrors)
	}
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	text, _ := os.ReadFile(page)
	off := strings.Index(string(text), "{{.Title}}") + len("{{.")
	res := m.Complete(fileURI(page), string(text), flowPos(string(text), off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Title", "Email") {
		t.Fatalf("wrapper discovered completion = %+v", res)
	}
	// ParseGlob through helper wrapper/factory.
	root2 := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Title string }

func load() (*template.Template, error) {
	return template.ParseGlob("templates/*.gotmpl")
}

func main() {
	tmpl, err := load()
	if err != nil { panic(err) }
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"templates/page.gotmpl": `<h1>{{.Title}}</h1>`,
	})
	idx2, err := buildIndex(root2, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	page2 := filepath.Join(root2, "templates", "page.gotmpl")
	if idx2.SitesByFile[page2] == nil {
		t.Fatalf("factory ParseGlob not discovered: %+v", idx2.Sets)
	}
}

func TestPhase2CustomDelimitersConfigAndDiscovered(t *testing.T) {
	pageText := `[[with .User]]<span>[[.]]</span>[[end]]`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type User struct{ Name string }
type PageData struct{ User User }

func main() {
	tmpl := template.Must(template.New("page").Delims("[[", "]]").ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	off := strings.Index(pageText, "[[.]]") + len("[[.")
	res := m.Complete(fileURI(pageFile), pageText, flowPos(pageText, off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Name") {
		t.Fatalf("discovered custom delimiter completion = %+v", res)
	}
	formatted := m.Format(fileURI(pageFile), "<div>\n[[if .User]]\n<p>[[.User.Name]]</p>\n[[end]]\n</div>\n", protocol.FormatOptions{TabWidth: 2}, nil)
	if !formatted.Changed || strings.Contains(formatted.Text, "  [[if") == false {
		t.Fatalf("custom delimiter format = %+v", formatted)
	}
	// Configured delimiters override inferred/default parsing.
	settings := baseSettings()
	settings.Delimiters = &protocol.Delimiters{Left: "<<", Right: ">>"}
	settings.TemplateExtensions = []string{".gotmpl", ".tmpl"}
	root2 := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Title string }

func main() {
	tmpl := template.Must(template.New("page").Delims("<<", ">>").ParseFiles("page.tmpl"))
	_ = tmpl.Execute(os.Stdout, Data{})
}
`,
		"page.tmpl": `<<.Title>>`,
	})
	idx, err := buildIndex(root2, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	page2 := filepath.Join(root2, "page.tmpl")
	m2 := NewManager(nil)
	m2.workspaces[root2] = &workspace{Root: root2, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	text := `<<.Title>>`
	res = m2.Complete(fileURI(page2), text, flowPos(text, len("<<.")))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Title") {
		t.Fatalf("configured custom delimiter completion = %+v", res)
	}
	diags := m2.Diagnostics(fileURI(page2), text)
	for _, d := range diags.Diagnostics {
		if d.Code == "template/parse" {
			t.Fatalf("custom delimiter config produced parse diagnostic: %+v", d)
		}
	}
}

func TestPhase2FrameworkAdapters(t *testing.T) {
	settings := baseSettings()
	settings.TemplateExtensions = []string{".html", ".gotmpl"}

	// Gin adapter.
	ginRoot := writeTempProject(t, map[string]string{
		"go.mod":         "module example.com/ginapp\n\ngo 1.25.0\n\nrequire github.com/gin-gonic/gin v0.0.0\nreplace github.com/gin-gonic/gin => ./stubgin\n",
		"stubgin/go.mod": "module github.com/gin-gonic/gin\n\ngo 1.25.0\n",
		"stubgin/gin.go": `package gin
type Context struct{}
func (c *Context) HTML(code int, name string, obj any) {}
type Engine struct{}
func (e *Engine) LoadHTMLGlob(pattern string) {}
`,
		"main.go": `package main

import "github.com/gin-gonic/gin"

type PageData struct{ Title string }

func handler(c *gin.Context) { c.HTML(200, "index.html", PageData{}) }

func main() {
	e := &gin.Engine{}
	e.LoadHTMLGlob("templates/*.html")
	_ = handler
}
`,
		"templates/index.html": `<h1>{{.Title}}</h1>{{template "part" .}}`,
		"templates/part.html":  `{{define "part"}}<p>{{.Title}}</p>{{end}}`,
	})
	idx, err := buildIndex(ginRoot, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	indexFile := filepath.Join(ginRoot, "templates", "index.html")
	m := NewManager(nil)
	m.workspaces[ginRoot] = &workspace{Root: ginRoot, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	text, _ := os.ReadFile(indexFile)
	off := strings.Index(string(text), "{{.Title}}") + len("{{.")
	res := m.Complete(fileURI(indexFile), string(text), flowPos(string(text), off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Title") {
		t.Fatalf("gin adapter completion = %+v; sets=%+v errors=%v", res, setSummaries(idx), idx.LoadErrors)
	}

	// Echo adapter.
	echoRoot := writeTempProject(t, map[string]string{
		"go.mod":          "module example.com/echoapp\n\ngo 1.25.0\n\nrequire github.com/labstack/echo/v4 v4.0.0\nreplace github.com/labstack/echo/v4 => ./stubecho\n",
		"stubecho/go.mod": "module github.com/labstack/echo/v4\n\ngo 1.25.0\n",
		"stubecho/echo.go": `package echo
type Context interface { Render(code int, name string, data any) error }
type Echo struct{}
func (e *Echo) Renderer(r any) {}
`,
		"main.go": `package main

import "github.com/labstack/echo/v4"

type HomeData struct{ Heading string }

func handler(c echo.Context) error { return c.Render(200, "home.html", HomeData{}) }

func main() {
	_ = echo.New
	_ = handler
}
`,
		"templates/home.html": `<h1>{{.Heading}}</h1>`,
	})
	idx, err = buildIndex(echoRoot, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	echoFile := filepath.Join(echoRoot, "templates", "home.html")
	m = NewManager(nil)
	m.workspaces[echoRoot] = &workspace{Root: echoRoot, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	text, _ = os.ReadFile(echoFile)
	off = strings.Index(string(text), "{{.Heading}}") + len("{{.")
	res = m.Complete(fileURI(echoFile), string(text), flowPos(string(text), off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Heading") {
		t.Fatalf("echo adapter completion = %+v; sets=%+v errors=%v", res, setSummaries(idx), idx.LoadErrors)
	}

	// Fiber adapter.
	fiberRoot := writeTempProject(t, map[string]string{
		"go.mod":           "module example.com/fiberapp\n\ngo 1.25.0\n\nrequire github.com/gofiber/fiber/v2 v2.0.0\nreplace github.com/gofiber/fiber/v2 => ./stubfiber\n",
		"stubfiber/go.mod": "module github.com/gofiber/fiber/v2\n\ngo 1.25.0\n",
		"stubfiber/fiber.go": `package fiber
type Ctx struct{}
func (c *Ctx) Render(view string, data any, bind ...any) error { return nil }
type App struct{}
func (a *App) Get(path string, handler any) {}
`,
		"main.go": `package main

import "github.com/gofiber/fiber/v2"

type CardData struct{ Label string }

func handler(c *fiber.Ctx) error { return c.Render("card", CardData{}) }

func main() { _ = handler }
`,
		"views/card.html": `<h1>{{.Label}}</h1>`,
	})
	idx, err = buildIndex(fiberRoot, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	fiberFile := filepath.Join(fiberRoot, "views", "card.html")
	m = NewManager(nil)
	m.workspaces[fiberRoot] = &workspace{Root: fiberRoot, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	text, _ = os.ReadFile(fiberFile)
	off = strings.Index(string(text), "{{.Label}}") + len("{{.")
	res = m.Complete(fileURI(fiberFile), string(text), flowPos(string(text), off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "Label") {
		t.Fatalf("fiber adapter completion = %+v; sets=%+v errors=%v", res, setSummaries(idx), idx.LoadErrors)
	}

	// Hugo adapter.
	hugoRoot := writeTempProject(t, map[string]string{
		"hugo.toml": "baseURL = 'https://example.org/'\n",
		"data.go": `package main

type HugoData struct{ SiteTitle string }
`,
		"layouts/_default/baseof.html": `<html><body><h1>{{.SiteTitle}}</h1>{{template "header" .}}</body></html>`,
		"layouts/partials/header.html": `{{define "header"}}<header>{{.SiteTitle}}</header>{{end}}`,
	})
	hugoSettings := settings
	hugoSettings.Adapters = map[string]protocol.AdapterSettings{"hugo": {DataType: "HugoData"}}
	idx, err = buildIndex(hugoRoot, configFromSettings(hugoSettings))
	if err != nil {
		t.Fatal(err)
	}
	baseFile := filepath.Join(hugoRoot, "layouts", "_default", "baseof.html")
	m = NewManager(nil)
	m.workspaces[hugoRoot] = &workspace{Root: hugoRoot, Config: configFromSettings(hugoSettings), State: "ready", Index: idx, started: true}
	text, _ = os.ReadFile(baseFile)
	off = strings.Index(string(text), "{{.SiteTitle}}") + len("{{.")
	res = m.Complete(fileURI(baseFile), string(text), flowPos(string(text), off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "SiteTitle") {
		t.Fatalf("hugo adapter completion = %+v; sets=%+v errors=%v", res, setSummaries(idx), idx.LoadErrors)
	}
}

func setSummaries(idx *Index) []string {
	var out []string
	for _, set := range idx.Sets {
		out = append(out, set.ID+":"+strings.Join(set.Files, ","))
	}
	return out
}

func TestPhase2EscapingDiagnosticsAndSeverity(t *testing.T) {
	pageText := `<div title="unterminated>`
	root, m := readyFlowManager(t, map[string]string{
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
		"page.gotmpl": "<div>{{.Title}}</div>",
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	diags := m.Diagnostics(fileURI(pageFile), pageText)
	found := false
	for _, d := range diags.Diagnostics {
		if d.Code == "template/context/end-context" {
			found = true
			if d.Severity != 2 {
				t.Fatalf("default escaping severity = %d, want warning 2", d.Severity)
			}
		}
	}
	if !found {
		t.Fatalf("expected escaping diagnostic, got %+v", diags.Diagnostics)
	}
	cfg := configFromSettings(baseSettings())
	cfg.EscapingDiagnosticSeverity = "error"
	idx, _ := buildIndex(root, cfg)
	m2 := NewManager(nil)
	m2.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx, started: true}
	for _, d := range m2.Diagnostics(fileURI(pageFile), pageText).Diagnostics {
		if d.Code == "template/context/end-context" && d.Severity != 1 {
			t.Fatalf("escaping error severity = %d, want 1", d.Severity)
		}
	}
	clean := m2.Diagnostics(fileURI(pageFile), "<div>{{.Title}}</div>")
	if len(clean.Diagnostics) != 0 {
		t.Fatalf("clean template produced diagnostics: %+v", clean.Diagnostics)
	}
}

func labelsOf(items []protocol.CompletionItem) []string {
	out := make([]string, 0, len(items))
	for _, item := range items {
		out = append(out, item.Label)
	}
	return out
}

func TestPhase2EscapingCustomDelimitersBranchesAndRanges(t *testing.T) {
	text := "<div>[[if .Flag]]<a href=\"[[else]]<a title=\"[[end]]\"[[.Title]]"
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Data struct{ Flag bool; Title string }

func main() {
	tmpl := template.Must(template.New("page").Delims("[[", "]]").ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, Data{})
}
`,
		"page.gotmpl": "<div>[[.Title]]</div>",
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	diags := m.Diagnostics(fileURI(pageFile), text)
	foundContext := false
	for _, d := range diags.Diagnostics {
		if strings.HasPrefix(d.Code, "template/context/") {
			foundContext = true
		}
	}
	if !foundContext {
		t.Fatalf("custom delimiter branch mismatch should produce escaping diagnostic: %+v", diags.Diagnostics)
	}
	// UTF-16 mapping for CRLF/emoji documents.
	unicodeText := "<div title=\"unterminated>\r\n<p>😀 日本語</p>"
	diags = m.Diagnostics(fileURI(pageFile), unicodeText)
	for _, d := range diags.Diagnostics {
		if strings.HasPrefix(d.Code, "template/context/") && (d.Range.Start.Line < 0 || d.Range.Start.Character < 0) {
			t.Fatalf("invalid UTF-16 escaping range: %+v", d)
		}
	}
}

func TestPhase2WarmCompletionLatencyAndNoReload(t *testing.T) {
	root := fixtureRoot(t)
	cfg := configFromSettings(baseSettings())
	idx, err := buildIndex(root, cfg)
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx, started: true}
	page := filepath.Join(root, "page.gotmpl")
	textBytes, err := os.ReadFile(page)
	if err != nil {
		t.Fatal(err)
	}
	text := string(textBytes)
	pos := posAt(t, text, ".User.}}", len(".User."))
	var samples []time.Duration
	for i := 0; i < 60; i++ {
		start := time.Now()
		res := m.Complete(fileURI(page), text, pos)
		elapsed := time.Since(start)
		if res.Status != "ok" || len(res.Items) == 0 {
			t.Fatalf("warm completion failed: %+v", res)
		}
		if i >= 10 {
			samples = append(samples, elapsed)
		}
	}
	sort.Slice(samples, func(i, j int) bool { return samples[i] < samples[j] })
	p95 := samples[int(float64(len(samples))*0.95)-1]
	if p95 >= 100*time.Millisecond {
		t.Fatalf("warm completion p95 = %s, target < 100ms", p95)
	}
	t.Logf("warm completion p95 = %s over %d samples", p95, len(samples))
}

func TestPhase2ConfigOverridePrecedenceAndAdapterStatus(t *testing.T) {
	pageText := `<p>{{.Title}}</p>`
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Discovered struct{ Title string }
type Overridden struct{ OverrideField string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, Discovered{})
}
`,
		"page.gotmpl": pageText,
	})
	settings := baseSettings()
	settings.TemplateSets = []protocol.TemplateSetOverride{{Files: []string{"page.gotmpl"}, DataType: "Overridden"}}
	idx, err := buildIndex(root, configFromSettings(settings))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "page.gotmpl")
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(settings), State: "ready", Index: idx, started: true}
	off := strings.Index(pageText, "{{.Title}}") + len("{{.")
	res := m.Complete(fileURI(page), pageText, flowPos(pageText, off))
	if res.Status != "ok" || !hasAllLabels(labelsOf(res.Items), "OverrideField") || hasAllLabels(labelsOf(res.Items), "Title") {
		t.Fatalf("config override should take precedence over discovered root type: %+v", res)
	}

	// Ambiguous Hugo themes report a partial reason and stay conservative.
	ambiguousRoot := writeTempProject(t, map[string]string{
		"hugo.toml":                     "baseURL = 'https://example.org/'\n",
		"themes/one/layouts/index.html": `<h1>{{.Title}}</h1>`,
		"themes/two/layouts/index.html": `<h1>{{.Title}}</h1>`,
	})
	idx2, err := buildIndex(ambiguousRoot, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	status := idx2.AdapterStatus["hugo"]
	if !strings.Contains(status, "partial") || !strings.Contains(status, "multiple Hugo theme") {
		t.Fatalf("ambiguous Hugo status = %q", status)
	}
	for _, set := range idx2.Sets {
		if strings.HasPrefix(set.ID, "singleton:") && containsPath(set.Files, filepath.Join(ambiguousRoot, "themes", "one", "layouts", "index.html")) {
			t.Fatalf("ambiguous adapter should degrade to config/singleton without guessing: %+v", set)
		}
	}
}

func TestPhase2DynamicParseFSSuppressesCompletenessDiagnostics(t *testing.T) {
	pageText := `{{.Title}}{{template "missing" .}}{{maybeDynamic .}}`
	root := writeTempProject(t, map[string]string{
		"main.go": `package main

import (
	"embed"
	"html/template"
	"os"
)

//go:embed templates
var templates embed.FS

type PageData struct{ Title string }

func main() {
	pattern := os.Args[1]
	tmpl := template.Must(template.New("x").ParseFS(templates, pattern))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"templates/page.gotmpl": pageText,
	})
	idx, err := buildIndex(root, configFromSettings(baseSettings()))
	if err != nil {
		t.Fatal(err)
	}
	page := filepath.Join(root, "templates", "page.gotmpl")
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: configFromSettings(baseSettings()), State: "ready", Index: idx, started: true}
	for _, d := range m.Diagnostics(fileURI(page), pageText).Diagnostics {
		if d.Code == "template/undefined" || d.Code == "template/undefined-function" || d.Code == "template/context/no-such-template" {
			t.Fatalf("dynamic ParseFS must suppress completeness diagnostics: %+v", d)
		}
	}
}

func TestPhase2DotTypePolicyPointersEmbeddedAliasesInterfacesMaps(t *testing.T) {
	pageText := `{{with .Doc}}{{.BaseField}}{{.Name}}{{.Greet}}{{end}}{{with .Alias}}{{.AliasField}}{{end}}{{with .Any}}{{.DynamicField}}{{end}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Base struct{ BaseField string }
type Doc struct {
	*Base
	Name string
}
func (d *Doc) Greet() string { return d.Name }
type AliasTarget struct{ AliasField string }
type Alias = AliasTarget
type Greeter interface{ Greet() string }
type PageData struct {
	Doc *Doc
	Alias Alias
	Any map[string]string
	Greeter Greeter
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	docOff := strings.Index(pageText, "{{.Name}}") + len("{{.")
	res := completionResultAt(t, m, pageFile, pageText, docOff)
	if !hasAllLabels(labelsOf(res.Items), "Name", "Greet") {
		t.Fatalf("pointer/embedded/method completion = %+v", res.Items)
	}
	aliasOff := strings.Index(pageText, "{{.AliasField}}") + len("{{.")
	res = completionResultAt(t, m, pageFile, pageText, aliasOff)
	if !hasAllLabels(labelsOf(res.Items), "AliasField") {
		t.Fatalf("alias completion = %+v", res.Items)
	}
	anyOff := strings.Index(pageText, "{{.DynamicField}}") + len("{{.")
	res = m.Complete(fileURI(pageFile), pageText, flowPos(pageText, anyOff))
	if len(res.Items) != 0 {
		t.Fatalf("dynamic map should not fabricate fields: %+v", res)
	}
	greeterText := `{{with .Greeter}}{{.}}{{end}}`
	greeterPage := filepath.Join(root, "greeter.gotmpl")
	greeterRoot, gm := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type Greeter interface{ Greet() string }
type PageData struct{ Greeter Greeter }

func main() {
	tmpl := template.Must(template.ParseFiles("greeter.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"greeter.gotmpl": greeterText,
	})
	greeterPage = filepath.Join(greeterRoot, "greeter.gotmpl")
	gmOff := strings.Index(greeterText, "{{.}}") + len("{{.")
	res = completionResultAt(t, gm, greeterPage, greeterText, gmOff)
	if len(res.Items) != 1 || res.Items[0].Label != "Greet" {
		t.Fatalf("interface should expose methods only: %+v", res.Items)
	}
	_ = pageFile
}

func TestPhase2CustomDelimiterSymbolsFoldingAndLinks(t *testing.T) {
	pageText := `[[template "card" .]]`
	partialsText := "[[define \"card\"]]\n[[if .Name]]\n<p>[[.Name]]</p>\n[[end]]\n[[end]]"
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Name string }

func main() {
	tmpl := template.Must(template.New("page").Delims("[[", "]]").ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl":     pageText,
		"partials.gotmpl": partialsText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	partialsFile := filepath.Join(root, "partials.gotmpl")
	syms := m.DocumentSymbols(fileURI(partialsFile), partialsText)
	foundCard := false
	for _, s := range syms.Symbols {
		if s.Name == "card" {
			foundCard = true
		}
	}
	if syms.Status != "ok" || !foundCard {
		t.Fatalf("custom delimiter symbols = %+v", syms)
	}
	folding := m.FoldingRanges(fileURI(partialsFile), partialsText)
	if folding.Status != "ok" || len(folding.Ranges) < 2 {
		t.Fatalf("custom delimiter folding = %+v", folding)
	}
	links := m.DocumentLinks(fileURI(pageFile), pageText)
	if links.Status != "ok" || len(links.Links) == 0 || !strings.Contains(links.Links[0].Target, "partials.gotmpl") {
		t.Fatalf("custom delimiter links = %+v", links)
	}
}

func TestPhase2VariadicFuncMapSignatureLabel(t *testing.T) {
	pageText := `{{join "," "a" "b"}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
	"strings"
)

func join(sep string, parts ...string) string { return strings.Join(parts, sep) }

func main() {
	tmpl := template.Must(template.New("page").Funcs(template.FuncMap{"join": join}).ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, nil)
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	off := strings.Index(pageText, "{{join") + len("{{join ")
	sig := m.SignatureHelp(fileURI(pageFile), pageText, flowPos(pageText, off))
	if sig.Status != "ok" || len(sig.Signatures) == 0 {
		t.Fatalf("join signature help = %+v", sig)
	}
	label := sig.Signatures[0].Label
	if !strings.Contains(label, "parts ...string") || strings.Contains(label, "[]string") {
		t.Fatalf("variadic signature label = %q, want parts ...string", label)
	}
}
