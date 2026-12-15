package engine

import (
	"context"
	"fmt"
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

	"gohtml-lsp/gohelper/internal/adapters"
	"gohtml-lsp/gohelper/internal/scan"
)

type templateVarInfo struct {
	files           []string
	primaryFile     string
	funcs           map[string]*FuncInfo
	funcMapComplete bool
	complete        bool
	delimiters      scan.Delimiters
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
		delimiters:      v.delimiters,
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
	root            string
	cfg             WorkspaceConfig
	pkg             *packages.Package
	info            *types.Info
	fset            *token.FileSet
	finalVars       map[*types.Var]*templateVarInfo
	finalFuncs      map[*types.Var]*resolvedFuncMap
	sites           []*Site
	staticExprs     map[types.Object]ast.Expr
	funcDecls       map[types.Object]*ast.FuncDecl
	templateOrigins map[*types.Var]ast.Expr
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
		// Adapter config dataTypes may still need package types even when no
		// framework import appears in Go sources.
		for _, adapter := range cfg.Adapters {
			if strings.TrimSpace(adapter.DataType) != "" {
				if _, err := os.Stat(filepath.Join(root, "go.mod")); err == nil {
					dirs = append(dirs, ".")
				}
				break
			}
		}
	} else {
		for _, adapter := range cfg.Adapters {
			if strings.TrimSpace(adapter.DataType) != "" {
				if _, err := os.Stat(filepath.Join(root, "go.mod")); err == nil {
					if !containsString(dirs, ".") {
						dirs = append(dirs, ".")
					}
				}
				break
			}
		}
		sort.Strings(dirs)
	}
	if len(dirs) == 0 {
		idx.discoverAdapterSets(nil)
		idx.buildSetsFromSites()
		idx.applyConfigOverrides()
		idx.finalize()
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
	var indexers []*packageIndexer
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
		indexers = append(indexers, pi)
	}
	idx.discoverAdapterSets(indexers)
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
			if importPath == "html/template" || importPath == "text/template" || adapters.IsFrameworkImport(importPath) {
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

func (pi *packageIndexer) staticString(expr ast.Expr) (string, bool) {
	return pi.evalStaticString(expr, 0)
}

func (pi *packageIndexer) evalStaticString(expr ast.Expr, depth int) (string, bool) {
	if expr == nil || depth > 16 {
		return "", false
	}
	expr = ast.Unparen(expr)
	if s, ok := constString(pi.info, expr); ok {
		return s, true
	}
	switch e := expr.(type) {
	case *ast.BasicLit:
		if e.Kind == token.STRING {
			s, err := strconv.Unquote(e.Value)
			return s, err == nil
		}
	case *ast.Ident:
		if obj := pi.info.Uses[e]; obj != nil {
			if rhs := pi.staticExprs[obj]; rhs != nil {
				return pi.evalStaticString(rhs, depth+1)
			}
		}
		if obj := pi.info.Defs[e]; obj != nil {
			if rhs := pi.staticExprs[obj]; rhs != nil {
				return pi.evalStaticString(rhs, depth+1)
			}
		}
	case *ast.BinaryExpr:
		if e.Op == token.ADD {
			l, okL := pi.evalStaticString(e.X, depth+1)
			r, okR := pi.evalStaticString(e.Y, depth+1)
			if okL && okR {
				return l + r, true
			}
		}
	case *ast.CallExpr:
		obj := calledObject(pi.info, e.Fun)
		if obj == nil || obj.Pkg() == nil {
			break
		}
		switch obj.Pkg().Path() + "." + obj.Name() {
		case "fmt.Sprintf":
			if len(e.Args) == 0 {
				return "", false
			}
			format, ok := pi.evalStaticString(e.Args[0], depth+1)
			if !ok {
				return "", false
			}
			args := make([]any, 0, len(e.Args)-1)
			for _, arg := range e.Args[1:] {
				if s, ok := pi.evalStaticString(arg, depth+1); ok {
					args = append(args, s)
					continue
				}
				if i, ok := pi.staticInt(arg); ok {
					args = append(args, i)
					continue
				}
				return "", false
			}
			return fmt.Sprintf(format, args...), true
		case "fmt.Sprint":
			var b strings.Builder
			for _, arg := range e.Args {
				if s, ok := pi.evalStaticString(arg, depth+1); ok {
					b.WriteString(s)
				} else if i, ok := pi.staticInt(arg); ok {
					fmt.Fprint(&b, i)
				} else {
					return "", false
				}
			}
			return b.String(), true
		case "strings.Join":
			if len(e.Args) != 2 {
				return "", false
			}
			items, ok := pi.evalStaticStringSlice(e.Args[0], depth+1)
			if !ok {
				return "", false
			}
			sep, ok := pi.evalStaticString(e.Args[1], depth+1)
			if !ok {
				return "", false
			}
			return strings.Join(items, sep), true
		case "path.Join", "path/filepath.Join":
			parts := make([]string, 0, len(e.Args))
			for _, arg := range e.Args {
				s, ok := pi.evalStaticString(arg, depth+1)
				if !ok {
					return "", false
				}
				parts = append(parts, s)
			}
			if obj.Pkg().Path() == "path" {
				return path.Join(parts...), true
			}
			return filepath.Join(parts...), true
		case "strconv.Itoa":
			if len(e.Args) == 1 {
				if i, ok := pi.staticInt(e.Args[0]); ok {
					return strconv.Itoa(int(i)), true
				}
			}
		}
	case *ast.IndexExpr:
		if m, ok := pi.evalStaticStringMap(e.X, depth+1); ok {
			if key, ok := pi.evalStaticString(e.Index, depth+1); ok {
				if value, exists := m[key]; exists {
					return value, true
				}
			}
		}
	}
	return "", false
}

func (pi *packageIndexer) staticInt(expr ast.Expr) (int64, bool) {
	if tv, ok := pi.info.Types[expr]; ok && tv.Value != nil && tv.Value.Kind() == constant.Int {
		if v, ok := constant.Int64Val(tv.Value); ok {
			return v, true
		}
	}
	return 0, false
}

func (pi *packageIndexer) evalStaticStringSlice(expr ast.Expr, depth int) ([]string, bool) {
	expr = ast.Unparen(expr)
	if comp, ok := expr.(*ast.CompositeLit); ok {
		var out []string
		for _, elt := range comp.Elts {
			if kv, ok := elt.(*ast.KeyValueExpr); ok {
				elt = kv.Value
			}
			s, ok := pi.evalStaticString(elt, depth+1)
			if !ok {
				return nil, false
			}
			out = append(out, s)
		}
		return out, len(out) > 0
	}
	return nil, false
}

func (pi *packageIndexer) evalStaticStringMap(expr ast.Expr, depth int) (map[string]string, bool) {
	if depth > 16 {
		return nil, false
	}
	expr = ast.Unparen(expr)
	if id, ok := expr.(*ast.Ident); ok {
		obj := pi.info.Uses[id]
		if obj == nil {
			obj = pi.info.Defs[id]
		}
		if obj != nil {
			if rhs := pi.staticExprs[obj]; rhs != nil {
				return pi.evalStaticStringMap(rhs, depth+1)
			}
		}
		return nil, false
	}
	comp, ok := expr.(*ast.CompositeLit)
	if !ok {
		return nil, false
	}
	out := map[string]string{}
	for _, elt := range comp.Elts {
		kv, ok := elt.(*ast.KeyValueExpr)
		if !ok {
			return nil, false
		}
		key, ok := pi.evalStaticString(kv.Key, depth+1)
		if !ok {
			return nil, false
		}
		val, ok := pi.evalStaticString(kv.Value, depth+1)
		if !ok {
			return nil, false
		}
		out[key] = val
	}
	return out, len(out) > 0
}

func (pi *packageIndexer) evalStaticStringBound(expr ast.Expr, bindings map[*types.Var]ast.Expr, depth int) (string, bool) {
	if expr != nil && bindings != nil {
		if id, ok := ast.Unparen(expr).(*ast.Ident); ok {
			var obj types.Object
			obj = pi.info.Uses[id]
			if obj == nil {
				obj = pi.info.Defs[id]
			}
			if v, ok := obj.(*types.Var); ok {
				if bound, exists := bindings[v]; exists {
					return pi.evalStaticStringBound(bound, nil, depth+1)
				}
			}
		}
	}
	return pi.evalStaticString(expr, depth)
}

func (pi *packageIndexer) typeOfExprBound(expr ast.Expr, bindings map[*types.Var]ast.Expr, depth int) types.Type {
	if expr == nil || depth > 8 {
		return nil
	}
	if bindings != nil {
		if id, ok := ast.Unparen(expr).(*ast.Ident); ok {
			var obj types.Object = pi.info.Uses[id]
			if obj == nil {
				obj = pi.info.Defs[id]
			}
			if v, ok := obj.(*types.Var); ok {
				if bound, exists := bindings[v]; exists {
					return pi.typeOfExprBound(bound, nil, depth+1)
				}
			}
		}
	}
	if t := pi.info.TypeOf(expr); t != nil {
		return t
	}
	if lam, ok := ast.Unparen(expr).(*ast.FuncLit); ok && lam.Type.Results != nil {
		return pi.info.TypeOf(lam)
	}
	return nil
}

func (pi *packageIndexer) bindingsForCall(call *ast.CallExpr, decl *ast.FuncDecl, obj types.Object) map[*types.Var]ast.Expr {
	bindings := map[*types.Var]ast.Expr{}
	if decl == nil || decl.Type.Params == nil {
		return bindings
	}
	argIdx := 0
	for _, field := range decl.Type.Params.List {
		variadic := false
		if _, ok := field.Type.(*ast.Ellipsis); ok {
			variadic = true
		}
		for _, name := range field.Names {
			v, ok := pi.info.Defs[name].(*types.Var)
			if !ok {
				continue
			}
			if variadic {
				if argIdx < len(call.Args) {
					// Bind to the first variadic argument when unambiguous.
					bindings[v] = call.Args[argIdx]
				}
				argIdx = len(call.Args)
				continue
			}
			if argIdx < len(call.Args) {
				bindings[v] = call.Args[argIdx]
			}
			argIdx++
		}
	}
	return bindings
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

func (pi *packageIndexer) recordStaticDefinitions() {
	pi.staticExprs = map[types.Object]ast.Expr{}
	pi.funcDecls = map[types.Object]*ast.FuncDecl{}
	for _, file := range pi.pkg.Syntax {
		for _, decl := range file.Decls {
			switch d := decl.(type) {
			case *ast.FuncDecl:
				if obj := pi.info.Defs[d.Name]; obj != nil {
					pi.funcDecls[obj] = d
				}
			case *ast.GenDecl:
				for _, spec := range d.Specs {
					vs, ok := spec.(*ast.ValueSpec)
					if !ok {
						continue
					}
					for i, name := range vs.Names {
						obj := pi.info.Defs[name]
						if obj == nil {
							continue
						}
						switch {
						case len(vs.Values) == len(vs.Names):
							pi.staticExprs[obj] = vs.Values[i]
						case len(vs.Values) == 1 && len(vs.Names) >= 1:
							pi.staticExprs[obj] = vs.Values[0]
						}
					}
				}
			}
		}
	}
	// Local constant/string assignments also participate in static lookup.
	for _, file := range pi.pkg.Syntax {
		ast.Inspect(file, func(n ast.Node) bool {
			switch node := n.(type) {
			case *ast.AssignStmt:
				if len(node.Rhs) == len(node.Lhs) {
					for i, lhs := range node.Lhs {
						if id, ok := lhs.(*ast.Ident); ok {
							if obj := pi.info.Defs[id]; obj != nil {
								pi.staticExprs[obj] = node.Rhs[i]
							}
						}
					}
				} else if len(node.Rhs) == 1 && len(node.Lhs) >= 1 {
					if id, ok := node.Lhs[0].(*ast.Ident); ok {
						if obj := pi.info.Defs[id]; obj != nil {
							pi.staticExprs[obj] = node.Rhs[0]
						}
					}
				}
			}
			return true
		})
	}
}

func (pi *packageIndexer) indexPackage() {
	pi.recordStaticDefinitions()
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
			if ok {
				obj := calledObject(pi.info, call.Fun)
				if isTemplateObject(obj, "Execute", "ExecuteTemplate") && pi.info.Selections[sel] != nil {
					recv := pi.extractTemplateExpr(sel.X, goDir, lookupVar, lookupFM)
					if recv != nil && len(recv.files) > 0 {
						dataIdx := 1
						if obj.Name() == "ExecuteTemplate" {
							dataIdx = 2
						}
						if len(call.Args) > dataIdx {
							if rootType := pi.info.TypeOf(call.Args[dataIdx]); rootType != nil {
								targetTemplate := ""
								if obj.Name() == "ExecuteTemplate" && len(call.Args) >= 2 {
									if name, ok := pi.staticString(call.Args[1]); ok {
										targetTemplate = name
									}
								}
								pi.addSitesForExecution(call, recv, rootType, targetTemplate)
							}
						}
					}
					return true
				}
			}
			// Interprocedural wrapper/factory call sites.
			obj := calledObject(pi.info, call.Fun)
			if decl := pi.funcDecls[obj]; decl != nil && decl.Body != nil && !pi.isDirectTemplateCall(call) {
				pi.expandWrapperCall(call, decl, goDir, lookupVar, lookupFM, nil, 0)
			}
			return true
		})
	}
}

func (pi *packageIndexer) isDirectTemplateCall(call *ast.CallExpr) bool {
	if call == nil {
		return false
	}
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || pi.info.Selections[sel] == nil {
		return false
	}
	obj := calledObject(pi.info, call.Fun)
	if isTemplateObject(obj) {
		return true
	}
	// Also skip calls into standard library functions.
	return obj != nil && obj.Pkg() != nil && isTemplatePkg(obj.Pkg().Path())
}

func (pi *packageIndexer) addSitesForExecution(call *ast.CallExpr, recv *templateVarInfo, rootType types.Type, targetTemplate string) {
	if recv == nil || len(recv.files) == 0 || rootType == nil {
		return
	}
	pos := pi.fset.Position(call.Pos())
	for _, f := range recv.files {
		site := &Site{
			File:            f,
			GroupFiles:      append([]string(nil), recv.files...),
			PrimaryFile:     recv.primaryFile,
			GoFile:          pos.Filename,
			FuncName:        "Execute",
			Pos:             pos,
			RootType:        rootType,
			Pkg:             pi.pkg.Types,
			Fset:            pi.fset,
			Funcs:           recv.funcs,
			FuncMapComplete: recv.funcMapComplete,
			Complete:        recv.complete,
			TargetTemplate:  targetTemplate,
			Delimiters:      recv.delimiters.Normalize(),
		}
		pi.sites = appendUniqueSite(pi.sites, site)
	}
}

func substituteBoundExpr(expr ast.Expr, bindings map[*types.Var]ast.Expr, info *types.Info) ast.Expr {
	if expr == nil || bindings == nil {
		return expr
	}
	if id, ok := ast.Unparen(expr).(*ast.Ident); ok {
		var obj types.Object = info.Uses[id]
		if obj == nil {
			obj = info.Defs[id]
		}
		if v, ok := obj.(*types.Var); ok {
			if bound, exists := bindings[v]; exists {
				return bound
			}
		}
	}
	return expr
}

// expandWrapperCall instantiates template Execute/ExecuteTemplate calls found
// in a local wrapper function with the wrapper call's arguments bound.
func (pi *packageIndexer) expandWrapperCall(call *ast.CallExpr, decl *ast.FuncDecl, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap, outerBindings map[*types.Var]ast.Expr, depth int) {
	if depth > 4 || decl == nil || decl.Body == nil {
		return
	}
	bindings := pi.bindingsForCall(call, decl, nil)
	if len(outerBindings) > 0 {
		for v, bound := range bindings {
			bindings[v] = substituteBoundExpr(bound, outerBindings, pi.info)
		}
	}
	pos := pi.fset.Position(call.Pos())
	var walk func(n ast.Node)
	walk = func(n ast.Node) {
		if n == nil {
			return
		}
		ast.Inspect(n, func(node ast.Node) bool {
			if node == nil {
				return false
			}
			if fl, ok := node.(*ast.FuncLit); ok {
				_ = fl
				return false
			}
			innerCall, ok := node.(*ast.CallExpr)
			if !ok {
				return true
			}
			sel, ok := innerCall.Fun.(*ast.SelectorExpr)
			if ok {
				obj := calledObject(pi.info, innerCall.Fun)
				if isTemplateObject(obj, "Execute", "ExecuteTemplate") && pi.info.Selections[sel] != nil {
					recv := pi.extractTemplateExprBound(sel.X, goDir, lookupVar, lookupFM, bindings, depth+1)
					dataIdx := 1
					if obj.Name() == "ExecuteTemplate" {
						dataIdx = 2
					}
					if recv != nil && len(recv.files) > 0 && len(innerCall.Args) > dataIdx {
						rootType := pi.typeOfExprBound(innerCall.Args[dataIdx], bindings, 0)
						if rootType == nil {
							rootType = pi.info.TypeOf(innerCall.Args[dataIdx])
						}
						if rootType != nil {
							targetTemplate := ""
							if obj.Name() == "ExecuteTemplate" && len(innerCall.Args) >= 2 {
								if name, ok := pi.evalStaticStringBound(innerCall.Args[1], bindings, 0); ok {
									targetTemplate = name
								}
							}
							// Use the outer call position so multiple wrapper call sites stay distinct.
							for _, f := range recv.files {
								site := &Site{
									File:            f,
									GroupFiles:      append([]string(nil), recv.files...),
									PrimaryFile:     recv.primaryFile,
									GoFile:          pos.Filename,
									FuncName:        obj.Name(),
									Pos:             pos,
									RootType:        rootType,
									Pkg:             pi.pkg.Types,
									Fset:            pi.fset,
									Funcs:           recv.funcs,
									FuncMapComplete: recv.funcMapComplete,
									Complete:        recv.complete,
									TargetTemplate:  targetTemplate,
									Delimiters:      recv.delimiters.Normalize(),
								}
								pi.sites = appendUniqueSite(pi.sites, site)
							}
						}
					}
					return true
				}
			}
			// Nested wrapper call: substitute outer bindings and recurse.
			if innerDecl := pi.funcDecls[calledObject(pi.info, innerCall.Fun)]; innerDecl != nil && innerDecl.Body != nil && innerCall != call {
				pi.expandWrapperCall(innerCall, innerDecl, goDir, lookupVar, lookupFM, bindings, depth+1)
			}
			return true
		})
	}
	walk(decl.Body)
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
		if pi.templateOrigins == nil {
			pi.templateOrigins = map[*types.Var]ast.Expr{}
		}
		pi.templateOrigins[v] = rhs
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
			obj := calledObject(pi.info, node.Fun)
			if isTemplateObject(obj) || pi.callReturnsTemplate(obj) {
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

func (pi *packageIndexer) callReturnsTemplate(obj types.Object) bool {
	fn, ok := obj.(*types.Func)
	if !ok || fn == nil {
		return false
	}
	sig, ok := fn.Type().(*types.Signature)
	if !ok || sig.Results().Len() == 0 {
		return false
	}
	t := sig.Results().At(0).Type()
	if isTemplateType(t) {
		return true
	}
	if ptr, ok := t.(*types.Pointer); ok && isTemplateType(ptr) {
		return true
	}
	return false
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
	return pi.extractTemplateExprBound(expr, goDir, lookupVar, lookupFM, nil, 0)
}

func (pi *packageIndexer) extractTemplateExprBound(expr ast.Expr, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap, bindings map[*types.Var]ast.Expr, depth int) *templateVarInfo {
	if expr == nil || depth > 10 {
		return nil
	}
	expr = ast.Unparen(expr)
	switch e := expr.(type) {
	case *ast.Ident:
		if bindings != nil {
			if v, ok := pi.info.Uses[e].(*types.Var); ok {
				if bound, exists := bindings[v]; exists {
					return pi.extractTemplateExprBound(bound, goDir, lookupVar, lookupFM, nil, depth+1)
				}
			}
		}
		if v := varObject(pi.info, e); v != nil {
			cached := lookupVar(v)
			if bindings != nil && pi.templateOrigins != nil {
				if origin := pi.templateOrigins[v]; origin != nil {
					if fresh := pi.extractTemplateExprBound(origin, goDir, lookupVar, lookupFM, bindings, depth+1); fresh != nil && (len(fresh.files) > 0 || cached == nil) {
						return fresh
					}
				}
			}
			if cached != nil {
				return cached.clone()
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
			// Factory/helper function returning a template value.
			if fnDecl, ok := pi.funcDecls[obj]; ok && fnDecl != nil && fnDecl.Body != nil {
				bound := pi.bindingsForCall(e, fnDecl, obj)
				if len(bindings) > 0 {
					merged := make(map[*types.Var]ast.Expr, len(bound)+len(bindings))
					for k, v := range bindings {
						merged[k] = v
					}
					for k, v := range bound {
						merged[k] = substituteBoundExpr(v, bindings, pi.info)
					}
					bound = merged
				}
				result := pi.resolveTemplateFactory(fnDecl, goDir, lookupVar, lookupFM, bound, depth+1)
				if result != nil {
					return result
				}
			}
			return nil
		}
		isMethod := isSel && pi.info.Selections[sel] != nil
		base := newTemplateVarInfo()
		if isMethod {
			base = pi.extractTemplateExprBound(sel.X, goDir, lookupVar, lookupFM, bindings, depth+1)
			if base == nil {
				base = newTemplateVarInfo()
				base.complete = false
			}
		}
		switch obj.Name() {
		case "Must":
			if len(e.Args) > 0 {
				return pi.extractTemplateExprBound(e.Args[0], goDir, lookupVar, lookupFM, bindings, depth+1)
			}
			return nil
		case "New":
			return base
		case "Clone":
			return base
		case "Delims":
			if len(e.Args) >= 2 {
				left, okL := pi.evalStaticStringBound(e.Args[0], bindings, depth+1)
				right, okR := pi.evalStaticStringBound(e.Args[1], bindings, depth+1)
				if okL && okR && left != "" && right != "" && left != right {
					base.delimiters = scan.Delimiters{Left: left, Right: right}
				} else {
					base.complete = false
				}
			} else {
				base.complete = false
			}
			return base
		case "Funcs":
			if len(e.Args) == 0 {
				base.funcMapComplete = false
				return base
			}
			fm := pi.resolveFuncMapExprBound(e.Args[0], goDir, lookupFM, bindings, depth+1)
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
			files, ok := pi.parseFilesArgsBound(e.Args, goDir, bindings, depth+1)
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
			files, ok := pi.parseGlobArgsBound(e.Args, goDir, bindings, depth+1)
			if !ok || len(files) == 0 {
				base.complete = false
			}
			for i, f := range files {
				base.addFile(f, base.primaryFile == "" && i == 0)
			}
			return base
		case "ParseFS":
			files, ok := pi.parseFSArgsBound(e.Args, goDir, bindings, depth+1)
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

func mergeTemplateInfo(a, b *templateVarInfo) *templateVarInfo {
	if a == nil {
		return b
	}
	if b == nil {
		return a
	}
	out := a.clone()
	for _, f := range b.files {
		out.addFile(f, out.primaryFile == "")
	}
	for k, v := range b.funcs {
		out.funcs[k] = v
	}
	out.funcMapComplete = out.funcMapComplete && b.funcMapComplete
	out.complete = out.complete && b.complete
	if out.delimiters.Left == "" || out.delimiters.Right == "" {
		out.delimiters = b.delimiters
	} else if b.delimiters.Left != "" && b.delimiters.Left != out.delimiters.Left || b.delimiters.Right != "" && b.delimiters.Right != out.delimiters.Right {
		out.complete = false
	}
	return out
}

// resolveTemplateFactory evaluates return expressions of a local helper or
// factory function with its parameters bound to the call arguments.
func (pi *packageIndexer) resolveTemplateFactory(decl *ast.FuncDecl, goDir string, lookupVar func(*types.Var) *templateVarInfo, lookupFM func(*types.Var) *resolvedFuncMap, bindings map[*types.Var]ast.Expr, depth int) *templateVarInfo {
	var result *templateVarInfo
	foundReturn := false
	ast.Inspect(decl.Body, func(n ast.Node) bool {
		if n == nil {
			return false
		}
		switch node := n.(type) {
		case *ast.FuncLit:
			// Do not descend into nested closures.
			return false
		case *ast.ReturnStmt:
			if len(node.Results) == 0 {
				return true
			}
			foundReturn = true
			expr := node.Results[0]
			info := pi.extractTemplateExprBound(expr, goDir, lookupVar, lookupFM, bindings, depth+1)
			if info == nil {
				if isTemplateType(pi.info.TypeOf(expr)) || isTemplateType(pi.typeOfExprBound(expr, bindings, 0)) {
					info = newTemplateVarInfo()
					info.complete = false
				}
			}
			if info != nil {
				result = mergeTemplateInfo(result, info)
			}
		}
		return true
	})
	if result == nil && foundReturn {
		return nil
	}
	if result != nil && !isTemplateType(pi.typeOfExprFromDecl(decl)) {
		// Still return: local helper may return template directly.
	}
	return result
}

func (pi *packageIndexer) typeOfExprFromDecl(decl *ast.FuncDecl) types.Type {
	if decl == nil || decl.Type.Results == nil || len(decl.Type.Results.List) == 0 {
		return nil
	}
	field := decl.Type.Results.List[0]
	if id, ok := field.Type.(*ast.Ident); ok {
		return pi.info.TypeOf(id)
	}
	return pi.info.TypeOf(field.Type)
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
	case "ParseFiles", "ParseGlob", "ParseFS", "Funcs", "Delims":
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
	case "Delims":
		if len(call.Args) >= 2 {
			left, okL := pi.staticString(call.Args[0])
			right, okR := pi.staticString(call.Args[1])
			if okL && okR && left != "" && right != "" && left != right && !strings.ContainsAny(left+right, " \t\r\n") {
				base.delimiters = scan.Delimiters{Left: left, Right: right}
			} else {
				base.complete = false
			}
		} else {
			base.complete = false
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
	return pi.parseFilesArgsBound(args, goDir, nil, 0)
}

func (pi *packageIndexer) parseFilesArgsBound(args []ast.Expr, goDir string, bindings map[*types.Var]ast.Expr, depth int) ([]string, bool) {
	var files []string
	okAll := true
	for _, arg := range args {
		s, ok := pi.evalStaticStringBound(arg, bindings, depth+1)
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
	return pi.parseGlobArgsBound(args, goDir, nil, 0)
}

func (pi *packageIndexer) parseGlobArgsBound(args []ast.Expr, goDir string, bindings map[*types.Var]ast.Expr, depth int) ([]string, bool) {
	if len(args) == 0 {
		return nil, false
	}
	pattern, ok := pi.evalStaticStringBound(args[0], bindings, depth+1)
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
	return pi.parseFSArgsBound(args, goDir, nil, 0)
}

func (pi *packageIndexer) parseFSArgsBound(args []ast.Expr, goDir string, bindings map[*types.Var]ast.Expr, depth int) ([]string, bool) {
	if len(args) < 2 {
		return nil, false
	}
	fsExpr := ast.Unparen(args[0])
	var patterns []string
	okAll := true
	for _, arg := range args[1:] {
		s, ok := pi.evalStaticStringBound(arg, bindings, depth+1)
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
			if dir, ok := pi.evalStaticStringBound(call.Args[0], bindings, depth+1); ok {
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
	return pi.resolveFuncMapExprBound(expr, goDir, lookupFM, nil, 0)
}

func (pi *packageIndexer) resolveFuncMapExprBound(expr ast.Expr, goDir string, lookupFM func(*types.Var) *resolvedFuncMap, bindings map[*types.Var]ast.Expr, depth int) *resolvedFuncMap {
	expr = ast.Unparen(expr)
	if bindings != nil {
		if id, ok := expr.(*ast.Ident); ok {
			if v, ok := pi.info.Uses[id].(*types.Var); ok {
				if bound, exists := bindings[v]; exists {
					return pi.resolveFuncMapExprBound(bound, goDir, lookupFM, nil, depth+1)
				}
			}
		}
	}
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
			key, ok := pi.staticString(kv.Key)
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

type adapterTemplateSource struct {
	adapter string
	dirs    []string
	files   []string
}

func adapterSettings(cfg WorkspaceConfig, name string) adapters.Settings {
	st, ok := cfg.Adapters[name]
	if !ok {
		return adapters.Settings{}
	}
	out := adapters.Settings{
		Disabled:      st.Disabled,
		TemplateRoots: append([]string(nil), st.TemplateRoots...),
		LayoutDirs:    append([]string(nil), st.LayoutDirs...),
		PartialDirs:   append([]string(nil), st.PartialDirs...),
		DataType:      st.DataType,
	}
	return out
}

func receiverNamedType(info *types.Info, expr ast.Expr) (pkgPath, typeName string) {
	t := info.TypeOf(expr)
	if t == nil {
		return "", ""
	}
	for {
		switch u := t.(type) {
		case *types.Pointer:
			t = u.Elem()
		case *types.Named:
			obj := u.Obj()
			if obj != nil && obj.Pkg() != nil {
				return obj.Pkg().Path(), obj.Name()
			}
			return "", ""
		case *types.Alias:
			t = types.Unalias(u)
		default:
			named, ok := t.(interface{ Obj() *types.TypeName })
			if ok && named.Obj() != nil && named.Obj().Pkg() != nil {
				return named.Obj().Pkg().Path(), named.Obj().Name()
			}
			return "", ""
		}
	}
}

func (idx *Index) discoverAdapterSets(indexers []*packageIndexer) {
	settingsFor := func(name string) adapters.Settings { return adapterSettings(idx.Config, name) }
	if idx.AdapterStatus == nil {
		idx.AdapterStatus = map[string]string{}
	}
	for _, name := range []string{adapters.Hugo, adapters.Gin, adapters.Echo, adapters.Fiber} {
		if settingsFor(name).Disabled {
			idx.AdapterStatus[name] = "disabled by config"
		}
	}
	adapterFiles := map[string][]string{}
	var adapterSites []*Site
	// Collect framework loader calls and render calls from loaded Go packages.
	for _, pi := range indexers {
		goDir := filepath.Dir(pi.fset.Position(pi.pkg.Syntax[0].Pos()).Filename)
		loaderPatterns := map[string][]string{}
		var renderCalls []struct {
			adapter   string
			name      string
			dataType  types.Type
			pos       token.Position
			hasData   bool
			ambiguous bool
		}
		for _, file := range pi.pkg.Syntax {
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
				if obj == nil || obj.Pkg() == nil {
					return true
				}
				importPath := obj.Pkg().Path()
				adapter := adapters.NamedAdapter(importPath)
				if adapter == "" && obj.Pkg().Name() != "html" && obj.Pkg().Name() != "template" {
					return true
				}
				// Render calls: use the method's package and receiver type.
				recvPath, recvType := receiverNamedType(pi.info, sel.X)
				if recvPath == "" {
					recvPath = importPath
					recvType = obj.Pkg().Name()
				}
				if args, matched := adapters.MatchRenderCall(recvPath, recvType, obj.Name(), len(call.Args)); matched {
					st := settingsFor(args.Adapter)
					if st.Disabled {
						return true
					}
					name, hasName := pi.staticString(call.Args[args.NameArg])
					var dataType types.Type
					hasData := args.DataArg < len(call.Args)
					if hasData {
						dataType = pi.info.TypeOf(call.Args[args.DataArg])
					}
					if !hasName || name == "" {
						// Dynamic template names stay partial: no fabricated target.
						return true
					}
					if st.DataType != "" {
						dataType = nil // resolved after all type candidates are collected
						hasData = false
					}
					renderCalls = append(renderCalls, struct {
						adapter   string
						name      string
						dataType  types.Type
						pos       token.Position
						hasData   bool
						ambiguous bool
					}{adapter: args.Adapter, name: name, dataType: dataType, pos: pi.fset.Position(call.Pos()), hasData: hasData})
					return true
				}
				if kind, ok := adapters.LoaderMethod(recvPath, recvType, obj.Name()); ok {
					base := adapters.NamedAdapter(recvPath)
					if base == "" {
						base = adapter
					}
					if settingsFor(base).Disabled {
						return true
					}
					if kind == "glob" && len(call.Args) >= 1 {
						if pattern, ok := pi.staticString(call.Args[0]); ok {
							loaderPatterns[base] = append(loaderPatterns[base], "glob:"+pattern)
						}
					} else if kind == "files" {
						for _, arg := range call.Args {
							if f, ok := pi.staticString(arg); ok {
								loaderPatterns[base] = append(loaderPatterns[base], "file:"+f)
							}
						}
					}
				}
				return true
			})
		}
		// Resolve template files for each adapter present in this package.
		adapterNames := map[string]bool{}
		for _, rc := range renderCalls {
			adapterNames[rc.adapter] = true
		}
		for name := range loaderPatterns {
			adapterNames[name] = true
		}
		for adapterName := range adapterNames {
			st := settingsFor(adapterName)
			files := adapterFiles[adapterName]
			if len(st.TemplateRoots) > 0 {
				files = adapters.FindTemplateFiles(pi.root, st.TemplateRoots, idx.Config.TemplateExtensions, idx.Config.Exclude)
			} else {
				for _, entry := range loaderPatterns[adapterName] {
					if strings.HasPrefix(entry, "glob:") {
						pattern := strings.TrimPrefix(entry, "glob:")
						patterns := []string{pattern}
						if !filepath.IsAbs(pattern) {
							patterns = []string{filepath.Join(goDir, filepath.FromSlash(pattern)), filepath.Join(pi.root, filepath.FromSlash(pattern))}
						}
						for _, candidatePattern := range patterns {
							matches, _ := filepath.Glob(candidatePattern)
							for _, match := range matches {
								if info, err := os.Stat(match); err == nil && !info.IsDir() {
									abs, _ := filepath.Abs(match)
									files = append(files, filepath.Clean(abs))
								} else if err == nil && info.IsDir() {
									files = append(files, adapters.FindTemplateFiles(pi.root, []string{match}, idx.Config.TemplateExtensions, idx.Config.Exclude)...)
								}
							}
							if len(matches) > 0 {
								break
							}
						}
					} else if strings.HasPrefix(entry, "file:") {
						p := strings.TrimPrefix(entry, "file:")
						abs := p
						if !filepath.IsAbs(abs) {
							abs = filepath.Join(pi.root, filepath.FromSlash(p))
						}
						if _, err := os.Stat(abs); err != nil {
							alt := filepath.Join(goDir, filepath.FromSlash(p))
							if _, err2 := os.Stat(alt); err2 == nil {
								abs = alt
							}
						}
						if info, err := os.Stat(abs); err == nil && !info.IsDir() {
							abs, _ = filepath.Abs(abs)
							files = append(files, filepath.Clean(abs))
						}
					}
				}
				if len(files) == 0 {
					// Check conventional directories for extension-matching files.
					for _, dir := range adapters.DefaultTemplateDirs() {
						found := adapters.FindTemplateFiles(pi.root, []string{dir}, idx.Config.TemplateExtensions, idx.Config.Exclude)
						for _, f := range found {
							// Only include files that look like HTML/template files for web frameworks.
							files = append(files, f)
						}
					}
				}
			}
			files = uniqueSortedPaths(files)
			adapterFiles[adapterName] = files
			if len(files) == 0 {
				if _, ok := idx.AdapterStatus[adapterName]; !ok {
					idx.AdapterStatus[adapterName] = "partial: no matching template files found; configure adapters." + adapterName + ".templateRoots or templateSets"
				}
				continue
			}
			cfgType := resolveTypeName(st.DataType, idx.TypeCandidates)
			renderCount := 0
			for _, rc := range renderCalls {
				if rc.adapter == adapterName {
					renderCount++
				}
			}
			adapterComplete := len(st.TemplateRoots) > 0 || len(loaderPatterns[adapterName]) > 0
			if renderCount > 0 && adapterComplete {
				idx.AdapterStatus[adapterName] = fmt.Sprintf("resolved %d template files, %d render calls", len(files), renderCount)
			} else if renderCount > 0 {
				idx.AdapterStatus[adapterName] = fmt.Sprintf("partial: discovered %d template files by convention and %d render calls; configure adapters.%s.templateRoots or templateSets", len(files), renderCount, adapterName)
			} else {
				idx.AdapterStatus[adapterName] = fmt.Sprintf("partial: resolved %d template files without a static render call", len(files))
			}
			for _, rc := range renderCalls {
				if rc.adapter != adapterName {
					continue
				}
				rootType := rc.dataType
				if st.DataType != "" {
					rootType = cfgType
				} else if !rc.hasData {
					rootType = nil
				}
				for _, f := range files {
					site := &Site{
						File:            f,
						GroupFiles:      append([]string(nil), files...),
						PrimaryFile:     files[0],
						GoFile:          rc.pos.Filename,
						FuncName:        adapterName + ".Render",
						Pos:             rc.pos,
						RootType:        rootType,
						Complete:        adapterComplete,
						FuncMapComplete: false,
						Funcs:           map[string]*FuncInfo{},
						TargetTemplate:  rc.name,
						Adapter:         adapterName,
						Delimiters:      idx.Config.Delimiters.Normalize(),
					}
					if rc.pos.Line > 0 {
						adapterSites = appendUniqueSite(adapterSites, site)
					}
				}
			}
			if len(renderCalls) == 0 && cfgType != nil {
				for _, f := range files {
					site := &Site{
						File: f, GroupFiles: append([]string(nil), files...), PrimaryFile: files[0],
						RootType: cfgType, Complete: adapterComplete, FromConfig: true, Funcs: map[string]*FuncInfo{},
						Adapter: adapterName, Delimiters: idx.Config.Delimiters.Normalize(),
					}
					adapterSites = appendUniqueSite(adapterSites, site)
				}
			} else if len(renderCalls) == 0 {
				for _, f := range files {
					site := &Site{
						File: f, GroupFiles: append([]string(nil), files...), PrimaryFile: files[0],
						Complete: adapterComplete, Funcs: map[string]*FuncInfo{}, Adapter: adapterName,
						Delimiters: idx.Config.Delimiters.Normalize(),
					}
					adapterSites = appendUniqueSite(adapterSites, site)
				}
			}
		}
	}
	// Hugo filesystem adapter.
	hugoSettings := settingsFor(adapters.Hugo)
	if !hugoSettings.Disabled {
		result := adapters.DetectHugo(idx.Root, idx.Config.TemplateExtensions, idx.Config.Exclude, hugoSettings)
		if len(result.Files) > 0 {
			adapterFiles[adapters.Hugo] = result.Files
			idx.AdapterStatus[adapters.Hugo] = fmt.Sprintf("resolved %d layout files", len(result.Files))
			rootType := resolveTypeName(hugoSettings.DataType, idx.TypeCandidates)
			for _, f := range result.Files {
				site := &Site{
					File:        f,
					GroupFiles:  append([]string(nil), result.Files...),
					PrimaryFile: result.Files[0],
					RootType:    rootType,
					Complete:    true,
					Funcs:       map[string]*FuncInfo{},
					FromConfig:  rootType != nil,
					Adapter:     adapters.Hugo,
					Delimiters:  idx.Config.Delimiters.Normalize(),
				}
				adapterSites = appendUniqueSite(adapterSites, site)
			}
		} else if result.Ambiguous && result.Reason != "" {
			idx.AdapterStatus[adapters.Hugo] = "partial: " + result.Reason
			idx.LoadErrors = append(idx.LoadErrors, result.Reason)
		}
	}
	if len(adapterSites) > 0 {
		idx.sites = append(idx.sites, adapterSites...)
	}
}

func uniqueSortedPaths(files []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(files))
	for _, f := range files {
		abs, err := filepath.Abs(f)
		if err != nil {
			abs = f
		}
		abs = filepath.Clean(abs)
		if !seen[abs] {
			seen[abs] = true
			out = append(out, abs)
		}
	}
	sort.Strings(out)
	return out
}

type fileSetKey string

func (idx *Index) buildSetsFromSites() {
	// Sites created from a multi-file variable share the same backing file list.
	groups := map[string]*TemplateSet{}
	for _, site := range idx.sites {
		key := strings.Join(site.groupFiles(), "\x00")
		set := groups[key]
		if set == nil {
			setDelims := site.Delimiters.Normalize()
			set = &TemplateSet{
				ID:              key,
				Files:           append([]string(nil), site.groupFiles()...),
				PrimaryFile:     site.PrimaryFile,
				Complete:        site.Complete,
				FuncMapComplete: site.FuncMapComplete,
				Funcs:           map[string]*FuncInfo{},
				Delimiters:      setDelims,
			}
			groups[key] = set
		}
		siteDelims := site.Delimiters.Normalize()
		if siteDelims != set.Delimiters.Normalize() {
			set.Complete = false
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
		if set.Delimiters.Left == "" || set.Delimiters.Right == "" {
			set.Delimiters = idx.Config.Delimiters.Normalize()
		}
		if idx.Config.DelimitersExplicit {
			set.Delimiters = idx.Config.Delimiters.Normalize()
		}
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
		delims := idx.Config.Delimiters.Normalize()
		if override.Delimiters != nil {
			delims = scan.Delimiters{Left: override.Delimiters.Left, Right: override.Delimiters.Right}.Normalize()
		}
		set := &TemplateSet{ID: "config:" + strings.Join(files, "\x00"), Files: files, PrimaryFile: files[0], Complete: true, FuncMapComplete: true, Funcs: map[string]*FuncInfo{}, Delimiters: delims, FromConfig: true}
		for _, f := range files {
			site := &Site{
				File: f, PrimaryFile: files[0], RootType: rootType, Pkg: pkg, Fset: fset,
				Funcs: map[string]*FuncInfo{}, FuncMapComplete: true, Complete: true, FromConfig: true, Set: set,
				GroupFiles: append([]string(nil), files...), Delimiters: delims,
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
			delims := idx.Config.Delimiters.Normalize()
			set := &TemplateSet{ID: "config-data:" + f, Files: files, PrimaryFile: f, Complete: false, FuncMapComplete: false, Funcs: map[string]*FuncInfo{}, Delimiters: delims, FromConfig: true}
			var pkg *types.Package
			var fset *token.FileSet
			for _, p := range idx.TypeCandidates {
				if p != nil {
					pkg = p
					break
				}
			}
			site := &Site{File: f, PrimaryFile: f, RootType: rootType, Pkg: pkg, Fset: fset, Funcs: map[string]*FuncInfo{}, Complete: false, FuncMapComplete: false, FromConfig: true, Set: set, GroupFiles: files, Delimiters: delims}
			set.Sites = append(set.Sites, site)
			idx.SitesByFile[filepath.Clean(f)] = append(idx.SitesByFile[filepath.Clean(f)], site)
			overrideSets = append(overrideSets, set)
		}
	}
	for _, set := range overrideSets {
		idx.Sets = append(idx.Sets, set)
		if set.Delimiters.Left == "" || set.Delimiters.Right == "" {
			set.Delimiters = idx.Config.Delimiters.Normalize()
		}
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
	site := &Site{File: file, PrimaryFile: file, RootType: rootType, Pkg: pkg, Funcs: map[string]*FuncInfo{}, FuncMapComplete: false, Complete: false, FromConfig: true, Set: set, GroupFiles: append([]string(nil), set.Files...), Delimiters: set.Delimiters.Normalize()}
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
		set := &TemplateSet{ID: "singleton:" + f, Files: []string{f}, PrimaryFile: f, Complete: false, FuncMapComplete: false, Funcs: map[string]*FuncInfo{}, Delimiters: idx.Config.Delimiters.Normalize()}
		set.Graph = buildTemplateGraph(set.Files, set, nil, idx.Root)
		idx.Sets = append(idx.Sets, set)
		idx.SetsByFile[f] = []*TemplateSet{set}
	}
}

// buildTemplateGraph parses files (optionally overriding text for one path) and
// collects definitions and calls for a set.
func buildTemplateGraph(files []string, set *TemplateSet, overrides map[string]string, root string) *TemplateGraph {
	delims := scan.DefaultDelimiters()
	if set != nil {
		delims = set.Delimiters.Normalize()
	}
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
		tf := parseTemplateFileWithDelims(f, text, delims)
		graph.Files[f] = tf
		for _, def := range tf.Definitions {
			graph.Definitions[def.Name] = append(graph.Definitions[def.Name], def)
		}
		graph.Calls = append(graph.Calls, tf.Calls...)
	}
	return graph
}
