package engine

import (
	"fmt"
	"go/types"
	"path/filepath"
	"strings"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

type builtinSignature struct {
	label  string
	params []string
}

var templateBuiltinSignatures = map[string]builtinSignature{
	"and":      {label: "and(x ...any) any", params: []string{"x", "..."}},
	"or":       {label: "or(x ...any) any", params: []string{"x", "..."}},
	"not":      {label: "not(x any) bool", params: []string{"x"}},
	"len":      {label: "len(x any) int", params: []string{"x"}},
	"index":    {label: "index(x any, indexes ...any) any", params: []string{"x", "indexes..."}},
	"slice":    {label: "slice(x any, indexes ...any) any", params: []string{"x", "indexes..."}},
	"print":    {label: "print(args ...any) string", params: []string{"args..."}},
	"printf":   {label: "printf(format string, args ...any) string", params: []string{"format", "args..."}},
	"println":  {label: "println(args ...any) string", params: []string{"args..."}},
	"html":     {label: "html(x any) string", params: []string{"x"}},
	"js":       {label: "js(x any) string", params: []string{"x"}},
	"urlquery": {label: "urlquery(x any) string", params: []string{"x"}},
	"eq":       {label: "eq(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"ne":       {label: "ne(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"lt":       {label: "lt(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"le":       {label: "le(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"gt":       {label: "gt(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"ge":       {label: "ge(arg1 any, args ...any) bool", params: []string{"arg1", "args..."}},
	"call":     {label: "call(fn any, args ...any) any", params: []string{"fn", "args..."}},
}

func signatureLabel(name string, sig *types.Signature) protocol.SignatureInfo {
	if sig == nil {
		return protocol.SignatureInfo{Label: name + "()"}
	}
	var params []protocol.SignatureParameter
	var labels []string
	for i := 0; i < sig.Params().Len(); i++ {
		p := sig.Params().At(i)
		text := typeString(p.Type())
		if sig.Variadic() && i == sig.Params().Len()-1 {
			elem := strings.TrimPrefix(text, "[]")
			if p.Name() != "" {
				text = p.Name() + " ..." + elem
			} else {
				text = "..." + elem
			}
		} else if p.Name() != "" {
			text = p.Name() + " " + text
		}
		params = append(params, protocol.SignatureParameter{Label: text})
		labels = append(labels, text)
	}
	label := name + "(" + strings.Join(labels, ", ") + ")"
	if sig.Results().Len() > 0 {
		var results []string
		for i := 0; i < sig.Results().Len(); i++ {
			results = append(results, typeString(sig.Results().At(i).Type()))
		}
		label += " " + strings.Join(results, ", ")
	}
	return protocol.SignatureInfo{Label: label, Parameters: params}
}

func builtinSignatureInfo(name string) (protocol.SignatureInfo, bool) {
	sig, ok := templateBuiltinSignatures[name]
	if !ok {
		return protocol.SignatureInfo{}, false
	}
	label := sig.label
	params := make([]protocol.SignatureParameter, 0, len(sig.params))
	for _, p := range sig.params {
		params = append(params, protocol.SignatureParameter{Label: p})
	}
	doc := templateBuiltins[name]
	return protocol.SignatureInfo{Label: label, Documentation: doc, Parameters: params}, true
}

func (m *Manager) SignatureHelp(uri, text string, protoPos protocol.Position) protocol.SignatureHelpResult {
	empty := []protocol.SignatureInfo{}
	pos := internalPos(protoPos)
	view, filePath := m.viewForFile(uri)
	if view == nil {
		return protocol.SignatureHelpResult{Status: "unknown", Reason: filePath, Signatures: empty}
	}
	filePath = filepath.Clean(filePath)
	if view.State != "ready" || view.Index == nil {
		if view.State == "error" {
			return protocol.SignatureHelpResult{Status: "unknown", Reason: view.Error, Signatures: empty}
		}
		return protocol.SignatureHelpResult{Status: "indexing", Reason: "project index is being built", Signatures: empty, Indexing: true}
	}
	index := view.Index
	delims := delimitersForParts(index, view.Config, filePath)
	idx := position.NewIndex(text)
	off := idx.OffsetAt(pos)
	parsed := scan.ParseWithDelims(text, delims.Left, delims.Right)
	action := scan.FindActionAt(parsed.Actions, off)
	if action == nil {
		return protocol.SignatureHelpResult{Status: "not-in-action", Signatures: empty}
	}
	cStart, cEnd, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	tokens := tokenizeAction(text, cStart, cEnd)
	fnName, active := signatureContext(text, tokens, off)
	if fnName == "" {
		return protocol.SignatureHelpResult{Status: "none", Signatures: empty}
	}
	set := primarySetForFile(index, filePath)
	if set != nil {
		if fn, ok := set.Funcs[fnName]; ok && fn != nil {
			info := signatureLabel(fnName, fn.Sig)
			active = clampActiveParameter(active, len(info.Parameters))
			return protocol.SignatureHelpResult{Status: "ok", Signatures: []protocol.SignatureInfo{info}, ActiveSignature: 0, ActiveParameter: active}
		}
	}
	if info, ok := builtinSignatureInfo(fnName); ok {
		active = clampActiveParameter(active, len(info.Parameters))
		return protocol.SignatureHelpResult{Status: "ok", Signatures: []protocol.SignatureInfo{info}, ActiveSignature: 0, ActiveParameter: active}
	}
	return protocol.SignatureHelpResult{Status: "none", Reason: fmt.Sprintf("unknown function %q", fnName), Signatures: empty}
}

func clampActiveParameter(active, count int) int {
	if active < 0 {
		return 0
	}
	if count <= 0 {
		return 0
	}
	if active >= count {
		return count - 1
	}
	return active
}

// signatureContext finds the command function whose arguments contain cursor
// and counts the active top-level argument group.
func signatureContext(text string, tokens []actionToken, cursor int) (string, int) {
	if len(tokens) == 0 {
		return "", 0
	}
	idx := 0
	// Skip leading keyword and assignment prefix similar to functionCandidates.
	for idx < len(tokens) && tokens[idx].kind == "ident" && actionKeywords[tokens[idx].text] {
		kw := tokens[idx].text
		idx++
		if kw == "end" || kw == "break" || kw == "continue" {
			return "", 0
		}
		if kw == "else" {
			if idx < len(tokens) && tokens[idx].kind == "ident" && tokens[idx].text == "if" {
				idx++
			} else {
				return "", 0
			}
		}
		if kw == "template" || kw == "block" || kw == "define" {
			if idx < len(tokens) && tokens[idx].kind == "string" {
				idx++
			}
		}
	}
	// Find pipeline segment containing cursor and its command start.
	segmentStart := idx
	depth := 0
	for i := idx; i < len(tokens); i++ {
		tok := tokens[i]
		if tok.kind == "op" {
			switch tok.text {
			case "|":
				if depth == 0 && tok.start < cursor {
					segmentStart = i + 1
				}
			case "(":
				if depth == 0 && tok.start < cursor {
					segmentStart = i + 1
				}
				depth++
				continue
			case ")":
				if depth > 0 {
					depth--
				}
			}
		}
		if tok.start > cursor {
			break
		}
	}
	if segmentStart >= len(tokens) || tokens[segmentStart].start > cursor {
		return "", 0
	}
	// Skip variable assignment prefix within the segment.
	for i := segmentStart; i < len(tokens); i++ {
		if tokens[i].kind == "op" && (tokens[i].text == ":=" || tokens[i].text == "=") {
			ok := true
			for j := segmentStart; j < i; j++ {
				if tokens[j].kind == "variable" || (tokens[j].kind == "op" && tokens[j].text == ",") {
					continue
				}
				ok = false
				break
			}
			if ok {
				segmentStart = i + 1
			}
			break
		}
	}
	if segmentStart >= len(tokens) {
		return "", 0
	}
	fnTok := tokens[segmentStart]
	if fnTok.kind != "ident" || actionKeywords[fnTok.text] || fnTok.text == "true" || fnTok.text == "false" || fnTok.text == "nil" {
		return "", 0
	}
	if fnTok.start > cursor {
		return "", 0
	}
	// Group arguments after the function token; adjacent tokens form one arg.
	argGroups := 0
	inGroup := false
	groupEnd := -1
	argDepth := 0
	for i := segmentStart + 1; i < len(tokens); i++ {
		tok := tokens[i]
		if tok.start > cursor {
			break
		}
		if tok.kind == "op" {
			if tok.text == "|" && argDepth == 0 {
				break
			}
			switch tok.text {
			case "(":
				argDepth++
			case ")":
				if argDepth > 0 {
					argDepth--
				}
			}
		}
		prevEnd := -1
		if i > segmentStart+1 {
			prevEnd = tokens[i-1].end
		}
		gap := prevEnd >= 0 && tok.start > prevEnd
		if !inGroup || gap {
			if gap || !inGroup {
				argGroups++
				inGroup = true
			}
		}
		groupEnd = tok.end
	}
	active := argGroups
	if inGroup && cursor <= groupEnd {
		active = argGroups - 1
	}
	if active < 0 {
		active = 0
	}
	return fnTok.text, active
}
