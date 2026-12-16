package engine

import (
	"fmt"
	"go/token"
	"go/types"
	"path/filepath"
	"sort"
	"strings"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

func delimitersForParts(index *Index, cfg WorkspaceConfig, file string) scan.Delimiters {
	if index != nil {
		if set := primarySetForFile(index, file); set != nil {
			return set.Delimiters.Normalize()
		}
	}
	return cfg.Delimiters.Normalize()
}

func primarySetForFile(index *Index, file string) *TemplateSet {
	sets := index.SetsByFile[filepath.Clean(file)]
	if len(sets) == 0 {
		return nil
	}
	for _, set := range sets {
		if set.FromConfig && set.Complete {
			return set
		}
	}
	for _, set := range sets {
		if filepath.Clean(set.PrimaryFile) == filepath.Clean(file) && set.Complete {
			return set
		}
	}
	for _, set := range sets {
		if set.Complete {
			return set
		}
	}
	return sets[0]
}

func graphWithOverride(set *TemplateSet, root, file, text string) *TemplateGraph {
	if set == nil {
		tf := parseTemplateFileWithDelims(file, text, scan.DefaultDelimiters())
		g := &TemplateGraph{Files: map[string]*TemplateFile{file: tf}, Definitions: map[string][]*TemplateDefinition{}}
		for _, def := range tf.Definitions {
			g.Definitions[def.Name] = append(g.Definitions[def.Name], def)
		}
		return g
	}
	setCopy := *set
	files := append([]string(nil), set.Files...)
	found := false
	for i := range files {
		if filepath.Clean(files[i]) == filepath.Clean(file) {
			files[i] = file
			found = true
		}
	}
	if !found {
		files = append(files, file)
	}
	setCopy.Files = files
	return buildTemplateGraph(files, &setCopy, map[string]string{file: text}, root)
}

func locForGoPos(fset *token.FileSet, pos token.Pos, name string) *protocol.Location {
	if fset == nil || !pos.IsValid() {
		return nil
	}
	p := fset.Position(pos)
	if p.Filename == "" {
		return nil
	}
	line := p.Line - 1
	if line < 0 {
		line = 0
	}
	startChar := utf16Column(p.Filename, p.Line, p.Column)
	return &protocol.Location{
		Uri: fileURI(p.Filename),
		Range: protocol.Range{
			Start: protocol.Position{Line: line, Character: startChar},
			End:   protocol.Position{Line: line, Character: startChar + utf16Len([]rune(name))},
		},
	}
}

func (m *Manager) Hover(uri, text string, protoPos protocol.Position) protocol.HoverResult {
	pos := internalPos(protoPos)
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.HoverResult{Status: "unknown", Reason: filePath}
	}
	filePath = filepath.Clean(filePath)
	delims := delimitersForParts(nil, view.Config, filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.HoverResult{Status: "unknown", Reason: view.Error}
		}
		return protocol.HoverResult{Status: "indexing", Reason: "project index is being built", Indexing: true}
	}
	index := view.Index
	delims = delimitersForParts(index, view.Config, filePath)
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return protocol.HoverResult{Status: "not-in-action"}
	}
	cStart, cEnd, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	tokens := tokenizeAction(text, cStart, cEnd)
	selected := tokenAt(tokens, off)
	if selected == nil {
		return protocol.HoverResult{Status: "none"}
	}
	tf := parseTemplateFileWithDelims(filePath, text, delims)
	actionIndex := actionIndexByStart(parsed.Actions, action.StartByte)
	flowEnvAt := func() (flowEnv, bool) {
		set := primarySetForFile(index, filePath)
		graph := graphWithOverride(set, index.Root, filePath, text)
		return analyzeGraphFlow(index, graph).envFor(filePath, actionIndex)
	}
	rangeAt := func(start, end int) *protocol.Range {
		r := protoRange(tf.LineIndex().RangeAt(start, end))
		return &r
	}

	// Template-name strings in define/block/template actions.
	if selected.kind == "string" && (action.Keyword == "define" || action.Keyword == "block" || action.Keyword == "template") {
		name, litStart, litEnd, ok := firstStringLiteral(text, cStart, cEnd)
		if ok && selected.start >= litStart && selected.start < litEnd {
			set := primarySetForFile(index, filePath)
			graph := graphWithOverride(set, index.Root, filePath, text)
			defs := graph.Definitions[name]
			var b strings.Builder
			fmt.Fprintf(&b, "template `%s`", name)
			if len(defs) == 0 {
				b.WriteString("\n\nNo definition found in this template set.")
			} else {
				b.WriteString("\n\nDefined in:")
				seen := map[string]bool{}
				for _, def := range defs {
					rel, err := filepath.Rel(index.Root, def.File)
					if err != nil {
						rel = def.File
					}
					if !seen[rel] {
						seen[rel] = true
						fmt.Fprintf(&b, "\n- `%s`", filepath.ToSlash(rel))
					}
				}
			}
			return protocol.HoverResult{Status: "ok", Contents: b.String(), Range: rangeAt(selected.start, selected.end)}
		}
	}

	// Variables ($x).
	if selected.kind == "variable" {
		if selected.text == "$" {
			sites := index.SitesByFile[filePath]
			site := chooseSite(sites, filePath)
			if site != nil && site.RootType != nil {
				content := fmt.Sprintf("root template value (`.`): `%s`", typeString(site.RootType))
				return protocol.HoverResult{Status: "ok", Contents: content, Range: rangeAt(selected.start, selected.end)}
			}
			return protocol.HoverResult{Status: "none"}
		}
		decl := findVarDecl(tf, selected.text, actionIndex)
		if decl == nil {
			return protocol.HoverResult{Status: "none"}
		}
		var b strings.Builder
		fmt.Fprintf(&b, "template variable `%s`", decl.Name)
		if decl.InitExpr != "" {
			fmt.Fprintf(&b, "\n\n```go\n%s := %s\n```", decl.Name, decl.InitExpr)
		}
		if env, ok := flowEnvAt(); ok {
			if varType := env.vars[selected.text]; !varType.empty() {
				fmt.Fprintf(&b, "\n\nType: `%s`", typeSetString(varType))
			}
		}
		return protocol.HoverResult{Status: "ok", Contents: b.String(), Range: rangeAt(selected.start, selected.end)}
	}

	selIdx := tokenIndex(tokens, selected)

	// Root-dot chains (.User.Name), including branch/call-edge flow types.
	if selected.kind == "ident" {
		if chain, ok := dotChainAt(text, tokens, selIdx); ok {
			sites := index.SitesByFile[filePath]
			site := chooseSite(sites, filePath)
			if site == nil {
				return protocol.HoverResult{Status: "unknown", Reason: fmt.Sprintf("no dot type available for this template file (no site; sites=%d sets=%d keys=%q setKeys=%q)", len(sites), len(index.SetsByFile[filePath]), debugMatchingKeys(index.SitesByFile, filePath), debugMatchingKeys(index.SetsByFile, filePath))}
			}
			base := typeSet{}
			env, flowOK := flowEnvAt()
			if flowOK {
				base = env.dot
			} else if site.RootType != nil {
				base = typeSetOf(site.RootType)
			}
			if base.empty() {
				set := primarySetForFile(index, filePath)
				setSites := 0
				if set != nil {
					setSites = len(set.Sites)
				}
				return protocol.HoverResult{Status: "unknown", Reason: fmt.Sprintf("no dot type available for this template file (flowOK=%v siteRoot=%v file=%q siteFile=%q sets=%d setSites=%d)", flowOK, site.RootType != nil, filePath, site.File, len(index.SetsByFile[filePath]), setSites)}
			}
			current := base
			for idx, segment := range chain {
				next := typeAfterMemberInTypeSet(current, segment)
				if next.empty() {
					if _, ok := lookupMemberInTypeSet(current, segment); !ok {
						return protocol.HoverResult{Status: "unknown", Reason: fmt.Sprintf("cannot resolve %q on %s", segment, typeSetString(current))}
					}
					if idx != len(chain)-1 {
						return protocol.HoverResult{Status: "unknown", Reason: fmt.Sprintf("%q has no single completion type", segment)}
					}
				}
				current = next
			}
			objects, finalType, ok := memberObjectsInTypeSet(base, chain)
			if !ok || len(objects) == 0 {
				return protocol.HoverResult{Status: "none"}
			}
			member := objects[0]
			var content string
			switch o := member.(type) {
			case *types.Func:
				content = fmt.Sprintf("method `%s`\n\n```go\n%s\n```", o.Name(), typeString(o.Type()))
			case *types.Var:
				if len(base.types) > 1 && !finalType.empty() {
					content = fmt.Sprintf("field `%s`\n\nType: `%s`", o.Name(), typeSetString(finalType))
				} else {
					content = fmt.Sprintf("field `%s`\n\nType: `%s`", o.Name(), typeString(o.Type()))
					if !finalType.empty() {
						content += fmt.Sprintf("\n\nResult type: `%s`", typeSetString(finalType))
					}
				}
			default:
				content = fmt.Sprintf("`%s`", o.Name())
			}
			if len(base.types) > 1 {
				content += fmt.Sprintf("\n\nPossible receiver types: `%s`", typeSetString(base))
			}
			return protocol.HoverResult{Status: "ok", Contents: content, Range: rangeAt(selected.start, selected.end)}
		}
	}

	// Variable-rooted member chains ($v.User.Name).
	if selected.kind == "ident" {
		if varName, chain, ok := variableMemberChainAt(tokens, selIdx); ok {
			env, envOK := flowEnvAt()
			if !envOK {
				return protocol.HoverResult{Status: "unknown", Reason: "no flow context for this template"}
			}
			base := env.vars[varName]
			if varName == "$" {
				base = env.rootDot
			}
			if base.empty() {
				return protocol.HoverResult{Status: "unknown", Reason: fmt.Sprintf("no dot type available for %s", varName)}
			}
			objects, finalType, ok := memberObjectsInTypeSet(base, chain)
			if !ok || len(objects) == 0 {
				return protocol.HoverResult{Status: "none"}
			}
			member := objects[0]
			content := ""
			switch o := member.(type) {
			case *types.Func:
				content = fmt.Sprintf("method `%s`\n\n```go\n%s\n```", o.Name(), typeString(o.Type()))
			case *types.Var:
				if len(base.types) > 1 && !finalType.empty() {
					content = fmt.Sprintf("field `%s`\n\nType: `%s`", o.Name(), typeSetString(finalType))
				} else {
					content = fmt.Sprintf("field `%s`\n\nType: `%s`", o.Name(), typeString(o.Type()))
				}
			default:
				content = fmt.Sprintf("`%s`", o.Name())
			}
			return protocol.HoverResult{Status: "ok", Contents: content, Range: rangeAt(selected.start, selected.end)}
		}
	}

	// Functions: FuncMap entries or template built-ins.
	if selected.kind == "ident" && (selIdx == 0 || tokens[selIdx-1].kind != "dot") {
		if actionKeywords[selected.text] || selected.text == "true" || selected.text == "false" || selected.text == "nil" {
			return protocol.HoverResult{Status: "none"}
		}
		set := primarySetForFile(index, filePath)
		if set != nil {
			if fn, ok := set.Funcs[selected.text]; ok && fn != nil {
				var b strings.Builder
				fmt.Fprintf(&b, "function `%s`\n\n```go\n%s\n```", fn.Name, typeString(fn.Sig))
				return protocol.HoverResult{Status: "ok", Contents: b.String(), Range: rangeAt(selected.start, selected.end)}
			}
		}
		if doc, ok := templateBuiltins[selected.text]; ok {
			return protocol.HoverResult{Status: "ok", Contents: fmt.Sprintf("builtin `%s`\n\n%s", selected.text, doc), Range: rangeAt(selected.start, selected.end)}
		}
	}
	return protocol.HoverResult{Status: "none"}
}

func (m *Manager) Definition(uri, text string, protoPos protocol.Position) protocol.DefinitionResult {
	pos := internalPos(protoPos)
	empty := []protocol.Location{}
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.DefinitionResult{Status: "unknown", Reason: filePath, Locations: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.DefinitionResult{Status: "unknown", Reason: view.Error, Locations: empty}
		}
		return protocol.DefinitionResult{Status: "indexing", Reason: "project index is being built", Locations: empty, Indexing: true}
	}
	index := view.Index
	delims := delimitersForParts(index, view.Config, filePath)
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return protocol.DefinitionResult{Status: "not-in-action", Locations: empty}
	}
	cStart, cEnd, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	tokens := tokenizeAction(text, cStart, cEnd)
	selected := tokenAt(tokens, off)
	if selected == nil {
		return protocol.DefinitionResult{Status: "none", Locations: empty}
	}
	tf := parseTemplateFileWithDelims(filePath, text, delims)

	// Template name strings.
	if selected.kind == "string" && (action.Keyword == "define" || action.Keyword == "block" || action.Keyword == "template") {
		name, litStart, litEnd, ok := firstStringLiteral(text, cStart, cEnd)
		if ok && selected.start >= litStart && selected.start < litEnd {
			set := primarySetForFile(index, filePath)
			graph := graphWithOverride(set, index.Root, filePath, text)
			defs := graph.Definitions[name]
			locs := make([]protocol.Location, 0, len(defs))
			for _, def := range defs {
				loc := definitionLocation(def, graph, index.Root)
				if loc != nil {
					locs = append(locs, *loc)
				}
			}
			if len(locs) == 0 {
				return protocol.DefinitionResult{Status: "none", Locations: empty}
			}
			return protocol.DefinitionResult{Status: "ok", Locations: locs}
		}
	}

	// Variables.
	if selected.kind == "variable" {
		actionIndex := actionIndexByStart(parsed.Actions, action.StartByte)
		decl := findVarDecl(tf, selected.text, actionIndex)
		if decl == nil {
			return protocol.DefinitionResult{Status: "none", Locations: empty}
		}
		r := protoRange(tf.LineIndex().RangeAt(decl.TokenStart, decl.TokenEnd))
		return protocol.DefinitionResult{Status: "ok", Locations: []protocol.Location{{Uri: fileURI(filePath), Range: r}}}
	}

	selIdx := tokenIndex(tokens, selected)

	// Dot chains, including branch/call-edge flow types.
	if selected.kind == "ident" {
		if chain, ok := dotChainAt(text, tokens, selIdx); ok {
			sites := index.SitesByFile[filePath]
			site := chooseSite(sites, filePath)
			if site == nil {
				return protocol.DefinitionResult{Status: "unknown", Reason: "no dot type available for this template file", Locations: empty}
			}
			actionIndex := actionIndexByStart(parsed.Actions, action.StartByte)
			set := primarySetForFile(index, filePath)
			graph := graphWithOverride(set, index.Root, filePath, text)
			base := typeSet{}
			if env, ok := analyzeGraphFlow(index, graph).envFor(filePath, actionIndex); ok {
				base = env.dot
			} else if site.RootType != nil {
				base = typeSetOf(site.RootType)
			}
			if base.empty() {
				return protocol.DefinitionResult{Status: "unknown", Reason: "no dot type available for this template file", Locations: empty}
			}
			objects, _, ok := memberObjectsInTypeSet(base, chain)
			if !ok || len(objects) == 0 {
				return protocol.DefinitionResult{Status: "none", Locations: empty}
			}
			var locations []protocol.Location
			seen := map[string]bool{}
			for _, obj := range objects {
				loc := objectLocation(obj, site.Pkg, site.Fset)
				if loc == nil {
					continue
				}
				key := fmt.Sprintf("%s:%d:%d", loc.Uri, loc.Range.Start.Line, loc.Range.Start.Character)
				if seen[key] {
					continue
				}
				seen[key] = true
				locations = append(locations, *loc)
			}
			if len(locations) == 0 {
				return protocol.DefinitionResult{Status: "none", Locations: empty}
			}
			return protocol.DefinitionResult{Status: "ok", Locations: locations}
		}
	}

	// Variable-rooted member chains.
	if selected.kind == "ident" {
		if varName, chain, ok := variableMemberChainAt(tokens, selIdx); ok {
			env, envOK := flowEnvAtFor(index, filePath, text, action, parsed)
			if !envOK {
				return protocol.DefinitionResult{Status: "unknown", Reason: "no flow context for this template", Locations: empty}
			}
			base := env.vars[varName]
			if varName == "$" {
				base = env.rootDot
			}
			if base.empty() {
				return protocol.DefinitionResult{Status: "unknown", Reason: "no dot type available for variable", Locations: empty}
			}
			objects, _, ok := memberObjectsInTypeSet(base, chain)
			if !ok || len(objects) == 0 {
				return protocol.DefinitionResult{Status: "none", Locations: empty}
			}
			site := chooseSite(index.SitesByFile[filePath], filePath)
			if site == nil {
				return protocol.DefinitionResult{Status: "unknown", Reason: "no site available for this template file", Locations: empty}
			}
			var locations []protocol.Location
			seenLoc := map[string]bool{}
			for _, obj := range objects {
				loc := objectLocation(obj, site.Pkg, site.Fset)
				if loc == nil {
					continue
				}
				key := fmt.Sprintf("%s:%d:%d", loc.Uri, loc.Range.Start.Line, loc.Range.Start.Character)
				if seenLoc[key] {
					continue
				}
				seenLoc[key] = true
				locations = append(locations, *loc)
			}
			if len(locations) == 0 {
				return protocol.DefinitionResult{Status: "none", Locations: empty}
			}
			return protocol.DefinitionResult{Status: "ok", Locations: locations}
		}
	}

	// FuncMap functions.
	if selected.kind == "ident" && (selIdx == 0 || tokens[selIdx-1].kind != "dot") {
		set := primarySetForFile(index, filePath)
		if set != nil {
			if fn, ok := set.Funcs[selected.text]; ok && fn != nil {
				loc := locForGoPos(fn.Fset, fn.Pos, fn.Name)
				if loc != nil {
					return protocol.DefinitionResult{Status: "ok", Locations: []protocol.Location{*loc}}
				}
			}
		}
	}
	return protocol.DefinitionResult{Status: "none", Locations: empty}
}

func definitionLocation(def *TemplateDefinition, graph *TemplateGraph, root string) *protocol.Location {
	if def == nil {
		return nil
	}
	if def.IsFileRoot {
		return &protocol.Location{
			Uri:   fileURI(def.File),
			Range: protocol.Range{Start: protocol.Position{}, End: protocol.Position{}},
		}
	}
	tf := graph.Files[filepath.Clean(def.File)]
	if tf == nil {
		return nil
	}
	r := protoRange(tf.LineIndex().RangeAt(def.NameStart, def.NameEnd))
	return &protocol.Location{Uri: fileURI(def.File), Range: r}
}

func flowEnvAtFor(index *Index, filePath, text string, action *scan.Action, parsed scan.Result) (flowEnv, bool) {
	actionIndex := actionIndexByStart(parsed.Actions, action.StartByte)
	set := primarySetForFile(index, filePath)
	graph := graphWithOverride(set, index.Root, filePath, text)
	return analyzeGraphFlow(index, graph).envFor(filePath, actionIndex)
}

func actionIndexByStart(actions []scan.Action, startByte int) int {
	for i, a := range actions {
		if a.StartByte == startByte {
			return i
		}
	}
	return 0
}

func tokenIndex(tokens []actionToken, target *actionToken) int {
	for i := range tokens {
		if &tokens[i] == target {
			return i
		}
	}
	return -1
}

func findVarDecl(tf *TemplateFile, name string, actionIndex int) *FileVarDecl {
	var best *FileVarDecl
	for i := range tf.Vars {
		v := &tf.Vars[i]
		if v.Name != name {
			continue
		}
		if actionIndex < v.ScopeStart || actionIndex > v.ScopeEnd {
			continue
		}
		if v.ActionIndex > actionIndex {
			continue
		}
		if best == nil || v.ActionIndex > best.ActionIndex || (v.ActionIndex == best.ActionIndex && v.ScopeStart >= best.ScopeStart) {
			best = v
		}
	}
	return best
}

// keep imports used by future navigation helpers (os used by utf16Column in types.go).

func debugMatchingKeys[T any](m map[string]T, file string) []string {
	base := strings.ToLower(filepath.Base(file))
	var out []string
	for k := range m {
		if strings.EqualFold(filepath.Base(k), base) {
			out = append(out, k)
		}
	}
	sort.Strings(out)
	if len(out) > 4 {
		out = out[:4]
	}
	return out
}
