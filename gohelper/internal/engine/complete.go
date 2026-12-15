package engine

import (
	"fmt"
	"path/filepath"
	"sort"
	"strings"
	"unicode"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

func (m *Manager) Complete(uri, text string, protoPos protocol.Position) protocol.CompletionResult {
	pos := internalPos(protoPos)
	empty := []protocol.CompletionItem{}
	view, filePath := m.viewForFile(uri)
	delims := scan.DefaultDelimiters()
	if view != nil {
		delims = delimitersForParts(view.Index, view.Config, filePath)
	}
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return protocol.CompletionResult{Status: "not-in-action", Items: empty}
	}
	if action.Kind == "comment" {
		return protocol.CompletionResult{Status: "unsupported", Reason: "template comments do not complete", Items: empty}
	}
	if off < action.ContentStartByte {
		return protocol.CompletionResult{Status: "unsupported", Reason: "cursor is before action content", Items: empty}
	}
	if view == nil {
		return protocol.CompletionResult{Status: "unknown", Reason: filePath, Items: empty}
	}
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.CompletionResult{Status: "unknown", Reason: view.Error, Items: empty}
		}
		return protocol.CompletionResult{Status: "indexing", Reason: "project index is being built", Items: empty, Indexing: true}
	}
	index := view.Index
	filePath = filepath.Clean(filePath)
	actionIndex := actionIndexByStart(parsed.Actions, action.StartByte)
	cStart, _, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	prefixEnd := off
	if prefixEnd > action.ContentEndByte {
		prefixEnd = action.ContentEndByte
	}
	// Template name string literals in define/block/template actions.
	if result, handled := m.completeTemplateName(text, *action, cStart, prefixEnd, off, index, filePath, parsed.Actions, actionIndex); handled {
		return result
	}

	// Build flow environment once for dot/variable type resolution.
	env, flowOK := flowEnvFor(index, filePath, text, actionIndex)
	if !flowOK {
		env = flowEnv{}
	}
	var site *Site = chooseSite(index.SitesByFile[filePath], filePath)
	if site == nil {
		site = &Site{}
	}

	// Variable completion ($ prefix).
	prefixTokens := tokenizeAction(text, cStart, prefixEnd)
	if len(prefixTokens) > 0 {
		last := prefixTokens[len(prefixTokens)-1]
		if last.kind == "variable" && last.end >= off && last.start < off {
			labels := completeVariables(text, filePath, delims, parsed.Actions, actionIndex, env)
			prefix := text[last.start:off]
			filtered := make([]protocol.CompletionItem, 0, len(labels))
			for _, item := range labels {
				if strings.HasPrefix(item.Label, prefix) {
					filtered = append(filtered, item)
				}
			}
			repl := protoRange(idx.RangeAt(last.start, off))
			return protocol.CompletionResult{Status: "ok", Items: filtered, Replacement: &repl}
		}
	}

	// Dot/variable member chains anywhere in the action (including call arguments).
	if chain, prefix, replStart, ok := memberCompletionContext(prefixTokens, off); ok {
		current, reason := resolveCompletionChain(index, filePath, text, actionIndex, env, chain)
		if current.empty() {
			return protocol.CompletionResult{Status: "unknown", Reason: reason, Items: empty}
		}
		items := enumerateMembersInTypeSet(current, site, prefix)
		repl := protoRange(idx.RangeAt(replStart, off))
		result := protocol.CompletionResult{Status: "ok", Items: items, Replacement: &repl, DotType: typeSetString(current)}
		if len(items) == 0 {
			if isDynamicTypeSet(current) {
				result.Reason = "dynamic type: no concrete fields available; only interface methods can be offered"
			} else if prefix != "" {
				result.Reason = fmt.Sprintf("no fields or methods match prefix %q", prefix)
			} else {
				result.Reason = "no exported fields or methods"
			}
		}
		return result
	}

	// Command-position identifier prefix and keyword completion.
	prefix := ""
	replStart := off
	if len(prefixTokens) > 0 {
		last := prefixTokens[len(prefixTokens)-1]
		if last.kind == "string" {
			return protocol.CompletionResult{Status: "unsupported", Reason: "string literals have no template completions", Items: empty}
		}
		if last.kind == "ident" && off >= last.start && off <= last.end {
			prefix = text[last.start:off]
			replStart = last.start
		} else if last.kind == "op" && last.text == "." || last.kind == "dot" {
			// A bare '.' starts a dot expression.
			if last.kind == "dot" {
				replStart = off
			}
		}
	}
	if prefix != "" && !isIdentifierPrefix(prefix) {
		return protocol.CompletionResult{Status: "unsupported", Reason: "unsupported identifier prefix", Items: empty}
	}

	var items []protocol.CompletionItem
	seen := map[string]bool{}
	addItem := func(item protocol.CompletionItem) {
		if seen[item.Label] {
			return
		}
		if prefix != "" && !strings.HasPrefix(item.Label, prefix) {
			return
		}
		seen[item.Label] = true
		items = append(items, item)
	}

	// Template keywords (control actions and declarations).
	keywords := []string{"break", "block", "continue", "define", "else", "end", "if", "range", "template", "with"}
	for _, kw := range keywords {
		addItem(protocol.CompletionItem{Label: kw, Kind: "keyword", Detail: "template keyword"})
	}
	// Static FuncMap functions.
	if set := primarySetForFile(index, filePath); set != nil {
		names := make([]string, 0, len(set.Funcs))
		for name := range set.Funcs {
			names = append(names, name)
		}
		sort.Strings(names)
		for _, name := range names {
			fn := set.Funcs[name]
			if fn == nil {
				continue
			}
			addItem(protocol.CompletionItem{Label: name, Kind: "function", Detail: typeString(fn.Sig), Location: locForGoPos(fn.Fset, fn.Pos, fn.Name)})
		}
	}
	builtinNames := make([]string, 0, len(templateBuiltins))
	for name := range templateBuiltins {
		builtinNames = append(builtinNames, name)
	}
	sort.Strings(builtinNames)
	for _, name := range builtinNames {
		addItem(protocol.CompletionItem{Label: name, Kind: "function", Detail: templateBuiltins[name]})
	}
	// Lexical variables visible at this action.
	for _, item := range completeVariables(text, filePath, delims, parsed.Actions, actionIndex, env) {
		addItem(item)
	}

	// Template names in command position are not valid identifiers, but when
	// the cursor is directly at the start of an empty action offer them too.
	if prefix == "" && len(prefixTokens) == 0 {
		for _, item := range completeTemplateNameItems(index, filePath, text, parsed.Actions, actionIndex) {
			addItem(item)
		}
	}

	sort.Slice(items, func(i, j int) bool { return items[i].Label < items[j].Label })
	repl := protoRange(idx.RangeAt(replStart, off))
	result := protocol.CompletionResult{Status: "ok", Items: items, Replacement: &repl}
	if len(items) == 0 {
		result.Reason = fmt.Sprintf("no completions match prefix %q", prefix)
	}
	return result
}

func flowEnvFor(index *Index, filePath, text string, actionIndex int) (flowEnv, bool) {
	set := primarySetForFile(index, filePath)
	if set == nil {
		return flowEnv{}, false
	}
	graph := graphWithOverride(set, index.Root, filePath, text)
	return analyzeGraphFlow(index, graph).envFor(filePath, actionIndex)
}

func resolveCompletionChain(index *Index, filePath, text string, actionIndex int, env flowEnv, chain memberChain) (typeSet, string) {
	base := typeSet{}
	if chain.rootVariable != "" {
		if chain.rootVariable == "$" {
			base = env.rootDot
		} else {
			base = env.vars[chain.rootVariable]
		}
		if base.empty() {
			base = resolveVariableFallback(index, filePath, text, actionIndex, chain.rootVariable)
		}
	} else {
		base = env.dot
		if base.empty() {
			site := chooseSite(index.SitesByFile[filePath], filePath)
			if site != nil && site.RootType != nil {
				base = typeSetOf(site.RootType)
			}
		}
	}
	if base.empty() {
		return typeSet{}, "no dot type available for this template file"
	}
	current := base
	for _, segment := range chain.segments {
		next := typeAfterMemberInTypeSet(current, segment)
		if next.empty() {
			if _, ok := lookupMemberInTypeSet(current, segment); !ok {
				return typeSet{}, fmt.Sprintf("cannot resolve %q on %s", segment, typeSetString(current))
			}
			return typeSet{}, fmt.Sprintf("%q has no single completion type", segment)
		}
		current = next
	}
	return current, ""
}

func resolveVariableFallback(index *Index, filePath, text string, actionIndex int, name string) typeSet {
	tf := parseTemplateFileWithDelims(filePath, text, delimitersForParts(index, WorkspaceConfig{}, filePath))
	decl := findVarDecl(tf, name, actionIndex)
	if decl == nil {
		return typeSet{}
	}
	// The initializer expression can resolve simple dot/root pipelines even if
	// flow analysis did not record it (for example in malformed templates).
	if strings.HasPrefix(strings.TrimSpace(decl.InitExpr), ".") {
		site := chooseSite(index.SitesByFile[filePath], filePath)
		if site != nil && site.RootType != nil {
			chain := strings.Split(strings.TrimPrefix(strings.TrimSpace(decl.InitExpr), "."), ".")
			base := typeSetOf(site.RootType)
			current := base
			for _, seg := range chain {
				seg = strings.TrimSpace(seg)
				if seg == "" {
					continue
				}
				next := typeAfterMemberInTypeSet(current, seg)
				if next.empty() {
					return typeSet{}
				}
				current = next
			}
			return current
		}
	}
	return typeSet{}
}

type memberChain struct {
	rootVariable string // "" for root dot, "$" or "$name" for variable
	segments     []string
}

func adjacentToken(a, b actionToken) bool {
	return a.end == b.start
}

// memberCompletionContext detects a `.Field.` or `$var.Field.` chain at the
// cursor, returning the chain before the prefix and the replacement start.
func memberCompletionContext(tokens []actionToken, off int) (memberChain, string, int, bool) {
	if len(tokens) == 0 {
		return memberChain{}, "", 0, false
	}
	idx := len(tokens) - 1
	prefix := ""
	replStart := off
	lastDotIdx := -1
	last := tokens[idx]
	if last.kind == "ident" && off >= last.start && off <= last.end {
		if idx >= 1 && tokens[idx-1].kind == "dot" && adjacentToken(tokens[idx-1], last) {
			prefix = last.text
			replStart = last.start
			lastDotIdx = idx - 1
		} else {
			return memberChain{}, "", 0, false
		}
	} else if last.kind == "dot" && last.end == off {
		lastDotIdx = idx
	} else {
		return memberChain{}, "", 0, false
	}
	var segments []string
	dotIdx := lastDotIdx
	for dotIdx >= 2 && tokens[dotIdx-1].kind == "ident" && tokens[dotIdx-2].kind == "dot" &&
		adjacentToken(tokens[dotIdx-2], tokens[dotIdx-1]) && adjacentToken(tokens[dotIdx-1], tokens[dotIdx]) {
		segments = append([]string{tokens[dotIdx-1].text}, segments...)
		dotIdx -= 2
	}
	// Root dot or root variable.
	if dotIdx >= 1 && tokens[dotIdx-1].kind == "variable" && adjacentToken(tokens[dotIdx-1], tokens[dotIdx]) {
		return memberChain{rootVariable: tokens[dotIdx-1].text, segments: segments}, prefix, replStart, true
	}
	if tokens[dotIdx].kind == "dot" {
		// Ensure this dot is a root dot, not member access on a value.
		if dotIdx >= 1 {
			prev := tokens[dotIdx-1]
			if adjacentToken(prev, tokens[dotIdx]) && (prev.kind == "variable" || prev.kind == "ident" || (prev.kind == "op" && (prev.text == ")" || prev.text == "]"))) {
				return memberChain{}, "", 0, false
			}
		}
		return memberChain{segments: segments}, prefix, replStart, true
	}
	return memberChain{}, "", 0, false
}

func (m *Manager) completeTemplateName(text string, action scan.Action, cStart, prefixEnd, off int, index *Index, filePath string, actions []scan.Action, actionIndex int) (protocol.CompletionResult, bool) {
	if action.Keyword != "template" && action.Keyword != "define" && action.Keyword != "block" {
		return protocol.CompletionResult{}, false
	}
	// Locate the first string literal after the keyword and check whether the
	// cursor lies before its closing quote (or in an unterminated string).
	_, _, content := scan.TrimmedContent(text, cStart, prefixEnd)
	_ = content
	tokens := tokenizeAction(text, cStart, action.ContentEndByte)
	if len(tokens) < 2 || tokens[1].kind != "string" {
		// Cursor might be in an incomplete string not yet tokenized as string.
		quote := -1
		for i := cStart; i < action.ContentEndByte; i++ {
			if text[i] == '"' || text[i] == '`' {
				quote = i
				break
			}
		}
		if quote < 0 || off <= quote {
			return protocol.CompletionResult{}, false
		}
		closing := -1
		for i := quote + 1; i < action.ContentEndByte; i++ {
			if text[i] == text[quote] {
				closing = i
				break
			}
		}
		if closing >= 0 && off > closing {
			return protocol.CompletionResult{}, false
		}
		prefix := text[quote+1 : minInt(off, action.ContentEndByte)]
		items := filterTemplateNames(completeTemplateNameItems(index, filePath, text, actions, actionIndex), prefix)
		repl := protoRange(position.NewIndex(text).RangeAt(quote+1, minInt(off, action.ContentEndByte)))
		return protocol.CompletionResult{Status: "ok", Items: items, Replacement: &repl}, true
	}
	strTok := tokens[1]
	innerStart := strTok.start + 1
	innerEnd := strTok.end - 1
	if strTok.end <= strTok.start+1 {
		innerEnd = strTok.end
	}
	quoteChar := text[strTok.start]
	closed := strTok.end > strTok.start+1 && text[strTok.end-1] == quoteChar
	if closed {
		innerEnd = strTok.end - 1
	} else {
		innerEnd = strTok.end
	}
	if off < innerStart || off > innerEnd {
		return protocol.CompletionResult{}, false
	}
	if closed && off > innerEnd {
		return protocol.CompletionResult{}, false
	}
	end := minInt(off, innerEnd)
	prefix := text[innerStart:end]
	items := filterTemplateNames(completeTemplateNameItems(index, filePath, text, actions, actionIndex), prefix)
	repl := protoRange(position.NewIndex(text).RangeAt(innerStart, end))
	return protocol.CompletionResult{Status: "ok", Items: items, Replacement: &repl}, true
}

func filterTemplateNames(items []protocol.CompletionItem, prefix string) []protocol.CompletionItem {
	if prefix == "" {
		return items
	}
	out := make([]protocol.CompletionItem, 0, len(items))
	for _, item := range items {
		if strings.HasPrefix(item.Label, prefix) {
			out = append(out, item)
		}
	}
	return out
}

func completeTemplateNameItems(index *Index, filePath, text string, actions []scan.Action, actionIndex int) []protocol.CompletionItem {
	set := primarySetForFile(index, filePath)
	graph := graphWithOverride(set, index.Root, filePath, text)
	var items []protocol.CompletionItem
	seen := map[string]bool{}
	names := make([]string, 0, len(graph.Definitions))
	for name := range graph.Definitions {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if seen[name] {
			continue
		}
		seen[name] = true
		item := protocol.CompletionItem{Label: name, Kind: "template", Detail: "template"}
		for _, def := range graph.Definitions[name] {
			if def != nil && !def.IsFileRoot {
				item.Location = definitionLocation(def, graph, index.Root)
				break
			}
		}
		items = append(items, item)
	}
	if items == nil {
		items = []protocol.CompletionItem{}
	}
	return items
}

func completeVariables(text, filePath string, delims scan.Delimiters, actions []scan.Action, actionIndex int, env flowEnv) []protocol.CompletionItem {
	tf := parseTemplateFileWithDelims(filePath, text, delims)
	seen := map[string]bool{}
	var items []protocol.CompletionItem
	for _, decl := range tf.Vars {
		if decl.Name == "" || decl.Name == "$" || seen[decl.Name] {
			continue
		}
		if actionIndex < decl.ScopeStart || actionIndex > decl.ScopeEnd || decl.ActionIndex > actionIndex {
			continue
		}
		seen[decl.Name] = true
		detail := ""
		if ts, ok := env.vars[decl.Name]; ok && !ts.empty() {
			detail = typeSetString(ts)
		}
		items = append(items, protocol.CompletionItem{Label: decl.Name, Kind: "variable", Detail: detail})
	}
	sort.Slice(items, func(i, j int) bool { return items[i].Label < items[j].Label })
	return items
}

func chooseSite(sites []*Site, file string) *Site {
	file = filepath.Clean(file)
	for _, s := range sites {
		if s.FromConfig && s.RootType != nil {
			return s
		}
	}
	for _, s := range sites {
		if s.RootType != nil && filepath.Clean(s.PrimaryFile) == file && !isDynamicType(s.RootType) {
			return s
		}
	}
	for _, s := range sites {
		if s.RootType != nil && !isDynamicType(s.RootType) {
			return s
		}
	}
	for _, s := range sites {
		if s.RootType != nil {
			return s
		}
	}
	if len(sites) > 0 {
		return sites[0]
	}
	return nil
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
	return isIdentifier(s)
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
