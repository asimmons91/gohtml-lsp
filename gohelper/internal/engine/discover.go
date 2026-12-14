package engine

import (
	"context"
	"go/ast"
	"go/constant"
	"go/parser"
	"go/token"
	"go/types"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"golang.org/x/tools/go/packages"
)

type templateVarInfo struct {
	files           []string
	primaryFile     string
	funcs           map[string]*FuncInfo
	funcMapComplete bool
	complete        bool
}

func newTemplateVarInfo() *templateVarInfo {
	return &templateVarInfo{funcs: map[string]*FuncInfo{}, funcMapComplete: true, complete: true}
}

func (v *templateVarInfo) clone() *templateVarInfo {
	if v == nil {
		return nil
	}
	out := &templateVarInfo{
		files:           append([]string(nil), v.files...),
		primaryFile:     v.primaryFile,
		funcs:           map[string]*FuncInfo{},
		funcMapComplete: v.funcMapComplete,
		complete:        v.complete,
	}
	for k, f := range v.funcs {
		out.funcs[k] = f
	}
	return out
}

func (v *templateVarInfo) addFile(file string, primary bool) {
	file = filepath.Clean(file)
	for _, existing := range v.files {
		if existing == file {
			if primary && v.primaryFile == "" {
				v.primaryFile = file
			}
			return
		}
	}
	v.files = append(v.files, file)
	if primary && v.primaryFile == "" {
		v.primaryFile = file
	}
}

type resolvedFuncMap struct {
	funcs    map[string]*FuncInfo
	complete bool
}

func (r *resolvedFuncMap) clone() *resolvedFuncMap {
	if r == nil {
		return nil
	}
	out := &resolvedFuncMap{funcs: map[string]*FuncInfo{}, complete: r.complete}
	for k, v := range r.funcs {
		out.funcs[k] = v
	}
	return out
}

type packageIndexer struct {
	root       string
	cfg        WorkspaceConfig
	pkg        *packages.Package
	info       *types.Info
	fset       *token.FileSet
	finalVars  map[*types.Var]*templateVarInfo
	finalFuncs map[*types.Var]*resolvedFuncMap
	sites      []*Site
}

func buildIndex(root string, cfg WorkspaceConfig) (*Index, error) {
	return buildIndexContext(context.Background(), root, cfg)
}

func buildIndexContext(ctx context.Context, root string, cfg WorkspaceConfig) (*Index, error) {
	root = filepath.Clean(root)
	dirs, scanErr := scanCandidateDirs(ctx, root, cfg)
	if scanErr != nil {
		return nil, scanErr
	}
	idx := &Index{
		Root:            root,
		Config:          cfg,
		CandidateDirs:   dirs,
		SitesByFile:     map[string][]*Site{},
		SetsByFile:      map[string][]*TemplateSet{},
		SetByIdentifier: map[string]*TemplateSet{},
	}
	if len(dirs) == 0 {
		return idx, nil
	}
	patterns := make([]string, 0, len(dirs))
	for _, dir := range dirs {
		if dir == "." || dir == "" {
			patterns = append(patterns, ".")
		} else {
			patterns = append(patterns, "./"+filepath.ToSlash(dir))
		}
	}
	mode := packages.NeedName | packages.NeedFiles | packages.NeedCompiledGoFiles |
		packages.NeedSyntax | packages.NeedTypes | packages.NeedTypesInfo | packages.NeedTypesSizes |
		packages.NeedImports | packages.NeedDeps | packages.NeedEmbedFiles | packages.NeedEmbedPatterns
	loadCfg := &packages.Config{Context: ctx, Mode: mode, Dir: root, Env: os.Environ()}
	if len(cfg.GoBuildTags) > 0 {
		loadCfg.BuildFlags = []string{"-tags=" + strings.Join(cfg.GoBuildTags, ",")}
	}
	pkgs, err := packages.Load(loadCfg, patterns...)
	if err != nil {
		if ctx.Err() != nil {
			return idx, nil
		}
		idx.LoadErrors = append(idx.LoadErrors, "go/packages load: "+err.Error())
		return idx, nil
	}
	for _, pkg := range pkgs {
		for _, e := range pkg.Errors {
			idx.LoadErrors = append(idx.LoadErrors, e.Error())
		}
		if pkg.Types != nil {
			idx.TypeCandidates = append(idx.TypeCandidates, pkg.Types)
		}
		if pkg.TypesInfo == nil || len(pkg.Syntax) == 0 || pkg.Types == nil {
			continue
		}
		idx.PackagesLoaded++
		pi := &packageIndexer{root: root, cfg: cfg, pkg: pkg, info: pkg.TypesInfo, fset: pkg.Fset}
		pi.indexPackage()
		idx.sites = append(idx.sites, pi.sites...)
	}
	idx.buildSetsFromSites()
	idx.applyConfigOverrides()
	idx.finalize()
	return idx, nil
}

func scanCandidateDirs(ctx context.Context, root string, cfg WorkspaceConfig) ([]string, error) {
	candidates := map[string]bool{}
	err := filepath.WalkDir(root, func(p string, d fs.DirEntry, walkErr error) error {
		if ctx.Err() != nil {
			return fs.SkipAll
		}
		if walkErr != nil {
			if d != nil && d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		rel, err := filepath.Rel(root, p)
		if err != nil {
			return nil
		}
		relSlash := filepath.ToSlash(rel)
		if d.IsDir() {
			if p == root {
				return nil
			}
			name := d.Name()
			if strings.HasPrefix(name, ".") || name == "node_modules" || name == "vendor" || name == "testdata" || isExcluded(relSlash, cfg.Exclude) || isExcluded(relSlash+"/**", cfg.Exclude) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(d.Name(), ".go") || strings.HasSuffix(d.Name(), "_test.go") {
			return nil
		}
		if isExcluded(relSlash, cfg.Exclude) {
			return nil
		}
		fset := token.NewFileSet()
		f, err := parser.ParseFile(fset, p, nil, parser.ImportsOnly)
		if err != nil {
			return nil
		}
		for _, imp := range f.Imports {
			if imp.Path == nil {
				continue
			}
			importPath, err := strconv.Unquote(imp.Path.Value)
			if err != nil {
				continue
			}
			if importPath == "html/template" || importPath == "text/template" {
				dir := filepath.Dir(relSlash)
				if dir == "" {
					dir = "."
				}
				candidates[dir] = true
				break
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	dirs := make([]string, 0, len(candidates))
	for d := range candidates {
		dirs = append(dirs, d)
	}
	sort.Strings(dirs)
	return dirs, nil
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

func isTemplatePkg(path string) bool {
	return path == "text/template" || path == "html/template"
}

func isTemplateObject(obj types.Object, names ...string) bool {
	if obj == nil || obj.Pkg() == nil || !isTemplatePkg(obj.Pkg().Path()) {
		return false
	}
	if len(names) == 0 {
		return true
	}
	for _, n := range names {
		if obj.Name() == n {
			return true
		}
	}
	return false
}

func constString(info *types.Info, expr ast.Expr) (string, bool) {
	if tv, ok := info.Types[expr]; ok && tv.Value != nil && tv.Value.Kind() == constant.String {
		return constant.StringVal(tv.Value), true
	}
	return "", false
}

func varObject(info *types.Info, id *ast.Ident) *types.Var {
	if id == nil || id.Name == "_" {
		return nil
	}
	if v, ok := info.Defs[id].(*types.Var); ok {
		return v
	}
	if v, ok := info.Uses[id].(*types.Var); ok {
		return v
	}
	return nil
}

func receiverVarObject(info *types.Info, expr ast.Expr) *types.Var {
	expr = ast.Unparen(expr)
	if id, ok := expr.(*ast.Ident); ok {
		return varObject(info, id)
	}
	return nil
}

func (pi *packageIndexer) indexPackage() {
	// Rounds let package-level variables referenced before their declaration
	// resolve without a full dependency graph.
	prevVars := map[*types.Var]*templateVarInfo{}
	prevFuncs := map[*types.Var]*resolvedFuncMap{}
	var curVars map[*types.Var]*templateVarInfo
	var curFuncs map[*types.Var]*resolvedFuncMap

	for round := 0; round < 3; round++ {
		curVars = map[*types.Var]*templateVarInfo{}
		curFuncs = map[*types.Var]*resolvedFuncMap{}
		lookupVar := func(v *types.Var) *templateVarInfo {
			if info, ok := curVars[v]; ok {
				return info
			}
			return prevVars[v]
		}
		lookupFM := func(v *types.Var) *resolvedFuncMap {
			if fm, ok := curFuncs[v]; ok {
				return fm
			}
			return prevFuncs[v]
		}
		for _, file := range pi.pkg.Syntax {
			goDir := filepath.Dir(pi.fset.Position(file.Pos()).Filename)

			// Collect FuncMap variables first so template expressions in the same
			// pass can resolve them.
			ast.Inspect(file, func(n ast.Node) bool {
				switch node := n.(type) {
				case *ast.AssignStmt:
					if len(node.Rhs) == len(node.Lhs) {
						for i, rhs := range node.Rhs {
							id, _ := node.Lhs[i].(*ast.Ident)
							if id == nil {
								continue
							}
							v := varObject(pi.info, id)
							if v == nil || !isFuncMapType(pi.info.TypeOf(rhs)) {
								continue
							}
							if fm := pi.resolveFuncMapExpr(rhs, goDir, lookupFM); fm != nil {
								curFuncs[v] = fm
							}
						}
					} else if len(node.Rhs) == 1 && len(node.Lhs) >= 1 {
						id, _ := node.Lhs[0].(*ast.Ident)
						if id != nil && isFuncMapType(pi.info.TypeOf(node.Rhs[0])) {
							if v := varObject(pi.info, id); v != nil {
								if fm := pi.resolveFuncMapExpr(node.Rhs[0], goDir, lookupFM); fm != nil {
									curFuncs[v] = fm
								}
							}
						}
					}
				case *ast.ValueSpec:
					if len(node.Values) == len(node.Names) {
						for i, val := range node.Values {
							v := varObject(pi.info, node.Names[i])
							if v == nil || !isFuncMapType(pi.info.TypeOf(val)) {
								continue
							}
							if fm := pi.resolveFuncMapExpr(val, goDir, lookupFM); fm != nil {
								curFuncs[v] = fm
							}
						}
					} else if len(node.Values) == 1 && len(node.Names) >= 1 {
						if v := varObject(pi.info, node.Names[0]); v != nil && isFuncMapType(pi.info.TypeOf(node.Values[0])) {
							if fm := pi.resolveFuncMapExpr(node.Values[0], goDir, lookupFM); fm != nil {
								curFuncs[v] = fm
							}
						}
					}
				}
				return true
			})

			// Template-producing assignments and method mutations.
			ast.Inspect(file, func(n ast.Node) bool {
				switch node := n.(type) {
				case *ast.AssignStmt:
					if len(node.Rhs) == len(node.Lhs) {
						for i, rhs := range node.Rhs {
							id, _ := node.Lhs[i].(*ast.Ident)
							pi.recordTemplateVar(id, rhs, goDir, lookupVar, lookupFM, curVars)
						}
					} else if len(node.Rhs) == 1 && len(node.Lhs) >= 1 {
						id, _ := node.Lhs[0].(*ast.Ident)
						pi.recordTemplateVar(id, node.Rhs[0], goDir, lookupVar, lookupFM, curVars)
					}
				case *ast.ValueSpec:
					if len(node.Values) == len(node.Names) {
						for i, val := range node.Values {
							if i < len(node.Names) {
								pi.recordTemplateVar(node.Names[i], val, goDir, lookupVar, lookupFM, curVars)
							}
						}
					} else if len(node.Values) == 1 && len(node.Names) >= 1 {
						pi.recordTemplateVar(node.Names[0], node.Values[0], goDir, lookupVar, lookupFM, curVars)
					}
				case *ast.CallExpr:
					pi.recordStatementMutation(node, goDir, lookupVar, lookupFM, curVars)
				}
				return true
			})
		}
		prevVars = curVars
		prevFuncs = curFuncs
	}
	pi.finalVars = curVars
	pi.finalFuncs = curFuncs

	lookupVar := func(v *types.Var) *templateVarInfo { return pi.finalVars[v] }
	lookupFM := func(v *types.Var) *resolvedFuncMap { return pi.finalFuncs[v] }
	for _, file := range pi.pkg.Syntax {
		goDir := filepath.Dir(pi.fset.Position(file.Pos()).Filename)
		ast.Inspect(file, func(n ast.Node) bool {
			call, ok := n.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := call.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			obj := calledObject(pi.info, call.Fun)
			if !isTemplateObject(obj, "Execute", "ExecuteTemplate") {
				return true
			}
			if pi.info.Selections[sel] == nil {
				return true
			}
			recv := pi.extractTemplateExpr(sel.X, goDir, lookupVar, lookupFM)
			if recv == nil || len(recv.files) == 0 {
				return true
			}
			dataIdx := 1
			if obj.Name() == "ExecuteTemplate" {
				dataIdx = 2
			}
			if len(call.Args) <= dataIdx {
				return true
			}
			rootType := pi.info.TypeOf(call.Args[dataIdx])
			if rootType == nil {
				return true
			}
			for _, f := range recv.files {
				site := &Site{
					File:            f,
					GroupFiles:      append([]string(nil), recv.files...),
					PrimaryFile:     recv.primaryFile,
					GoFile:          pi.fset.Position(call.Pos()).Filename,
					FuncName:        obj.Name(),
					Pos:             pi.fset.Position(call.Pos()),
					RootType:        rootType,
					Pkg:             pi.pkg.Types,
					Fset:            pi.fset,
					Funcs:           recv.funcs,
					FuncMapComplete: recv.funcMapComplete,
					Complete:        recv.complete,
				}
				pi.sites = appendUniqueSite(pi.sites, site)
			}
			return true
		})
	}
}

func appendUniqueSite(list []*Site, s *Site) []*Site {
	for i, existing := range list {
		if existing.File == s.File && existing.GoFile == s.GoFile && existing.Pos.Offset == s.Pos.Offset {
			list[i] = s
			return list
		}
	}
	return append(list, s)
}

func (pi *packageIndexer) recordTemplateVar(lhs *ast.Ident, rhs ast.Expr, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap, curVars map[*types.Var]*templateVarInfo) {
	if lhs == nil || lhs.Name == "_" {
		return
	}
	v := varObject(pi.info, lhs)
	if v == nil {
		return
	}
	// Only process expressions that look like template values.
	if !pi.looksLikeTemplateExpr(rhs, lookupVar) {
		return
	}
	info := pi.extractTemplateExpr(rhs, goDir, lookupVar, lookupFM)
	if info != nil {
		curVars[v] = info
	}
}

func (pi *packageIndexer) looksLikeTemplateExpr(expr ast.Expr, lookupVar func(*types.Var) *templateVarInfo) bool {
	expr = ast.Unparen(expr)
	found := false
	ast.Inspect(expr, func(n ast.Node) bool {
		if found {
			return false
		}
		switch node := n.(type) {
		case *ast.CallExpr:
			if obj := calledObject(pi.info, node.Fun); isTemplateObject(obj) {
				found = true
				return false
			}
		case *ast.Ident:
			if v := varObject(pi.info, node); v != nil && lookupVar(v) != nil {
				found = true
				return false
			}
		}
		return true
	})
	if found {
		return true
	}
	t := pi.info.TypeOf(expr)
	return isTemplateType(t)
}

func isTemplateType(t types.Type) bool {
	if t == nil {
		return false
	}
	if ptr, ok := t.(*types.Pointer); ok {
		t = ptr.Elem()
	}
	named, ok := t.(*types.Named)
	if !ok {
		return false
	}
	obj := named.Obj()
	return obj != nil && obj.Pkg() != nil && isTemplatePkg(obj.Pkg().Path()) && obj.Name() == "Template"
}

func isFuncMapType(t types.Type) bool {
	if t == nil {
		return false
	}
	named, ok := t.(*types.Named)
	if !ok {
		return false
	}
	obj := named.Obj()
	return obj != nil && obj.Pkg() != nil && isTemplatePkg(obj.Pkg().Path()) && obj.Name() == "FuncMap"
}

func (pi *packageIndexer) extractTemplateExpr(expr ast.Expr, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap) *templateVarInfo {
	expr = ast.Unparen(expr)
	switch e := expr.(type) {
	case *ast.Ident:
		if v := varObject(pi.info, e); v != nil {
			if info := lookupVar(v); info != nil {
				return info.clone()
			}
			// A variable typed as *template.Template without a tracked origin is partial.
			if isTemplateType(pi.info.TypeOf(e)) {
				part := newTemplateVarInfo()
				part.complete = false
				return part
			}
		}
		return nil
	case *ast.CallExpr:
		sel, isSel := e.Fun.(*ast.SelectorExpr)
		obj := calledObject(pi.info, e.Fun)
		if !isTemplateObject(obj) {
			return nil
		}
		isMethod := isSel && pi.info.Selections[sel] != nil
		base := newTemplateVarInfo()
		if isMethod {
			base = pi.extractTemplateExpr(sel.X, goDir, lookupVar, lookupFM)
			if base == nil {
				base = newTemplateVarInfo()
				base.complete = false
			}
		}
		switch obj.Name() {
		case "Must":
			if len(e.Args) > 0 {
				return pi.extractTemplateExpr(e.Args[0], goDir, lookupVar, lookupFM)
			}
			return nil
		case "New":
			return base
		case "Clone":
			return base
		case "Funcs":
			if len(e.Args) == 0 {
				base.funcMapComplete = false
				return base
			}
			fm := pi.resolveFuncMapExpr(e.Args[0], goDir, lookupFM)
			if fm == nil || !fm.complete {
				base.funcMapComplete = false
			}
			if fm != nil {
				for k, v := range fm.funcs {
					base.funcs[k] = v
				}
			}
			return base
		case "ParseFiles":
			files, ok := pi.parseFilesArgs(e.Args, goDir)
			if !ok || len(files) == 0 {
				base.complete = false
			}
			if len(files) > 0 {
				base.primaryFile = ""
				for i, f := range files {
					base.addFile(f, i == 0)
				}
			}
			return base
		case "ParseGlob":
			files, ok := pi.parseGlobArgs(e.Args, goDir)
			if !ok || len(files) == 0 {
				base.complete = false
			}
			for i, f := range files {
				base.addFile(f, base.primaryFile == "" && i == 0)
			}
			return base
		case "ParseFS":
			files, ok := pi.parseFSArgs(e.Args, goDir)
			if !ok || len(files) == 0 {
				base.complete = false
			}
			for i, f := range files {
				base.addFile(f, base.primaryFile == "" && i == 0)
			}
			return base
		default:
			if isMethod {
				// Unknown template method (Option, Delims, etc.): keep receiver state.
				return base
			}
			return nil
		}
	default:
		if isTemplateType(pi.info.TypeOf(expr)) {
			part := newTemplateVarInfo()
			part.complete = false
			return part
		}
		return nil
	}
}

func (pi *packageIndexer) recordStatementMutation(call *ast.CallExpr, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap, curVars map[*types.Var]*templateVarInfo) {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || pi.info.Selections[sel] == nil {
		return
	}
	obj := calledObject(pi.info, call.Fun)
	if !isTemplateObject(obj) {
		return
	}
	switch obj.Name() {
	case "ParseFiles", "ParseGlob", "ParseFS", "Funcs":
	default:
		return
	}
	recvVar := receiverVarObject(pi.info, sel.X)
	if recvVar == nil {
		return
	}
	base := curVars[recvVar]
	if base == nil {
		if prev := lookupVar(recvVar); prev != nil {
			base = prev.clone()
		}
	}
	if base == nil {
		if !isTemplateType(pi.info.TypeOf(sel.X)) {
			return
		}
		base = newTemplateVarInfo()
		base.complete = false
	}
	switch obj.Name() {
	case "ParseFiles":
		files, ok := pi.parseFilesArgs(call.Args, goDir)
		if !ok || len(files) == 0 {
			base.complete = false
		}
		if len(files) > 0 {
			base.primaryFile = ""
			for i, f := range files {
				base.addFile(f, i == 0)
			}
		}
	case "ParseGlob":
		files, ok := pi.parseGlobArgs(call.Args, goDir)
		if !ok || len(files) == 0 {
			base.complete = false
		}
		for i, f := range files {
			base.addFile(f, base.primaryFile == "" && i == 0)
		}
	case "ParseFS":
		files, ok := pi.parseFSArgs(call.Args, goDir)
		if !ok || len(files) == 0 {
			base.complete = false
		}
		for i, f := range files {
			base.addFile(f, base.primaryFile == "" && i == 0)
		}
	case "Funcs":
		if len(call.Args) == 0 {
			base.funcMapComplete = false
		} else {
			fm := pi.resolveFuncMapExpr(call.Args[0], goDir, lookupFM)
			if fm == nil || !fm.complete {
				base.funcMapComplete = false
			}
			if fm != nil {
				for k, v := range fm.funcs {
					base.funcs[k] = v
				}
			}
		}
	}
	curVars[recvVar] = base
}

func (pi *packageIndexer) parseFilesArgs(args []ast.Expr, goDir string) ([]string, bool) {
	var files []string
	okAll := true
	for _, arg := range args {
		s, ok := constString(pi.info, arg)
		if !ok {
			okAll = false
			continue
		}
		files = append(files, pi.resolveRelativeTemplatePath(goDir, s))
	}
	return files, okAll
}

// resolveRelativeTemplatePath resolves a ParseFiles path. Go executes template
// parsing relative to the process working directory, which in real projects may
// be the module/workspace root rather than the Go package directory (e.g.
// controllers/route.go parsing "templates/login.html"). Try the package dir
// first, then the workspace root, and fall back to the package-dir path.
func (pi *packageIndexer) resolveRelativeTemplatePath(goDir, p string) string {
	if filepath.IsAbs(p) {
		return filepath.Clean(p)
	}
	rel := filepath.FromSlash(p)
	candidates := []string{filepath.Join(goDir, rel), filepath.Join(pi.root, rel)}
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			if abs, err := filepath.Abs(c); err == nil {
				return filepath.Clean(abs)
			}
		}
	}
	abs, err := filepath.Abs(candidates[0])
	if err != nil {
		return filepath.Clean(candidates[0])
	}
	return filepath.Clean(abs)
}

func (pi *packageIndexer) parseGlobArgs(args []ast.Expr, goDir string) ([]string, bool) {
	if len(args) == 0 {
		return nil, false
	}
	pattern, ok := constString(pi.info, args[0])
	if !ok {
		return nil, false
	}
	var matches []string
	patterns := []string{pattern}
	if !filepath.IsAbs(pattern) {
		patterns = []string{
			filepath.Join(goDir, filepath.FromSlash(pattern)),
			filepath.Join(pi.root, filepath.FromSlash(pattern)),
		}
	}
	for _, candidatePattern := range patterns {
		if found, err := filepath.Glob(candidatePattern); err == nil && len(found) > 0 {
			matches = found
			break
		}
	}
	if len(matches) == 0 {
		return nil, false
	}
	sort.Strings(matches)
	out := make([]string, 0, len(matches))
	for _, m := range matches {
		if abs, err := filepath.Abs(m); err == nil {
			out = append(out, filepath.Clean(abs))
		}
	}
	return out, len(out) > 0
}

func (pi *packageIndexer) parseFSArgs(args []ast.Expr, goDir string) ([]string, bool) {
	if len(args) < 2 {
		return nil, false
	}
	fsExpr := ast.Unparen(args[0])
	var patterns []string
	okAll := true
	for _, arg := range args[1:] {
		s, ok := constString(pi.info, arg)
		if !ok {
			okAll = false
			continue
		}
		patterns = append(patterns, s)
	}
	if len(patterns) == 0 {
		return nil, false
	}
	// embed.FS: match against files embedded in this package.
	if t := pi.info.TypeOf(fsExpr); t != nil && strings.Contains(t.String(), "embed.FS") {
		var files []string
		seen := map[string]bool{}
		for _, raw := range pi.pkg.EmbedFiles {
			rel, err := filepath.Rel(goDir, raw)
			if err != nil {
				continue
			}
			relSlash := filepath.ToSlash(rel)
			for _, pattern := range patterns {
				if embedPatternMatch(pattern, relSlash) {
					abs, _ := filepath.Abs(raw)
					abs = filepath.Clean(abs)
					if !seen[abs] {
						seen[abs] = true
						files = append(files, abs)
					}
					break
				}
			}
		}
		sort.Strings(files)
		return files, okAll && len(files) > 0
	}
	// os.DirFS("dir") with constant directory.
	if call, ok := fsExpr.(*ast.CallExpr); ok {
		if obj := calledObject(pi.info, call.Fun); obj != nil && obj.Pkg() != nil && obj.Pkg().Path() == "os" && obj.Name() == "DirFS" && len(call.Args) == 1 {
			if dir, ok := constString(pi.info, call.Args[0]); ok {
				base := dir
				if !filepath.IsAbs(base) {
					base = filepath.Join(goDir, filepath.FromSlash(base))
				}
				var files []string
				seen := map[string]bool{}
				for _, pattern := range patterns {
					for _, f := range filesUnderDirectoryPattern(base, pattern) {
						abs, _ := filepath.Abs(f)
						abs = filepath.Clean(abs)
						if !seen[abs] {
							seen[abs] = true
							files = append(files, abs)
						}
					}
				}
				sort.Strings(files)
				return files, okAll && len(files) > 0
			}
		}
	}
	return nil, false
}

func embedPatternMatch(pattern, relSlash string) bool {
	pattern = strings.TrimPrefix(pattern, "all:")
	pattern = strings.TrimSuffix(pattern, "/")
	if pattern == "." || pattern == "" {
		return true
	}
	if strings.ContainsAny(pattern, "*?[") {
		ok, _ := path.Match(pattern, relSlash)
		if ok {
			return true
		}
		// A wildcard directory component: try matching prefix dirs.
		parts := strings.Split(pattern, "/")
		if len(parts) > 1 {
			relParts := strings.Split(relSlash, "/")
			if len(relParts) >= len(parts) {
				ok2, _ := path.Match(strings.Join(parts, "/"), strings.Join(relParts[:len(parts)], "/"))
				return ok2
			}
		}
		return false
	}
	return relSlash == pattern || strings.HasPrefix(relSlash, pattern+"/")
}

func filesUnderDirectoryPattern(base, pattern string) []string {
	pattern = filepath.ToSlash(pattern)
	full := filepath.Join(base, filepath.FromSlash(pattern))
	if strings.ContainsAny(pattern, "*?[") {
		matches, _ := filepath.Glob(full)
		var out []string
		for _, m := range matches {
			info, err := os.Stat(m)
			if err == nil && info.IsDir() {
				_ = filepath.WalkDir(m, func(p string, d fs.DirEntry, err error) error {
					if err == nil && !d.IsDir() {
						out = append(out, p)
					}
					return nil
				})
			} else if err == nil {
				out = append(out, m)
			}
		}
		sort.Strings(out)
		return out
	}
	info, err := os.Stat(full)
	if err != nil {
		return nil
	}
	if info.IsDir() {
		var out []string
		_ = filepath.WalkDir(full, func(p string, d fs.DirEntry, err error) error {
			if err == nil && !d.IsDir() {
				out = append(out, p)
			}
			return nil
		})
		sort.Strings(out)
		return out
	}
	return []string{full}
}

func (pi *packageIndexer) resolveFuncMapExpr(expr ast.Expr, goDir string, lookupFM func(*types.Var) *resolvedFuncMap) *resolvedFuncMap {
	expr = ast.Unparen(expr)
	switch e := expr.(type) {
	case *ast.Ident:
		if v := varObject(pi.info, e); v != nil {
			if fm := lookupFM(v); fm != nil {
				return fm.clone()
			}
		}
		return nil
	case *ast.CompositeLit:
		res := &resolvedFuncMap{funcs: map[string]*FuncInfo{}, complete: true}
		for _, elt := range e.Elts {
			kv, ok := elt.(*ast.KeyValueExpr)
			if !ok {
				res.complete = false
				continue
			}
			key, ok := constString(pi.info, kv.Key)
			if !ok {
				res.complete = false
				continue
			}
			valType := pi.info.TypeOf(kv.Value)
			sig, ok := valType.(*types.Signature)
			if !ok {
				res.complete = false
				continue
			}
			var pos token.Pos
			switch v := ast.Unparen(kv.Value).(type) {
			case *ast.Ident:
				if obj := pi.info.Uses[v]; obj != nil {
					pos = obj.Pos()
				}
			case *ast.SelectorExpr:
				if sel, ok := pi.info.Selections[v]; ok && sel != nil {
					pos = sel.Obj().Pos()
				} else if obj := pi.info.Uses[v.Sel]; obj != nil {
					pos = obj.Pos()
				}
			}
			res.funcs[key] = &FuncInfo{Name: key, Sig: sig, Pkg: pi.pkg.Types, Fset: pi.fset, Pos: pos}
		}
		return res
	default:
		return nil
	}
}

type fileSetKey string

func (idx *Index) buildSetsFromSites() {
	// Sites created from a multi-file variable share the same backing file list.
	groups := map[string]*TemplateSet{}
	for _, site := range idx.sites {
		key := strings.Join(site.groupFiles(), "\x00")
		set := groups[key]
		if set == nil {
			set = &TemplateSet{
				ID:              key,
				Files:           append([]string(nil), site.groupFiles()...),
				PrimaryFile:     site.PrimaryFile,
				Complete:        site.Complete,
				FuncMapComplete: site.FuncMapComplete,
				Funcs:           map[string]*FuncInfo{},
			}
			groups[key] = set
		}
		set.Complete = set.Complete && site.Complete
		set.FuncMapComplete = set.FuncMapComplete && site.FuncMapComplete
		for k, v := range site.Funcs {
			set.Funcs[k] = v
		}
		set.Sites = append(set.Sites, site)
		site.Set = set
	}
	sets := make([]*TemplateSet, 0, len(groups))
	for _, set := range groups {
		sets = append(sets, set)
	}
	sort.Slice(sets, func(i, j int) bool { return sets[i].ID < sets[j].ID })
	idx.Sets = sets
	for _, set := range sets {
		set.Graph = buildTemplateGraph(set.Files, set, nil, idx.Root)
	}
	for _, site := range idx.sites {
		file := filepath.Clean(site.File)
		idx.SitesByFile[file] = append(idx.SitesByFile[file], site)
	}
	for _, set := range sets {
		for _, f := range set.Files {
			f = filepath.Clean(f)
			if !containsSet(idx.SetsByFile[f], set) {
				idx.SetsByFile[f] = append(idx.SetsByFile[f], set)
			}
		}
	}
}

func containsString(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

func containsSet(list []*TemplateSet, s *TemplateSet) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

// siteGroupFiles returns the files belonging to the same template variable/chain.
// Site.GroupFiles is filled at discovery; fall back to the site file.
func (s *Site) groupFiles() []string {
	files := s.GroupFiles
	if len(files) == 0 {
		files = []string{s.File}
	}
	out := append([]string(nil), files...)
	for i := range out {
		out[i] = filepath.Clean(out[i])
	}
	sort.Strings(out)
	return out
}

func (idx *Index) applyConfigOverrides() {
	// dataTypes / templateSets overrides are applied after package discovery.
	overrideSets := []*TemplateSet{}
	for _, override := range idx.Config.TemplateSets {
		files := resolveConfigFilePatterns(idx.Root, override.Files)
		if len(files) == 0 {
			continue
		}
		sort.Strings(files)
		rootType := resolveTypeName(override.DataType, idx.TypeCandidates)
		var pkg *types.Package
		var fset *token.FileSet
		for _, p := range idx.TypeCandidates {
			if p != nil {
				pkg = p
				break
			}
		}
		set := &TemplateSet{ID: "config:" + strings.Join(files, "\x00"), Files: files, PrimaryFile: files[0], Complete: true, FuncMapComplete: true, Funcs: map[string]*FuncInfo{}}
		for _, f := range files {
			site := &Site{
				File: f, PrimaryFile: files[0], RootType: rootType, Pkg: pkg, Fset: fset,
				Funcs: map[string]*FuncInfo{}, FuncMapComplete: true, Complete: true, FromConfig: true, Set: set,
				GroupFiles: append([]string(nil), files...),
			}
			set.Sites = append(set.Sites, site)
			idx.SitesByFile[filepath.Clean(f)] = append(idx.SitesByFile[filepath.Clean(f)], site)
		}
		overrideSets = append(overrideSets, set)
	}
	// dataTypes without templateSets: attach root types to matching files, or
	// create partial config sets for files not otherwise associated.
	for pattern, typeName := range idx.Config.DataTypes {
		rootType := resolveTypeName(typeName, idx.TypeCandidates)
		if rootType == nil {
			continue
		}
		matched := map[string]bool{}
		for _, set := range idx.Sets {
			for _, f := range set.Files {
				if configPatternMatches(pattern, idx.Root, f) {
					matched[f] = true
					attachConfigRootType(set, idx, f, rootType)
				}
			}
		}
		// Scan template roots for matching files not in a discovered set.
		for _, f := range findTemplateFiles(idx.Root, idx.Config) {
			if !configPatternMatches(pattern, idx.Root, f) || matched[f] {
				continue
			}
			matched[f] = true
			files := []string{f}
			set := &TemplateSet{ID: "config-data:" + f, Files: files, PrimaryFile: f, Complete: false, FuncMapComplete: false, Funcs: map[string]*FuncInfo{}}
			var pkg *types.Package
			var fset *token.FileSet
			for _, p := range idx.TypeCandidates {
				if p != nil {
					pkg = p
					break
				}
			}
			site := &Site{File: f, PrimaryFile: f, RootType: rootType, Pkg: pkg, Fset: fset, Funcs: map[string]*FuncInfo{}, Complete: false, FuncMapComplete: false, FromConfig: true, Set: set, GroupFiles: files}
			set.Sites = append(set.Sites, site)
			idx.SitesByFile[filepath.Clean(f)] = append(idx.SitesByFile[filepath.Clean(f)], site)
			overrideSets = append(overrideSets, set)
		}
	}
	for _, set := range overrideSets {
		idx.Sets = append(idx.Sets, set)
		set.Graph = buildTemplateGraph(set.Files, set, nil, idx.Root)
		for _, f := range set.Files {
			f = filepath.Clean(f)
			if !containsSet(idx.SetsByFile[f], set) {
				idx.SetsByFile[f] = append(idx.SetsByFile[f], set)
			}
		}
	}
}

func attachConfigRootType(set *TemplateSet, idx *Index, file string, rootType types.Type) {
	for _, site := range set.Sites {
		if filepath.Clean(site.File) == filepath.Clean(file) {
			site.RootType = rootType
			return
		}
	}
	var pkg *types.Package
	for _, p := range idx.TypeCandidates {
		if p != nil {
			pkg = p
			break
		}
	}
	site := &Site{File: file, PrimaryFile: file, RootType: rootType, Pkg: pkg, Funcs: map[string]*FuncInfo{}, FuncMapComplete: false, Complete: false, FromConfig: true, Set: set, GroupFiles: append([]string(nil), set.Files...)}
	set.Sites = append(set.Sites, site)
	idx.SitesByFile[filepath.Clean(file)] = append(idx.SitesByFile[filepath.Clean(file)], site)
}

func resolveConfigFilePatterns(root string, patterns []string) []string {
	seen := map[string]bool{}
	var files []string
	for _, pattern := range patterns {
		p := pattern
		if !filepath.IsAbs(p) {
			p = filepath.Join(root, filepath.FromSlash(pattern))
		}
		matches, err := filepath.Glob(p)
		if err != nil || len(matches) == 0 {
			if _, err := os.Stat(p); err == nil {
				matches = []string{p}
			}
		}
		for _, m := range matches {
			info, err := os.Stat(m)
			if err != nil || info.IsDir() {
				continue
			}
			abs, _ := filepath.Abs(m)
			abs = filepath.Clean(abs)
			if !seen[abs] {
				seen[abs] = true
				files = append(files, abs)
			}
		}
	}
	sort.Strings(files)
	return files
}

func configPatternMatches(pattern, root, file string) bool {
	rel, err := filepath.Rel(root, file)
	if err != nil {
		rel = file
	}
	rel = filepath.ToSlash(rel)
	pattern = filepath.ToSlash(pattern)
	return matchGlob(pattern, rel) || matchGlob(pattern, filepath.Base(file)) || pattern == rel || pattern == filepath.Base(file)
}

func findTemplateFiles(root string, cfg WorkspaceConfig) []string {
	seen := map[string]bool{}
	var files []string
	for _, templateRoot := range cfg.TemplateRoots {
		absRoot := templateRoot
		if !filepath.IsAbs(absRoot) {
			absRoot = filepath.Join(root, filepath.FromSlash(templateRoot))
		}
		if _, err := os.Stat(absRoot); err != nil {
			continue
		}
		_ = filepath.WalkDir(absRoot, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			relRoot, _ := filepath.Rel(root, p)
			if d.IsDir() {
				name := d.Name()
				if p != absRoot && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "vendor" || isExcluded(filepath.ToSlash(relRoot), cfg.Exclude)) {
					return filepath.SkipDir
				}
				return nil
			}
			lower := strings.ToLower(d.Name())
			for _, ext := range cfg.TemplateExtensions {
				if strings.HasSuffix(lower, strings.ToLower(ext)) {
					abs, _ := filepath.Abs(p)
					abs = filepath.Clean(abs)
					if !seen[abs] && !isExcluded(filepath.ToSlash(relRoot), cfg.Exclude) {
						seen[abs] = true
						files = append(files, abs)
					}
					break
				}
			}
			return nil
		})
	}
	sort.Strings(files)
	return files
}

func (idx *Index) finalize() {
	// Ensure every template file has at least a partial singleton set so
	// navigation/diagnostics work without a discovered call site.
	for _, f := range findTemplateFiles(idx.Root, idx.Config) {
		f = filepath.Clean(f)
		if len(idx.SetsByFile[f]) > 0 {
			continue
		}
		set := &TemplateSet{ID: "singleton:" + f, Files: []string{f}, PrimaryFile: f, Complete: false, FuncMapComplete: false, Funcs: map[string]*FuncInfo{}}
		set.Graph = buildTemplateGraph(set.Files, set, nil, idx.Root)
		idx.Sets = append(idx.Sets, set)
		idx.SetsByFile[f] = []*TemplateSet{set}
	}
}

// buildTemplateGraph parses files (optionally overriding text for one path) and
// collects definitions and calls for a set.
func buildTemplateGraph(files []string, set *TemplateSet, overrides map[string]string, root string) *TemplateGraph {
	graph := &TemplateGraph{
		Files:       map[string]*TemplateFile{},
		Definitions: map[string][]*TemplateDefinition{},
		Set:         set,
	}
	for _, f := range files {
		f = filepath.Clean(f)
		text, ok := overrides[f]
		if !ok {
			data, err := os.ReadFile(f)
			if err != nil {
				// Missing file: keep set incomplete.
				set.Complete = false
				continue
			}
			text = string(data)
		}
		tf := parseTemplateFile(f, text)
		graph.Files[f] = tf
		for _, def := range tf.Definitions {
			graph.Definitions[def.Name] = append(graph.Definitions[def.Name], def)
		}
		graph.Calls = append(graph.Calls, tf.Calls...)
	}
	return graph
}
