// Copyright 2011 The Go Authors. All rights reserved.
// Use of this source code is governed by a BSD-style license in LICENSE.

package escape

import (
	"bytes"
	"html"
	"path/filepath"

	"gohtml-lsp/gohelper/internal/position"
	"text/template/parse"
)

// Delimiters are the custom template action delimiters.
type Delimiters struct {
	Left  string
	Right string
}

// File is one template source file in an associated template set.
type File struct {
	Path string
	Text string
}

// Diagnostic is a single contextual escaping finding mapped to a host file.
type Diagnostic struct {
	File      string
	StartByte int
	EndByte   int
	Line      int
	Code      string
	Message   string
	ErrorCode ErrorCode
}

type treeSet struct {
	trees    map[string]*parse.Tree
	treeFile map[string]string
	files    map[string]string
	indices  map[string]*position.Index
	diags    []Diagnostic
	seen     map[string]bool
}

func (ts *treeSet) ref(treeName string, n parse.Node) *nodeRef {
	file := ts.treeFile[treeName]
	pos := 0
	if n != nil {
		pos = int(n.Position())
	}
	line := 0
	if idx := ts.indices[file]; idx != nil {
		p := idx.PositionAt(pos)
		line = p.Line + 1
	}
	return &nodeRef{Pos: pos, Line: line, File: file}
}

func (ts *treeSet) record(err *Error, root string) {
	if err == nil {
		return
	}
	file := ""
	pos := 0
	if err.Node != nil {
		file = err.Node.File
		pos = err.Node.Pos
	}
	if file == "" {
		file = ts.treeFile[root]
	}
	text := ts.files[file]
	if pos < 0 {
		pos = 0
	}
	if pos > len(text) {
		pos = len(text)
	}
	end := pos
	if err.Node != nil && err.ErrorCode != ErrEndContext && err.ErrorCode != ErrOutputContext {
		end = pos + 1
		if end > len(text) {
			end = len(text)
		}
	}
	line := 0
	if idx := ts.indices[file]; idx != nil {
		line = idx.PositionAt(pos).Line + 1
	} else if err.Line > 0 {
		line = err.Line
	}
	code := err.ErrorCode.DiagnosticCode()
	key := file + ":" + code + ":" + err.Description
	if ts.seen[key] {
		return
	}
	ts.seen[key] = true
	ts.diags = append(ts.diags, Diagnostic{
		File:      file,
		StartByte: pos,
		EndByte:   end,
		Line:      line,
		Code:      code,
		Message:   err.Description,
		ErrorCode: err.ErrorCode,
	})
}

// Analyze runs contextual escaping analysis over an associated set of template
// files. roots are the template names that may be executed (for example file
// roots and ExecuteTemplate targets). It never executes templates.
func Analyze(files []File, delims Delimiters, roots []string) []Diagnostic {
	if len(files) == 0 {
		return nil
	}
	ts := &treeSet{
		trees:    map[string]*parse.Tree{},
		treeFile: map[string]string{},
		files:    map[string]string{},
		indices:  map[string]*position.Index{},
		seen:     map[string]bool{},
	}
	for _, f := range files {
		path := filepath.Clean(f.Path)
		ts.files[path] = f.Text
		ts.indices[path] = position.NewIndex(f.Text)
		rootName := filepath.Base(path)
		before := map[string]bool{}
		for name := range ts.trees {
			before[name] = true
		}
		tree := parse.New(rootName)
		tree.Mode = parse.SkipFuncCheck | parse.ParseComments
		if _, err := tree.Parse(f.Text, delims.Left, delims.Right, ts.trees); err != nil {
			// Parser diagnostics own malformed templates; do not fabricate
			// contextual escaping errors from a failed parse.
			continue
		}
		for name := range ts.trees {
			if !before[name] || name == rootName {
				ts.treeFile[name] = path
			}
		}
		ts.treeFile[rootName] = path
	}
	if len(ts.trees) == 0 {
		return nil
	}
	rootSet := map[string]bool{}
	for _, root := range roots {
		if _, ok := ts.trees[root]; ok {
			rootSet[root] = true
		}
	}
	if len(rootSet) == 0 {
		for _, f := range files {
			root := filepath.Base(filepath.Clean(f.Path))
			if _, ok := ts.trees[root]; ok {
				rootSet[root] = true
			}
		}
	}
	rootNames := make([]string, 0, len(rootSet))
	for name := range rootSet {
		rootNames = append(rootNames, name)
	}
	// Deterministic root order.
	for i := 0; i < len(rootNames); i++ {
		for j := i + 1; j < len(rootNames); j++ {
			if rootNames[j] < rootNames[i] {
				rootNames[i], rootNames[j] = rootNames[j], rootNames[i]
			}
		}
	}
	for _, root := range rootNames {
		e := &escaper{
			ts:     ts,
			output: map[string]context{},
			called: map[string]bool{},
			active: map[string]bool{},
		}
		c, _ := e.escapeTree(context{}, nil, root, 0, root)
		if c.err != nil {
			c.err.Name = root
			ts.record(c.err, root)
		} else if c.state != stateText && c.state != stateDead {
			err := &Error{ErrorCode: ErrEndContext, Name: root, Description: "ends in a non-text context: " + c.String()}
			ts.record(err, root)
		}
	}
	return ts.diags
}

type rangeContext struct {
	outer     *rangeContext
	breaks    []context
	continues []context
}

type escaper struct {
	ts           *treeSet
	output       map[string]context
	called       map[string]bool
	active       map[string]bool
	rangeContext *rangeContext
}

func (e *escaper) clone() *escaper {
	out := &escaper{
		ts:           e.ts,
		output:       make(map[string]context, len(e.output)),
		called:       make(map[string]bool, len(e.called)),
		active:       make(map[string]bool, len(e.active)),
		rangeContext: e.rangeContext,
	}
	for k, v := range e.output {
		out.output[k] = v
	}
	for k, v := range e.called {
		out.called[k] = v
	}
	for k, v := range e.active {
		out.active[k] = v
	}
	return out
}

func (e *escaper) mergeFrom(child *escaper) {
	for k, v := range child.output {
		e.output[k] = v
	}
	for k, v := range child.called {
		if v {
			e.called[k] = true
		}
	}
}

func (e *escaper) escape(c context, n parse.Node, treeName string) context {
	switch n := n.(type) {
	case *parse.ActionNode:
		return e.escapeAction(c, n, treeName)
	case *parse.BreakNode:
		ref := e.ts.ref(treeName, n)
		c.n = ref
		c.state = stateDead
		if e.rangeContext != nil {
			e.rangeContext.breaks = append(e.rangeContext.breaks, c)
		}
		return c
	case *parse.ContinueNode:
		ref := e.ts.ref(treeName, n)
		c.n = ref
		c.state = stateDead
		if e.rangeContext != nil {
			e.rangeContext.continues = append(e.rangeContext.continues, c)
		}
		return c
	case *parse.CommentNode:
		return c
	case *parse.IfNode:
		return e.escapeBranch(c, &n.BranchNode, "if", treeName)
	case *parse.ListNode:
		return e.escapeList(c, n, treeName)
	case *parse.RangeNode:
		return e.escapeBranch(c, &n.BranchNode, "range", treeName)
	case *parse.TemplateNode:
		return e.escapeTemplate(c, n, treeName)
	case *parse.TextNode:
		return e.escapeText(c, n, treeName)
	case *parse.WithNode:
		return e.escapeBranch(c, &n.BranchNode, "with", treeName)
	}
	return context{state: stateError, err: errorf(ErrBadHTML, nil, 0, "unsupported template node")}
}

func (e *escaper) escapeAction(c context, n *parse.ActionNode, treeName string) context {
	if len(n.Pipe.Decl) != 0 {
		return c
	}
	c = nudge(c)
	ref := e.ts.ref(treeName, n)
	for pos, idNode := range n.Pipe.Cmds {
		node, ok := idNode.Args[0].(*parse.IdentifierNode)
		if !ok {
			continue
		}
		ident := node.Ident
		if _, ok := predefinedEscapers[ident]; ok {
			if pos < len(n.Pipe.Cmds)-1 ||
				c.state == stateAttr && c.delim == delimSpaceOrTagEnd && ident == "html" {
				return context{
					state: stateError,
					err:   errorf(ErrPredefinedEscaper, ref, n.Line, "predefined escaper %q disallowed in template", ident),
				}
			}
		}
	}
	switch c.state {
	case stateError:
		return c
	case stateURL, stateCSSDqStr, stateCSSSqStr, stateCSSDqURL, stateCSSSqURL, stateCSSURL:
		switch c.urlPart {
		case urlPartUnknown:
			return context{
				state: stateError,
				err:   errorf(ErrAmbigContext, ref, n.Line, "%s appears in an ambiguous context within a URL", n),
			}
		}
	case stateMetaContent, stateMetaContentURL, stateJS, stateJSDqStr, stateJSSqStr, stateJSTmplLit,
		stateJSRegexp, stateCSS, stateText, stateRCDATA, stateAttr, stateAttrName, stateTag, stateSrcset:
		if c.state == stateJS {
			c.jsCtx = jsCtxDivOp
		}
		if c.state == stateAttrName || c.state == stateTag {
			c.state = stateAttrName
		}
	default:
		if !isComment(c.state) {
			return context{state: stateError, err: errorf(ErrBadHTML, ref, n.Line, "unexpected escaping state %s", c.state.String())}
		}
	}
	return c
}

var predefinedEscapers = map[string]bool{"html": true, "urlquery": true}

func nudge(c context) context {
	switch c.state {
	case stateTag:
		c.state = stateAttrName
	case stateBeforeValue:
		c.state, c.delim, c.attr = attrStartStates[c.attr], delimSpaceOrTagEnd, attrNone
	case stateAfterName:
		c.state, c.attr = stateAttrName, attrNone
	}
	return c
}

func join(a, b context, node *nodeRef, nodeName string) context {
	if a.state == stateError {
		return a
	}
	if b.state == stateError {
		return b
	}
	if a.state == stateDead {
		return b
	}
	if b.state == stateDead {
		return a
	}
	if a.eq(b) {
		return a
	}
	c := a
	c.urlPart = b.urlPart
	if c.eq(b) {
		c.urlPart = urlPartUnknown
		return c
	}
	c = a
	c.jsCtx = b.jsCtx
	if c.eq(b) {
		c.jsCtx = jsCtxUnknown
		return c
	}
	if ca, cb := nudge(a), nudge(b); !(ca.eq(a) && cb.eq(b)) {
		if out := join(ca, cb, node, nodeName); out.state != stateError {
			return out
		}
	}
	return context{
		state: stateError,
		err:   errorf(ErrBranchEnd, node, 0, "{{%s}} branches end in different contexts: %v, %v", nodeName, a, b),
	}
}

func (e *escaper) escapeBranch(c context, n *parse.BranchNode, nodeName string, treeName string) context {
	ref := e.ts.ref(treeName, n)
	if nodeName == "range" {
		e.rangeContext = &rangeContext{outer: e.rangeContext}
	}
	c0 := e.escapeList(c.clone(), n.List, treeName)
	if nodeName == "range" {
		if c0.state != stateError {
			c0 = joinRange(c0, e.rangeContext, nodeName)
		}
		e.rangeContext = e.rangeContext.outer
		if c0.state == stateError {
			return c0
		}
		e.rangeContext = &rangeContext{outer: e.rangeContext}
		child := e.clone()
		child.rangeContext = e.rangeContext
		c1 := child.escapeList(c0, n.List, treeName)
		c0 = join(c0, c1, ref, nodeName)
		if c0.state == stateError {
			e.rangeContext = e.rangeContext.outer
			if c0.err != nil {
				c0.err.Node = ref
				c0.err.Line = n.Line
				c0.err.ErrorCode = ErrRangeLoopReentry
				c0.err.Description = "on range loop re-entry: " + c0.err.Description
			}
			return c0
		}
		c0 = joinRange(c0, e.rangeContext, nodeName)
		e.rangeContext = e.rangeContext.outer
		if c0.state == stateError {
			return c0
		}
	}
	c1 := e.escapeList(c.clone(), n.ElseList, treeName)
	return join(c0, c1, ref, nodeName)
}

func joinRange(c0 context, rc *rangeContext, nodeName string) context {
	if rc == nil {
		return c0
	}
	for _, c := range rc.breaks {
		c0 = join(c0, c, c.n, nodeName)
		if c0.state == stateError {
			if c0.err != nil {
				if c.n != nil {
					c0.err.Node = c.n
					c0.err.Line = c.n.Line
				}
				c0.err.Description = "at range loop break: " + c0.err.Description
			}
			return c0
		}
	}
	for _, c := range rc.continues {
		c0 = join(c0, c, c.n, nodeName)
		if c0.state == stateError {
			if c0.err != nil {
				if c.n != nil {
					c0.err.Node = c.n
					c0.err.Line = c.n.Line
				}
				c0.err.Description = "at range loop continue: " + c0.err.Description
			}
			return c0
		}
	}
	return c0
}

func (e *escaper) escapeList(c context, n *parse.ListNode, treeName string) context {
	if n == nil {
		return c
	}
	for _, m := range n.Nodes {
		c = e.escape(c, m, treeName)
		if c.state == stateDead || c.state == stateError {
			break
		}
	}
	return c
}

func (e *escaper) escapeTemplate(c context, n *parse.TemplateNode, treeName string) context {
	out, _ := e.escapeTree(c, n, n.Name, n.Line, treeName)
	return out
}

func (e *escaper) escapeTree(c context, node parse.Node, name string, line int, callerTree string) (context, string) {
	dname := c.mangle(name)
	e.called[dname] = true
	if out, ok := e.output[dname]; ok {
		return out, dname
	}
	t := e.ts.trees[name]
	if t == nil {
		ref := e.ts.ref(callerTree, node)
		return context{
			state: stateError,
			err:   errorf(ErrNoSuchTemplate, ref, line, "no such template %q", name),
		}, dname
	}
	if e.active[dname] {
		return context{
			state: stateError,
			err:   errorf(ErrOutputContext, nil, line, "cannot compute output context for recursive template %s", name),
		}, dname
	}
	e.active[dname] = true
	defer delete(e.active, dname)
	return e.computeOutCtx(c, t, dname, e.ts.treeFile[name]), dname
}

func (e *escaper) computeOutCtx(c context, t *parse.Tree, dname string, treeName string) context {
	// escapeTree marks called[dname] before entering here; reset it so we can
	// distinguish a genuine recursive call from this initial entry.
	prevCalled := e.called[dname]
	e.output[dname] = c
	e.called[dname] = false
	out := e.escapeList(c, t.Root, treeName)
	recursive := e.called[dname]
	e.called[dname] = prevCalled || recursive
	if out.err != nil {
		e.output[dname] = out
		return out
	}
	if !recursive || c.eq(out) {
		e.output[dname] = out
		return out
	}
	// Try a fixed point assuming the computed output context.
	e.output[dname] = out
	e.called[dname] = false
	out2 := e.escapeList(out, t.Root, treeName)
	recursive2 := e.called[dname]
	e.called[dname] = prevCalled || recursive || recursive2
	if out2.err == nil && out.eq(out2) {
		e.output[dname] = out2
		return out2
	}
	if out2.err != nil {
		e.output[dname] = out2
		return out2
	}
	err := &Error{
		ErrorCode:   ErrOutputContext,
		Node:        e.ts.ref(treeName, t.Root),
		Name:        dname,
		Description: "cannot compute output context for template " + t.Name,
	}
	return context{state: stateError, err: err}
}

var delimEnds = [...]string{
	delimDoubleQuote:   `"`,
	delimSingleQuote:   "'",
	delimSpaceOrTagEnd: " \t\n\f\r>",
}

var doctypeBytes = []byte("<!DOCTYPE")

func (e *escaper) escapeText(c context, n *parse.TextNode, treeName string) context {
	s := n.Text
	if len(s) == 0 {
		return c
	}
	ref := e.ts.ref(treeName, n)
	i := 0
	for i < len(s) {
		c1, nread := contextAfterText(c, s[i:])
		if c1.err != nil {
			if c1.err.Node == nil {
				c1.err.Node = ref
			}
			if c1.err.Line == 0 {
				c1.err.Line = ref.Line
			}
			return c1
		}
		i1 := i + nread
		if i == i1 && c.state == c1.state && c.eq(c1) {
			break
		}
		c, i = c1, i1
	}
	return c
}

func contextAfterText(c context, s []byte) (context, int) {
	if c.delim == delimNone {
		c1, i := tSpecialTagEnd(c, s)
		if i == 0 {
			return c1, 0
		}
		return transitionFunc[c.state](c, s[:i])
	}
	i := bytes.IndexAny(s, delimEnds[c.delim])
	if i == -1 {
		i = len(s)
	}
	if c.delim == delimSpaceOrTagEnd {
		if j := bytes.IndexAny(s[:i], "\"'<=`"); j >= 0 {
			return context{
				state: stateError,
				err:   errorf(ErrBadHTML, nil, 0, "%q in unquoted attr: %q", s[j:j+1], s[:i]),
			}, len(s)
		}
	}
	if i == len(s) {
		for u := []byte(html.UnescapeString(string(s))); len(u) != 0; {
			c1, i1 := transitionFunc[c.state](c, u)
			c, u = c1, u[i1:]
			if i1 == 0 {
				break
			}
		}
		return c, len(s)
	}
	element := c.element
	if c.state == stateAttr && c.element == elementScript && c.attr == attrScriptType && !isJSType(string(s[:i])) {
		element = elementNone
	}
	if c.delim != delimSpaceOrTagEnd {
		i++
	}
	return context{state: stateTag, element: element}, i
}
