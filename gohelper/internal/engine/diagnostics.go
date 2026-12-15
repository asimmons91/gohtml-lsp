package engine

import (
	"fmt"
	"path/filepath"
	"sort"

	"gohtml-lsp/gohelper/internal/escape"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

// ParseTemplate returns the helper's syntactic action scan and parse diagnostics.
func ParseTemplate(text string) protocol.ParseTemplateResult {
	return ParseTemplateWithDelims(text, scan.DefaultDelimiters())
}

// ParseTemplateWithDelims scans a template with custom delimiters.
func ParseTemplateWithDelims(text string, delims scan.Delimiters) protocol.ParseTemplateResult {
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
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
	view, filePath := m.viewForFile(uri)
	delims := scan.DefaultDelimiters()
	if view != nil {
		delims = delimitersForParts(view.Index, view.Config, filePath)
	}
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	diags := parseDiagnostics(text, parsed)
	if view == nil {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	if view.State == "indexing" {
		return protocol.DiagnosticsResult{Diagnostics: diags, Indexing: true}
	}
	if view.State != "ready" || view.Index == nil {
		return protocol.DiagnosticsResult{Diagnostics: diags}
	}
	index := view.Index
	filePath = filepath.Clean(filePath)
	delims = delimitersForParts(index, view.Config, filePath)
	severityName := view.Config.UndefinedDiagnosticSeverity
	severity := 2
	if severityName == "error" {
		severity = 1
	}
	set := primarySetForFile(index, filePath)
	graph := graphWithOverride(set, index.Root, filePath, text)
	tf := graph.Files[filePath]
	if tf == nil {
		tf = parseTemplateFileWithDelims(filePath, text, delims)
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

	// Undefined template/function checks are conservative: they only run when
	// the set/FuncMap is complete and the configured severity is not off.
	if severityName != "off" && set != nil && set.Complete {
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
	}

	// Contextual escaping diagnostics for the associated template set.
	if view.Config.EscapingDiagnosticSeverity != "off" {
		escapeSeverity := 2
		if view.Config.EscapingDiagnosticSeverity == "error" {
			escapeSeverity = 1
		}
		var files []escape.File
		fileNames := make([]string, 0, len(graph.Files))
		for file := range graph.Files {
			fileNames = append(fileNames, file)
		}
		sort.Strings(fileNames)
		for _, file := range fileNames {
			gtf := graph.Files[file]
			if gtf == nil {
				continue
			}
			files = append(files, escape.File{Path: file, Text: gtf.Text})
		}
		var roots []string
		for _, file := range fileNames {
			roots = append(roots, filepath.Base(file))
		}
		if set != nil {
			for _, site := range set.Sites {
				if site != nil && site.TargetTemplate != "" {
					roots = append(roots, site.TargetTemplate)
				}
			}
		}
		delims := delimitersForParts(index, view.Config, filePath)
		findings := escape.Analyze(files, escape.Delimiters{Left: delims.Left, Right: delims.Right}, roots)
		hostIndex := tf.LineIndex()
		for _, finding := range findings {
			if filepath.Clean(finding.File) != filePath {
				continue
			}
			if finding.ErrorCode == escape.ErrNoSuchTemplate {
				// Undefined template checks own missing-template diagnostics.
				continue
			}
			add(protocol.Diagnostic{
				Range:    protoRange(hostIndex.RangeAt(finding.StartByte, finding.EndByte)),
				Severity: escapeSeverity,
				Code:     finding.Code,
				Message:  finding.Message,
				Source:   "gohtml-helper",
			})
		}
	}
	return protocol.DiagnosticsResult{Diagnostics: diags}
}
