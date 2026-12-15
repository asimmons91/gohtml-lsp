package engine

import (
	"fmt"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

type referenceKind int

const (
	refNone referenceKind = iota
	refTemplate
	refVariable
	refFunction
	refDotField
)

type referenceTarget struct {
	kind       referenceKind
	name       string
	action     *scan.Action
	actionIdx  int
	selected   *actionToken
	decl       *FileVarDecl
	funcInfo   *FuncInfo
	rangeStart int
	rangeEnd   int
}

func parseActionAt(index *Index, cfg WorkspaceConfig, filePath, text string, off int) (*scan.Action, []scan.Action, scan.Delimiters, int) {
	delims := delimitersForParts(index, cfg, filePath)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return nil, parsed.Actions, delims, 0
	}
	return action, parsed.Actions, delims, actionIndexByStart(parsed.Actions, action.StartByte)
}

func literalInnerSpan(text string, start, end int) (int, int) {
	if start < 0 || end > len(text) || start >= end {
		return start, end
	}
	q := text[start]
	if q == '"' || q == '`' || q == '\'' {
		if end >= start+2 && text[end-1] == q {
			return start + 1, end - 1
		}
		return start + 1, end
	}
	return start, end
}

func templateNameReplacement(text string, start, end int, newName string) string {
	if start >= 0 && start < len(text) {
		switch text[start] {
		case '"':
			q := strconv.Quote(newName)
			if len(q) >= 2 {
				return q[1 : len(q)-1]
			}
		case '`':
			if !strings.Contains(newName, "`") {
				return newName
			}
		}
	}
	return newName
}

func resolveReferenceTarget(index *Index, filePath, text string, off int) (*referenceTarget, []scan.Action, scan.Delimiters, int, *TemplateFile, *TemplateGraph) {
	action, actions, delims, actionIdx := parseActionAt(index, WorkspaceConfig{}, filePath, text, off)
	if action == nil {
		return nil, actions, delims, actionIdx, nil, nil
	}
	cStart, cEnd, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	tokens := tokenizeAction(text, cStart, cEnd)
	selected := tokenAt(tokens, off)
	if selected == nil {
		// Cursor just after the closing quote of a template name.
		for i := len(tokens) - 1; i >= 0; i-- {
			if tokens[i].start < off && off <= tokens[i].end {
				selected = &tokens[i]
				break
			}
		}
	}
	if selected == nil {
		return nil, actions, delims, actionIdx, nil, nil
	}
	tf := parseTemplateFileWithDelims(filePath, text, delims)
	set := primarySetForFile(index, filePath)
	graph := graphWithOverride(set, index.Root, filePath, text)
	if action.Keyword == "define" || action.Keyword == "block" || action.Keyword == "template" {
		name, litStart, litEnd, ok := firstStringLiteral(text, cStart, cEnd)
		if ok && selected.kind == "string" && selected.start <= litEnd && selected.end >= litStart {
			innerStart, innerEnd := literalInnerSpan(text, litStart, litEnd)
			return &referenceTarget{
				kind: refTemplate, name: name, action: action, actionIdx: actionIdx, selected: selected,
				rangeStart: innerStart, rangeEnd: innerEnd,
			}, actions, delims, actionIdx, tf, graph
		}
	}
	if selected.kind == "variable" {
		decl := findVarDecl(tf, selected.text, actionIdx)
		if decl == nil {
			return &referenceTarget{kind: refNone, name: selected.text, selected: selected}, actions, delims, actionIdx, tf, graph
		}
		return &referenceTarget{kind: refVariable, name: selected.text, action: action, actionIdx: actionIdx, selected: selected, decl: decl}, actions, delims, actionIdx, tf, graph
	}
	if selected.kind == "ident" {
		selIdx := tokenIndex(tokens, selected)
		if _, isDot := dotChainAt(text, tokens, selIdx); isDot {
			return &referenceTarget{kind: refDotField, name: selected.text, action: action, actionIdx: actionIdx, selected: selected}, actions, delims, actionIdx, tf, graph
		}
		if !actionKeywords[selected.text] && selected.text != "true" && selected.text != "false" && selected.text != "nil" {
			if set != nil {
				if fn, ok := set.Funcs[selected.text]; ok && fn != nil {
					return &referenceTarget{kind: refFunction, name: selected.text, action: action, actionIdx: actionIdx, selected: selected, funcInfo: fn}, actions, delims, actionIdx, tf, graph
				}
			}
		}
	}
	return &referenceTarget{kind: refNone}, actions, delims, actionIdx, tf, graph
}

func templateLocationsForName(graph *TemplateGraph, name string, includeDeclaration bool) []protocol.Location {
	if graph == nil {
		return nil
	}
	seen := map[string]bool{}
	var locs []protocol.Location
	add := func(loc protocol.Location) {
		key := fmt.Sprintf("%s:%d:%d:%d:%d", loc.Uri, loc.Range.Start.Line, loc.Range.Start.Character, loc.Range.End.Line, loc.Range.End.Character)
		if !seen[key] {
			seen[key] = true
			locs = append(locs, loc)
		}
	}
	files := make([]string, 0, len(graph.Files))
	for file := range graph.Files {
		files = append(files, file)
	}
	sort.Strings(files)
	for _, file := range files {
		tf := graph.Files[file]
		if tf == nil {
			continue
		}
		for _, def := range tf.Definitions {
			if def == nil || def.Name != name || def.IsFileRoot || def.ActionStart == 0 && def.ActionEnd == 0 && def.NameStart == 0 && def.NameEnd == 0 {
				continue
			}
			if !includeDeclaration {
				continue
			}
			start, end := literalInnerSpan(tf.Text, def.NameStart, def.NameEnd)
			if end <= start {
				continue
			}
			add(protocol.Location{Uri: fileURI(file), Range: protoRange(tf.LineIndex().RangeAt(start, end))})
		}
		for _, call := range tf.Calls {
			if call == nil || call.Name != name {
				continue
			}
			start, end := literalInnerSpan(tf.Text, call.NameStart, call.NameEnd)
			if end <= start {
				continue
			}
			add(protocol.Location{Uri: fileURI(file), Range: protoRange(tf.LineIndex().RangeAt(start, end))})
		}
	}
	sort.Slice(locs, func(i, j int) bool {
		if locs[i].Uri != locs[j].Uri {
			return locs[i].Uri < locs[j].Uri
		}
		if locs[i].Range.Start.Line != locs[j].Range.Start.Line {
			return locs[i].Range.Start.Line < locs[j].Range.Start.Line
		}
		return locs[i].Range.Start.Character < locs[j].Range.Start.Character
	})
	return locs
}

func variableLocations(tf *TemplateFile, decl *FileVarDecl, text string, includeDeclaration bool) []protocol.Location {
	if tf == nil || decl == nil {
		return nil
	}
	var locs []protocol.Location
	for idx, action := range tf.Actions {
		cStart, cEnd, _ := scan.TrimmedContent(tf.Text, action.ContentStartByte, action.ContentEndByte)
		tokens := tokenizeAction(tf.Text, cStart, cEnd)
		for _, tok := range tokens {
			if tok.kind != "variable" || tok.text != decl.Name {
				continue
			}
			if !includeDeclaration && tok.start == decl.TokenStart && tok.end == decl.TokenEnd {
				continue
			}
			useDecl := findVarDecl(tf, tok.text, idx)
			if useDecl == nil || useDecl.TokenStart != decl.TokenStart || useDecl.TokenEnd != decl.TokenEnd {
				continue
			}
			locs = append(locs, protocol.Location{Uri: fileURI(tf.Path), Range: protoRange(tf.LineIndex().RangeAt(tok.start, tok.end))})
		}
	}
	return dedupeLocations(locs)
}

func functionLocations(graph *TemplateGraph, name string, includeDeclaration bool, fn *FuncInfo) []protocol.Location {
	var locs []protocol.Location
	files := make([]string, 0, len(graph.Files))
	for file := range graph.Files {
		files = append(files, file)
	}
	sort.Strings(files)
	for _, file := range files {
		tf := graph.Files[file]
		if tf == nil {
			continue
		}
		for _, action := range tf.Actions {
			if action.Kind == "comment" || action.Kind == "empty" {
				continue
			}
			cStart, cEnd, _ := scan.TrimmedContent(tf.Text, action.ContentStartByte, action.ContentEndByte)
			tokens := tokenizeAction(tf.Text, cStart, cEnd)
			for i, tok := range tokens {
				if tok.kind != "ident" || tok.text != name || actionKeywords[name] {
					continue
				}
				if i > 0 && tokens[i-1].kind == "dot" && adjacentToken(tokens[i-1], tok) {
					continue
				}
				locs = append(locs, protocol.Location{Uri: fileURI(file), Range: protoRange(tf.LineIndex().RangeAt(tok.start, tok.end))})
			}
		}
	}
	if includeDeclaration && fn != nil {
		if loc := locForGoPos(fn.Fset, fn.Pos, fn.Name); loc != nil {
			locs = append(locs, *loc)
		}
	}
	return dedupeLocations(locs)
}

func dedupeLocations(locs []protocol.Location) []protocol.Location {
	seen := map[string]bool{}
	out := make([]protocol.Location, 0, len(locs))
	for _, loc := range locs {
		key := fmt.Sprintf("%s:%d:%d:%d:%d", loc.Uri, loc.Range.Start.Line, loc.Range.Start.Character, loc.Range.End.Line, loc.Range.End.Character)
		if !seen[key] {
			seen[key] = true
			out = append(out, loc)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Uri != out[j].Uri {
			return out[i].Uri < out[j].Uri
		}
		if out[i].Range.Start.Line != out[j].Range.Start.Line {
			return out[i].Range.Start.Line < out[j].Range.Start.Line
		}
		return out[i].Range.Start.Character < out[j].Range.Start.Character
	})
	return out
}

func (m *Manager) References(uri, text string, protoPos protocol.Position, includeDeclaration bool) protocol.ReferencesResult {
	empty := []protocol.Location{}
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.ReferencesResult{Status: "unknown", Reason: filePath, Locations: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.ReferencesResult{Status: "unknown", Reason: view.Error, Locations: empty}
		}
		return protocol.ReferencesResult{Status: "indexing", Reason: "project index is being built", Locations: empty, Indexing: true}
	}
	index := view.Index
	idx := position.NewIndex(text)
	off := idx.OffsetAt(internalPos(protoPos))
	target, _, _, _, tf, graph := resolveReferenceTarget(index, filePath, text, off)
	if target == nil {
		return protocol.ReferencesResult{Status: "none", Locations: empty}
	}
	switch target.kind {
	case refTemplate:
		locs := templateLocationsForName(graph, target.name, includeDeclaration)
		if len(locs) == 0 {
			return protocol.ReferencesResult{Status: "none", Locations: empty}
		}
		return protocol.ReferencesResult{Status: "ok", Locations: locs}
	case refVariable:
		locs := variableLocations(tf, target.decl, text, includeDeclaration)
		if len(locs) == 0 {
			return protocol.ReferencesResult{Status: "none", Locations: empty}
		}
		return protocol.ReferencesResult{Status: "ok", Locations: locs}
	case refFunction:
		locs := functionLocations(graph, target.name, includeDeclaration, target.funcInfo)
		if len(locs) == 0 {
			return protocol.ReferencesResult{Status: "none", Locations: empty}
		}
		return protocol.ReferencesResult{Status: "ok", Locations: locs}
	case refDotField:
		return protocol.ReferencesResult{Status: "none", Reason: "Go fields are read-only and have no template-side references", Locations: empty}
	default:
		return protocol.ReferencesResult{Status: "none", Locations: empty}
	}
}

func (m *Manager) PrepareRename(uri, text string, protoPos protocol.Position) protocol.PrepareRenameResult {
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.PrepareRenameResult{Status: "unknown", Reason: filePath}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.PrepareRenameResult{Status: "unknown", Reason: view.Error}
		}
		return protocol.PrepareRenameResult{Status: "indexing", Reason: "project index is being built", Indexing: true}
	}
	index := view.Index
	idx := position.NewIndex(text)
	off := idx.OffsetAt(internalPos(protoPos))
	target, _, delims, _, tf, graph := resolveReferenceTarget(index, filePath, text, off)
	if target == nil {
		return protocol.PrepareRenameResult{Status: "none", Reason: "nothing renameable at this position"}
	}
	switch target.kind {
	case refTemplate:
		if len(graph.Definitions[target.name]) == 0 {
			return protocol.PrepareRenameResult{Status: "none", Reason: "template has no definition"}
		}
		editable := 0
		for _, def := range graph.Definitions[target.name] {
			if def != nil && !def.IsFileRoot && def.NameStart < def.NameEnd {
				editable++
			}
		}
		if editable == 0 {
			return protocol.PrepareRenameResult{Status: "refused", Reason: "file-root template names cannot be renamed from template source"}
		}
		if editable > 1 {
			return protocol.PrepareRenameResult{Status: "refused", Reason: "duplicate template definitions make rename ambiguous"}
		}
		start, end := target.rangeStart, target.rangeEnd
		_ = delims
		r := protoRange(tf.LineIndex().RangeAt(start, end))
		return protocol.PrepareRenameResult{Status: "ok", Range: &r, Placeholder: target.name}
	case refVariable:
		if target.decl == nil {
			return protocol.PrepareRenameResult{Status: "none", Reason: "variable declaration not found"}
		}
		start, end := target.selected.start, target.selected.end
		r := protoRange(tf.LineIndex().RangeAt(start, end))
		return protocol.PrepareRenameResult{Status: "ok", Range: &r, Placeholder: target.name}
	case refFunction:
		start, end := target.selected.start, target.selected.end
		r := protoRange(tf.LineIndex().RangeAt(start, end))
		return protocol.PrepareRenameResult{Status: "ok", Range: &r, Placeholder: target.name}
	case refDotField:
		return protocol.PrepareRenameResult{Status: "refused", Reason: "Go dot fields are read-only in V1"}
	default:
		return protocol.PrepareRenameResult{Status: "none", Reason: "nothing renameable at this position"}
	}
}

func (m *Manager) Rename(uri, text string, protoPos protocol.Position, newName string) protocol.RenameResult {
	empty := []protocol.RenameEdit{}
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.RenameResult{Status: "unknown", Reason: filePath, Edits: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.RenameResult{Status: "unknown", Reason: view.Error, Edits: empty}
		}
		return protocol.RenameResult{Status: "indexing", Reason: "project index is being built", Edits: empty, Indexing: true}
	}
	index := view.Index
	idx := position.NewIndex(text)
	off := idx.OffsetAt(internalPos(protoPos))
	target, _, delims, _, tf, graph := resolveReferenceTarget(index, filePath, text, off)
	if target == nil {
		return protocol.RenameResult{Status: "none", Reason: "nothing renameable at this position", Edits: empty}
	}
	validateEdit := func(tf *TemplateFile, start, end int) bool {
		if tf == nil || start < 0 || end > len(tf.Text) || start >= end {
			return false
		}
		for _, action := range tf.Actions {
			if start >= action.ContentStartByte && end <= action.ContentEndByte {
				return true
			}
		}
		return false
	}
	switch target.kind {
	case refTemplate:
		if err := validateTemplateRenameName(newName); err != nil {
			return protocol.RenameResult{Status: "refused", Reason: err.Error(), Edits: empty}
		}
		if newName != target.name {
			for _, def := range graph.Definitions[newName] {
				if def != nil {
					return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("template %q already exists in this set", newName), Edits: empty}
				}
			}
			for _, call := range graph.Calls {
				if call != nil && call.Name == newName {
					return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("template %q is already referenced in this set", newName), Edits: empty}
				}
			}
			editable := 0
			for _, def := range graph.Definitions[target.name] {
				if def != nil && !def.IsFileRoot && def.NameStart < def.NameEnd {
					editable++
				}
			}
			if editable == 0 {
				return protocol.RenameResult{Status: "refused", Reason: "file-root template names cannot be renamed from template source", Edits: empty}
			}
			if editable > 1 {
				return protocol.RenameResult{Status: "refused", Reason: "duplicate template definitions make rename ambiguous", Edits: empty}
			}
		}
		var edits []protocol.RenameEdit
		files := make([]string, 0, len(graph.Files))
		for file := range graph.Files {
			files = append(files, file)
		}
		sort.Strings(files)
		for _, file := range files {
			gtf := graph.Files[file]
			if gtf == nil {
				continue
			}
			var spans [][2]int
			for _, def := range gtf.Definitions {
				if def == nil || def.Name != target.name || def.IsFileRoot {
					continue
				}
				s, e := literalInnerSpan(gtf.Text, def.NameStart, def.NameEnd)
				if e > s {
					spans = append(spans, [2]int{s, e})
				}
			}
			for _, call := range gtf.Calls {
				if call == nil || call.Name != target.name {
					continue
				}
				s, e := literalInnerSpan(gtf.Text, call.NameStart, call.NameEnd)
				if e > s {
					spans = append(spans, [2]int{s, e})
				}
			}
			for _, span := range spans {
				if !validateEdit(gtf, span[0], span[1]) {
					return protocol.RenameResult{Status: "refused", Reason: "rename edit crosses an action delimiter", Edits: empty}
				}
				// Use the outer literal positions for quoting context.
				quoteStart := span[0] - 1
				if quoteStart < 0 {
					quoteStart = span[0]
				}
				newText := templateNameReplacement(gtf.Text, quoteStart, span[1], newName)
				edits = append(edits, protocol.RenameEdit{Uri: fileURI(file), Range: protoRange(gtf.LineIndex().RangeAt(span[0], span[1])), NewText: newText})
			}
		}
		return protocol.RenameResult{Status: "ok", Edits: dedupeRenameEdits(edits)}
	case refVariable:
		if target.decl == nil {
			return protocol.RenameResult{Status: "none", Reason: "variable declaration not found", Edits: empty}
		}
		if !strings.HasPrefix(newName, "$") {
			newName = "$" + newName
		}
		if !validVariableName(newName) {
			return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("invalid template variable name %q", newName), Edits: empty}
		}
		if newName != target.name {
			for _, decl := range tf.Vars {
				if decl.Name != newName {
					continue
				}
				if decl.ScopeStart <= target.decl.ScopeEnd && decl.ScopeEnd >= target.decl.ScopeStart {
					return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("variable %q already exists in scope", newName), Edits: empty}
				}
			}
		}
		locs := variableLocations(tf, target.decl, text, true)
		var edits []protocol.RenameEdit
		for _, loc := range locs {
			start, end := byteSpanForRange(tf, loc.Range)
			if !validateEdit(tf, start, end) {
				return protocol.RenameResult{Status: "refused", Reason: "rename edit crosses an action delimiter", Edits: empty}
			}
			edits = append(edits, protocol.RenameEdit{Uri: loc.Uri, Range: loc.Range, NewText: newName})
		}
		_ = delims
		return protocol.RenameResult{Status: "ok", Edits: dedupeRenameEdits(edits)}
	case refFunction:
		if !isIdentifier(newName) {
			return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("invalid function name %q", newName), Edits: empty}
		}
		if newName != target.name {
			set := primarySetForFile(index, filePath)
			if set != nil {
				if _, exists := set.Funcs[newName]; exists {
					return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("function %q already exists in this FuncMap", newName), Edits: empty}
				}
			}
			if isBuiltinFunction(newName) {
				return protocol.RenameResult{Status: "refused", Reason: fmt.Sprintf("function %q is a template builtin", newName), Edits: empty}
			}
		}
		locs := functionLocations(graph, target.name, false, nil)
		var edits []protocol.RenameEdit
		for _, loc := range locs {
			// Find matching template file for span validation.
			var gtf *TemplateFile
			for file, ftf := range graph.Files {
				if fileURI(file) == loc.Uri {
					gtf = ftf
					break
				}
			}
			start, end := byteSpanForRange(gtf, loc.Range)
			if gtf == nil || !validateEdit(gtf, start, end) {
				return protocol.RenameResult{Status: "refused", Reason: "rename edit crosses an action delimiter", Edits: empty}
			}
			edits = append(edits, protocol.RenameEdit{Uri: loc.Uri, Range: loc.Range, NewText: newName})
		}
		return protocol.RenameResult{Status: "ok", Edits: dedupeRenameEdits(edits)}
	case refDotField:
		return protocol.RenameResult{Status: "refused", Reason: "Go dot fields are read-only in V1", Edits: empty}
	default:
		return protocol.RenameResult{Status: "none", Reason: "nothing renameable at this position", Edits: empty}
	}
}

func byteSpanForRange(tf *TemplateFile, r protocol.Range) (int, int) {
	if tf == nil {
		return 0, 0
	}
	start := tf.LineIndex().OffsetAt(position.Position{Line: r.Start.Line, Character: r.Start.Character})
	end := tf.LineIndex().OffsetAt(position.Position{Line: r.End.Line, Character: r.End.Character})
	return start, end
}

func validateTemplateRenameName(name string) error {
	if name == "" {
		return fmt.Errorf("template name must not be empty")
	}
	if strings.ContainsAny(name, "\"'`{}[]\r\n\t") {
		return fmt.Errorf("template name contains unsupported characters")
	}
	return nil
}

func validVariableName(name string) bool {
	if len(name) < 2 || name[0] != '$' {
		return false
	}
	return isIdentifier(name[1:])
}

func dedupeRenameEdits(edits []protocol.RenameEdit) []protocol.RenameEdit {
	seen := map[string]bool{}
	out := make([]protocol.RenameEdit, 0, len(edits))
	for _, edit := range edits {
		key := fmt.Sprintf("%s:%d:%d:%d:%d", edit.Uri, edit.Range.Start.Line, edit.Range.Start.Character, edit.Range.End.Line, edit.Range.End.Character)
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, edit)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Uri != out[j].Uri {
			return out[i].Uri < out[j].Uri
		}
		if out[i].Range.Start.Line != out[j].Range.Start.Line {
			return out[i].Range.Start.Line < out[j].Range.Start.Line
		}
		return out[i].Range.Start.Character < out[j].Range.Start.Character
	})
	return out
}
