package engine

import (
	"path/filepath"
	"strconv"
	"strings"

	"gohtml-lsp/gohelper/internal/position"
	"gohtml-lsp/gohelper/internal/scan"
)

// firstStringLiteral finds the first Go string literal (double-quoted or raw)
// inside text[start:end] and returns its value and absolute span (including quotes).
func firstStringLiteral(text string, start, end int) (value string, litStart, litEnd int, ok bool) {
	if start < 0 {
		start = 0
	}
	if end > len(text) {
		end = len(text)
	}
	for i := start; i < end; i++ {
		c := text[i]
		if c != '"' && c != '`' {
			continue
		}
		if c == '`' {
			close := strings.IndexByte(text[i+1:end], '`')
			if close < 0 {
				return "", 0, 0, false
			}
			return text[i+1 : i+1+close], i, i + 1 + close + 1, true
		}
		// Double-quoted string.
		j := i + 1
		for j < end {
			if text[j] == '\\' {
				j += 2
				continue
			}
			if text[j] == '"' {
				raw := text[i : j+1]
				if unquoted, err := strconv.Unquote(raw); err == nil {
					return unquoted, i, j + 1, true
				}
				return raw[1 : len(raw)-1], i, j + 1, true
			}
			if text[j] == '\n' {
				break
			}
			j++
		}
	}
	return "", 0, 0, false
}

// findTopLevelAssign finds the first ":=" outside strings and parentheses.
func findTopLevelAssign(text string, start, end int) int {
	depth := 0
	for i := start; i+1 < end; i++ {
		c := text[i]
		switch c {
		case '"', '\'', '`':
			quote := c
			i++
			for i < end {
				if quote != '`' && text[i] == '\\' {
					i += 2
					continue
				}
				if text[i] == quote {
					break
				}
				i++
			}
		case '(':
			depth++
		case ')':
			if depth > 0 {
				depth--
			}
		case ':':
			if depth == 0 && i+1 < end && text[i+1] == '=' {
				return i
			}
		}
	}
	return -1
}

func isVarTokenChar(c byte) bool {
	return c == '_' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
}

func scanVarTokens(text string, start, end int) [][2]int {
	var out [][2]int
	for i := start; i < end; i++ {
		if text[i] != '$' {
			continue
		}
		j := i + 1
		for j < end && isVarTokenChar(text[j]) {
			j++
		}
		out = append(out, [2]int{i, j})
		i = j - 1
	}
	return out
}

// parseTemplateFile parses a template document using the standard delimiters.
func parseTemplateFile(path, text string) *TemplateFile {
	return parseTemplateFileWithDelims(path, text, scan.DefaultDelimiters())
}

// parseTemplateFileWithDelims parses a template document into actions,
// definitions, calls, and lexical variable declarations.
func parseTemplateFileWithDelims(path, text string, delims scan.Delimiters) *TemplateFile {
	path = filepath.Clean(path)
	delims = delims.Normalize()
	res := scan.ParseWithDelims(text, delims.Left, delims.Right)
	tf := &TemplateFile{
		Path:    path,
		Text:    text,
		Actions: res.Actions,
		idx:     position.NewIndex(text),
	}
	actions := res.Actions

	// Root template definition (file basename).
	tf.Definitions = append(tf.Definitions, &TemplateDefinition{
		Name:        filepath.Base(path),
		File:        path,
		IsFileRoot:  true,
		StartAction: -1,
		EndAction:   len(actions) - 1,
	})

	type blockFrame struct {
		actionIndex int
		keyword     string
		call        *TemplateCall
		def         *TemplateDefinition
	}
	var stack []*blockFrame
	blockEnd := map[int]int{}

	for i, a := range actions {
		cStart, cEnd, content := scan.TrimmedContent(text, a.ContentStartByte, a.ContentEndByte)
		if a.Kind == "block" {
			switch a.Keyword {
			case "if", "range", "with":
				stack = append(stack, &blockFrame{actionIndex: i, keyword: a.Keyword})
			case "define", "block":
				name, litStart, litEnd, ok := firstStringLiteral(text, cStart, cEnd)
				frame := &blockFrame{actionIndex: i, keyword: a.Keyword}
				if ok {
					if a.Keyword == "define" {
						def := &TemplateDefinition{
							Name:        name,
							File:        path,
							ActionStart: a.StartByte,
							ActionEnd:   a.EndByte,
							NameStart:   litStart,
							NameEnd:     litEnd,
							StartAction: i,
						}
						tf.Definitions = append(tf.Definitions, def)
						frame.def = def
					} else {
						def := &TemplateDefinition{
							Name:        name,
							File:        path,
							ActionStart: a.StartByte,
							ActionEnd:   a.EndByte,
							NameStart:   litStart,
							NameEnd:     litEnd,
							IsBlock:     true,
							StartAction: i,
						}
						call := &TemplateCall{
							Name:        name,
							File:        path,
							ActionStart: a.StartByte,
							ActionEnd:   a.EndByte,
							NameStart:   litStart,
							NameEnd:     litEnd,
							IsBlock:     true,
							ActionIndex: i,
						}
						tf.Definitions = append(tf.Definitions, def)
						tf.Calls = append(tf.Calls, call)
						frame.def = def
						frame.call = call
					}
				}
				stack = append(stack, frame)
			case "template":
				name, litStart, litEnd, ok := firstStringLiteral(text, cStart, cEnd)
				if ok {
					tf.Calls = append(tf.Calls, &TemplateCall{
						Name:        name,
						File:        path,
						ActionStart: a.StartByte,
						ActionEnd:   a.EndByte,
						NameStart:   litStart,
						NameEnd:     litEnd,
						ActionIndex: i,
					})
				}
			case "end":
				if len(stack) > 0 {
					frame := stack[len(stack)-1]
					stack = stack[:len(stack)-1]
					blockEnd[frame.actionIndex] = i
					if frame.def != nil {
						frame.def.EndAction = i
					}
				}
			}
		}
		_ = content
	}
	for _, frame := range stack {
		blockEnd[frame.actionIndex] = len(actions) - 1
		if frame.def != nil {
			frame.def.EndAction = len(actions) - 1
		}
	}

	// Variable declarations with lexical scopes.
	var scopeStack []int // block start action indices
	for i, a := range actions {
		cStart, cEnd, _ := scan.TrimmedContent(text, a.ContentStartByte, a.ContentEndByte)
		if a.Kind == "block" && a.Keyword == "end" {
			if len(scopeStack) > 0 {
				scopeStack = scopeStack[:len(scopeStack)-1]
			}
			continue
		}
		assignPos := findTopLevelAssign(text, cStart, cEnd)
		var decls [][2]int
		var initExpr string
		if assignPos >= 0 {
			decls = scanVarTokens(text, cStart, assignPos)
			initExpr = strings.TrimSpace(text[assignPos+2 : cEnd])
		}
		scopeStart, scopeEnd := 0, len(actions)-1
		isBlockStart := a.Kind == "block" && (a.Keyword == "if" || a.Keyword == "range" || a.Keyword == "with" || a.Keyword == "define" || a.Keyword == "block")
		if isBlockStart {
			scopeStart = i
			if e, ok := blockEnd[i]; ok {
				scopeEnd = e
			}
		} else if len(scopeStack) > 0 {
			start := scopeStack[len(scopeStack)-1]
			scopeStart = start
			if e, ok := blockEnd[start]; ok {
				scopeEnd = e
			}
		}
		for _, tok := range decls {
			name := text[tok[0]:tok[1]]
			if name == "$" {
				continue
			}
			tf.Vars = append(tf.Vars, FileVarDecl{
				Name:        name,
				File:        path,
				TokenStart:  tok[0],
				TokenEnd:    tok[1],
				ActionIndex: i,
				ScopeStart:  scopeStart,
				ScopeEnd:    scopeEnd,
				InitExpr:    initExpr,
			})
		}
		if isBlockStart {
			scopeStack = append(scopeStack, i)
		}
	}
	return tf
}
