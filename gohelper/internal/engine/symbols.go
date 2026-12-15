package engine

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

func (m *Manager) DocumentSymbols(uri, text string) protocol.DocumentSymbolsResult {
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.DocumentSymbolsResult{Status: "unknown", Reason: filePath, Symbols: []protocol.SymbolInfo{}}
	}
	filePath = filepath.Clean(filePath)
	delims := delimitersForParts(view.Index, view.Config, filePath)
	tf := parseTemplateFileWithDelims(filePath, text, delims)
	idx := tf.LineIndex()
	var symbols []protocol.SymbolInfo
	fileSymbol := protocol.SymbolInfo{
		Name:           filepath.Base(filePath),
		Kind:           1, // File
		Detail:         "template file",
		Range:          protoRange(idx.RangeAt(0, len(text))),
		SelectionRange: protoRange(idx.RangeAt(0, 0)),
	}
	symbols = append(symbols, fileSymbol)
	for _, def := range tf.Definitions {
		if def == nil || def.IsFileRoot {
			continue
		}
		rStart := def.ActionStart
		rangeEnd := def.ActionEnd
		if def.StartAction >= 0 && def.StartAction < len(tf.Actions) && def.EndAction >= 0 && def.EndAction < len(tf.Actions) {
			rStart = tf.Actions[def.StartAction].StartByte
			rangeEnd = tf.Actions[def.EndAction].EndByte
		}
		selStart, selEnd := def.NameStart, def.NameEnd
		innerStart, innerEnd := literalInnerSpan(text, def.NameStart, def.NameEnd)
		if innerEnd > innerStart {
			selStart, selEnd = innerStart, innerEnd
		}
		detail := "define"
		kind := 12 // Function
		if def.IsBlock {
			detail = "block"
		}
		symbols = append(symbols, protocol.SymbolInfo{
			Name:           def.Name,
			Kind:           kind,
			Detail:         detail,
			Range:          protoRange(idx.RangeAt(rStart, rangeEnd)),
			SelectionRange: protoRange(idx.RangeAt(selStart, selEnd)),
			ContainerName:  filepath.Base(filePath),
		})
	}
	// Include template call names as lightweight symbols when they are not
	// definitions, so the outline reflects template composition.
	for _, call := range tf.Calls {
		if call == nil || call.IsBlock {
			continue
		}
		start, end := literalInnerSpan(text, call.NameStart, call.NameEnd)
		if end <= start {
			continue
		}
		symbols = append(symbols, protocol.SymbolInfo{
			Name:           call.Name,
			Kind:           12,
			Detail:         "template call",
			Range:          protoRange(idx.RangeAt(call.ActionStart, call.ActionEnd)),
			SelectionRange: protoRange(idx.RangeAt(start, end)),
			ContainerName:  filepath.Base(filePath),
		})
	}
	sort.SliceStable(symbols, func(i, j int) bool {
		a, b := symbols[i].Range.Start, symbols[j].Range.Start
		if a.Line != b.Line {
			return a.Line < b.Line
		}
		return a.Character < b.Character
	})
	return protocol.DocumentSymbolsResult{Status: "ok", Symbols: symbols}
}

func (m *Manager) FoldingRanges(uri, text string) protocol.FoldingRangesResult {
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.FoldingRangesResult{Status: "unknown", Reason: filePath, Ranges: []protocol.FoldingRangeInfo{}}
	}
	filePath = filepath.Clean(filePath)
	delims := delimitersForParts(view.Index, view.Config, filePath)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	type frame struct {
		startAction int
	}
	var stack []frame
	var ranges []protocol.FoldingRangeInfo
	for i, action := range parsed.Actions {
		if action.Kind != "block" {
			continue
		}
		switch action.Keyword {
		case "if", "range", "with", "define", "block":
			stack = append(stack, frame{startAction: i})
		case "else":
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				startAction := parsed.Actions[top.startAction]
				if action.Start.Line > startAction.Start.Line {
					ranges = append(ranges, protocol.FoldingRangeInfo{
						StartLine: startAction.Start.Line,
						EndLine:   action.Start.Line,
						Kind:      "region",
					})
				}
			}
		case "end":
			if len(stack) > 0 {
				top := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				startAction := parsed.Actions[top.startAction]
				if action.End.Line > startAction.Start.Line {
					ranges = append(ranges, protocol.FoldingRangeInfo{
						StartLine: startAction.Start.Line,
						EndLine:   action.End.Line,
						Kind:      "region",
					})
				}
			}
		}
	}
	// Unclosed blocks still fold to the end of the document.
	endLine := len(strings.Split(text, "\n")) - 1
	for _, open := range stack {
		startAction := parsed.Actions[open.startAction]
		if endLine > startAction.Start.Line {
			ranges = append(ranges, protocol.FoldingRangeInfo{StartLine: startAction.Start.Line, EndLine: endLine, Kind: "region"})
		}
	}
	sort.Slice(ranges, func(i, j int) bool {
		if ranges[i].StartLine != ranges[j].StartLine {
			return ranges[i].StartLine < ranges[j].StartLine
		}
		return ranges[i].EndLine < ranges[j].EndLine
	})
	return protocol.FoldingRangesResult{Status: "ok", Ranges: ranges}
}

func (m *Manager) DocumentLinks(uri, text string) protocol.DocumentLinksResult {
	empty := []protocol.DocumentLinkInfo{}
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.DocumentLinksResult{Status: "unknown", Reason: filePath, Links: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.DocumentLinksResult{Status: "unknown", Reason: view.Error, Links: empty}
		}
		return protocol.DocumentLinksResult{Status: "indexing", Reason: "project index is being built", Links: empty, Indexing: true}
	}
	index := view.Index
	delims := delimitersForParts(index, view.Config, filePath)
	tf := parseTemplateFileWithDelims(filePath, text, delims)
	set := primarySetForFile(index, filePath)
	graph := graphWithOverride(set, index.Root, filePath, text)
	var links []protocol.DocumentLinkInfo
	seen := map[string]bool{}
	for _, call := range tf.Calls {
		if call == nil {
			continue
		}
		defs := graph.Definitions[call.Name]
		if len(defs) == 0 {
			continue
		}
		var target *TemplateDefinition
		for _, def := range defs {
			if def != nil && !def.IsFileRoot {
				target = def
				break
			}
		}
		if target == nil {
			target = defs[0]
		}
		if target == nil {
			continue
		}
		start, end := literalInnerSpan(text, call.NameStart, call.NameEnd)
		if end <= start {
			continue
		}
		key := fmt.Sprintf("%d:%d:%d:%d", call.NameStart, call.NameEnd, len(links), len(defs))
		if seen[key] {
			continue
		}
		seen[key] = true
		link := protocol.DocumentLinkInfo{
			Range:   protoRange(tf.LineIndex().RangeAt(start, end)),
			Target:  fileURI(target.File),
			Tooltip: fmt.Sprintf("Open template %q", call.Name),
		}
		links = append(links, link)
	}
	// Definition names link to the first template call in the set when present.
	for _, def := range tf.Definitions {
		if def == nil || def.IsFileRoot {
			continue
		}
		for _, call := range graph.Calls {
			if call == nil || call.Name != def.Name {
				continue
			}
			start, end := literalInnerSpan(text, def.NameStart, def.NameEnd)
			if end > start {
				links = append(links, protocol.DocumentLinkInfo{
					Range:   protoRange(tf.LineIndex().RangeAt(start, end)),
					Target:  fileURI(call.File),
					Tooltip: fmt.Sprintf("First call to %q", def.Name),
				})
			}
			break
		}
	}
	sort.Slice(links, func(i, j int) bool {
		if links[i].Range.Start.Line != links[j].Range.Start.Line {
			return links[i].Range.Start.Line < links[j].Range.Start.Line
		}
		return links[i].Range.Start.Character < links[j].Range.Start.Character
	})
	return protocol.DocumentLinksResult{Status: "ok", Links: links}
}

func lineIndexToRange(text string, start, end int) protocol.Range {
	idx := position.NewIndex(text)
	return protoRange(idx.RangeAt(start, end))
}

func (m *Manager) CodeActions(uri, text string, startPos, endPos protocol.Position) protocol.CodeActionResult {
	empty := []protocol.CodeActionInfo{}
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.CodeActionResult{Status: "unknown", Reason: filePath, Actions: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.CodeActionResult{Status: "unknown", Reason: view.Error, Actions: empty}
		}
		return protocol.CodeActionResult{Status: "indexing", Reason: "project index is being built", Actions: empty, Indexing: true}
	}
	index := view.Index
	set := primarySetForFile(index, filePath)
	needsAssociation := false
	if set == nil {
		needsAssociation = true
	} else if strings.HasPrefix(set.ID, "singleton:") {
		needsAssociation = true
	} else if !set.Complete && !setHasConfigSite(set) {
		needsAssociation = true
	}
	// Also offer association when the file has no usable execution site.
	foundSite := false
	for _, site := range index.SitesByFile[filePath] {
		if site != nil {
			foundSite = true
			break
		}
	}
	if !foundSite {
		needsAssociation = true
	}
	var actions []protocol.CodeActionInfo
	if needsAssociation {
		if action, ok := configAssociationCodeAction(index, filePath); ok {
			actions = append(actions, action)
		}
	}
	return protocol.CodeActionResult{Status: "ok", Actions: actions}
}

func setHasConfigSite(set *TemplateSet) bool {
	if set == nil {
		return false
	}
	for _, site := range set.Sites {
		if site != nil && site.FromConfig {
			return true
		}
	}
	return false
}

func configAssociationCodeAction(index *Index, filePath string) (protocol.CodeActionInfo, bool) {
	if index == nil {
		return protocol.CodeActionInfo{}, false
	}
	rel, err := filepath.Rel(index.Root, filePath)
	if err != nil {
		rel = filePath
	}
	rel = filepath.ToSlash(rel)
	configPath := filepath.Join(index.Root, ".gohtml-lsp.json")
	configText := ""
	config := map[string]any{}
	if data, err := os.ReadFile(configPath); err == nil {
		configText = string(data)
		if len(strings.TrimSpace(configText)) > 0 {
			if err := json.Unmarshal([]byte(configText), &config); err != nil {
				return protocol.CodeActionInfo{}, false
			}
		}
	}
	// If the file already appears in a configured template set, do not offer a
	// duplicate edit.
	var sets []any
	if existing, ok := config["templateSets"].([]any); ok {
		for _, entry := range existing {
			m, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			if files, ok := m["files"].([]any); ok {
				for _, f := range files {
					if s, ok := f.(string); ok && filepath.ToSlash(s) == rel {
						return protocol.CodeActionInfo{}, false
					}
				}
			}
			sets = append(sets, entry)
		}
	}
	entry := map[string]any{"files": []string{rel}}
	sets = append(sets, entry)
	config["templateSets"] = sets
	updated, err := json.MarshalIndent(config, "", "  ")
	if err != nil {
		return protocol.CodeActionInfo{}, false
	}
	updatedText := string(updated) + "\n"
	if updatedText == configText {
		return protocol.CodeActionInfo{}, false
	}
	action := protocol.CodeActionInfo{
		Title: fmt.Sprintf("Associate %s with a template set in .gohtml-lsp.json", rel),
		Kind:  "quickfix",
		Edits: []protocol.RenameEdit{{
			Uri:     fileURI(configPath),
			Range:   lineIndexToRange(configText, 0, len(configText)),
			NewText: updatedText,
		}},
	}
	return action, true
}
