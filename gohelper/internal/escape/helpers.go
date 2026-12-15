// Copyright 2011 The Go Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license in LICENSE.

package escape

import (
	"bytes"
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

type contentType uint8

const (
	contentTypePlain contentType = iota
	contentTypeCSS
	contentTypeHTML
	contentTypeHTMLAttr
	contentTypeJS
	contentTypeJSStr
	contentTypeURL
	contentTypeSrcset
	contentTypeUnsafe
)

// ErrorCode mirrors the stdlib html/template escaping error classification.
type ErrorCode int

const (
	OK ErrorCode = iota
	ErrAmbigContext
	ErrBadHTML
	ErrBranchEnd
	ErrEndContext
	ErrNoSuchTemplate
	ErrOutputContext
	ErrPartialCharset
	ErrPartialEscape
	ErrRangeLoopReentry
	ErrSlashAmbig
	ErrPredefinedEscaper
	ErrJSTemplate
)

func (c ErrorCode) String() string {
	switch c {
	case ErrAmbigContext:
		return "ErrAmbigContext"
	case ErrBadHTML:
		return "ErrBadHTML"
	case ErrBranchEnd:
		return "ErrBranchEnd"
	case ErrEndContext:
		return "ErrEndContext"
	case ErrNoSuchTemplate:
		return "ErrNoSuchTemplate"
	case ErrOutputContext:
		return "ErrOutputContext"
	case ErrPartialCharset:
		return "ErrPartialCharset"
	case ErrPartialEscape:
		return "ErrPartialEscape"
	case ErrRangeLoopReentry:
		return "ErrRangeLoopReentry"
	case ErrSlashAmbig:
		return "ErrSlashAmbig"
	case ErrPredefinedEscaper:
		return "ErrPredefinedEscaper"
	case ErrJSTemplate:
		return "ErrJSTemplate"
	default:
		return "OK"
	}
}

// DiagnosticCode returns the stable LSP diagnostic code for an escaping error.
func (c ErrorCode) DiagnosticCode() string {
	switch c {
	case ErrAmbigContext:
		return "template/context/ambig"
	case ErrBadHTML:
		return "template/context/bad-html"
	case ErrBranchEnd:
		return "template/context/branch-end"
	case ErrEndContext:
		return "template/context/end-context"
	case ErrNoSuchTemplate:
		return "template/context/no-such-template"
	case ErrOutputContext:
		return "template/context/output-context"
	case ErrPartialCharset:
		return "template/context/partial-charset"
	case ErrPartialEscape:
		return "template/context/partial-escape"
	case ErrRangeLoopReentry:
		return "template/context/range-loop-reentry"
	case ErrSlashAmbig:
		return "template/context/slash-ambig"
	case ErrPredefinedEscaper:
		return "template/context/predefined-escaper"
	case ErrJSTemplate:
		return "template/context/js-template"
	default:
		return "template/context/unknown"
	}
}

// nodeRef identifies the source location of a parse node for error spans.
type nodeRef struct {
	File string
	Pos  int
	Line int
	Text string
}

// Error describes a contextual escaping problem.
type Error struct {
	ErrorCode   ErrorCode
	Node        *nodeRef
	Name        string
	Line        int
	Description string
}

func (e *Error) Error() string {
	if e == nil {
		return ""
	}
	loc := ""
	if e.Node != nil && e.Node.Line > 0 {
		loc = fmt.Sprintf(":%d", e.Node.Line)
	} else if e.Line > 0 {
		loc = fmt.Sprintf(":%d", e.Line)
	}
	return fmt.Sprintf("html/template:%s%s: %s", e.Name, loc, e.Description)
}

func errorf(k ErrorCode, node *nodeRef, line int, f string, args ...any) *Error {
	return &Error{ErrorCode: k, Node: node, Line: line, Description: fmt.Sprintf(f, args...)}
}

func nodeInfo(pos int, line int) *nodeRef {
	return &nodeRef{Pos: pos, Line: line}
}

const jsWhitespace = "\f\n\r\t\v\u0020\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

func nextJSCtx(s []byte, preceding jsCtx) jsCtx {
	s = bytes.TrimRight(s, jsWhitespace)
	if len(s) == 0 {
		return preceding
	}
	switch c, n := s[len(s)-1], len(s); c {
	case '+', '-':
		start := n - 1
		for start > 0 && s[start-1] == c {
			start--
		}
		if (n-start)&1 == 1 {
			return jsCtxRegexp
		}
		return jsCtxDivOp
	case '.':
		if n != 1 && '0' <= s[n-2] && s[n-2] <= '9' {
			return jsCtxDivOp
		}
		return jsCtxRegexp
	case ',', '<', '>', '=', '*', '%', '&', '|', '^', '?':
		return jsCtxRegexp
	case '!', '~':
		return jsCtxRegexp
	case '(', '[':
		return jsCtxRegexp
	case ':', ';', '{':
		return jsCtxRegexp
	case '}':
		return jsCtxRegexp
	default:
		j := n
		for j > 0 && isJSIdentPart(rune(s[j-1])) {
			j--
		}
		if regexpPrecederKeywords[string(s[j:])] &&
			!bytes.HasSuffix(bytes.TrimRight(s[:j], jsWhitespace), []byte(".")) {
			return jsCtxRegexp
		}
	}
	return jsCtxDivOp
}

var regexpPrecederKeywords = map[string]bool{
	"break":      true,
	"case":       true,
	"continue":   true,
	"delete":     true,
	"do":         true,
	"else":       true,
	"finally":    true,
	"in":         true,
	"instanceof": true,
	"return":     true,
	"throw":      true,
	"try":        true,
	"typeof":     true,
	"void":       true,
	"yield":      true,
}

func isJSIdentPart(r rune) bool {
	switch {
	case r == '$':
		return true
	case '0' <= r && r <= '9':
		return true
	case 'A' <= r && r <= 'Z':
		return true
	case r == '_':
		return true
	case 'a' <= r && r <= 'z':
		return true
	}
	return false
}

func isJSType(mimeType string) bool {
	mimeType, _, _ = strings.Cut(mimeType, ";")
	mimeType = strings.ToLower(mimeType)
	mimeType = strings.TrimSpace(mimeType)
	switch mimeType {
	case
		"", "application/ecmascript", "application/javascript", "application/json",
		"application/ld+json", "application/x-ecmascript", "application/x-javascript",
		"module", "text/ecmascript", "text/javascript", "text/javascript1.0",
		"text/javascript1.1", "text/javascript1.2", "text/javascript1.3",
		"text/javascript1.4", "text/javascript1.5", "text/jscript", "text/livescript",
		"text/x-ecmascript", "text/x-javascript":
		return true
	default:
		return false
	}
}

func endsWithCSSKeyword(b []byte, kw string) bool {
	i := len(b) - len(kw)
	if i < 0 {
		return false
	}
	if i != 0 {
		r, _ := utf8.DecodeLastRune(b[:i])
		if isCSSNmchar(r) {
			return false
		}
	}
	return string(bytes.ToLower(b[i:])) == kw
}

func isCSSNmchar(r rune) bool {
	return 'a' <= r && r <= 'z' ||
		'A' <= r && r <= 'Z' ||
		'0' <= r && r <= '9' ||
		r == '-' || r == '_' ||
		0x80 <= r && r <= 0xd7ff ||
		0xe000 <= r && r <= 0xfffd ||
		0x10000 <= r && r <= 0x10ffff
}

func decodeCSS(s []byte) []byte {
	i := bytes.IndexByte(s, '\\')
	if i == -1 {
		return s
	}
	b := make([]byte, 0, len(s))
	for len(s) != 0 {
		i := bytes.IndexByte(s, '\\')
		if i == -1 {
			i = len(s)
		}
		b, s = append(b, s[:i]...), s[i:]
		if len(s) < 2 {
			break
		}
		if isHex(s[1]) {
			j := 2
			for j < len(s) && j < 7 && isHex(s[j]) {
				j++
			}
			r := hexDecode(s[1:j])
			if r > unicode.MaxRune {
				r, j = r/16, j-1
			}
			n := utf8.EncodeRune(b[len(b):cap(b)], r)
			b, s = b[:len(b)+n], skipCSSSpace(s[j:])
		} else {
			_, n := utf8.DecodeRune(s[1:])
			b, s = append(b, s[1:1+n]...), s[1+n:]
		}
	}
	return b
}

func isHex(c byte) bool {
	return '0' <= c && c <= '9' || 'a' <= c && c <= 'f' || 'A' <= c && c <= 'F'
}

func hexDecode(s []byte) rune {
	var n rune
	for _, c := range s {
		n <<= 4
		switch {
		case '0' <= c && c <= '9':
			n |= rune(c - '0')
		case 'a' <= c && c <= 'f':
			n |= rune(c-'a') + 10
		case 'A' <= c && c <= 'F':
			n |= rune(c-'A') + 10
		default:
			panic(fmt.Sprintf("Bad hex digit in %q", s))
		}
	}
	return n
}

func skipCSSSpace(c []byte) []byte {
	if len(c) == 0 {
		return c
	}
	switch c[0] {
	case '\t', '\n', '\f', ' ':
		return c[1:]
	case '\r':
		if len(c) >= 2 && c[1] == '\n' {
			return c[2:]
		}
		return c[1:]
	}
	return c
}
