package engine

import (
	"path/filepath"
	"strings"
	"testing"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
)

func readyFlowManager(t *testing.T, files map[string]string) (string, *Manager) {
	t.Helper()
	root := writeTempProject(t, files)
	cfg := configFromSettings(baseSettings())
	idx, err := buildIndex(root, cfg)
	if err != nil {
		t.Fatal(err)
	}
	m := NewManager(nil)
	m.workspaces[root] = &workspace{Root: root, Config: cfg, State: "ready", Index: idx, started: true}
	return root, m
}

func flowPos(text string, offset int) protocol.Position {
	p := position.NewIndex(text).PositionAt(offset)
	return protocol.Position{Line: p.Line, Character: p.Character}
}

func completionLabelsAt(t *testing.T, m *Manager, file, text string, offset int) []string {
	t.Helper()
	res := m.Complete(fileURI(file), text, flowPos(text, offset))
	if res.Status != "ok" {
		t.Fatalf("completion @ %d status=%q reason=%q", offset, res.Status, res.Reason)
	}
	labels := make([]string, 0, len(res.Items))
	for _, item := range res.Items {
		labels = append(labels, item.Label)
	}
	return labels
}

func hasAllLabels(labels []string, wanted ...string) bool {
	set := map[string]bool{}
	for _, label := range labels {
		set[label] = true
	}
	for _, want := range wanted {
		if !set[want] {
			return false
		}
	}
	return true
}

func TestBranchAwareDotTypesAndVariableUnion(t *testing.T) {
	pageText := strings.Join([]string{
		`{{with .User}}<span>with-user {{.}}</span>{{end}}`,
		`{{range .Items}}<span>range-items {{.}}</span>{{end}}`,
		`{{with .Greeter}}<span>with-greeter {{.}}</span>{{end}}`,
		`{{$mixed := .User}}{{if .Flag}}{{$mixed = .Admin}}{{end}}<span>mixed {{$mixed}}</span>`,
	}, "\n")
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type User struct{ Name, Email string }
func (u User) Greet() string { return u.Name }
type Admin struct{ Name, Role string }
type Greeter interface{ Greet() string }
type PageData struct {
	Title string
	User User
	Admin Admin
	Items []User
	Greeter Greeter
	Flag bool
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")

	withUserOffset := strings.Index(pageText, "with-user {{.}}") + len("with-user {{.")
	labels := completionLabelsAt(t, m, pageFile, pageText, withUserOffset)
	if !hasAllLabels(labels, "Email", "Greet", "Name") {
		t.Fatalf("with .User labels = %v, want Email/Greet/Name", labels)
	}

	rangeOffset := strings.Index(pageText, "range-items {{.}}") + len("range-items {{.")
	labels = completionLabelsAt(t, m, pageFile, pageText, rangeOffset)
	if !hasAllLabels(labels, "Email", "Greet", "Name") {
		t.Fatalf("range .Items labels = %v, want Email/Greet/Name", labels)
	}

	greeterOffset := strings.Index(pageText, "with-greeter {{.}}") + len("with-greeter {{.")
	labels = completionLabelsAt(t, m, pageFile, pageText, greeterOffset)
	if len(labels) != 1 || labels[0] != "Greet" {
		t.Fatalf("with .Greeter labels = %v, want methods-only [Greet]", labels)
	}

	mixedOffset := strings.LastIndex(pageText, "mixed {{$mixed}}") + len("mixed {{$mixed")
	hover := m.Hover(fileURI(pageFile), pageText, flowPos(pageText, mixedOffset))
	if hover.Status != "ok" {
		t.Fatalf("hover $mixed status=%q reason=%q", hover.Status, hover.Reason)
	}
	if !strings.Contains(hover.Contents, "main.Admin") || !strings.Contains(hover.Contents, "main.User") {
		t.Fatalf("hover $mixed should show conservative union type, got: %s", hover.Contents)
	}
}

func TestUnknownBranchDoesNotFallbackToRootType(t *testing.T) {
	pageText := `{{with .Unknown}}<span>{{.}}</span>{{end}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Title string; Unknown any }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	offset := strings.Index(pageText, "<span>{{.}}") + len("<span>{{.")
	res := m.Complete(fileURI(pageFile), pageText, flowPos(pageText, offset))
	if len(res.Items) != 0 {
		t.Fatalf("unknown with-branch fell back to root fields: %+v", res.Items)
	}
	hover := m.Hover(fileURI(pageFile), pageText, flowPos(pageText, offset))
	if hover.Status == "ok" {
		t.Fatalf("unknown with-branch hover fell back to root type: %+v", hover)
	}
}

func TestUnionFieldHoverAndCompletionReportUnionType(t *testing.T) {
	pageText := `{{template "card" .A}}{{template "card" .B}}`
	partialsText := `{{define "card"}}<span>{{.ID}}</span>{{end}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type A struct{ ID string }
type B struct{ ID int }
type PageData struct{ A A; B B }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl":     pageText,
		"partials.gotmpl": partialsText,
	})
	partialsFile := filepath.Join(root, "partials.gotmpl")
	pos := strings.Index(partialsText, "{{.ID}}") + len("{{.ID")
	hover := m.Hover(fileURI(partialsFile), partialsText, flowPos(partialsText, pos))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "Type: `int | string`") {
		t.Fatalf("union field hover should report union type, got status=%q contents=%q", hover.Status, hover.Contents)
	}
	completePos := strings.Index(partialsText, "{{.ID}}") + len("{{.")
	res := m.Complete(fileURI(partialsFile), partialsText, flowPos(partialsText, completePos))
	if len(res.Items) != 1 || res.Items[0].Detail != "int | string" {
		t.Fatalf("union field completion should report union detail, got %+v", res.Items)
	}
}

func TestCallEdgePropagationAndConservativeUnion(t *testing.T) {
	pageText := strings.Join([]string{
		`{{template "card" .User}}{{template "card" .Admin}}`,
		`{{template "userCard" .User}}`,
		`{{template "rec" .User}}`,
	}, "\n")
	partialsText := strings.Join([]string{
		`{{define "card"}}<article>{{.}}</article>{{end}}`,
		`{{define "userCard"}}<article>{{.}}</article>{{end}}`,
		`{{define "rec"}}{{if .Next}}{{template "rec" .Next}}{{end}}<span>{{.}}</span>{{end}}`,
	}, "\n")
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type User struct {
	Name  string
	Email string
	Next  *User
}
func (u User) Greet() string { return u.Name }
type Admin struct{ Name, Role string }
type PageData struct {
	User User
	Admin Admin
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl":     pageText,
		"partials.gotmpl": partialsText,
	})
	partialsFile := filepath.Join(root, "partials.gotmpl")

	occurrences := []int{}
	for idx := 0; ; {
		rel := strings.Index(partialsText[idx:], "{{.}}")
		if rel < 0 {
			break
		}
		occurrences = append(occurrences, idx+rel+len("{{."))
		idx += rel + len("{{.}}")
	}
	if len(occurrences) != 3 {
		t.Fatalf("expected 3 {{.}} occurrences in partials, got %d", len(occurrences))
	}
	cardLabels := completionLabelsAt(t, m, partialsFile, partialsText, occurrences[0])
	if len(cardLabels) != 1 || cardLabels[0] != "Name" {
		t.Fatalf("card union labels = %v, want safe common member [Name]", cardLabels)
	}
	userLabels := completionLabelsAt(t, m, partialsFile, partialsText, occurrences[1])
	if !hasAllLabels(userLabels, "Email", "Greet", "Name", "Next") {
		t.Fatalf("userCard labels = %v, want Email/Greet/Name/Next", userLabels)
	}

	recLabels := completionLabelsAt(t, m, partialsFile, partialsText, occurrences[2])
	if !hasAllLabels(recLabels, "Email", "Greet", "Name") {
		t.Fatalf("recursive call-edge labels = %v, want User members", recLabels)
	}
}

func TestBranchShadowingPipelineVarsRangeAndElseIf(t *testing.T) {
	pageText := strings.Join([]string{
		`{{$x := .User}}{{if .Flag}}{{$x := .Admin}}{{end}}<span>shadow {{$x}}</span>`,
		`{{range $i, $item := .Items}}<span>{{$i}}:{{$item.Name}}</span>{{end}}`,
		`{{with $u := .User}}<span>{{$u.Name}}</span>{{end}}`,
		`{{if .Flag}}<span>{{.User.Name}}</span>{{else if .Other}}<span>{{.Admin.Name}}</span>{{else}}<span>none</span>{{end}}`,
	}, "\n")
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type User struct{ Name, Email string }
type Admin struct{ Name, Role string }
type PageData struct {
	User User
	Admin Admin
	Items []User
	Flag bool
	Other bool
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")

	// Shadowed branch declaration must not widen the outer variable.
	off := strings.Index(pageText, "shadow {{$x}}") + len("shadow {{$x")
	hover := m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || strings.Contains(hover.Contents, "Admin") || !strings.Contains(hover.Contents, "User") {
		t.Fatalf("shadowed variable hover = %+v", hover)
	}

	// Range key and element variables.
	off = strings.Index(pageText, "{{$i}}") + len("{{$i")
	hover = m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "int") {
		t.Fatalf("range key hover = %+v", hover)
	}
	off = strings.Index(pageText, "{{$item.Name}}") + len("{{$item.Name")
	hover = m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "Name") {
		t.Fatalf("range item hover = %+v", hover)
	}

	// With pipeline declaration.
	off = strings.Index(pageText, "{{$u.Name}}") + len("{{$u.Name")
	hover = m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "Name") {
		t.Fatalf("with pipeline variable hover = %+v", hover)
	}

	// Else-if branch uses the same dot type and does not fabricate fields.
	off = strings.Index(pageText, "{{.Admin.Name}}") + len("{{.Admin.Name")
	hover = m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "field `Name`") {
		t.Fatalf("else-if dot hover = %+v", hover)
	}
}

func TestElseWithAndPipelineBranches(t *testing.T) {
	pageText := `{{with .Maybe}}{{.Name}}{{else with .Admin}}{{.Role}}{{end}}`
	root, m := readyFlowManager(t, map[string]string{
		"main.go": `package main

import (
	"html/template"
	"os"
)

type User struct{ Name string }
type Admin struct{ Role string }
type PageData struct{ Maybe User; Admin Admin }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
		"page.gotmpl": pageText,
	})
	pageFile := filepath.Join(root, "page.gotmpl")
	off := strings.Index(pageText, "{{.Role}}") + len("{{.Role")
	hover := m.Hover(fileURI(pageFile), pageText, flowPos(pageText, off))
	if hover.Status != "ok" || !strings.Contains(hover.Contents, "field `Role`") {
		t.Fatalf("else-with dot hover = %+v", hover)
	}
}
