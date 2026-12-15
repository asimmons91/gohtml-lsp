// Package scan implements the tolerant Go template action scanner used by the
// Phase 0 helper. It is intentionally syntactic: it finds action spans and
// basic kinds, and never executes templates.
package scan

import (
	"strings"

	"gohtml-lsp/gohelper/internal/position"
)

// Delimiters are the opening and closing template action markers.
type Delimiters struct {
	Left  string
	Right string
}

// DefaultDelimiters returns the standard {{ }} action delimiters.
func DefaultDelimiters() Delimiters {
	return Delimiters{Left: "{{", Right: "}}"}
}

// Normalize returns valid delimiters, falling back to standard {{ }}.
func (d Delimiters) Normalize() Delimiters {
	if d.Left == "" || d.Right == "" || d.Left == d.Right {
		return DefaultDelimiters()
	}
	return d
}

// Action is one {{ ... }} region in a template document.
type Action struct {
	StartByte        int               `json:"-"`
	EndByte          int               `json:"-"`
	ContentStartByte int               `json:"-"`
	ContentEndByte   int               `json:"-"`
	Start            position.Position `json:"start"`
	End              position.Position `json:"end"`
	Raw              string            `json:"raw"`
	Kind             string            `json:"kind"`
	Keyword          string            `json:"keyword,omitempty"`
	Terminated       bool              `json:"terminated"`
}

// Diagnostic is a helper-produced template diagnostic.
type Diagnostic struct {
	Range    position.Range `json:"range"`
	Severity int            `json:"severity"`
	Code     string         `json:"code"`
	Message  string         `json:"message"`
	Source   string         `json:"source"`
}

// Result is the result of ParseTemplate.
type Result struct {
	Actions     []Action     `json:"actions"`
	Diagnostics []Diagnostic `json:"diagnostics"`
}

// Parse scans text into actions and conservative parse diagnostics using the
// default {{ }} delimiters.
func Parse(text string) Result {
	return ParseWithDelims(text, "{{", "}}")
}

// ParseWithDelims scans text using custom template delimiters.
func ParseWithDelims(text, left, right string) Result {
	if left == "" || right == "" {
		left, right = "{{", "}}"
	}
	idx := position.NewIndex(text)
	actions := scanActions(text, left, right)
	for i := range actions {
		actions[i].Start = idx.PositionAt(actions[i].StartByte)
		actions[i].End = idx.PositionAt(actions[i].EndByte)
	}
	var diags []Diagnostic
	for _, a := range actions {
		if !a.Terminated {
			msg := "Unterminated template action"
			trimmed := trimmedContent(text, a.ContentStartByte, a.ContentEndByte)
			if strings.HasPrefix(trimmed, "/*") && !strings.Contains(trimmed, "*/") {
				msg = "Unterminated template comment"
			}
			diags = append(diags, Diagnostic{
				Range:    idx.RangeAt(a.StartByte, a.EndByte),
				Severity: 1,
				Code:     "template/parse",
				Message:  msg,
				Source:   "gohtml-helper",
			})
			continue
		}
		if a.Kind == "empty" {
			diags = append(diags, Diagnostic{
				Range:    idx.RangeAt(a.StartByte, a.EndByte),
				Severity: 1,
				Code:     "template/parse",
				Message:  "Empty template action",
				Source:   "gohtml-helper",
			})
		}
	}
	if actions == nil {
		actions = []Action{}
	}
	if diags == nil {
		diags = []Diagnostic{}
	}
	return Result{Actions: actions, Diagnostics: diags}
}

// FindActionAt returns the action containing offset, if any. An offset right
// after the opening/inside content is inside; an offset at the closing
// delimiter's end is outside. For an unterminated action, EOF is inside.
func FindActionAt(actions []Action, offset int) *Action {
	for i := range actions {
		a := &actions[i]
		if offset > a.StartByte && offset <= a.ContentEndByte {
			return a
		}
	}
	return nil
}

// TrimmedContent returns the action body with surrounding whitespace and trim
// markers removed, plus its byte start/end offsets.
func TrimmedContent(text string, start, end int) (int, int, string) {
	if start < 0 {
		start = 0
	}
	if end < 0 {
		end = 0
	}
	if start > len(text) {
		start = len(text)
	}
	if end > len(text) {
		end = len(text)
	}
	if start > end {
		start = end
	}
	for start < end && isSpace(text[start]) {
		start++
	}
	for end > start && isSpace(text[end-1]) {
		end--
	}
	// Left trim marker can remain if caller passed the raw content start.
	if start < end && text[start] == '-' && start+1 < end && isSpace(text[start+1]) {
		start++
		for start < end && isSpace(text[start]) {
			start++
		}
	}
	// Right trim marker: whitespace then '-' at the end.
	if end > start && text[end-1] == '-' {
		k := end - 1
		for k > start && isSpace(text[k-1]) {
			k--
		}
		if k < end-1 { // there was whitespace before '-'
			end = k
			for end > start && isSpace(text[end-1]) {
				end--
			}
		}
	}
	return start, end, text[start:end]
}

func trimmedContent(text string, start, end int) string {
	_, _, s := TrimmedContent(text, start, end)
	return s
}

func scanActions(text, left, right string) []Action {
	var out []Action
	for i := 0; i+len(left) <= len(text); {
		if !strings.HasPrefix(text[i:], left) {
			i++
			continue
		}
		start := i
		j := i + len(left)
		// Opening trim marker: '-' followed by whitespace.
		if j+1 < len(text) && text[j] == '-' && isSpace(text[j+1]) {
			j++
		}

		// Comment action: find */ first, then the next }}.
		k := j
		for k < len(text) && isSpace(text[k]) {
			k++
		}
		if k+1 < len(text) && text[k] == '/' && text[k+1] == '*' {
			closeComment := strings.Index(text[k+2:], "*/")
			if closeComment < 0 {
				a := makeAction(text, start, len(text), j, len(text), false)
				out = append(out, a)
				break
			}
			afterComment := k + 2 + closeComment + 2
			closeAction := strings.Index(text[afterComment:], right)
			if closeAction < 0 {
				a := makeAction(text, start, len(text), j, len(text), false)
				out = append(out, a)
				break
			}
			contentEnd := afterComment + closeAction
			end := contentEnd + len(right)
			out = append(out, makeAction(text, start, end, j, contentEnd, true))
			i = end
			continue
		}

		quote := byte(0)
		endPos := -1
		contentEnd := len(text)
		for p := j; p < len(text); p++ {
			c := text[p]
			if quote != 0 {
				if quote == '`' {
					if c == '`' {
						quote = 0
					}
					continue
				}
				if c == '\\' {
					p++ // skip escaped byte (works for ASCII delimiters; multi-byte content is skipped safely by the loop increment)
					continue
				}
				if c == quote {
					quote = 0
				}
				continue
			}
			switch c {
			case '"', '\'', '`':
				quote = c
			default:
				if strings.HasPrefix(text[p:], right) {
					endPos = p + len(right)
					contentEnd = p
				}
			}
			if endPos >= 0 {
				break
			}
		}
		terminated := endPos >= 0
		if !terminated {
			endPos = len(text)
			contentEnd = len(text)
		}
		out = append(out, makeAction(text, start, endPos, j, contentEnd, terminated))
		i = endPos
		if i <= start {
			i = start + 2
		}
	}
	return out
}

func makeAction(text string, start, end, contentStart, contentEnd int, terminated bool) Action {
	kind, keyword := classify(trimmedContent(text, contentStart, contentEnd))
	return Action{
		StartByte:        start,
		EndByte:          end,
		ContentStartByte: contentStart,
		ContentEndByte:   contentEnd,
		Raw:              text[start:end],
		Kind:             kind,
		Keyword:          keyword,
		Terminated:       terminated,
	}
}

var blockKeywords = map[string]bool{
	"if": true, "else": true, "end": true, "range": true, "with": true,
	"define": true, "template": true, "block": true, "break": true, "continue": true,
}

func classify(trimmed string) (kind, keyword string) {
	if trimmed == "" {
		return "empty", ""
	}
	if strings.HasPrefix(trimmed, "/*") {
		return "comment", ""
	}
	name := trimmed
	if i := strings.IndexAny(name, " \t\r\n"); i >= 0 {
		name = name[:i]
	}
	if blockKeywords[name] {
		return "block", name
	}
	return "expression", ""
}

func isSpace(b byte) bool {
	return b == ' ' || b == '\t' || b == '\r' || b == '\n'
}
