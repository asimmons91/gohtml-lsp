// Package project implements the Phase 0 Go semantic helper: it discovers
// template execution sites with a deliberately small call-site pattern, infers
// root dot types, and resolves dot completions with go/types.
package project

import (
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"golang.org/x/tools/go/packages"

	"gohtml-lsp/spike/phase0/gohelper/internal/position"
	"gohtml-lsp/spike/phase0/gohelper/internal/scan"
)

// Site is one template execution site discovered in Go source.
type Site struct {
	File     string
	GoFile   string
	FuncName string
	Pos      token.Position
	RootType types.Type
	Pkg      *types.Package
	Fset     *token.FileSet
}

// Index holds template call sites for a Go module root.
type Index struct {
	RootDir string
	Files   map[string][]Site
}

// Cache caches project indexes per module root.
type Cache struct {
	mu     sync.Mutex
	byRoot map[string]*Index
}

func NewCache() *Cache {
	return &Cache{byRoot: map[string]*Index{}}
}

// CompletionItem is one helper completion result.
type CompletionItem struct {
	Label    string    `json:"label"`
	Kind     string    `json:"kind"`
	Detail   string    `json:"detail,omitempty"`
	Location *Location `json:"location,omitempty"`
}

// Location is a declaration location.
type Location struct {
	URI   string         `json:"uri"`
	Range position.Range `json:"range"`
}

// CompletionResult is returned by completeAction.
type CompletionResult struct {
	Status      string           `json:"status"`
	Reason      string           `json:"reason,omitempty"`
	DotType     string           `json:"dotType,omitempty"`
	Items       []CompletionItem `json:"items"`
	Replacement *position.Range  `json:"replacement,omitempty"`
}

type loadSpec struct {
	files []string
}

// FilePathFromURI converts a file:// URI or raw path to a clean absolute path.
func FilePathFromURI(uri string) (string, error) {
	if uri == "" {
		return "", fmt.Errorf("empty uri")
	}
	u, err := url.Parse(uri)
	if err == nil && u.Scheme == "file" {
		p := u.Path
		if u.Host != "" && u.Host != "localhost" {
			p = "/" + u.Host + p
		}
		return filepath.Clean(filepath.FromSlash(p)), nil
	}
	if err == nil && u.Scheme != "" && len(u.Scheme) > 1 {
		return "", fmt.Errorf("unsupported URI scheme %q", u.Scheme)
	}
	if !filepath.IsAbs(uri) {
		return filepath.Abs(uri)
	}
	return filepath.Clean(uri), nil
}

// IndexForFile finds the nearest go.mod above filePath and returns its index.
func (c *Cache) IndexForFile(filePath string) (*Index, error) {
	abs, err := filepath.Abs(filePath)
	if err != nil {
		return nil, err
	}
	root := findModuleRoot(filepath.Dir(abs))
	if root == "" {
		return nil, fmt.Errorf("no go.mod found above %s", filePath)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if idx, ok := c.byRoot[root]; ok {
		return idx, nil
	}
	idx, err := loadIndex(root)
	if err != nil {
		return nil, err
	}
	c.byRoot[root] = idx
	return idx, nil
}

func findModuleRoot(dir string) string {
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return ""
		}
		dir = parent
	}
}

func loadIndex(root string) (*Index, error) {
	start := time.Now()
	cfg := &packages.Config{
		Mode: packages.NeedName |
			packages.NeedFiles |
			packages.NeedCompiledGoFiles |
			packages.NeedSyntax |
			packages.NeedTypes |
			packages.NeedTypesInfo |
			packages.NeedTypesSizes |
			packages.NeedImports |
			packages.NeedDeps |
			packages.NeedModule,
		Dir: root,
		Env: os.Environ(),
	}
	pkgs, err := packages.Load(cfg, "./...")
	if err != nil {
		return nil, fmt.Errorf("go/packages load: %w", err)
	}
	idx := &Index{RootDir: root, Files: map[string][]Site{}}
	for _, pkg := range pkgs {
		if pkg.Types == nil || pkg.TypesInfo == nil || len(pkg.Syntax) == 0 {
			continue
		}
		indexPackage(idx, pkg)
	}
	log.Printf("project index root=%s packages=%d template_files=%d took=%s", root, len(pkgs), len(idx.Files), time.Since(start).Round(time.Millisecond))
	return idx, nil
}

func indexPackage(idx *Index, pkg *packages.Package) {
	info := pkg.TypesInfo
	fset := pkg.Fset
	loads := map[*types.Var]loadSpec{}

	// Pass 1: collect variables assigned from template parse calls.
	for _, file := range pkg.Syntax {
		goFile := fset.Position(file.Pos()).Filename
		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.AssignStmt:
				if len(node.Rhs) == len(node.Lhs) {
					for i, rhs := range node.Rhs {
						recordLoad(loads, info, goFile, lhsIdent(node.Lhs[i]), rhs)
					}
				} else if len(node.Rhs) == 1 && len(node.Lhs) >= 1 {
					recordLoad(loads, info, goFile, lhsIdent(node.Lhs[0]), node.Rhs[0])
				}
			case *ast.ValueSpec:
				if len(node.Values) == len(node.Names) {
					for i, val := range node.Values {
						if i < len(node.Names) {
							recordLoad(loads, info, goFile, node.Names[i], val)
						}
					}
				} else if len(node.Values) == 1 && len(node.Names) >= 1 {
					recordLoad(loads, info, goFile, node.Names[0], node.Values[0])
				}
			}
			return true
		})
	}

	// Pass 2: associate Execute/ExecuteTemplate data types with loaded files.
	for _, file := range pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			obj := calledObject(info, call.Fun)
			if !isTemplateObject(obj, "Execute", "ExecuteTemplate") {
				return true
			}
			recv := receiverVarObject(info, sel.X)
			if recv == nil {
				return true
			}
			spec, ok := loads[recv]
			if !ok {
				return true
			}
			dataIdx := 1
			if obj.Name() == "ExecuteTemplate" {
				dataIdx = 2
			}
			if len(call.Args) <= dataIdx {
				return true
			}
			rootType := info.TypeOf(call.Args[dataIdx])
			if rootType == nil {
				return true
			}
			site := Site{
				GoFile:   fset.Position(call.Pos()).Filename,
				FuncName: obj.Name(),
				Pos:      fset.Position(call.Pos()),
				RootType: rootType,
				Pkg:      pkg.Types,
				Fset:     fset,
			}
			for _, f := range spec.files {
				s := site
				s.File = f
				idx.Files[f] = appendUniqueSite(idx.Files[f], s)
			}
			return true
		})
	}
}

func appendUniqueSite(list []Site, s Site) []Site {
	for _, existing := range list {
		if existing.GoFile == s.GoFile && existing.Pos.Offset == s.Pos.Offset {
			return list
		}
	}
	return append(list, s)
}

func lhsIdent(expr ast.Expr) *ast.Ident {
	if id, ok := expr.(*ast.Ident); ok {
		return id
	}
	return nil
}

func recordLoad(loads map[*types.Var]loadSpec, info *types.Info, goFile string, lhs *ast.Ident, rhs ast.Expr) {
	if lhs == nil || lhs.Name == "_" {
		return
	}
	obj, ok := info.Defs[lhs].(*types.Var)
	if !ok {
		obj, _ = info.Uses[lhs].(*types.Var)
	}
	if obj == nil {
		return
	}
	spec, ok := extractLoad(info, goFile, rhs)
	if !ok {
		return
	}
	existing := loads[obj]
	seen := map[string]bool{}
	for _, f := range existing.files {
		seen[f] = true
	}
	for _, f := range spec.files {
		if !seen[f] {
			existing.files = append(existing.files, f)
			seen[f] = true
		}
	}
	loads[obj] = existing
}

func extractLoad(info *types.Info, goFile string, expr ast.Expr) (loadSpec, bool) {
	expr = ast.Unparen(expr)
	// Unwrap template.Must(...).
	for {
		call, ok := expr.(*ast.CallExpr)
		if !ok {
			return loadSpec{}, false
		}
		obj := calledObject(info, call.Fun)
		if isTemplateObject(obj, "Must") && len(call.Args) > 0 {
			expr = ast.Unparen(call.Args[0])
			continue
		}
		break
	}
	call, ok := expr.(*ast.CallExpr)
	if !ok {
		return loadSpec{}, false
	}
	obj := calledObject(info, call.Fun)
	if obj == nil || obj.Pkg() == nil || !isTemplatePkg(obj.Pkg().Path()) {
		return loadSpec{}, false
	}
	dir := filepath.Dir(goFile)
	switch obj.Name() {
	case "ParseFiles":
		var files []string
		for _, arg := range call.Args {
			s, ok := constString(info, arg)
			if !ok {
				return loadSpec{}, false
			}
			p := s
			if !filepath.IsAbs(p) {
				p = filepath.Join(dir, filepath.FromSlash(p))
			}
			abs, err := filepath.Abs(p)
			if err != nil {
				return loadSpec{}, false
			}
			files = append(files, filepath.Clean(abs))
		}
		if len(files) == 0 {
			return loadSpec{}, false
		}
		return loadSpec{files: files}, true
	case "ParseGlob":
		if len(call.Args) == 0 {
			return loadSpec{}, false
		}
		pattern, ok := constString(info, call.Args[0])
		if !ok {
			return loadSpec{}, false
		}
		if !filepath.IsAbs(pattern) {
			pattern = filepath.Join(dir, filepath.FromSlash(pattern))
		}
		matches, err := filepath.Glob(pattern)
		if err != nil || len(matches) == 0 {
			return loadSpec{}, false
		}
		files := make([]string, 0, len(matches))
		for _, m := range matches {
			abs, err := filepath.Abs(m)
			if err == nil {
				files = append(files, filepath.Clean(abs))
			}
		}
		return loadSpec{files: files}, len(files) > 0
	default:
		// ParseFS and other forms are intentionally unsupported in Phase 0.
		return loadSpec{}, false
	}
}

func constString(info *types.Info, expr ast.Expr) (string, bool) {
	if tv, ok := info.Types[expr]; ok && tv.Value != nil && tv.Value.Kind() == constant.String {
		return constant.StringVal(tv.Value), true
	}
	return "", false
}

func calledObject(info *types.Info, fun ast.Expr) types.Object {
	switch f := ast.Unparen(fun).(type) {
	case *ast.Ident:
		if obj := info.Uses[f]; obj != nil {
			return obj
		}
		return info.Defs[f]
	case *ast.SelectorExpr:
		if sel, ok := info.Selections[f]; ok && sel != nil {
			return sel.Obj()
		}
		if obj := info.Uses[f.Sel]; obj != nil {
			return obj
		}
		return info.Defs[f.Sel]
	default:
		return nil
	}
}

func receiverVarObject(info *types.Info, expr ast.Expr) *types.Var {
	expr = ast.Unparen(expr)
	if id, ok := expr.(*ast.Ident); ok {
		if obj, ok := info.Uses[id].(*types.Var); ok {
			return obj
		}
		if obj, ok := info.Defs[id].(*types.Var); ok {
			return obj
		}
	}
	return nil
}

func isTemplatePkg(path string) bool {
	return path == "text/template" || path == "html/template"
}

func isTemplateObject(obj types.Object, names ...string) bool {
	if obj == nil || obj.Pkg() == nil || !isTemplatePkg(obj.Pkg().Path()) {
		return false
	}
	for _, n := range names {
		if obj.Name() == n {
			return true
		}
	}
	return false
}

// Complete resolves a dot completion at pos in text for the template at uri.
func (c *Cache) Complete(uri, text string, pos position.Position) CompletionResult {
	empty := []CompletionItem{}
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.Parse(text)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return CompletionResult{Status: "not-in-action", Items: empty}
	}
	if action.Kind != "expression" {
		return CompletionResult{Status: "unsupported", Reason: "Phase 0 only completes dot expressions", Items: empty}
	}

	end := off
	if end < action.ContentStartByte {
		return CompletionResult{Status: "unsupported", Reason: "cursor is before action content", Items: empty}
	}
	if end > action.ContentEndByte {
		end = action.ContentEndByte
	}
	_, exprEnd, expr := scan.TrimmedContent(text, action.ContentStartByte, end)
	if expr == "" || expr[0] != '.' {
		return CompletionResult{Status: "unsupported", Reason: "Phase 0 only completes expressions beginning with '.'", Items: empty}
	}
	rest := expr[1:]
	parts := strings.Split(rest, ".")
	prefix := parts[len(parts)-1]
	chain := parts[:len(parts)-1]
	for _, part := range chain {
		if !isIdentifier(part) {
			return CompletionResult{Status: "unsupported", Reason: "unsupported dot expression", Items: empty}
		}
	}
	if prefix != "" && !isIdentifierPrefix(prefix) {
		return CompletionResult{Status: "unsupported", Reason: "unsupported identifier prefix", Items: empty}
	}
	replStart := exprEnd - len(prefix)
	replRange := idx.RangeAt(replStart, exprEnd)
	result := CompletionResult{Items: empty, Replacement: &replRange}

	filePath, err := FilePathFromURI(uri)
	if err != nil {
		result.Status = "unknown"
		result.Reason = err.Error()
		return result
	}
	projectIndex, err := c.IndexForFile(filePath)
	if err != nil {
		result.Status = "unknown"
		result.Reason = err.Error()
		return result
	}
	sites := projectIndex.Files[filepath.Clean(filePath)]
	if len(sites) == 0 {
		result.Status = "unknown"
		result.Reason = fmt.Sprintf("no supported template call site found for %s", filepath.Base(filePath))
		return result
	}
	site := chooseSite(sites)
	current := site.RootType
	if current == nil {
		result.Status = "unknown"
		result.Reason = "execution site data type is unknown"
		return result
	}
	for _, segment := range chain {
		obj, ok := lookupMember(current, segment)
		if !ok {
			result.Status = "unknown"
			result.Reason = fmt.Sprintf("cannot resolve %q on %s", segment, typeString(current))
			return result
		}
		current = typeAfterMember(obj)
		if current == nil {
			result.Status = "unknown"
			result.Reason = fmt.Sprintf("%q has no single completion type", segment)
			return result
		}
	}
	result.DotType = typeString(current)
	items := enumerateMembers(current, site, prefix, result.Replacement)
	if len(items) == 0 {
		result.Status = "ok"
		if isDynamicType(current) {
			result.Reason = "dynamic type: no concrete fields available; only interface methods can be offered"
		} else if prefix != "" {
			result.Reason = fmt.Sprintf("no fields or methods match prefix %q", prefix)
		} else {
			result.Reason = "no exported fields or methods"
		}
	} else {
		result.Status = "ok"
	}
	result.Items = items
	return result
}

func chooseSite(sites []Site) Site {
	for _, s := range sites {
		if s.RootType != nil && !isDynamicType(s.RootType) {
			return s
		}
	}
	return sites[0]
}

func lookupMember(t types.Type, name string) (types.Object, bool) {
	if t == nil {
		return nil, false
	}
	obj, _, _ := types.LookupFieldOrMethod(t, true, nil, name)
	if obj == nil || !obj.Exported() {
		return nil, false
	}
	return obj, true
}

func typeAfterMember(obj types.Object) types.Type {
	switch o := obj.(type) {
	case *types.Var:
		return o.Type()
	case *types.Func:
		sig, ok := o.Type().(*types.Signature)
		if !ok {
			return nil
		}
		res := sig.Results()
		if res.Len() == 1 {
			return res.At(0).Type()
		}
		if res.Len() == 2 && isErrorType(res.At(1).Type()) {
			return res.At(0).Type()
		}
		return nil
	default:
		return nil
	}
}

func isErrorType(t types.Type) bool {
	if t == nil {
		return false
	}
	return t.String() == "error" || t.String() == "builtin.error"
}

func enumerateMembers(t types.Type, site Site, prefix string, _ *position.Range) []CompletionItem {
	seen := map[string]bool{}
	var items []CompletionItem

	// Struct fields (including fields of a pointer to struct).
	base := t
	if ptr, ok := base.(*types.Pointer); ok {
		base = ptr.Elem()
	}
	if named, ok := base.(*types.Named); ok {
		base = named.Underlying()
	}
	if st, ok := base.(*types.Struct); ok {
		for i := 0; i < st.NumFields(); i++ {
			f := st.Field(i)
			if !f.Exported() || !strings.HasPrefix(f.Name(), prefix) || seen[f.Name()] {
				continue
			}
			seen[f.Name()] = true
			items = append(items, CompletionItem{
				Label:    f.Name(),
				Kind:     "field",
				Detail:   typeString(f.Type()),
				Location: objectLocation(f, site),
			})
		}
	}

	// Methods from the method set (fields with the same name shadow promoted methods).
	for i := 0; i < types.NewMethodSet(t).Len(); i++ {
		sel := types.NewMethodSet(t).At(i)
		fn, ok := sel.Obj().(*types.Func)
		if !ok || !fn.Exported() || !strings.HasPrefix(fn.Name(), prefix) || seen[fn.Name()] {
			continue
		}
		seen[fn.Name()] = true
		items = append(items, CompletionItem{
			Label:    fn.Name(),
			Kind:     "method",
			Detail:   typeString(fn.Type()),
			Location: objectLocation(fn, site),
		})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Label < items[j].Label })
	return items
}

func objectLocation(obj types.Object, site Site) *Location {
	if obj == nil || !obj.Pos().IsValid() || site.Fset == nil {
		return nil
	}
	p := site.Fset.Position(obj.Pos())
	if p.Filename == "" {
		return nil
	}
	line := p.Line - 1
	if line < 0 {
		line = 0
	}
	startChar := utf16Column(p.Filename, p.Line, p.Column)
	endChar := startChar + len([]rune(obj.Name()))
	return &Location{
		URI: fileURI(p.Filename),
		Range: position.Range{
			Start: position.Position{Line: line, Character: startChar},
			End:   position.Position{Line: line, Character: endChar},
		},
	}
}

func utf16Column(filename string, line, column int) int {
	data, err := os.ReadFile(filename)
	if err != nil || line <= 0 || column <= 0 {
		if column > 0 {
			return column - 1
		}
		return 0
	}
	lines := strings.Split(string(data), "\n")
	if line > len(lines) {
		return column - 1
	}
	lineText := lines[line-1]
	byteLimit := column - 1
	if byteLimit > len(lineText) {
		byteLimit = len(lineText)
	}
	units := 0
	for i, r := range lineText[:byteLimit] {
		_ = i
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
	}
	return units
}

func fileURI(filename string) string {
	abs, err := filepath.Abs(filename)
	if err != nil {
		abs = filename
	}
	return (&url.URL{Scheme: "file", Path: filepath.ToSlash(abs)}).String()
}

func typeString(t types.Type) string {
	if t == nil {
		return ""
	}
	return types.TypeString(t, func(p *types.Package) string {
		if p == nil {
			return ""
		}
		return p.Name()
	})
}

func isDynamicType(t types.Type) bool {
	if t == nil {
		return true
	}
	if ptr, ok := t.(*types.Pointer); ok {
		t = ptr.Elem()
	}
	if named, ok := t.(*types.Named); ok {
		t = named.Underlying()
	}
	switch u := t.(type) {
	case *types.Interface:
		return true
	case *types.Map:
		return true
	case *types.Struct:
		return false
	default:
		_ = u
		return false
	}
}

func isIdentifier(s string) bool {
	if s == "" {
		return false
	}
	for i, r := range s {
		if i == 0 {
			if r != '_' && !unicode.IsLetter(r) {
				return false
			}
		} else if r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}

func isIdentifierPrefix(s string) bool {
	if s == "" {
		return true
	}
	for i, r := range s {
		if i == 0 {
			if r != '_' && !unicode.IsLetter(r) {
				return false
			}
		} else if r != '_' && !unicode.IsLetter(r) && !unicode.IsDigit(r) {
			return false
		}
	}
	return true
}
