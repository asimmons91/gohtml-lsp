package engine

import (
	"strconv"
	"unicode"
	"unicode/utf8"

	"gohtml-lsp/gohelper/internal/scan"
)

type actionToken struct {
	kind  string // ident | variable | dot | string | number | op
	start int
	end   int
	text  string
	value string
}

func isTokenIdentStart(r rune) bool {
	return r == '_' || unicode.IsLetter(r)
}

func isTokenIdentPart(r rune) bool {
	return r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r)
}

// tokenizeAction tokenizes an action body, preserving absolute byte offsets.
func tokenizeAction(text string, start, end int) []actionToken {
	var tokens []actionToken
	for i := start; i < end; {
		c := text[i]
		if c == ' ' || c == '\t' || c == '\r' || c == '\n' {
			i++
			continue
		}
		if c == '"' || c == '`' || c == '\'' {
			quote := c
			j := i + 1
			for j < end {
				if quote != '`' && text[j] == '\\' {
					j += 2
					continue
				}
				if text[j] == quote {
					j++
					break
				}
				j++
			}
			raw := text[i:j]
			value := raw
			if quote == '"' || quote == '`' {
				if unquoted, err := strconv.Unquote(raw); err == nil {
					value = unquoted
				}
			}
			tokens = append(tokens, actionToken{kind: "string", start: i, end: j, text: raw, value: value})
			i = j
			continue
		}
		if c == '$' {
			j := i + 1
			for j < end {
				r, size := utf8.DecodeRuneInString(text[j:end])
				if !isTokenIdentPart(r) {
					break
				}
				j += size
			}
			tokens = append(tokens, actionToken{kind: "variable", start: i, end: j, text: text[i:j]})
			i = j
			continue
		}
		if c == '.' {
			tokens = append(tokens, actionToken{kind: "dot", start: i, end: i + 1, text: "."})
			i++
			continue
		}
		if c == ':' && i+1 < end && text[i+1] == '=' {
			tokens = append(tokens, actionToken{kind: "op", start: i, end: i + 2, text: ":="})
			i += 2
			continue
		}
		if c == '|' || c == '(' || c == ')' || c == ',' || c == '=' {
			tokens = append(tokens, actionToken{kind: "op", start: i, end: i + 1, text: string(c)})
			i++
			continue
		}
		if c >= '0' && c <= '9' {
			j := i + 1
			for j < end && ((text[j] >= '0' && text[j] <= '9') || text[j] == '.' || text[j] == 'x' || (text[j] >= 'a' && text[j] <= 'f') || (text[j] >= 'A' && text[j] <= 'F')) {
				j++
			}
			tokens = append(tokens, actionToken{kind: "number", start: i, end: j, text: text[i:j]})
			i = j
			continue
		}
		r, size := utf8.DecodeRuneInString(text[i:end])
		if isTokenIdentStart(r) {
			j := i + size
			for j < end {
				r2, s2 := utf8.DecodeRuneInString(text[j:end])
				if !isTokenIdentPart(r2) {
					break
				}
				j += s2
			}
			tokens = append(tokens, actionToken{kind: "ident", start: i, end: j, text: text[i:j]})
			i = j
			continue
		}
		// Unknown punctuation/operator: keep as a single-rune op so parsing can continue.
		tokens = append(tokens, actionToken{kind: "op", start: i, end: i + size, text: text[i : i+size]})
		i += size
	}
	return tokens
}

func tokenAt(tokens []actionToken, cursor int) *actionToken {
	var best *actionToken
	for i := range tokens {
		t := &tokens[i]
		if cursor < t.start || cursor > t.end {
			continue
		}
		if best == nil {
			best = t
			continue
		}
		curLen := t.end - t.start
		bestLen := best.end - best.start
		if curLen < bestLen || (curLen == bestLen && t.end == cursor && t.start < cursor && !(best.end == cursor && best.start < cursor)) {
			best = t
		}
	}
	return best
}

// dotChainAt returns the root-dot chain (".A.B") for an ident token, if it is
// rooted at a template dot rather than a variable/member expression.
func dotChainAt(text string, tokens []actionToken, idx int) ([]string, bool) {
	if idx < 0 || idx >= len(tokens) || tokens[idx].kind != "ident" {
		return nil, false
	}
	chain := []string{tokens[idx].text}
	chainStart := idx
	for chainStart >= 2 && tokens[chainStart-2].kind == "ident" && tokens[chainStart-1].kind == "dot" && tokens[chainStart-2].end == tokens[chainStart-1].start && tokens[chainStart-1].end == tokens[chainStart].start {
		chain = append([]string{tokens[chainStart-2].text}, chain...)
		chainStart -= 2
	}
	if chainStart < 1 || tokens[chainStart-1].kind != "dot" {
		return nil, false
	}
	dotIdx := chainStart - 1
	if dotIdx > 0 {
		prev := tokens[dotIdx-1]
		// A dot immediately adjacent to a preceding value is a member access
		// (e.g. $v.Field or foo.Bar), not a root-dot chain.
		if prev.end == tokens[dotIdx].start && (prev.kind == "variable" || prev.kind == "ident" || prev.kind == "op" && (prev.text == ")" || prev.text == "]")) {
			return nil, false
		}
	}
	return chain, true
}

// variableMemberChainAt returns a $-rooted member chain such as "$u.Name"
// for the selected ident token.
func variableMemberChainAt(tokens []actionToken, idx int) (string, []string, bool) {
	if idx < 0 || idx >= len(tokens) || tokens[idx].kind != "ident" {
		return "", nil, false
	}
	chain := []string{tokens[idx].text}
	cur := idx
	for cur >= 3 && tokens[cur-1].kind == "dot" && tokens[cur-2].kind == "ident" &&
		adjacentToken(tokens[cur-2], tokens[cur-1]) && adjacentToken(tokens[cur-1], tokens[cur]) {
		chain = append([]string{tokens[cur-2].text}, chain...)
		cur -= 2
	}
	if cur >= 2 && tokens[cur-1].kind == "dot" && tokens[cur-2].kind == "variable" &&
		adjacentToken(tokens[cur-2], tokens[cur-1]) && adjacentToken(tokens[cur-1], tokens[cur]) {
		return tokens[cur-2].text, chain, true
	}
	return "", nil, false
}

var actionKeywords = map[string]bool{
	"if": true, "else": true, "end": true, "range": true, "with": true,
	"define": true, "template": true, "block": true, "break": true, "continue": true,
}

var templateBuiltins = map[string]string{
	"and":      "Returns the boolean AND of its arguments.",
	"or":       "Returns the boolean OR of its arguments.",
	"not":      "Returns the boolean negation of its argument.",
	"len":      "Returns the length of its argument.",
	"index":    "Returns the result of indexing its first argument by the following arguments.",
	"slice":    "Slices its first argument by the following arguments.",
	"print":    "Formats its arguments like fmt.Sprint.",
	"printf":   "Formats its arguments like fmt.Sprintf.",
	"println":  "Formats its arguments like fmt.Sprintln.",
	"html":     "Returns the escaped HTML equivalent of its argument.",
	"js":       "Returns the escaped JavaScript equivalent of its argument.",
	"urlquery": "Returns the escaped URL query value of its argument.",
	"eq":       "Reports whether the arguments are equal.",
	"ne":       "Reports whether the arguments are not equal.",
	"lt":       "Reports whether the first argument is less than the second.",
	"le":       "Reports whether the first argument is less than or equal to the second.",
	"gt":       "Reports whether the first argument is greater than the second.",
	"ge":       "Reports whether the first argument is greater than or equal to the second.",
	"call":     "Calls the function value given as the first argument with the remaining arguments.",
}

func isBuiltinFunction(name string) bool {
	_, ok := templateBuiltins[name]
	return ok
}

// functionCandidates returns identifiers used in command position in an action
// (start of a pipeline, after '|', or after '('), excluding keywords and
// template-name arguments.
func functionCandidates(text string, action scan.Action) []actionToken {
	if action.Kind == "comment" || action.Kind == "empty" {
		return nil
	}
	cStart, cEnd, _ := scan.TrimmedContent(text, action.ContentStartByte, action.ContentEndByte)
	tokens := tokenizeAction(text, cStart, cEnd)
	if len(tokens) == 0 {
		return nil
	}
	idx := 0
	// Consume leading block/control keyword(s).
	for idx < len(tokens) && tokens[idx].kind == "ident" && actionKeywords[tokens[idx].text] {
		kw := tokens[idx].text
		idx++
		if kw == "end" || kw == "break" || kw == "continue" {
			return nil
		}
		if kw == "else" {
			// else if ...
			if idx < len(tokens) && tokens[idx].kind == "ident" && tokens[idx].text == "if" {
				idx++
			} else {
				return nil
			}
		}
		if kw == "template" || kw == "block" || kw == "define" {
			// Skip the template-name string literal; any following pipeline still
			// starts a command.
			if idx < len(tokens) && tokens[idx].kind == "string" {
				idx++
			}
		}
	}
	if idx >= len(tokens) {
		return nil
	}
	// Skip a variable declaration/assignment prefix ($x := ... or $x, $y := ...).
	for i := idx; i < len(tokens); i++ {
		if tokens[i].kind == "op" && (tokens[i].text == ":=" || tokens[i].text == "=") {
			// Only treat as an assignment prefix if everything before it is a
			// variable list separated by commas.
			ok := true
			for j := idx; j < i; j++ {
				if tokens[j].kind == "variable" {
					continue
				}
				if tokens[j].kind == "op" && tokens[j].text == "," {
					continue
				}
				ok = false
				break
			}
			if ok {
				idx = i + 1
			}
			break
		}
	}
	if idx >= len(tokens) {
		return nil
	}

	var out []actionToken
	expectCommand := true
	parenDepth := 0
	for i := idx; i < len(tokens); i++ {
		tok := tokens[i]
		if tok.kind == "op" {
			switch tok.text {
			case "|":
				expectCommand = true
			case "(":
				parenDepth++
				expectCommand = true
			case ")":
				if parenDepth > 0 {
					parenDepth--
				}
				expectCommand = false
			default:
				// punctuation like comma/equals/":=" resets nothing
			}
			continue
		}
		if expectCommand {
			if tok.kind == "ident" {
				if !actionKeywords[tok.text] && tok.text != "true" && tok.text != "false" && tok.text != "nil" {
					out = append(out, tok)
				}
			}
			expectCommand = false
		}
	}
	return out
}
