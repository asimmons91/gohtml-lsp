package engine

import (
	"fmt"
	"path/filepath"
	"strings"
	"unicode"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

func (m *Manager) Complete(uri, text string, protoPos protocol.Position) protocol.CompletionResult {
	pos := internalPos(protoPos)
	empty := []protocol.CompletionItem{}
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.Parse(text)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return protocol.CompletionResult{Status: "not-in-action", Items: empty}
	}
	if action.Kind != "expression" {
		return protocol.CompletionResult{Status: "unsupported", Reason: "Phase 1 only completes dot expressions", Items: empty}
	}
	end := off
	if end < action.ContentStartByte {
		return protocol.CompletionResult{Status: "unsupported", Reason: "cursor is before action content", Items: empty}
	}
	if end > action.ContentEndByte {
		end = action.ContentEndByte
	}
	_, exprEnd, expr := scan.TrimmedContent(text, action.ContentStartByte, end)
	if expr == "" || expr[0] != '.' {
		return protocol.CompletionResult{Status: "unsupported", Reason: "Phase 1 only completes expressions beginning with '.'", Items: empty}
	}
	rest := expr[1:]
	parts := strings.Split(rest, ".")
	prefix := parts[len(parts)-1]
	chain := parts[:len(parts)-1]
	for _, part := range chain {
		if !isIdentifier(part) {
			return protocol.CompletionResult{Status: "unsupported", Reason: "unsupported dot expression", Items: empty}
		}
	}
	if prefix != "" && !isIdentifierPrefix(prefix) {
		return protocol.CompletionResult{Status: "unsupported", Reason: "unsupported identifier prefix", Items: empty}
	}
	replStart := exprEnd - len(prefix)
	replRange := protoRange(idx.RangeAt(replStart, exprEnd))
	result := protocol.CompletionResult{Items: empty, Replacement: &replRange}

	view, filePath := m.viewForFile(uri)
	if view == nil {
		result.Status = "unknown"
		result.Reason = filePath
		return result
	}
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			result.Status = "unknown"
			result.Reason = view.Error
			return result
		}
		result.Status = "indexing"
		result.Reason = "project index is being built"
		result.Indexing = true
		return result
	}
	projectIndex := view.Index
	sites := projectIndex.SitesByFile[filepath.Clean(filePath)]
	if len(sites) == 0 {
		result.Status = "unknown"
		result.Reason = fmt.Sprintf("no supported template call site found for %s", filepath.Base(filePath))
		return result
	}
	site := chooseSite(sites, filePath)
	if site == nil {
		result.Status = "unknown"
		result.Reason = "execution site data type is unknown"
		return result
	}
	current := typeSet{}
	flowFound := false
	if set := primarySetForFile(projectIndex, filePath); set != nil {
		graph := graphWithOverride(set, projectIndex.Root, filePath, text)
		flow := analyzeGraphFlow(projectIndex, graph)
		if env, ok := flow.envFor(filePath, actionIndexByStart(parsed.Actions, action.StartByte)); ok {
			current = env.dot
			flowFound = true
		}
	}
	if !flowFound && site.RootType != nil {
		current = typeSetOf(site.RootType)
	}
	if current.empty() {
		result.Status = "unknown"
		result.Reason = "execution site data type is unknown"
		return result
	}
	for _, segment := range chain {
		next := typeAfterMemberInTypeSet(current, segment)
		if next.empty() {
			if _, ok := lookupMemberInTypeSet(current, segment); !ok {
				result.Status = "unknown"
				result.Reason = fmt.Sprintf("cannot resolve %q on %s", segment, typeSetString(current))
				return result
			}
			result.Status = "unknown"
			result.Reason = fmt.Sprintf("%q has no single completion type", segment)
			return result
		}
		current = next
	}
	result.DotType = typeSetString(current)
	items := enumerateMembersInTypeSet(current, site, prefix)
	if len(items) == 0 {
		result.Status = "ok"
		if isDynamicTypeSet(current) {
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

func chooseSite(sites []*Site, file string) *Site {
	file = filepath.Clean(file)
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
