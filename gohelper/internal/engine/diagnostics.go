package engine

import (
	"fmt"
	"path/filepath"

	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

// ParseTemplate returns the helper's syntactic action scan and parse diagnostics.
func ParseTemplate(text string) protocol.ParseTemplateResult {
	parsed := scan.Parse(text)
	actions := make([]protocol.Action, 0, len(parsed.Actions))
	for _, a := range parsed.Actions {
		actions = append(actions, protocol.Action{
			Start:      protocol.Position{Line: a.Start.Line, Character: a.Start.Character},
			End:        protocol.Position{Line: a.End.Line, Character: a.End.Character},
			Raw:        a.Raw,
			Kind:       a.Kind,
			Keyword:    a.Keyword,
			Terminated: a.Terminated,
		})
	}
	return protocol.ParseTemplateResult{Actions: actions, Diagnostics: parseDiagnostics(text, parsed)}
}

func parseDiagnostics(text string, parsed scan.Result) []protocol.Diagnostic {
	out := make([]protocol.Diagnostic, 0, len(parsed.Diagnostics))
	for _, d := range parsed.Diagnostics {
		out = append(out, protocol.Diagnostic{
			Range:    protocol.Range{Start: protocol.Position{Line: d.Range.Start.Line, Character: d.Range.Start.Character}, End: protocol.Position{Line: d.Range.End.Line, Character: d.Range.End.Character}},
			Severity: d.Severity,
			Code:     d.Code,
			Message:  d.Message,
			Source:   "gohtml-helper",
		})
	}
	return out
}

func (m *Manager) Diagnostics(uri, text string) protocol.DiagnosticsResult {
	parsed := scan.Parse(text)
	diags := parseDiagnostics(text, parsed)
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	if view.State == "indexing" {
		return protocol.DiagnosticsResult{Diagnostics: diags, Indexing: true}
	}
	if view.State != "ready" || view.Index == nil {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	severityName := view.Config.UndefinedDiagnosticSeverity
	if severityName == "off" {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	severity := 2
	if severityName == "error" {
		severity = 1
	}
	index := view.Index
	filePath = filepath.Clean(filePath)
	set := primarySetForFile(index, filePath)
	if set == nil || !set.Complete {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	graph := graphWithOverride(set, index.Root, filePath, text)
	tf := graph.Files[filePath]
	if tf == nil {
		tf = parseTemplateFile(filePath, text)
	}
	seen := map[string]bool{}
	add := func(d protocol.Diagnostic) {
		key := fmt.Sprintf("%d:%d-%d:%d:%s:%s", d.Range.Start.Line, d.Range.Start.Character, d.Range.End.Line, d.Range.End.Character, d.Code, d.Message)
		if seen[key] {
			return
		}
		seen[key] = true
		diags = append(diags, d)
	}

	// Undefined template calls (conservative: only when the set is complete).
	for _, call := range tf.Calls {
		if len(graph.Definitions[call.Name]) > 0 {
			continue
		}
		start, end := call.ActionStart, call.ActionEnd
		if call.NameStart > 0 || call.NameEnd > 0 {
			start, end = call.NameStart, call.NameEnd
		}
		add(protocol.Diagnostic{
			Range:    protoRange(tf.LineIndex().RangeAt(start, end)),
			Severity: severity,
			Code:     "template/undefined",
			Message:  fmt.Sprintf("undefined template %q", call.Name),
			Source:   "gohtml-helper",
		})
	}

	// Undefined function calls (only when both the set and FuncMap are complete).
	if set.FuncMapComplete {
		for _, action := range tf.Actions {
			if action.Kind == "comment" || action.Kind == "empty" {
				continue
			}
			for _, tok := range functionCandidates(text, action) {
				if isBuiltinFunction(tok.text) {
					continue
				}
				if _, ok := set.Funcs[tok.text]; ok {
					continue
				}
				add(protocol.Diagnostic{
					Range:    protoRange(tf.LineIndex().RangeAt(tok.start, tok.end)),
					Severity: severity,
					Code:     "template/undefined-function",
					Message:  fmt.Sprintf("undefined function %q", tok.text),
					Source:   "gohtml-helper",
				})
			}
		}
	}
	return protocol.DiagnosticsResult{Diagnostics: diags}
}
