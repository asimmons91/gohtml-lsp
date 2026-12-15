package engine

import (
	"strings"

	"gohtml-lsp/gohelper/internal/protocol"
	"gohtml-lsp/gohelper/internal/scan"
)

var voidElements = map[string]bool{
	"area": true, "base": true, "br": true, "col": true, "embed": true, "hr": true,
	"img": true, "input": true, "link": true, "meta": true, "param": true,
	"source": true, "track": true, "wbr": true,
}

var rawFormatSkipTags = map[string]bool{
	"script": true, "style": true, "pre": true, "textarea": true,
}

func maskActionsForFormat(text string, actions []scan.Action) string {
	b := []byte(text)
	for _, a := range actions {
		for i := a.StartByte; i < a.EndByte && i < len(b); i++ {
			if b[i] != '\n' && b[i] != '\r' {
				b[i] = ' '
			}
		}
	}
	return string(b)
}

type lineTagInfo struct {
	opens          int
	closes         int
	leadingClosers int
	rawOpen        string
}

func classifyLine(original, masked string, lineStart int, actions []scan.Action) lineTagInfo {
	var info lineTagInfo
	// Leading closers for display indentation: closing tags, end actions,
	// and else actions. Action offsets come from the configured delimiter scan.
	p := 0
	for p < len(original) {
		for p < len(original) && (original[p] == ' ' || original[p] == '\t') {
			p++
		}
		abs := lineStart + p
		var action *scan.Action
		for i := range actions {
			if actions[i].StartByte == abs {
				action = &actions[i]
				break
			}
		}
		if action != nil {
			if action.Keyword == "end" || action.Keyword == "else" {
				info.leadingClosers++
				p += action.EndByte - action.StartByte
				if action.Keyword == "else" {
					break
				}
				continue
			}
			break
		}
		if strings.HasPrefix(original[p:], "</") {
			gt := strings.IndexByte(original[p:], '>')
			if gt < 0 {
				break
			}
			info.leadingClosers++
			p += gt + 1
			continue
		}
		break
	}

	// HTML tags from the masked line (actions replaced with spaces).
	tagName := func(s string) string {
		i := 0
		for i < len(s) {
			c := s[i]
			if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == ':' {
				i++
			} else {
				break
			}
		}
		return strings.ToLower(s[:i])
	}
	for i := 0; i < len(masked); i++ {
		if masked[i] != '<' {
			continue
		}
		if strings.HasPrefix(masked[i:], "<!--") {
			if end := strings.Index(masked[i+4:], "-->"); end >= 0 {
				i += 4 + end + 2
				continue
			}
			break
		}
		if i+1 < len(masked) && (masked[i+1] == '!' || masked[i+1] == '?') {
			if gt := strings.IndexByte(masked[i:], '>'); gt >= 0 {
				i += gt
			}
			continue
		}
		closing := i+1 < len(masked) && masked[i+1] == '/'
		nameStart := i + 1
		if closing {
			nameStart++
		}
		name := tagName(masked[nameStart:])
		if name == "" {
			continue
		}
		// Find tag end while respecting quotes.
		j := nameStart + len(name)
		var quote byte
		for ; j < len(masked); j++ {
			c := masked[j]
			if quote != 0 {
				if c == quote {
					quote = 0
				}
				continue
			}
			if c == '"' || c == '\'' {
				quote = c
			} else if c == '>' {
				break
			}
		}
		if j >= len(masked) {
			break
		}
		selfClosing := false
		k := j - 1
		for k > nameStart && (masked[k] == ' ' || masked[k] == '\t') {
			k--
		}
		if k >= 0 && masked[k] == '/' {
			selfClosing = true
		}
		if closing {
			if !rawFormatSkipTags[name] {
				info.closes++
			}
		} else if !selfClosing && !voidElements[name] {
			if rawFormatSkipTags[name] {
				// Raw elements do not affect indentation depth; note if they stay open.
				lower := strings.ToLower(masked[j+1:])
				if !strings.Contains(lower, "</"+name) {
					info.rawOpen = name
				}
			} else {
				info.opens++
			}
		}
		i = j
	}

	// Template block actions on this line (net indentation).
	for _, a := range actions {
		if a.StartByte < lineStart || a.StartByte >= lineStart+len(original) {
			continue
		}
		switch a.Keyword {
		case "if", "range", "with", "define", "block":
			info.opens++
		case "end":
			info.closes++
		}
	}
	return info
}

func normalizeIndentOptions(o protocol.FormatOptions) (string, int) {
	width := o.TabWidth
	if width <= 0 {
		width = 2
	}
	if width > 16 {
		width = 16
	}
	if o.UseTabs {
		return "\t", width
	}
	return strings.Repeat(" ", width), width
}

// FormatTemplate implements the conservative line-based template formatter
// using standard delimiters.
func FormatTemplate(text string, options protocol.FormatOptions) protocol.FormatResult {
	return FormatTemplateWithDelims(text, options, scan.DefaultDelimiters())
}

// Format manages formatting for a file, honoring indexed set delimiters and
// explicit protocol delimiters.
func (m *Manager) Format(uri, text string, options protocol.FormatOptions, explicit *protocol.Delimiters) protocol.FormatResult {
	delims := scan.DefaultDelimiters()
	if explicit != nil {
		delims = scan.Delimiters{Left: explicit.Left, Right: explicit.Right}.Normalize()
	}
	view, filePath := m.viewForFile(uri)
	if view != nil {
		delims = delimitersForParts(view.Index, view.Config, filePath)
		if delims == scan.DefaultDelimiters() && explicit != nil {
			delims = scan.Delimiters{Left: explicit.Left, Right: explicit.Right}.Normalize()
		}
	}
	return FormatTemplateWithDelims(text, options, delims)
}

// FormatTemplateWithDelims formats a template using custom delimiters.
func FormatTemplateWithDelims(text string, options protocol.FormatOptions, delims scan.Delimiters) protocol.FormatResult {
	delims = delims.Normalize()
	crlf := strings.Contains(text, "\r\n")
	work := text
	if crlf {
		work = strings.ReplaceAll(work, "\r\n", "\n")
	}
	parsed := scan.ParseWithDelims(work, delims.Left, delims.Right)
	for _, d := range parsed.Diagnostics {
		if d.Code == "template/parse" {
			return protocol.FormatResult{Text: text, Changed: false, Reason: "parse-error"}
		}
	}
	actions := parsed.Actions
	masked := maskActionsForFormat(work, actions)
	indentUnit, _ := normalizeIndentOptions(options)

	lines := strings.Split(work, "\n")
	maskedLines := strings.Split(masked, "\n")
	// If the document ends with a newline, Split yields a trailing empty element
	// that represents that final newline; drop it while formatting and re-add.
	trailingNewline := strings.HasSuffix(work, "\n")
	if trailingNewline && len(lines) > 0 && lines[len(lines)-1] == "" {
		lines = lines[:len(lines)-1]
		if len(maskedLines) > len(lines) {
			maskedLines = maskedLines[:len(lines)]
		}
	}

	var out []string
	depth := 0
	rawTag := ""
	offset := 0
	for li, original := range lines {
		lineStart := offset
		offset += len(original) + 1 // +1 for '\n'
		maskedLine := ""
		if li < len(maskedLines) {
			maskedLine = maskedLines[li]
		}
		if rawTag != "" {
			out = append(out, original)
			if strings.Contains(strings.ToLower(maskedLine), "</"+rawTag) {
				rawTag = ""
			}
			continue
		}
		// Lines entirely inside a multi-line action are preserved verbatim.
		insideAction := false
		continuesAction := false
		for _, a := range actions {
			if a.StartByte < lineStart && a.EndByte > lineStart {
				insideAction = true
			}
			if a.StartByte < lineStart+len(original) && a.EndByte > lineStart+len(original) {
				continuesAction = true
			}
		}
		if insideAction {
			out = append(out, original)
			continue
		}
		trimmedLeft := strings.TrimLeft(original, " \t")
		trimmed := strings.TrimRight(trimmedLeft, " \t")
		if trimmed == "" {
			out = append(out, "")
			continue
		}
		info := classifyLine(original, maskedLine, lineStart, actions)
		displayDepth := depth - info.leadingClosers
		if displayDepth < 0 {
			displayDepth = 0
		}
		content := trimmedLeft
		if !continuesAction && info.rawOpen == "" {
			content = trimmed
		} else {
			// Preserve trailing bytes that belong to an action or raw body.
			content = strings.TrimRight(trimmedLeft, " \t")
			if continuesAction || info.rawOpen != "" {
				content = trimmedLeft
			}
		}
		out = append(out, strings.Repeat(indentUnit, displayDepth)+content)
		// Update depth. Raw opens were excluded from info.opens.
		depth += info.opens - info.closes
		if depth < 0 {
			depth = 0
		}
		if info.rawOpen != "" {
			// If the matching close tag is on this same line, no raw state.
			if !strings.Contains(strings.ToLower(maskedLine), "</"+info.rawOpen) {
				rawTag = info.rawOpen
			}
		}
	}
	result := strings.Join(out, "\n")
	if trailingNewline {
		result += "\n"
	}
	if crlf {
		result = strings.ReplaceAll(result, "\n", "\r\n")
	}
	if result == text {
		return protocol.FormatResult{Text: text, Changed: false}
	}
	return protocol.FormatResult{Text: result, Changed: true}
}
