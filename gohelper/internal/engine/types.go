// Package engine implements the Phase 1 Go semantic helper: scoped template
// discovery, template graph/FuncMap analysis, dot completion, navigation,
// conservative diagnostics, and formatting.
package engine

import (
	"go/token"
	"go/types"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

// WorkspaceConfig is the helper-side view of the resolved project config.
type WorkspaceConfig struct {
	TemplateExtensions          []string
	TemplateRoots               []string
	Exclude                     []string
	TemplateSets                []protocol.TemplateSetOverride
	DataTypes                   map[string]string
	GoBuildTags                 []string
	UndefinedDiagnosticSeverity string
	EscapingDiagnosticSeverity  string
	Delimiters                  scan.Delimiters
	DelimitersExplicit          bool
	Adapters                    map[string]protocol.AdapterSettings
}

func configFromSettings(settings protocol.ProjectSettings) WorkspaceConfig {
	sev := settings.UndefinedDiagnosticSeverity
	if sev != "error" && sev != "off" {
		sev = "warning"
	}
	cfg := WorkspaceConfig{
		TemplateExtensions:          append([]string(nil), settings.TemplateExtensions...),
		TemplateRoots:               append([]string(nil), settings.TemplateRoots...),
		Exclude:                     append([]string(nil), settings.Exclude...),
		TemplateSets:                append([]protocol.TemplateSetOverride(nil), settings.TemplateSets...),
		DataTypes:                   map[string]string{},
		GoBuildTags:                 append([]string(nil), settings.GoBuildTags...),
		UndefinedDiagnosticSeverity: sev,
		EscapingDiagnosticSeverity:  escapeSeverity(settings.EscapingDiagnosticSeverity),
		Delimiters:                  scan.DefaultDelimiters(),
		Adapters:                    map[string]protocol.AdapterSettings{},
	}
	if settings.Delimiters != nil && settings.Delimiters.Left != "" && settings.Delimiters.Right != "" && settings.Delimiters.Left != settings.Delimiters.Right {
		cfg.Delimiters = scan.Delimiters{Left: settings.Delimiters.Left, Right: settings.Delimiters.Right}
		cfg.DelimitersExplicit = true
	}
	for name, adapter := range settings.Adapters {
		cfg.Adapters[name] = adapter
	}
	for k, v := range settings.DataTypes {
		cfg.DataTypes[k] = v
	}
	if len(cfg.TemplateExtensions) == 0 {
		cfg.TemplateExtensions = []string{".gotmpl", ".gohtml", ".tmpl"}
	}
	if len(cfg.TemplateRoots) == 0 {
		cfg.TemplateRoots = []string{"."}
	}
	return cfg
}

func escapeSeverity(value string) string {
	switch value {
	case "error", "off":
		return value
	default:
		return "warning"
	}
}

type FuncInfo struct {
	Name      string
	Sig       *types.Signature
	Pkg       *types.Package
	Fset      *token.FileSet
	Pos       token.Pos
	IsBuiltin bool
}

type Site struct {
	File            string
	GroupFiles      []string
	PrimaryFile     string
	GoFile          string
	FuncName        string
	Pos             token.Position
	RootType        types.Type
	Pkg             *types.Package
	Fset            *token.FileSet
	Set             *TemplateSet
	Funcs           map[string]*FuncInfo
	FuncMapComplete bool
	Complete        bool
	FromConfig      bool
	TargetTemplate  string
	Delimiters      scan.Delimiters
	Adapter         string
}

type TemplateDefinition struct {
	Name        string
	File        string
	ActionStart int
	ActionEnd   int
	NameStart   int
	NameEnd     int
	IsBlock     bool
	IsFileRoot  bool
	StartAction int
	EndAction   int
}

type TemplateCall struct {
	Name        string
	File        string
	ActionStart int
	ActionEnd   int
	NameStart   int
	NameEnd     int
	IsBlock     bool
	ActionIndex int
}

type FileVarDecl struct {
	Name        string
	File        string
	TokenStart  int
	TokenEnd    int
	ActionIndex int
	ScopeStart  int
	ScopeEnd    int
	InitExpr    string
}

type TemplateFile struct {
	Path        string
	Text        string
	Actions     []scan.Action
	Definitions []*TemplateDefinition
	Calls       []*TemplateCall
	Vars        []FileVarDecl
	idx         *position.Index
}

func (f *TemplateFile) LineIndex() *position.Index {
	if f.idx == nil {
		f.idx = position.NewIndex(f.Text)
	}
	return f.idx
}

type TemplateSet struct {
	ID              string
	Files           []string
	PrimaryFile     string
	Complete        bool
	FuncMapComplete bool
	Funcs           map[string]*FuncInfo
	Graph           *TemplateGraph
	Sites           []*Site
	Delimiters      scan.Delimiters
	Adapter         string
	FromConfig      bool
}

type TemplateGraph struct {
	Files       map[string]*TemplateFile
	Definitions map[string][]*TemplateDefinition
	Calls       []*TemplateCall
	Set         *TemplateSet
}

type Index struct {
	Root            string
	Config          WorkspaceConfig
	CandidateDirs   []string
	PackagesLoaded  int
	LoadErrors      []string
	Sets            []*TemplateSet
	SitesByFile     map[string][]*Site
	SetsByFile      map[string][]*TemplateSet
	TypeCandidates  []*types.Package
	SetByIdentifier map[string]*TemplateSet
	AdapterStatus   map[string]string
	sites           []*Site
}

func protoPos(p position.Position) protocol.Position {
	return protocol.Position{Line: p.Line, Character: p.Character}
}

func protoRange(r position.Range) protocol.Range {
	return protocol.Range{Start: protoPos(r.Start), End: protoPos(r.End)}
}

func internalPos(p protocol.Position) position.Position {
	return position.Position{Line: p.Line, Character: p.Character}
}

func fileURI(filename string) string {
	abs, err := filepath.Abs(filename)
	if err != nil {
		abs = filename
	}
	p := filepath.ToSlash(abs)
	if runtime.GOOS == "windows" && len(p) >= 2 && p[1] == ':' && p[0] != '/' {
		p = "/" + p
	}
	return (&url.URL{Scheme: "file", Path: p}).String()
}

func filePathFromURI(uri string) (string, error) {
	if uri == "" {
		return "", os.ErrInvalid
	}
	u, err := url.Parse(uri)
	if err == nil && u.Scheme == "file" {
		p := u.Path
		if u.Host != "" && u.Host != "localhost" {
			p = "/" + u.Host + p
		}
		if runtime.GOOS == "windows" {
			if len(p) >= 3 && p[0] == '/' && p[2] == ':' {
				p = strings.ToUpper(p[1:2]) + p[2:]
			} else if len(p) >= 2 && p[1] == ':' {
				p = strings.ToUpper(p[:1]) + p[1:]
			}
		}
		return filepath.Clean(filepath.FromSlash(p)), nil
	}
	if err == nil && u.Scheme != "" && len(u.Scheme) > 1 {
		return "", os.ErrInvalid
	}
	if !filepath.IsAbs(uri) {
		return filepath.Abs(uri)
	}
	return filepath.Clean(uri), nil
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

func objectLocation(obj types.Object, pkg *types.Package, fset *token.FileSet) *protocol.Location {
	if obj == nil || !obj.Pos().IsValid() || fset == nil {
		return nil
	}
	p := fset.Position(obj.Pos())
	if p.Filename == "" {
		return nil
	}
	line := p.Line - 1
	if line < 0 {
		line = 0
	}
	startChar := utf16Column(p.Filename, p.Line, p.Column)
	endChar := startChar + utf16Len([]rune(obj.Name()))
	return &protocol.Location{
		Uri: fileURI(p.Filename),
		Range: protocol.Range{
			Start: protocol.Position{Line: line, Character: startChar},
			End:   protocol.Position{Line: line, Character: endChar},
		},
	}
}

func utf16Len(runes []rune) int {
	units := 0
	for _, r := range runes {
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
	}
	return units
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
	for _, r := range lineText[:byteLimit] {
		if r > 0xFFFF {
			units += 2
		} else {
			units++
		}
	}
	return units
}

func locFromSpan(file *TemplateFile, start, end int) protocol.Range {
	idx := file.LineIndex()
	return protoRange(idx.RangeAt(start, end))
}

// resolveTypeName resolves a config data-type string such as "main.PageData",
// "PageData", "*PageData", "[]PageData" against loaded package scopes.
func resolveTypeName(name string, pkgs []*types.Package) types.Type {
	name = strings.TrimSpace(name)
	if name == "" {
		return nil
	}
	pointer := 0
	for strings.HasPrefix(name, "*") {
		pointer++
		name = strings.TrimPrefix(name, "*")
	}
	if i := strings.Index(name, "[]"); i == 0 {
		elem := resolveTypeName(name[2:], pkgs)
		if elem == nil {
			return nil
		}
		return types.NewSlice(elem)
	}
	// Strip package selector if present.
	pkgName, typeName := "", name
	if dot := strings.LastIndex(name, "."); dot >= 0 {
		pkgName = name[:dot]
		typeName = name[dot+1:]
	}
	var found types.Type
	for _, pkg := range pkgs {
		if pkg == nil {
			continue
		}
		if pkgName != "" && pkg.Name() != pkgName && pkg.Path() != pkgName {
			continue
		}
		obj := pkg.Scope().Lookup(typeName)
		if tn, ok := obj.(*types.TypeName); ok {
			found = tn.Type()
			break
		}
	}
	for i := 0; i < pointer && found != nil; i++ {
		found = types.NewPointer(found)
	}
	return found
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
	switch t.(type) {
	case *types.Interface, *types.Map:
		return true
	default:
		return false
	}
}

func isExportedTemplateObject(obj types.Object) bool {
	return obj != nil && (obj.Exported() || obj.Pkg() == nil)
}

var (
	globCacheMu sync.Mutex
	globCache   = map[string]*regexp.Regexp{}
)

// matchGlob matches slash-normalized paths with *, ?, and ** support.
func matchGlob(pattern, rel string) bool {
	pattern = filepath.ToSlash(pattern)
	rel = filepath.ToSlash(rel)
	globCacheMu.Lock()
	re, ok := globCache[pattern]
	if !ok {
		re = globToRegex(pattern)
		globCache[pattern] = re
	}
	globCacheMu.Unlock()
	return re.MatchString(rel)
}

func globToRegex(pattern string) *regexp.Regexp {
	var b strings.Builder
	b.WriteString("^")
	for i := 0; i < len(pattern); i++ {
		c := pattern[i]
		switch c {
		case '*':
			if i+1 < len(pattern) && pattern[i+1] == '*' {
				i++
				if i+1 < len(pattern) && pattern[i+1] == '/' {
					i++
					b.WriteString("(?:.*/)?")
				} else {
					b.WriteString(".*")
				}
			} else {
				b.WriteString("[^/]*")
			}
		case '?':
			b.WriteString("[^/]")
		case '.', '+', '(', ')', '|', '^', '$', '{', '}', '[', ']', '\\':
			b.WriteByte('\\')
			b.WriteByte(c)
		default:
			b.WriteByte(c)
		}
	}
	b.WriteString("$")
	re, err := regexp.Compile(b.String())
	if err != nil {
		return regexp.MustCompile("^$")
	}
	return re
}

func isExcluded(rel string, patterns []string) bool {
	rel = filepath.ToSlash(rel)
	for _, p := range patterns {
		if matchGlob(p, rel) {
			return true
		}
	}
	return false
}
