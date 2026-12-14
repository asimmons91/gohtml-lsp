# Go HTML Template LSP: Go-Side Technical Foundations

**Scope and method.** This note covers the Go-side foundations for a language server for Go `text/template` / `html/template` files, including embedded HTML/CSS/JS regions. Findings are based on (a) reading the Go 1.27.4 standard-library source locally, (b) reading gopls v0.25.0 source from the module cache, (c) small probe programs that parsed and escaped representative templates, and (d) public documentation and project sources. Everything was accessed on **2026-12-14**. Claims marked **(confirmed)** are directly supported by source, docs, or the probes; claims marked **(inference)** are design conclusions.

**Version snapshot (December 2026).**

| Component | Version / date | Notes |
|---|---|---|
| Go toolchain used | **go1.27.4 linux/amd64** | Local toolchain |
| Go docs consulted | **go1.27.5**, published 2026-12-08 | [pkg.go.dev/text/template/parse](https://pkg.go.dev/text/template/parse) |
| gopls | **v0.25.0**, module timestamp 2026-12-04 | [pkg.go.dev/golang.org/x/tools/gopls@v0.25.0](https://pkg.go.dev/golang.org/x/tools/gopls@v0.25.0) |
| x/tools | **v0.52.0**, 2026-10-10 | [pkg.go.dev/golang.org/x/tools@v0.52.0](https://pkg.go.dev/golang.org/x/tools@v0.52.0) |
| x/net | **v0.65.0**, 2026-12-09 | [pkg.go.dev/golang.org/x/net@v0.65.0](https://pkg.go.dev/golang.org/x/net@v0.65.0) |
| tdewolff/parse | **v2.25.0**, 2026-11-16 | [pkg.go.dev/github.com/tdewolff/parse/v2@v2.25.0](https://pkg.go.dev/github.com/tdewolff/parse/v2@v2.25.0) |
| goja | pseudo-version **2026-12-13** | [pkg.go.dev/github.com/dop251/goja](https://pkg.go.dev/github.com/dop251/goja) |
| esbuild | **v0.28.2**, 2026-08-08 | [pkg.go.dev/github.com/evanw/esbuild@v0.28.2](https://pkg.go.dev/github.com/evanw/esbuild@v0.28.2) |
| templ | **v0.3.1118**, 2026-11-12 | [pkg.go.dev/github.com/a-h/templ@v0.3.1118](https://pkg.go.dev/github.com/a-h/templ@v0.3.1118) |
| tree-sitter Go binding | **v0.25.0**, 2025-02-02 | [pkg.go.dev/github.com/tree-sitter/go-tree-sitter@v0.25.0](https://pkg.go.dev/github.com/tree-sitter/go-tree-sitter@v0.25.0) |
| gotmplfmt (Hugo) | **v0.5.0**, 2026-09-18 | [pkg.go.dev/github.com/gohugoio/gotmplfmt@v0.5.0](https://pkg.go.dev/github.com/gohugoio/gotmplfmt@v0.5.0) |
| gorilla/css | **v1.0.1**, 2023-10-18 | [pkg.go.dev/github.com/gorilla/css@v1.0.1](https://pkg.go.dev/github.com/gorilla/css@v1.0.1) |

**Bottom line.** The standard-library parser gives a usable syntax tree for valid templates, but it is not IDE-grade: positions are byte-start offsets only, there is no error recovery or incremental parsing, and the `html/template` context/escape engine is entirely unexported. gopls v0.25.0's template support is **syntactic and file-extension-driven**, with no Go type information, no package/set model, and no formatting. The only realistic route to semantic template intelligence is an independent `go/packages` + `go/types` analyzer, optionally paired with a gopls sidecar for Go-file features. For formatting there is no canonical formatter; Hugo's `gotmplfmt` is the closest current Go-native prior art. **(inference)**

**Reuse vs. build (summary).**

- **Reuse:** `text/template/parse` AST for valid templates; `html/template` public `Error`/`ErrorCode` and escaped `Tree` for escape diagnostics (with caveats); `go/packages` + `go/types` for Go symbols and types; `x/net/html` or `tdewolff/parse` for HTML structure; `tdewolff/parse` or `goja`/`esbuild` for CSS/JS syntax; templ and gotmplfmt as architecture references.
- **Build:** a tolerant template lexer/parser with spans and recovery; template-set/project index from Go call sites; dot-type inference and template-function resolution; a context state machine or fork of `html/template` escape analysis; a conservative formatter; LSP orchestration and caching.

**Cross-cutting conclusions.**

- The standard library gives you syntax, not IDE semantics: use `text/template/parse` for valid templates and `go/types` for meaning, with a tolerant source-span layer around both. **(inference)**
- gopls is a syntactic baseline, not a foundation: extension-driven, global, unscoped, and type-blind. It is useful for tolerant parsing ideas and for Go-file features via a sidecar, but not for template semantics. **(confirmed by gopls source; inference for role)**
- Template discovery should be Go-call-site-first; extensions and directories are hints. Model sets, parse order, overrides, and execution sites explicitly. **(inference)**
- Type inference should be progressive and honest: concrete types get fields/methods/args; `any`/interfaces get methods only; dynamic FuncMaps/names get "unknown" and no false diagnostics; `gotype:`/config hints are fallback. **(inference)**
- Security diagnostics should reuse Go's context semantics, but not execute user templates. Fork/copy the BSD escape analysis or build a context state machine; use `html/template.Error`/`ErrorCode` only with a sandbox. **(inference)**
- Formatting should be conservative and opt-in: preserve trim markers, raw text, comments, and embedded script/style; start with indentation-only and gotmplfmt as prior art. **(inference)**

## 1. `text/template/parse`: public API, positions, recovery, and AST representation

### Takeaway

The package exposes a complete AST for successfully parsed templates, with byte-offset start positions and no end positions. It is suitable as the syntax layer for a language server, but it needs a tolerant wrapper (or a fork) for incomplete code, multi-error reporting, precise ranges, and incremental updates. **(confirmed)**

### Cited Findings

- **The package explicitly warns that it is not a general-purpose API.** Its documentation says clients should use `text/template`/`html/template` rather than this package, which "provides shared internal data structures not intended for general use." — [pkg.go.dev/text/template/parse](https://pkg.go.dev/text/template/parse); [parse.go package comment](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L5-L9) **(confirmed)**
- **The `Node` interface is closed.** It has `Type()`, `String()`, `Copy()`, and `Position() Pos`, plus an unexported method, so external packages cannot implement `Node`. — [node.go](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L17-L33) **(confirmed)**
- **`Pos` is a byte offset, not a line/column pair.** `Node.Position()` is documented as the byte position of the start of the node in the full original input string. There is no end offset, length, or line/column on the interface. — [node.go](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L35-L44); [pkg.go.dev](https://pkg.go.dev/text/template/parse#Pos) **(confirmed)**
- **`Line` fields are deprecated compatibility fields.** `ActionNode`, `PipeNode`, `BranchNode`, and `TemplateNode` still carry `Line`, but comments say "Deprecated: Kept for compatibility." They are line numbers only, not columns, and are not a substitute for source ranges. — [node.go ActionNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L261-L267); [PipeNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L188-L196) **(confirmed)**
- **`Tree` exposes only the root and names.** `Tree` has exported `Name`, `ParseName`, `Root *ListNode`, and `Mode`; the original source text and delimiters are unexported. There is no public accessor for the original text. — [parse.go Tree](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L20-L39) **(confirmed)**
- **Parsing is all-or-nothing at the top level.** `Tree.Parse` uses panic/recover; on error it sets `t.Root = nil`, calls `stopParse`, and returns the error. The named return tree is nil, so the caller loses the top-level tree. — [parse.go `errorf`/`recover`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L177-L234); [Tree.Parse](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L259-L281) **(confirmed)**
- **`parse.Parse` documents an empty map on error, but Go 1.27.4 does not always do that.** The doc comment says "If an error is encountered, parsing stops and an empty map is returned with the error." In a local probe, `parse.Parse("root", "{{define \"ok\"}}OK{{end}}{{if .X}}", "", "")` returned an error **and** a map containing `"ok"`. The implementation returns the caller-visible `treeSet` after parsing, so earlier definitions can survive. This is an undocumented partial-recovery side effect and should not be relied on. — [parse.go Parse](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L75-L85); local probe on Go 1.27.4 **(confirmed, including docs/implementation discrepancy)**
- **There is no error recovery or multi-error collection.** The lexer emits one `itemError` and terminates the scan; the parser calls `unexpected` and panics. The error string is `template: name:line: message`, with no column. — [lex.go `errorf`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/lex.go#L214-L222); [parse.go `unexpected`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L207-L220) **(confirmed)**
- **There is no incremental parsing API.** `Parse` always lexes/parses the whole string. gopls explicitly notes that template files are re-processed every time because "template files are small enough"; it has no incremental parser. — [gopls parse.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L8-L10) **(confirmed)**
- **The AST covers the full template grammar.** `NodeType` includes text, action, bool, chain, command, dot, field, identifier, if, list, nil, number, pipe, range, string, template, variable, with, comment, break, and continue. `else` and `end` are internal nodes that do not remain in the final tree. — [node.go NodeType](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L52-L76) **(confirmed)**
- **Representation details relevant to semantic analysis:**
  - `TextNode.Text` is the raw text (after trim processing), and `Pos` is its start. Its end can be approximated as `Pos + len(Text)`. — [node.go TextNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L127-L153)
  - `ActionNode.Pipe` is the pipeline; `ActionNode.Pos` points at the first token inside the action, not necessarily the `{{` delimiter (probe: `{{- .Name -}}` at byte 6 produced `ActionNode.Pos == 10`, pointing at `.`). — [parse.go `action`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L422-L447); local probe.
  - `PipeNode` has `Decl []*VariableNode`, `IsAssign`, and `Cmds []*CommandNode`; declarations and pipelines are separate. — [node.go PipeNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L188-L196)
  - `CommandNode.Args` are `Identifier`, field, or constant nodes in lexical order. The first arg of a command is the function/method/head; later args are arguments. — [node.go CommandNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L293-L299)
  - `IdentifierNode` is always a function name (per docs); `FieldNode.Ident` is a dot chain with the leading period removed; `VariableNode.Ident` includes the `$` and subsequent fields; `ChainNode` is a term followed by fields. — [node.go IdentifierNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L345-L356); [FieldNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L494-L506); [VariableNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L390-L401); [ChainNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L529-L554)
  - `IfNode`/`RangeNode`/`WithNode` embed `BranchNode` with `Pipe`, `List`, and `ElseList`. `break`/`continue` are separate nodes. — [node.go BranchNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L843-L904); [BreakNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L919-L934)
  - `TemplateNode` has a literal `Name` and optional `Pipe`; the parser only accepts string/raw-string literals for template names. `{{template "x"}}` has a nil pipe and therefore nil dot at execution. — [node.go TemplateNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L979-L1015); [parse.go `parseTemplateName`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L702-L714)
- **`define` and `block` are not ordinary nodes.** `{{define "x"}}...{{end}}` is removed from the enclosing tree and installed as a separate `*Tree` named `"x"` in the tree set. `{{block "b" .}}...{{end}}` both installs a separate `*Tree` named `"b"` and returns a `TemplateNode` invoking `"b"` in place. A local probe of `{{define "x"}}...{{end}}{{block "b" .}}...{{end}}` produced trees `"x"`, `"b"`, and `"root"`, and `root.String()` rendered the block as `{{template "b" .}}`, losing the block definition. — [parse.go `parseDefinition`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L352-L371); [parse.go `blockControl`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L651-L681); local probe **(confirmed)**
- **Comments are opt-in.** `CommentNode` is only produced with `Mode & ParseComments != 0`; without it comments are skipped. Comments can contain newlines and do not nest. — [parse.go Mode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L41-L47); [node.go CommentNode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L155-L185) **(confirmed)**
- **Trim markers are parsed but not retained in `String()`.** `{{- ... -}}` affects the preceding/following text, but `ActionNode.String()` writes only `leftDelim + Pipe + rightDelim`; it does not preserve `-` trim markers. A probe showed source `Hello {{- .Name -}}!` rendering as `Hello{{.Name}}!` via `Tree.Root.String()`. Therefore `String()` is not a source-preserving formatter or round-tripper. — [node.go ActionNode.writeTo](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L273-L283); local probe **(confirmed)**
- **`ParseComments` and `SkipFuncCheck` are the two parser modes.** `SkipFuncCheck` makes parsing succeed when functions are undefined; this is the key hook for IDE parsing before a project-wide function map is known. — [parse.go Mode](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L41-L47); [parse.go `term`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L795-L838) **(confirmed)**
- **Custom delimiters are supported.** `Tree.Parse(text, leftDelim, rightDelim, treeSet, funcs...)`; empty delimiters default to `{{`/`}}`. `Template.Delims` sets them for a template set. A language server must discover or configure delimiters per set. — [parse.go Tree.Parse](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L259-L281); [text/template Template.Delims](https://pkg.go.dev/text/template#Template.Delims) **(confirmed)**
- **`ErrorContext` can compute line/column for a node**, but only for a node you already have. It computes a byte column from the source text and returns `ParseName:line:byteCol`. This is not available for lexer errors before a node is built. — [parse.go ErrorContext](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L155-L175) **(confirmed)**
- **Probe results (Go 1.27.4)** for a sample containing trim markers, comment, `if`, `define`, and `block`:
  - `TextNode` pos 0, `ActionNode` pos 10 for `{{- .Name -}}`, `CommentNode` pos 23 only with `ParseComments`, `TemplateNode` pos 96 for `{{template "b" .}}`.
  - Parse errors: `{{if .X}}` → `template: bad:1: unexpected EOF`; `{{.Foo | bar}}` → `function "bar" not defined`; `{{break}}` outside range → error; `{{template "missing"}}` parses successfully (undefined templates are not parse errors).
  - `Tree.Root.String()` dropped comments when `ParseComments` was off and dropped all trim markers. **(confirmed, local probe)**

### Inferences

- Use the standard parser as the **syntax source of truth for valid documents**, but wrap it with a tolerant front end for IDE use. A practical wrapper would:
  1. Lex action spans independently (handling quoted strings, raw strings, comments, and nested `{{`).
  2. Parse each complete action with `SkipFuncCheck` and dummy functions.
  3. Pair control actions (`if`/`range`/`with`/`define`/`block`/`end`) with a stack; synthesize missing `end` nodes or mark the region incomplete rather than failing the whole file.
  4. Keep a per-file cache of nodes/ranges and reparse only affected spans.
- Do **not** derive end positions from `Node.String()`: it drops trim markers, expands/reformats block invocations, and may omit comments. Derive spans from the original source using `Pos` plus token lengths or, better, a lexer that records both start and end.
- Do **not** rely on the documented "empty map on error" behavior. If partial definitions are useful, re-parse definitions individually; treat the partial map as an implementation detail.
- A fork of `text/template/parse` (BSD-3) is a viable way to add end positions, multi-error recovery, and trim-marker retention; Hugo's `gotmplfmt` already forked it for formatting. The cost is tracking Go releases and new node types. **(inference)**
- The AST is good enough for semantic analysis of fields, methods, functions, variables, and pipelines; the missing piece is a **source-span layer**, not a new grammar. **(inference)**

### Gaps

- There is no public end position, token range, or error-token API. Exact source ranges for arbitrary nodes require source re-lexing or a fork.
- The parser's partial-map behavior is undocumented; its stability across Go releases is unknown.
- No public API exposes the original delimiter strings per tree; `Tree` stores them unexported. A server must track delimiters when it calls `Parse`.
- No benchmark data was found for incremental or error-tolerant template parsing in the Go ecosystem.

## 2. `html/template` contextual autoescaping: contexts, internals, reuse, and semantics

### Takeaway

`html/template` has a sophisticated HTML/CSS/JS/URL context state machine and a static escape analysis pass, but essentially all of it is unexported. The public API only exposes the resulting errors (`*template.Error`, `ErrorCode`) and the rewritten `Template.Tree`; there is no public way to ask "what context is this action in?" A language server must either fork the escape code (BSD-3), use a careful public-API harness, or implement its own context tracker. **(confirmed for unexported internals; inference for the workaround)**

### Cited Findings

- **Contexts are rich and explicitly enumerated.** The internal `context` struct has `state`, `delim`, `urlPart`, `jsCtx`, `jsBraceDepth`, `attr`, `element`, `n`, and `err`. States include:
  - `stateText`, `stateTag`, `stateAttrName`, `stateAfterName`, `stateBeforeValue`, `stateHTMLCmt`, `stateRCDATA`, `stateAttr`, `stateURL`, `stateSrcset`, `stateJS`, `stateJSDqStr`, `stateJSSqStr`, `stateJSTmplLit`, `stateJSRegexp`, `stateJSBlockCmt`, `stateJSLineCmt`, `stateJSHTMLOpenCmt`, `stateJSHTMLCloseCmt`, `stateCSS`, `stateCSSDqStr`, `stateCSSSqStr`, `stateCSSDqURL`, `stateCSSSqURL`, `stateCSSURL`, `stateCSSBlockCmt`, `stateCSSLineCmt`, `stateError`, `stateMetaContent`, `stateMetaContentURL`, and `stateDead`.
  - URL parts: `urlPartNone`, `urlPartPreQuery`, `urlPartQueryOrFrag`, `urlPartUnknown`.
  - JS contexts: `jsCtxRegexp`, `jsCtxDivOp`, `jsCtxUnknown`.
  - Attributes: `attrNone`, `attrScript`, `attrScriptType`, `attrStyle`, `attrURL`, `attrSrcset`, `attrMetaContent`.
  - Elements: `elementNone`, `elementScript`, `elementStyle`, `elementTextarea`, `elementTitle`, `elementMeta`.
  - Delimiters: `delimNone`, `delimDoubleQuote`, `delimSingleQuote`, `delimSpaceOrTagEnd`.
  — [context.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/context.go#L20-L311) **(confirmed)**
- **The escape analysis is a tree walk that computes input/output contexts.** `escapeTemplate` calls `escapeTree(context{}, node, name, 0)`; `escape` dispatches on `ActionNode`, `BreakNode`, `CommentNode`, `ContinueNode`, `IfNode`, `ListNode`, `RangeNode`, `TemplateNode`, `TextNode`, and `WithNode`; `escapeList` walks nodes and joins branch contexts. — [escape.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L19-L47); [escape.go `escape`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L136-L165) **(confirmed)**
- **It rewrites the parse tree rather than exposing context facts.** The escaper accumulates `actionNodeEdits`, `templateNodeEdits`, and `textNodeEdits`, then `commit()` applies them. Action pipelines get internal escaper functions appended; template names get context-mangled names; text nodes can be rewritten. — [escape.go `escaper`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L85-L127); [escape.go `ensurePipelineContains`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L282-L346) **(confirmed)**
- **Template calls are analyzed per input context.** Templates are mangled with a context suffix (`templateName + "$htmltemplate_" + state...`) and derived as separate templates for different contexts; `called` tracks names. This is how the same template can be escaped differently when invoked from different HTML contexts. — [context.go `mangle`](https://github.com/golang/go/blob/go1.27.5/src/html/template/context.go#L56-L83); [escape.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L85-L106) **(confirmed)**
- **The escaper function names reveal the context.** Internal functions include `_html_template_attrescaper`, `_html_template_commentescaper`, `_html_template_cssescaper`, `_html_template_cssvaluefilter`, `_html_template_htmlnamefilter`, `_html_template_htmlescaper`, `_html_template_jsregexpescaper`, `_html_template_jsstrescaper`, `_html_template_jstmpllitescaper`, `_html_template_jsvalescaper`, `_html_template_nospaceescaper`, `_html_template_rcdataescaper`, `_html_template_srcsetescaper`, `_html_template_urlescaper`, `_html_template_urlfilter`, `_html_template_urlnormalizer`, and `_eval_args_`. — [escape.go funcMap](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L64-L83) **(confirmed)**
- **The public API is limited.** `html/template.Template` exposes `Tree *parse.Tree`, `Execute`, `ExecuteTemplate`, `Lookup`, `Templates`, `Funcs`, `Delims`, `Option`, `Clone`, `AddParseTree`, and the parse helpers. It does not expose contexts, escaping decisions, or an "escape only" function. — [pkg.go.dev/html/template#Template](https://pkg.go.dev/html/template#Template); [template.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/template.go#L21-L35) **(confirmed)**
- **Escape errors are public and structured.** `html/template.Error` has exported `ErrorCode`, `Node parse.Node`, `Name`, `Line`, and `Description`. `ErrorCode` includes `OK`, `ErrAmbigContext`, `ErrBadHTML`, `ErrBranchEnd`, `ErrEndContext`, `ErrNoSuchTemplate`, `ErrOutputContext`, `ErrPartialCharset`, `ErrPartialEscape`, `ErrRangeLoopReentry`, `ErrSlashAmbig`, `ErrPredefinedEscaper`, and deprecated `ErrJSTemplate`. — [error.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/error.go#L9-L232); [pkg.go.dev/html/template#Error](https://pkg.go.dev/html/template#Error) **(confirmed)**
- **Escaping runs on first execution, not on parse.** `Template.Execute` calls `t.escape()` before `t.text.Execute`; `ExecuteTemplate` calls `lookupAndEscapeTemplate` first. After execution, the template is marked escaped and `Parse` is forbidden ("cannot Parse after Execute"). — [template.go `escape`/`Execute`](https://github.com/golang/go/blob/go1.27.5/src/html/template/template.go#L96-L140); [template.go `checkCanParse`](https://github.com/golang/go/blob/go1.27.5/src/html/template/template.go#L85-L94) **(confirmed)**
- **On escape failure, the template is made unusable.** `escapeTemplate` sets `t.escapeErr`, sets `t.text.Tree = nil` and `t.Tree = nil`, and returns the error. On success, it sets `t.Tree = t.text.Tree`, i.e. the rewritten tree. — [escape.go `escapeTemplate`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L19-L47) **(confirmed)**
- **Safe content types are context-specific.** The package defines `CSS`, `HTML`, `HTMLAttr`, `JS`, `JSStr`, `URL`, and `Srcset` string types. `stringify` maps them to a `contentType`; each escaper checks the type. `HTML` is passed through in text context, but stripped/escaped in attributes; `URL` bypasses the URL filter; `JS` is emitted verbatim in JS value context; `JSStr` is quoted; `CSS` is treated as safe CSS. — [content.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/content.go#L13-L94); [content.go `stringify`](https://github.com/golang/go/blob/go1.27.5/src/html/template/content.go#L149-L185) **(confirmed)**
- **Concrete semantic examples from the implementation:**
  - JS value context uses `_html_template_jsvalescaper`; it returns `template.JS` verbatim, quotes `template.JSStr`, and otherwise `json.Marshal`s the value. Non-string Go values become JSON objects/arrays; strings become JSON strings. — [js.go `jsValEscaper`](https://github.com/golang/go/blob/go1.27.5/src/html/template/js.go#L157-L181) **(confirmed)**
  - URL context uses `_html_template_urlfilter` then `_html_template_urlnormalizer` (or `_html_template_urlescaper` for query/fragment). `urlFilter` allows relative URLs and only `http`, `https`, and `mailto` schemes; otherwise it returns `#ZgotmplZ`. `template.URL` bypasses the filter. — [url.go `urlFilter`](https://github.com/golang/go/blob/go1.27.5/src/html/template/url.go#L34-L54); [url.go `urlProcessor`](https://github.com/golang/go/blob/go1.27.5/src/html/template/url.go#L71-L83) **(confirmed)**
  - Attribute names/tags use `_html_template_htmlnamefilter`; `template.HTMLAttr` bypasses it. Empty names are replaced by `ZgotmplZ` to preserve structure. — [html.go `htmlNameFilter`](https://github.com/golang/go/blob/go1.27.5/src/html/template/html.go#L233-L251) **(confirmed)**
  - Text context uses `_html_template_htmlescaper`; `template.HTML` is returned verbatim. — [html.go `htmlEscaper`](https://github.com/golang/go/blob/go1.27.5/src/html/template/html.go#L44-L51) **(confirmed)**
  - RCDATA (`textarea`, `title`) uses `_html_template_rcdataescaper`; comments use `_html_template_commentescaper`; JS strings use `_html_template_jsstrescaper`; JS regexps use `_html_template_jsregexpescaper`; JS template literals use `_html_template_jstmpllitescaper`; CSS values use `_html_template_cssvaluefilter`; CSS strings/URLs use CSS/URL escapers. — [escape.go `escapeAction`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L171-L279) **(confirmed)**
- **Attribute classification is heuristic.** `attrTypeMap` marks URL attributes (`href`, `src`, `action`, `formaction`, `poster`, `cite`, `data`, `xmlns`, etc.), `style` as CSS, `srcset` as srcset, `srcdoc` as HTML, `content` as unsafe, and `on*` as JS. `data-` prefixes are stripped and custom names containing `src`, `uri`, or `url` are treated as URLs. `xmlns:*` is always a URL. — [attr.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/attr.go#L15-L180) **(confirmed)**
- **HTML comments are stripped from output** except for content passed via `HTML`, `CSS`, and `JS` types for their contexts. — [pkg.go.dev/html/template](https://pkg.go.dev/html/template) **(confirmed)**
- **JS template literals are supported by default now.** The docs note that ECMAScript 6 template literals were previously disabled behind `GODEBUG=jstmpllitinterp=1` and are now supported by default. — [pkg.go.dev/html/template](https://pkg.go.dev/html/template) **(confirmed)**
- **Public-API probe: escape diagnostics are usable but sometimes positionless.** Running `Execute` on a fresh set and ignoring execution errors produced:
  - URL attribute: `<a href="{{.}}">` → `{{. | _html_template_urlfilter | _html_template_urlnormalizer | _html_template_attrescaper}}`.
  - JS value: `<script>var x = {{.}};</script>` → `{{. | _html_template_jsvalescaper}}`.
  - CSS: `.a{color:{{.Color}}}` → `{{.Color | _html_template_cssvaluefilter}}`.
  - RCDATA: `<textarea>{{.Ta}}</textarea>` → `{{.Ta | _html_template_rcdataescaper}}`.
  - Ambiguous URL branch: `*template.Error`, `ErrorCode=ErrAmbigContext`, `Node=*parse.ActionNode`, pos 29.
  - Missing template: `*template.Error`, `ErrNoSuchTemplate`, `Node=*parse.TemplateNode`, pos 11.
  - Predefined escaper misuse: `*template.Error`, `ErrPredefinedEscaper`, `Node=*parse.ActionNode`, pos 11.
  - Bad HTML/unquoted attr and unclosed quote/context: `*template.Error` with **Node=nil, Line=0**; only the description/state is available.
  — local probe on Go 1.27.4; [error.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/error.go#L234-L251) **(confirmed for probe results)**
- **`Template.Tree` after a successful escape contains the rewritten pipelines.** A probe iterated `Templates()` after `Execute` and saw the internal escaper names in `Tree.Root.String()`. This is a way to infer per-action contexts from the public API, but it depends on internal naming and on escape having succeeded. — local probe; [escape.go `escapeTemplate`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L41-L45) **(confirmed for probe; inference for robustness)**
- **Execution has side effects; using it as an escape oracle is risky.** Because escape happens inside `Execute`, the template's functions may run after a successful escape. A language server should not execute arbitrary project functions just to get diagnostics. There is no public escape-only entry point. — [template.go `Execute`](https://github.com/golang/go/blob/go1.27.5/src/html/template/template.go#L121-L126) **(confirmed for flow; inference for risk)**

### Inferences

- **Do not try to import `html/template` internals.** `context`, `escaper`, `escapeTree`, `transition`, `attrType`, etc. are unexported; the package cannot be extended from outside. Even `Template.Tree` only becomes useful after execution, which is too late and potentially unsafe for IDE diagnostics. **(inference)**
- Three viable approaches, in increasing fidelity/cost:
  1. **Public-API diagnostics harness:** parse with `html/template`, then trigger `Execute` on a fresh set with stub funcs/data in a sandbox/timeout, collect `*template.Error`; inspect `Tree` for escaper names. This gives exact stdlib errors for many cases but can execute code, cannot parse after execute, and some errors have no position. **(inference)**
  2. **Simplified IDE context tracker:** a state machine over HTML tokens plus JS/CSS lexical states, used for completion/highlighting/contextual snippets. It does not need full escaping fidelity. **(inference)**
  3. **Fork/copy the BSD-licensed escape code** (`context.go`, `transition.go`, `escape.go`, `attr.go`, `js.go`, `css.go`, `url.go`, `html.go`, `content.go`, `error.go`) and adapt internal dependencies. This is the only way to get exact per-action contexts without executing templates, but it is a maintenance commitment. Hugo's `gotmplfmt` demonstrates that forking stdlib template code is practical for tooling. — [Go LICENSE](https://github.com/golang/go/blob/master/LICENSE); [gotmplfmt README](https://github.com/gohugoio/gotmplfmt) **(inference)**
- **A language server should combine static context with Go type information.** For example, in a URL attribute, a value of type `template.URL` bypasses `urlFilter`; a plain `string` may be filtered to `ZgotmplZ`. In text context, `template.HTML` is trusted; a `string` is escaped. This enables security warnings that `html/template` alone cannot give statically, because its escaper checks dynamic types at runtime. — [content.go `stringify`](https://github.com/golang/go/blob/go1.27.5/src/html/template/content.go#L149-L185); [url.go `urlFilter`](https://github.com/golang/go/blob/go1.27.5/src/html/template/url.go#L34-L43); [html.go `htmlEscaper`](https://github.com/golang/go/blob/go1.27.5/src/html/template/html.go#L44-L51) **(inference)**
- **For interactive contexts (completion, hover, snippets), do not require full escape analysis.** A pragmatic context stack (text/tag/attr/URL/JS/CSS/comment) plus element/attribute classification is enough for most IDE features. Use full escape analysis only for security diagnostics. **(inference)**
- **A parse-only bridge exists:** `html/template.Template.AddParseTree(name, *parse.Tree)` is public. You can parse with `text/template/parse` (including `SkipFuncCheck`) and install the resulting trees into an `html/template` set for escape analysis, avoiding `html/template`'s parse-time function checks. You still need stub funcs/data if you trigger `Execute`. — [html/template AddParseTree](https://pkg.go.dev/html/template#Template.AddParseTree); [text/template/parse](https://pkg.go.dev/text/template/parse) **(confirmed for API; inference for use as an escape bridge)**

### Gaps

- No public API to query contexts or escaping decisions; no public escape-only function.
- Exact context behavior is version-dependent (e.g., JS template literals, meta-content URL escaping, GODEBUG behavior).
- Some escape errors (`ErrBadHTML`, `ErrEndContext`) have no `Node`/line, so precise diagnostics require a custom state machine or error-string parsing.
- Using `Execute` as an escape oracle may run user functions and mutate the template; sandboxing/restricting funcs is nontrivial.
- No published benchmark of forking vs. reimplementing `html/template` escape analysis.

## 3. Template discovery and project model

### Takeaway

Go templates are runtime objects, not files: a file can be parsed into several template sets, a set can span many files, and names can be overridden by later parses. gopls sidesteps this entirely by treating every configured template extension as one global syntactic pool. A semantic server should make **Go call sites and embed patterns** the primary discovery mechanism, with extensions/content sniffing only as fallback. **(confirmed for gopls; inference for the design)**

### Cited Findings

- **The core discovery API is explicit.** `text/template` and `html/template` provide `Parse`, `ParseFiles`, `ParseGlob`, `ParseFS` (package-level and methods), `Funcs`, `Delims`, `Option`, `Clone`, `AddParseTree`, `Lookup`, `Templates`, `Execute`, and `ExecuteTemplate`. — [pkg.go.dev/text/template#Template](https://pkg.go.dev/text/template#Template); [pkg.go.dev/html/template#Template](https://pkg.go.dev/html/template#Template) **(confirmed)**
- **File naming/merge semantics:**
  - `ParseFiles` returns a template whose name/content is the first file's base name; when multiple files have the same base name, "the last one mentioned will be the one that results." — [text/template ParseFiles docs](https://pkg.go.dev/text/template#ParseFiles) **(confirmed)**
  - `ParseGlob` is equivalent to `ParseFiles` over the matched files; the pattern must match at least one file. — [text/template ParseGlob docs](https://pkg.go.dev/text/template#ParseGlob) **(confirmed)**
  - `ParseFS` reads from an `fs.FS` and accepts glob patterns; most file names serve as patterns matching only themselves. — [text/template ParseFS docs](https://pkg.go.dev/text/template#ParseFS) **(confirmed)**
  - `Template.Parse` can redefine templates in successive calls; a definition with only whitespace/comments is considered empty and does not replace an existing body. — [text/template Template.Parse docs](https://pkg.go.dev/text/template#Template.Parse) **(confirmed)**
  - `AddParseTree` replaces an existing definition with the same name or creates a new one. — [text/template AddParseTree docs](https://pkg.go.dev/text/template#Template.AddParseTree) **(confirmed)**
  - `Clone` copies the namespace, so variants can share common templates and then add overrides. — [text/template Clone docs](https://pkg.go.dev/text/template#Template.Clone) **(confirmed)**
- **`embed.FS` is a first-class source.** `embed.FS` implements `fs.FS`, so `ParseFS(embedFS, "templates/*.html")` is common. `go/packages` exposes `EmbedFiles` (absolute paths of files embedded with `go:embed`) and `EmbedPatterns` (absolute patterns) on `Package`. — [pkg.go.dev/embed#FS](https://pkg.go.dev/embed#FS); [go/packages Package](https://github.com/golang/tools/blob/v0.52.0/go/packages/packages.go#L468-L474); [pkg.go.dev/go/packages#Package](https://pkg.go.dev/golang.org/x/tools/go/packages#Package) **(confirmed)**
- **Execution-site APIs:** `Execute(w, data)` executes the template's root; `ExecuteTemplate(w, name, data)` selects by name; `Lookup(name)` returns a `*Template` or nil. `{{template "name" pipeline}}` sets dot to the pipeline value; with no pipeline, dot is nil. `{{block "name" pipeline}}` defines and invokes. — [text/template docs Actions](https://pkg.go.dev/text/template#hdr-Actions); [Template.ExecuteTemplate](https://pkg.go.dev/text/template#Template.ExecuteTemplate); [Template.Lookup](https://pkg.go.dev/text/template#Template.Lookup) **(confirmed)**
- **gopls discovers templates only by extension.** `Snapshot.FileKind` checks the overlay language ID first, then `filepath.Ext` against `TemplateExtensions`; `Templates()` returns every file in the snapshot whose kind is `Tmpl`. There is no package association, no `ParseFiles` analysis, and no execution-site analysis. — [snapshot.go FileKind](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/cache/snapshot.go#L291-L307); [snapshot.go Templates](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/cache/snapshot.go#L352-L364) **(confirmed)**
- **gopls's default is no extensions, i.e. template support disabled.** `TemplateExtensions` defaults to `[]string{}`; the docs say if the list is empty, template support is disabled. It recognizes the language IDs `"tmpl"` and `"gotmpl"` for open buffers even when no extension is configured. — [gopls defaults](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/settings/default.go#L88); [gopls templates docs](https://go.dev/gopls/features/templates); [gopls file kind](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/file/kind.go#L57-L75) **(confirmed)**
- **There is no canonical Go template file extension.** gopls's docs say Go templates "don't have a canonical file extension" and require configuration; the VS Code Go extension historically associated `*.tmpl`/`*.gotmpl` with `gotmpl`. Community discussion in the gopls issue shows `.html`, `.gohtml`, `.gotmpl`, and `.tmpl` all in use, with disagreement about defaults. — [gopls templates docs](https://go.dev/gopls/features/templates); [golang/go#36911](https://github.com/golang/go/issues/36911) **(confirmed for no canonical extension; community preferences are opinions)**
- **gopls parses each template file independently and pools symbols globally.** `parseBuffer` calls `template.New("").Parse` on one file; `parseSet` maps every file through it. Definitions from different files become named templates in separate sets, but gopls then searches all files' symbols by name. It does not merge files into runtime sets or model overrides/parse order. — [gopls parse.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L55-L123) **(confirmed)**
- **A de facto type-hint convention exists in GoLand, but is not standard Go.** GoLand supports specifying the dot type with a template comment like `{{- /*gotype: package/import/path.type_name*/ -}}`; the gopls issue discussion cites this as the only way to support language features without a type hint. The gopls template implementation does not use or emit such hints. — [golang/go#36911 comment](https://github.com/golang/go/issues/36911); [JetBrains "Go templates made easy"](https://blog.jetbrains.com/go/2018/12/14/go-templates-made-easy/) **(reported by JetBrains/issue comment; not a Go standard)**

### Inferences

- **Primary discovery algorithm (recommended):**
  1. `packages.Load` the workspace/module with `NeedSyntax`, `NeedTypes`, `NeedTypesInfo`, `NeedEmbedFiles`, and `NeedDeps` as needed.
  2. Walk Go ASTs for calls whose `types.Info.Uses` resolve to `text/template` or `html/template` symbols: `New`, `Parse`, `ParseFiles`, `ParseGlob`, `ParseFS`, `Funcs`, `Delims`, `Option`, `Clone`, `AddParseTree`, `Lookup`, `Execute`, `ExecuteTemplate`.
  3. Constant-fold string arguments (`go/types` `TypeAndValue.Value` / `go/constant`) to resolve file names, glob patterns, template names, and delimiters. For `ParseFS(embed.FS, pattern)`, map the FS root to the package directory and use `EmbedFiles`/`EmbedPatterns`.
  4. Build a `TemplateSet` per `*template.Template` allocation/receiver chain. A set records files, definitions (with parse order/precedence), funcs, delimiters, options, clones, and execution sites.
  5. Link execution sites to sets and names; infer data expression types; link template invocations (`TemplateNode`) to definitions by literal name; link `ExecuteTemplate` calls by constant name; if the name is dynamic, mark all names in the set as possible targets.
  6. For cross-package sets, index exported `*template.Template` variables and load all workspace packages (`./...`) so importers and exporters are visible.
  **(inference)**
- **Template-set model sketch:**
  ```go
  type TemplateSet struct {
      ID        TemplateSetID      // allocation site or exported object
      Name      string
      Delims    [2]string
      Option    MissingKeyOption
      Funcs     map[string]FuncBinding
      Files     []TemplateFile
      Defs      map[string][]*TemplateDef // parse-order list; last wins
      ExecSites []ExecSite
  }
  type TemplateDef struct {
      Name    string
      Tree    *parse.Tree
      File    URI
      Pos     int
      Dot     TypeSet // inferred from incoming invocations/executions
  }
  type ExecSite struct {
      Set          *TemplateSet
      TemplateName string      // "" means set root
      Data         types.Type
      Caller       *types.Package
  }
  ```
  A definition may belong to multiple sets; a file may feed multiple sets; templates can span files. Diagnostics should be computed per set and deduplicated by file/range/code. **(inference)**
- **Multiple sets in one package are common and must not be collapsed.** `template.New("a")` and `template.New("b")` are separate namespaces unless associated; `Lookup`/`ExecuteTemplate` operate within the set. gopls's global pool can produce false definitions/references by name across unrelated sets. **(inference)**
- **Template inheritance should be modeled as edges, not as global names.** `{{define}}` bodies are targets; `{{template "x" .}}` and `{{block "x" .}}` are call edges; `block` is both a definition and an invocation. Parse order and later `Parse`/`AddParseTree`/`Clone` determine which body wins. A template invoked with different dot types should get a union/overload of incoming types, not a single guessed type. **(inference)**
- **Convention vs. configuration (recommended):**

  | Signal | Confidence | Default policy |
  |---|---|---|
  | Constant `ParseFiles`/`ParseGlob`/`ParseFS` call | High | Always index; authoritative |
  | `//go:embed` + `embed.FS` passed to `ParseFS` | High | Map package-relative patterns to files |
  | Extension `.gohtml`, `.gotmpl`, `.tmpl` | Medium | Enable by default, configurable |
  | Extension `.html` | Low | Only if file contains actions or is referenced by Go code; opt-in |
  | Directory names (`templates/`, `layouts/`) | Low | Config globs, not hardcoded |
  | `{{/*gotype: pkg.Type*/}}` comment | Medium | Use as fallback type hint; never required |
  | `.Delims(...)` literal | High | Parse that set with those delimiters |
  | Dynamic `Funcs`/`ExecuteTemplate`/`AddParseTree` | Low | Mark unknown; suppress false positives; allow config mapping |

  **(inference)**
- **Runtime working-directory ambiguity:** `ParseFiles` paths are resolved by the process's current working directory, which may be the package directory under `go test`, the module root under a server, or something else under a compiled binary. A static server should resolve relative to the package directory as a heuristic and mark the association as inferred; allow config overrides. **(inference)**
- **Templates can live in Go string literals.** A constant argument to `Template.Parse` is a virtual template document. A server can index it and map template offsets back to the Go literal (raw strings are easier; interpreted strings require `strconv.Unquote` and an offset map). Dynamic string arguments cannot be resolved statically. — [text/template Template.Parse](https://pkg.go.dev/text/template#Template.Parse) **(inference)**
- **Incremental invalidation:** cache per-file template ASTs keyed by content hash; invalidate the whole `TemplateSet` when a definition, invocation, parse call, or `Funcs`/`Delims` call changes. Reparse only affected files, but recompute set-level name resolution and dot-type fixpoint after any definition change. **(inference)**
- **Convention vs. configuration should be explicit in the UI:** show which files were discovered by Go call sites vs. extension vs. config, so users can diagnose false positives/negatives. **(inference)**

### Gaps

- No standard extension, directory layout, type-hint syntax, or project convention for Go templates.
- `ParseFiles`/`ParseFS` arguments can be dynamic (variables, `os.DirFS`, `fstest.MapFS`, custom `fs.FS`), making static discovery undecidable.
- `ExecuteTemplate` names and `AddParseTree` names can be dynamic; no complete static solution.
- Multiple build configurations (GOOS/GOARCH/build tags) can include/exclude different Go files and embed patterns; loading all configurations is expensive, and no standard way to know which one the user intends.
- No public API maps a template file back to a package; package association must be inferred.
- Templates embedded in Go string literals require unquoting and offset mapping back into Go source; this note did not validate a mapping scheme for escaped/interpreted strings.

## 4. Go expression intelligence with `go/packages` + `go/types`

### Takeaway

In-process `go/packages` + `go/types` can type-check a large, useful subset of template actions: infer dot types from execution sites, resolve fields/methods on concrete types, resolve static `FuncMap` entries and built-ins, and power completion/hover/definition/references. It cannot be complete because templates are dynamically typed at runtime; interface data, dynamic function maps, dynamic names, and cross-package/dynamic set construction require fallbacks. **(confirmed for API feasibility; inference for coverage)**

### Cited Findings

- **`go/packages` provides exactly the needed data.** `packages.Load` with `NeedTypes`, `NeedSyntax`, `NeedTypesInfo`, `NeedDeps`, and `NeedEmbedFiles` returns `Package.Types *types.Package`, `Fset *token.FileSet`, `Syntax []*ast.File`, `TypesInfo *types.Info`, `TypesSizes`, `EmbedFiles`, and `EmbedPatterns`. `LoadAllSyntax` is `LoadSyntax | NeedDeps`. — [pkg.go.dev/go/packages#LoadMode](https://pkg.go.dev/golang.org/x/tools/go/packages#LoadMode); [packages.go](https://github.com/golang/tools/blob/v0.52.0/go/packages/packages.go#L66-L141); [Package fields](https://github.com/golang/tools/blob/v0.52.0/go/packages/packages.go#L425-L529) **(confirmed)**
- **`types.Info` gives expression types, definitions, uses, selections, and scopes.** `Types` maps expressions to `TypeAndValue`; `Defs`/`Uses` map identifiers to objects; `Selections` maps selector expressions to `*types.Selection`; `Instances` covers generic instantiations. — [pkg.go.dev/go/types#Info](https://pkg.go.dev/go/types#Info) **(confirmed)**
- **Field/method lookup has a direct API.** `types.LookupFieldOrMethod(T, addressable, pkg, name)` returns the `types.Object`, index path, and indirection flag; `types.NewMethodSet(T)` returns the method set for completion. — [pkg.go.dev/go/types#LookupFieldOrMethod](https://pkg.go.dev/go/types#LookupFieldOrMethod); [pkg.go.dev/go/types#NewMethodSet](https://pkg.go.dev/go/types#NewMethodSet) **(confirmed)**
- **Template execution semantics constrain the type checker.** From `text/template` docs and `exec.go`:
  - A field must be an exported struct field; an unexported field causes an execution error. — [text/template Arguments](https://pkg.go.dev/text/template#hdr-Arguments); [exec.go `evalField`](https://github.com/golang/go/blob/go1.27.5/src/text/template/exec.go#L682-L760) **(confirmed)**
  - `.Key` on a map uses the literal field name as a key; the key must be assignable from `string`; `missingkey` controls missing-key behavior. — [exec.go `evalField`](https://github.com/golang/go/blob/go1.27.5/src/text/template/exec.go#L718-L750); [text/template Option](https://pkg.go.dev/text/template#Template.Option) **(confirmed)**
  - A niladic method may be used like a field; a method with args may be used only at the end of a chain; methods must have one return value or two with the second `error`. — [text/template Arguments](https://pkg.go.dev/text/template#hdr-Arguments); [funcs.go `goodFunc`](https://github.com/golang/go/blob/go1.27.5/src/text/template/funcs.go#L98-L111) **(confirmed)**
  - Functions in a `FuncMap` must have one return value or two with the second `error`; registration panics otherwise; `Funcs` may be called after parsing to replace functions. — [text/template Funcs](https://pkg.go.dev/text/template#Template.Funcs); [funcs.go `addValueFuncs`](https://github.com/golang/go/blob/go1.27.5/src/text/template/funcs.go#L74-L88) **(confirmed)**
  - A function-valued field is not invoked automatically; `call` invokes it. — [text/template Arguments](https://pkg.go.dev/text/template#hdr-Arguments); [text/template Functions `call`](https://pkg.go.dev/text/template#hdr-Functions) **(confirmed)**
  - A pipeline passes the previous command's result as the **last** argument to the next command. — [text/template Pipelines](https://pkg.go.dev/text/template#hdr-Pipelines) **(confirmed)**
  - Variables scope to the `end` of the controlling action; `$` is the root data; template invocations do **not** inherit variables. A `range` with one variable binds the element, with two binds index/key and element. — [text/template Variables](https://pkg.go.dev/text/template#hdr-Variables) **(confirmed)**
  - `with` changes dot; `if` does not; `range` changes dot to the element/key-value; `else` branches restore/keep the appropriate dot. — [text/template Actions](https://pkg.go.dev/text/template#hdr-Actions) **(confirmed)**
  - `{{template "x"}}` passes nil dot; `{{template "x" .}}` passes current dot; `{{block "x" .}}` defines and invokes with current dot. — [text/template Actions](https://pkg.go.dev/text/template#hdr-Actions); [parse.go `templateControl`/`blockControl`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L651-L700) **(confirmed)**
  - Built-ins include `and`, `call`, `html`, `index`, `slice`, `js`, `len`, `not`, `or`, `print`, `printf`, `println`, `urlquery`, and comparisons `eq`, `ne`, `lt`, `le`, `gt`, `ge`. `and`/`or` short-circuit and return an operand; `index`/`slice` are variadic; `printf` uses fmt verbs. — [text/template Functions](https://pkg.go.dev/text/template#hdr-Functions); [funcs.go builtins](https://github.com/golang/go/blob/go1.27.5/src/text/template/funcs.go#L39-L60) **(confirmed)**
  - `range` accepts arrays, slices, maps, `iter.Seq`, `iter.Seq2`, integers, and channels in Go 1.27. — [text/template Actions](https://pkg.go.dev/text/template#hdr-Actions) **(confirmed)**
  - `break`/`continue` affect the innermost `range`; they are parse errors outside a range. — [text/template Actions](https://pkg.go.dev/text/template#hdr-Actions); [parse.go breakControl](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L449-L477) **(confirmed)**
- **gopls does not do any of this.** Its template package imports `text/template`/`parse` and gopls protocol/file/cache types, not `go/types`; completion collects symbol names from all template files; definition searches only `vardef` symbols (variables and templates); diagnostics are parse errors only. — [gopls parse.go imports](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L11-L23); [gopls completion.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/completion.go#L29-L77); [gopls implementations.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L96-L122) **(confirmed)**
- **Hard cases are intrinsic, not just missing implementation:**
  - `interface{}`/`any` data has only a method set; fields are unknown until runtime.
  - `map[string]any` makes `.Key` completion possible but chained values are `any`.
  - FuncMaps can be built dynamically, stored in globals, populated in `init`, or replaced after parsing; static analysis cannot always know the final map.
  - `ExecuteTemplate`/`Lookup` names can be variables; `AddParseTree` can inject arbitrary trees at runtime.
  - Template inheritance/overrides (`define`, `block`, later `Parse`, `Clone`) means a template name can have multiple bodies across sets/variants.
  - Cross-package execution requires loading both definition and execution packages; sets can be exported and reused.
  - Build tags/GOOS/GOARCH change which Go files and embed patterns exist.
  - Generics: `types.Info.Instances` and instantiated method sets handle concrete instantiations, but type parameters/constraints may remain abstract.
  **(confirmed by template semantics and Go type system; inference for impact)**
- **gopls issue history confirms the missing type integration.** The original feature request and discussion note that GoLand uses a `gotype:` comment to specify the embedded type, and that gopls did not have a way to support language features without a type hint. gopls shipped only syntactic support. — [golang/go#36911](https://github.com/golang/go/issues/36911) **(confirmed)**

### Inferences

- **Recommended analyzer architecture:**
  1. **Load packages** with `packages.Load` (`LoadAllSyntax` plus `NeedEmbedFiles`), using overlays for unsaved Go files. Handle `IllTyped`/`Errors`; still use partial type info where safe, but suppress type diagnostics for incomplete packages.
  2. **Index template sets** from Go AST/type info (Section 3).
  3. **Parse templates** with `parse.SkipFuncCheck`; build a symbol table of definitions, invocations, variables, and pipelines.
  4. **Assign root dot types** from `Execute`/`ExecuteTemplate` data expression types via `types.Info.Types[expr].Type`.
  5. **Propagate dot types** over template invocation edges to a fixpoint. Use a lattice: `Unknown` (no info), `Dynamic` (interface/any; method set only), `Concrete(T)`, `Union(T1, T2, ...)`. Join at branches and multiple call sites; cap iterations for recursion.
  6. **Type-check pipelines** with a small resolver:
     - Field chain: start from dot/variable/pipe type; for each name, handle pointer indirection, interface method set, struct field, map key, or embedded field; use `types.LookupFieldOrMethod` and enforce exported/addressability rules.
     - Method/function call: use `types.Signature`; check arg count, variadic, assignability (`types.AssignableTo`), and return arity (1 or 2 with error); append the pipeline's final value as the last arg.
     - Built-ins: implement `and`/`or`, `call`, `index`, `slice`, `len`, `printf`/`print`/`println`, comparisons, and escaper functions with appropriate approximations.
     - Variables: lexical scope stack; `$` root; range/with bindings; assignment vs declaration.
     - `template`/`block`: propagate pipeline type or nil; `define` gets the join of incoming edges.
  7. **Attach `types.Object`/`types.Type` to template AST nodes** for completion, hover, definition, and references. Map byte offsets to LSP UTF-16 positions using a `token.FileSet`/mapper.
  **(inference)**
- **Completion behavior:**
  - After `.`: field/method set of dot type; for `Dynamic`, methods only; for `Union`, intersection or union with labels.
  - After `$`: variables in lexical scope; `$` root.
  - After `|` or at command start: known FuncMap functions + built-ins + template names + keywords.
  - In template name position: names defined in the set; include overrides with source locations.
  - Use type hints (`gotype:` or config) when dot is unknown; do not guess fields from unrelated templates.
  **(inference)**
- **Hover/definition/references:** use `types.Object.Pos()` and `Fset.Position` for Go fields/methods/functions; template definitions/variables map to source spans. References require indexing `types.Info.Uses`/`Defs` across loaded packages plus template AST occurrences. Rename is feasible for template variables/templates; renaming Go fields across templates is a later, riskier feature. **(inference)**
- **Coverage tiers:**
  - Tier 0: syntax, sets, parse diagnostics, template name completion.
  - Tier 1: direct `Execute`/`ExecuteTemplate` dot types; concrete struct fields/methods; static FuncMaps; built-ins.
  - Tier 2: cross-file inheritance/overrides; cross-package exported sets; generics/instantiations; `Clone` variants.
  - Tier 3: dynamic names/interfaces/FuncMaps; type hints, heuristics, or explicit "unknown" UI.
  **(inference)**
- **Hard-case mitigations:**
  - `any`/interface: offer method completion from the interface; show a warning/inlay hint that fields are unknown; support `gotype:` comments and per-template config.
  - Dynamic FuncMaps: collect map literals and `Funcs` calls; if a map escapes or is mutated dynamically, mark function resolution "partial"; suppress undefined-function diagnostics, but still complete known built-ins.
  - Cross-package: load `./...`; for each exported `*template.Template` variable, index its set and all importers' execution sites; if a dependency isn't loaded, degrade to unknown rather than error.
  - Build tags: load the current `GOOS`/`GOARCH`/tags; store the config with the index; optionally load alternate configs on demand; never mix type objects across `packages.Load` calls (the docs warn not to mix type information from two loads). — [go/packages Package.Types docs](https://pkg.go.dev/golang.org/x/tools/go/packages#Package) **(confirmed for the warning; inference for policy)**
  - Generics: use `types.Info.Instances`; instantiate with `types.Instantiate` when needed; for type parameters, expose constraint methods and mark fields unknown.
  - `printf`: parse the format string and check verbs loosely; do not attempt full fmt type checking.
  - Map keys: mirror `text/template`'s `string` assignability rule; handle `missingkey`.
  **(inference)**

### Gaps

- No empirical data on how often real projects use concrete dot types vs. `any`/`map[string]any`; coverage could be much lower than expected.
- Dynamic FuncMaps and template names are fundamentally undecidable; a perfect analyzer is impossible.
- Cross-package whole-workspace type checking can be expensive; no benchmark of incremental performance for this workload was found.
- Edge cases (`iter.Seq2` dot binding, integer range, pointer-receiver methods on non-addressable map values, named string map keys) need validation against `text/template` execution behavior.
- gopls has no public API to reuse its optimized type-checking cache; independent analysis will duplicate work.

## 5. gopls v0.25.0 template support: what it actually does

### Takeaway

gopls's template support is a small, syntactic, file-extension-driven feature. It is useful prior art for tolerant parsing and basic navigation, but it is not a semantic foundation: no Go types, no package/set model, no dot inference, no Go definition/references from template fields, and no formatting. **(confirmed)**

### Cited Findings

- **The template feature lives in `gopls/internal/template`**, not in the Go analysis packages. It imports `text/template`, `text/template/parse`, gopls `file`/`protocol`/`cache`, and no `go/types`. — [gopls/internal/template/parse.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L11-L23) **(confirmed)**
- **Each file is parsed independently with `template.New("").Parse`.** If parsing fails with `function "foo" not defined`, gopls repeatedly injects a dummy `func() any` for that name and retries; other parse errors are stored. It also tokenizes `{{...}}` spans first and blanks out unclosed `{{` so an incomplete file can still yield symbols/completions. — [parse.go parseBuffer](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L73-L123); [setTokens](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L151-L221) **(confirmed)**
- **All template files are one global pool.** `parseSet(snapshot.Templates())` parses every file independently; symbol lookup then scans all files. There is no template-set identity, no parse order, no overrides, and no package association. — [parse.go parseSet](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L55-L71); [completion.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/completion.go#L29-L77) **(confirmed)**
- **Symbol extraction is heuristic.** `findSymbols` walks `parse.Node` types and creates symbols for fields, variables, identifiers, template invocations, literals, etc. For fields/variables it uses `bytes.Index` on the source buffer to recover offsets, with fallback heuristics; comments note "PJW, what are these?" for `ChainNode`. — [symbols.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/symbols.go#L38-L193) **(confirmed)**
- **Completion has no dot-type awareness.** It collects symbols from all template files, keeps methods/functions/templates/variables, and matches by string prefix/subsequence. `.` completion suggests any method name seen anywhere in the workspace, not fields of the current dot type. — [completion.go `filterSyms`](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/completion.go#L61-L77); [complete](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/completion.go#L124-L203) **(confirmed)**
- **Definition/references are template-only and unscoped.** `Definition` searches all files for `vardef` symbols with the same name; comments say it "does not understand scoping (if any)" and "Results only for variables and templates." It does not map `.Field` to a Go struct field. — [implementations.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L96-L122); [references](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L168-L196) **(confirmed)**
- **Diagnostics are parse errors only, one per file, mapped to the whole line.** It parses the error string with a regex, extracts the line number, and returns a diagnostic covering that line. Missing functions are explicitly suppressed by dummy injection. — [implementations.go Diagnostics](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L23-L94) **(confirmed)**
- **Hover is basic and code exists despite docs.** The source has a `Hover` implementation returning strings like `"function: %s"`, `"variable: %s"`, `"field or method"`, `"template %s defined"`; the public docs still list Hover under TODO. This is a docs/code lag, not semantic hover. — [implementations.go Hover](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L124-L166); [gopls templates docs](https://go.dev/gopls/features/templates) **(confirmed for code/docs discrepancy)**
- **No formatting.** The server's `Formatting` switch handles `Mod`, `Go`, and `Work`; everything else, including `Tmpl`, returns `nil, nil` (no edits). — [server/format.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/server/format.go#L19-L38) **(confirmed)**
- **No custom delimiters, no set semantics, no HTML context awareness, no `html/template` escape diagnostics.** `parseBuffer` uses the default `Parse` with `{{`/`}}`; the docs explicitly say custom delimiters are not understood. — [gopls templates docs](https://go.dev/gopls/features/templates); [parse.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L82) **(confirmed)**
- **Configuration:** `templateExtensions` defaults empty; users must list extensions and often add editor file associations. The docs say Go templates have no canonical extension. — [gopls settings](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/settings/default.go#L88); [gopls templates docs](https://go.dev/gopls/features/templates) **(confirmed)**

### Inferences

- gopls's tolerant techniques are worth borrowing: parse each file independently, inject dummy functions to suppress undefined-function parse failures, blank unclosed delimiters to keep partial documents parseable, and extract symbols from the AST. But the global pool and name-based heuristics are exactly what a semantic server should replace. **(inference)**
- gopls is a useful **behavioral baseline**: if gohtml-lsp is no worse than gopls on syntax diagnostics/completion, it can differentiate on dot typing, cross-file sets, Go definition/references, html/template context diagnostics, and formatting. **(inference)**
- Do not copy gopls's template code: it is internal, depends on gopls's `cache`/`file`/`protocol`, and is syntactic only. Reimplement the ideas against your own model. **(inference)**

### Gaps

- No public design document for semantic template support in gopls; the issue was closed with syntactic support.
- Public docs are stale relative to code (Hover implemented but listed TODO).
- No evidence that gopls handles `.html` templates well; its default is disabled and it relies on editor configuration.

## 6. Integration options: spawn gopls vs. import internals vs. independent `go/packages`

### Takeaway

Use an **independent `go/packages` + `go/types` analyzer** as the semantic core. A gopls sidecar is reasonable for Go-file features, but it cannot supply template dot types or field resolution through standard LSP; importing gopls internals is effectively impossible/unstable. **(inference)**

### Cited Findings

- **gopls internals are not importable.** All useful code is under `golang.org/x/tools/gopls/internal/...`; Go's `internal` rule restricts imports to code rooted at `golang.org/x/tools/gopls`. gopls is a separate module with no public library API. — [gopls module](https://pkg.go.dev/golang.org/x/tools/gopls@v0.25.0); [Go internal packages](https://go.dev/doc/go1.4#internalpackages) **(confirmed)**
- **gopls is a full LSP server, not a queryable type library.** Standard LSP has no "type at position in a Go file" request that a template server could use for arbitrary actions; gopls-specific commands are limited (tidy/vendor/gc_details/etc.), and none expose general type information. — [gopls commands](https://go.dev/gopls/features) **(confirmed for command surface; inference for unsuitability)**
- **A gopls child LSP can handle Go files.** You can spawn `gopls` with the workspace root, proxy `initialize`/`didOpen`/`didChange`/completion/definition/hover/diagnostics for `.go`/`go.mod`/`go.sum`/`go.work`, and route template documents to your own server. gopls supports `templateExtensions`; setting it empty avoids duplicate template diagnostics. — [gopls settings](https://go.dev/gopls/features/templates); [gopls LSP](https://go.dev/gopls) **(confirmed for capability; inference for proxy design)**
- **Proxy/merge complexity is real.** You must merge diagnostics by URI, completion lists, hover, definition, references, code actions, semantic tokens, and configuration/registration messages; handle UTF-16 positions; manage lifecycle/crash recovery; avoid duplicate `workspace/configuration` responses; and reconcile capability differences. LSP has no standard multiplexing layer. — [LSP specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/) **(confirmed for protocol; inference for effort)**
- **A gopls sidecar does not solve template type inference.** Even if gopls knows the Go types, it will not expose them for a `.tmpl` action; its template support is syntactic (Section 5). You would still need your own `go/packages`/`go/types` analysis. — [gopls template source](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go) **(confirmed)**
- **Independent analysis is public-API-only.** `go/packages`, `go/types`, `go/ast`, `go/token`, `text/template/parse`, and `html/template` are public and permissively licensed (BSD-3). `go/packages` is v0.x and has no formal API stability guarantee, but it is widely used and gopls itself builds on it. — [pkg.go.dev/go/packages](https://pkg.go.dev/golang.org/x/tools/go/packages); [x/tools LICENSE](https://github.com/golang/tools/blob/master/LICENSE) **(confirmed for v0.x/use; inference for stability policy)**
- **Licensing is favorable for all core options:** Go stdlib and x/tools are BSD-3; x/net is BSD-3; tdewolff, goja, esbuild, templ, tree-sitter, and gotmplfmt are MIT/BSD-3; gorilla/css is BSD-3. The notable exception is `miekg/gotmplfmt`, which is GPL-3. — [Go LICENSE](https://github.com/golang/go/blob/master/LICENSE); [x/net LICENSE](https://github.com/golang/net/blob/master/LICENSE); [tdewolff LICENSE](https://github.com/tdewolff/parse/blob/master/LICENSE.md); [goja LICENSE](https://github.com/dop251/goja/blob/master/LICENSE); [esbuild LICENSE](https://github.com/evanw/esbuild/blob/master/LICENSE.md); [templ LICENSE](https://github.com/a-h/templ/blob/main/LICENSE); [tree-sitter Go binding LICENSE](https://github.com/tree-sitter/go-tree-sitter/blob/master/LICENSE); [gotmplfmt LICENSE](https://github.com/gohugoio/gotmplfmt/blob/main/LICENSE); [gorilla/css LICENSE](https://github.com/gorilla/css/blob/master/LICENSE); [miekg/gotmplfmt](https://github.com/miekg/gotmplfmt) **(confirmed)**

### Inferences

- **Decision matrix:**

  | Option | Reuse | Pros | Cons | Recommendation |
  |---|---|---|---|---|
  | Spawn gopls child LSP | Go files and Go semantics | Mature Go intelligence; modules/tags/caching; stable LSP | No template type API; proxy/merge complexity; duplicate loads; template support syntactic | Use only as optional Go-file sidecar |
  | Import/fork gopls internals | Full gopls cache/type machinery | Maximum reuse in theory | `internal` imports forbidden; huge unstable fork; no public API; maintenance burden | Not recommended |
  | Independent `go/packages` + `go/types` | Public Go analysis | Full control; can model template sets/dot types; permissive license | Must build caching/loading/build-tag handling; duplicate Go work; v0.x API | Recommended core |
  | Hybrid: own template analyzer + gopls for `.go` | Both | Best UX if users want Go + templates | Two servers, merging, duplicate type loads; must keep positions/config in sync | Recommended if the product includes Go-file LSP features |

  **(inference)**
- **Recommended architecture:** a single LSP server with a Go package index (`go/packages`) and a template index; optionally launch gopls as a child for `.go` files only, with its template extensions disabled. Route template requests to the template engine; route Go requests to gopls. For template→Go definition, use your own `types.Object` positions, not gopls. For Go→template references/rename, your index can scan Go files and template files; gopls cannot. **(inference)**
- **Do not shell out to `gopls` for type queries.** It would be slow, fragile, and would require non-standard commands. In-process `go/packages` is simpler and gives direct `types.Type` values. **(inference)**
- **Pin `go/packages` and test upgrades.** Because it is v0.x, treat upgrades as potentially breaking; keep a compatibility layer around `packages.Load`/`types.Info`. `go/types` itself is stable under the Go 1 compatibility promise. — [go/packages versions](https://pkg.go.dev/golang.org/x/tools/go/packages?tab=versions); [Go compatibility](https://go.dev/doc/go1compat) **(inference)**

### Gaps

- No benchmark comparing a gopls sidecar vs. independent `go/packages` for template-heavy workspaces.
- No standard LSP extension for cross-server type queries; custom protocols would be needed for a truly integrated hybrid.
- gopls's internal cache/API changes frequently; any fork would be expensive to maintain.
- `go/packages` performance on very large multi-module workspaces is not measured here.

## 7. Formatting Go templates

### Takeaway

There is **no canonical Go template formatter**. `gofmt`/`go/format` format Go source only; gopls returns no edits for template files; `text/template/parse.String()` is not a source-preserving printer. The closest current Go-native formatter is Hugo's `gotmplfmt` (BSD-3, v0.5.0), which is a conservative HTML-template indenter based on a forked stdlib parser. A template-aware formatter is feasible, but should be conservative and opt-in. **(confirmed for absence/no-op; inference for feasibility)**

### Cited Findings

- **`go/format` is Go-source-only.** Its package documentation describes "standard formatting of Go source"; it does not parse template files. — [pkg.go.dev/go/format](https://pkg.go.dev/go/format) **(confirmed)**
- **gopls does not format templates.** `Formatting` switches on `Mod`, `Go`, and `Work`; `Tmpl` falls through to `nil, nil`. — [gopls server/format.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/server/format.go#L19-L38) **(confirmed)**
- **The stdlib AST is not a formatter.** `Node.String()` reconstructs canonical-looking text but:
  - drops `{{-`/`-}}` trim markers;
  - expands `block` into `template`;
  - omits comments unless `ParseComments`;
  - cannot preserve original whitespace, delimiters, or raw strings exactly.
  — [parse.go ActionNode.writeTo](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go#L273-L283); [blockControl](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L651-L681); local probe **(confirmed)**
- **Hugo's `gotmplfmt` is the most relevant Go-native prior art.**
  - Based on a fork of `text/template/parse` from Go 1.20.4.
  - Focuses on overall HTML structure, not formatting details; uses tabs; **no options**.
  - Does **not** format `<script>`/`<style>` bodies; preserves their leading whitespace.
  - Supports `{{/* gotmplfmt-ignore-all */}}`, `ignore-start`, and `ignore-end`.
  - Emphasizes idempotency; has golden/fuzz tests.
  - CLI only; formatter/parser packages are `internal/`, so reuse requires copying (BSD-3) or invoking the binary.
  — [gohugoio/gotmplfmt README](https://github.com/gohugoio/gotmplfmt); [v0.5.0](https://pkg.go.dev/github.com/gohugoio/gotmplfmt@v0.5.0) **(confirmed)**
- **gotmplfmt's parser is still a panic/recover parser, not an IDE parser.** Its `Tree.Parse` uses `defer recover` and `errorf` panics; it does not add multi-error recovery or end positions. It does add `Trim` fields to action/comment nodes and HTML-aware printing. — [gotmplfmt parse.go](https://github.com/gohugoio/gotmplfmt/blob/main/internal/parse/parse.go#L132-L185); [node.go Trim fields](https://github.com/gohugoio/gotmplfmt/blob/main/internal/parse/node.go#L922-L961) **(confirmed)**
- **`miekg/gotmplfmt` is another formatter but GPL-3.** It is not suitable if the LSP is permissively licensed. — [miekg/gotmplfmt](https://github.com/miekg/gotmplfmt) **(confirmed)**
- **`templ fmt` formats the templ DSL, not Go templates.** templ's parser (`parser/v2`) exposes a concrete-ish AST with `TemplateFile`, `Range` positions, and `Write` methods; it deliberately returns partial nodes on error because "the LSP wants as many nodes as possible." This is good architecture prior art, but the grammar is different (`{ expr }`, components, etc.). — [templ parser types.go](https://github.com/a-h/templ/blob/main/parser/v2/types.go#L105-L150); [templ parser.go](https://github.com/a-h/templ/blob/main/parser/v2/parser.go#L27-L40) **(confirmed)**
- **Even templ relies on Prettier for JS/CSS formatting.** ADR 0002 says `templ fmt` runs Prettier on script/style content and constructs synthetic HTML documents for attribute formatting; this is a Node dependency, not pure Go. — [templ ADR 0002](https://github.com/a-h/templ/blob/main/docs/adr/0002-prettier-attribute-formatting.md) **(confirmed)**
- **Prettier's Go-template plugin is not a pure-Go option.** Hugo maintainers describe `prettier-plugin-go-template` as no longer actively maintained (last commit reportedly 3 years ago), with quirks inherited from Prettier's HTML formatter. This is a community/maintainer claim, not a formal deprecation notice. — [Hugo discourse announcement](https://discourse.gohugo.io/t/new-official-go-template-formatter-for-vs-code/57043) **(reported)**
- **Tree-sitter could support a CST-based formatter, but not out of the box.** The Go-template grammar treats text outside actions as opaque and supports actions/pipelines/control; it has a Helm dialect but no HTML/CSS/JS grammar. Tree-sitter HTML/CSS/JS grammars can be injected, and nodes have byte ranges + error recovery. Formatting rules still need to be written. — [ngalaiko/tree-sitter-go-template](https://github.com/ngalaiko/tree-sitter-go-template); [tree-sitter Go binding](https://github.com/tree-sitter/go-tree-sitter) **(confirmed for grammar; inference for formatter effort)**

### Inferences

- **Feasibility levels:**
  - **Conservative indentation formatter (feasible, medium effort):** preserve all text/action bytes; indent only line-leading whitespace around HTML block elements and template control structures; preserve trim markers/comments/raw strings exactly; never reflow inline text; skip `pre`, `textarea`, `script`, `style`; preserve attribute values; support ignore directives; test idempotency. This is essentially what gotmplfmt does. **(inference)**
  - **Full canonical formatter (hard):** would need to reflow pipelines, align attributes, format embedded CSS/JS, and decide HTML whitespace semantics. No canonical rules exist; high risk of changing output semantics. **(inference)**
  - **Use gotmplfmt as a dependency/binary (pragmatic):** invoke `gotmplfmt` for whole-file formatting, or copy its BSD-3 parser/printer and adapt. Its lack of options and tabs-only style may not fit all users; add config at the LSP layer. **(inference)**
  - **Tree-sitter formatter (optional):** best for error-tolerant syntax and positions, but Go-template text is opaque and embedded JS/CSS formatting still needs external printers; CGo/build complexity. **(inference)**
- **Formatter invariants:**
  - Never change bytes inside actions except whitespace that is semantically insignificant; preserve `{{-`/`-}}` and raw strings.
  - Never change text content; only line-leading indentation outside `pre`/`textarea`/`script`/`style`.
  - Preserve HTML comments and Go template comments; do not drop comments.
  - Preserve custom delimiters.
  - Be idempotent; provide `--check`/diff; make it opt-in.
  - Format a whole file, not a set, because templates can be split across files and formatting one file should not depend on another.
  **(inference)**
- **Do not use `parse.Tree.String()` as the formatter.** It loses trim markers and block structure; a formatter must operate on source spans + a CST/AST that retains raw tokens. **(inference)**

### Gaps

- No official/canonical Go template style guide or formatter; user expectations vary.
- `gotmplfmt` is young (first release 2026), has no library API/options, and does not format script/style.
- HTML whitespace significance (inline elements, `pre`, CSS `white-space`, JS ASI) makes fully automatic formatting risky; no empirical study of formatter-induced output changes was found.
- No mature pure-Go CSS/JS pretty-printer suitable for embedded regions; templ itself shells out to Prettier.

## 8. Diagnostics worth providing

### Takeaway

Prioritize diagnostics that are **high-confidence and set-aware**: parse errors, undefined templates when the set is complete, undefined functions when the FuncMap is static, missing fields/methods/wrong arg counts on concrete types, and `html/template` escape errors. Treat unclosed HTML and CSS/JS syntax cautiously; suppress diagnostics when dynamic data/functions/names or template control flow make the result uncertain. **(inference)**

### Cited Findings

- **Parse errors are line-only in the stdlib and gopls.** Errors look like `template: name:line: message`; gopls extracts the line and highlights the whole line. There is no column. — [gopls implementations.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L70-L93); [parse.go errorf](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L177-L182) **(confirmed)**
- **Undefined templates are not parse errors.** `{{template "missing"}}` parses successfully; `html/template` catches it during escape as `ErrNoSuchTemplate`; `text/template` fails at execution. A static server must analyze the whole set, not just one file. — [local probe](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L689-L700); [error.go ErrNoSuchTemplate](https://github.com/golang/go/blob/go1.27.5/src/html/template/error.go#L120-L130) **(confirmed)**
- **Undefined functions are parse-time errors only when the parser knows the FuncMap.** `SkipFuncCheck` bypasses the check; gopls injects dummy functions. Static analysis should collect `Funcs` registrations and built-ins and only report undefined names when the map is complete. — [parse.go `term`](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/parse.go#L795-L838); [gopls parseBuffer](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/parse.go#L82-L97) **(confirmed)**
- **Missing fields/methods and wrong argument counts are runtime errors in `text/template`.** Representative errors: `can't evaluate field X in type T`, `nil pointer evaluating *T.X`, `X is an unexported field of struct type T`, `map has no entry for key "x"` (with `missingkey=error`), `wrong number of args for f: want N got M`, `error calling f: ...`. Static type checking can catch many before runtime. — [exec.go evalField](https://github.com/golang/go/blob/go1.27.5/src/text/template/exec.go#L682-L760); [exec.go evalCall](https://github.com/golang/go/blob/go1.27.5/src/text/template/exec.go#L772-L870) **(confirmed)**
- **`html/template` has a rich set of escape diagnostics.** `ErrorCode` covers ambiguous URL contexts, bad HTML, branch-end mismatches, non-text end contexts, missing templates, output-context failures, partial JS escapes/charsets, range re-entry, slash ambiguity, and predefined-escaper misuse. Some have `Node`/line; some do not. — [error.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/error.go#L36-L232); local probe **(confirmed)**
- **`html/template` does not check generic tag balance.** `<div>` alone parses/escapes without error because a fragment can end in text context; `ErrEndContext` catches ending inside a non-text context (e.g. unclosed attribute quote), not unclosed optional/block tags. A naive "unclosed tag" diagnostic would false-positive on HTML's optional end tags. — [escape.go `escapeTemplate`](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go#L24-L31); local probe `<div>` produced no error **(confirmed)**
- **`html/template` does not validate JS/CSS syntax.** It tracks JS/CSS lexical contexts but does not parse the languages. JS/CSS syntax diagnostics require external parsers. — [js.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/js.go); [css.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/css.go) **(confirmed)**
- **`html/template`'s security model assumes trusted template authors.** It protects against untrusted *data*, not malicious templates; `template.HTML`/`JS`/`URL`/`CSS` explicitly bypass escaping and are documented as security risks. A language server can warn, but cannot make an untrusted template safe. — [pkg.go.dev/html/template](https://pkg.go.dev/html/template); [content.go safe types](https://github.com/golang/go/blob/go1.27.5/src/html/template/content.go#L13-L94) **(confirmed)**
- **gopls diagnostics are intentionally minimal.** It reports only parse errors (one per file), suppresses missing-function errors, and has no undefined-template/field/function/HTML/CSS/JS checks. — [gopls docs](https://go.dev/gopls/features/templates); [implementations.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/template/implementations.go#L23-L94) **(confirmed)**

### Inferences

- **Diagnostic priority table:**

  | Diagnostic | Source of truth | Confidence | Policy |
  |---|---|---|---|
  | Template parse error / unexpected EOF | tolerant parser | High | Error; precise span; multiple per file |
  | Undefined template name | set model + invocation graph | High when set complete | Error; suppress if dynamic `AddParseTree`/unknown set |
  | Undefined function | FuncMap index + built-ins | High when FuncMap complete | Error; suppress if dynamic map/unknown |
  | Missing struct field | `go/types` concrete dot | High | Error/warning; only concrete types |
  | Missing method / wrong receiver | `go/types` method set | High | Error/warning; respect pointer/addressability |
  | Wrong argument count | `types.Signature` | High | Error; variadic-aware |
  | Return arity/signature invalid | `types.Signature` | High | Error at FuncMap registration or call |
  | `html/template` context/escape error | stdlib escape or fork | High | Error; use `ErrorCode`; map `Node` when present |
  | Predefined escaper misuse | stdlib escape | High | Error; explain `html`/`urlquery` restrictions |
  | Unclosed HTML tag | HTML parser + conservative rules | Medium/low | Warning only for definitely unclosed constructs; avoid optional-end-tag false positives |
  | Unclosed attribute quote/comment/script | context state machine | High | Error; `ErrEndContext`/`ErrBadHTML` |
  | CSS syntax error | CSS parser on masked region | Medium | Warning; suppress with template actions/control flow |
  | JS syntax error | JS parser on masked region | Medium | Warning; suppress fragments/control flow |
  | Safe-type misuse (`template.HTML` etc.) | type info + context | Medium | Warning/info; explain trust boundary |
  | Constant dangerous URL (`javascript:`) | constant data + URL context | Medium | Warning; runtime `ZgotmplZ` only for dynamic values |
  | Duplicate template definition/override | set parse order | High (but Go semantics last-wins) | Info, not error |
  | Dynamic name/function/data | analysis limits | Low | Suppress; show "unknown" in hover/completion |

  **(inference)**
- **Position strategy:** use a tolerant parser with byte spans for parse/semantic diagnostics; use `html/template.Error.Node` when available; for errors with no node, map the error description/state to the nearest action/tag if possible, otherwise report at the start of the template. Convert byte offsets to UTF-16 LSP positions, handling CRLF and non-ASCII. **(inference)**
- **Set-aware deduplication:** the same file can be parsed into several sets; a parse error should be reported once per file, but a name/type error may be set-specific. Deduplicate by `(URI, range, code, message)` and include related information for the set/execution site. **(inference)**
- **Security diagnostics should distinguish static from dynamic:** flag a constant `javascript:` URL in a URL attribute, but do not flag an arbitrary `string` that might be safe at runtime; for `template.URL`/`template.HTML`/`template.JS` conversions from untrusted values, warn only when the source is statically identifiable. Full taint analysis is out of scope for v1. **(inference)**
- **Quick fixes worth considering:** insert missing `{{end}}`, define a missing template stub, add a missing FuncMap entry, add `missingkey=zero`, replace a predefined escaper with a contextual one or remove it, add a type hint for unknown dot. **(inference)**

### Gaps

- No reliable static way to detect generic unclosed HTML tags because HTML permits optional end tags and fragments; false positives are likely.
- JS/CSS in templates is often split by control actions; parsing masked fragments can produce false syntax errors. No standard approach was found.
- `html/template` errors without `Node`/line require heuristics; exact source mapping is not exposed.
- Security taint analysis for `template.HTML`/`URL`/`JS` conversions is not provided by stdlib; no mature Go taint analyzer for this specific problem was identified.
- No user study on which diagnostics developers find useful vs. noisy.

## 9. Relevant Go libraries: HTML/CSS/JS parsing, maturity, licensing

### Takeaway

There is no single pure-Go library that parses mixed Go-template + HTML + CSS + JS with source spans and error recovery. The practical stack is: stdlib template parser for actions, `x/net/html` or `tdewolff/parse` for HTML structure, `tdewolff/parse`/`gorilla/css` for CSS, and `goja`/`esbuild`/`tdewolff/parse` for JS; tree-sitter is the best error-tolerant CST option but adds CGo/build complexity. All recommended core libraries are permissively licensed. **(confirmed for APIs/licenses; inference for stack choice)**

### Cited Findings

#### HTML

- **`golang.org/x/net/html` (v0.65.0, BSD-3):** HTML5 tokenizer and tree parser (`Tokenizer`, `Parse`, `ParseFragment`, `Render`). The tokenizer exposes `Next`, `Token`, `Raw`, `Text`, `TagName`, `TagAttr`; it has **no source-offset API** and the parsed `Node` tree has no positions. Offsets can be reconstructed by accumulating `len(Raw())` for tokens. It is not template-aware; `{{...}}` actions must be masked before tokenizing to avoid action contents affecting HTML structure. — [pkg.go.dev/golang.org/x/net/html](https://pkg.go.dev/golang.org/x/net/html); [token.go](https://github.com/golang/net/blob/master/html/token.go) **(confirmed for API; offset reconstruction is inference)**
- **`github.com/tdewolff/parse/v2/html` (v2.25.0, MIT):** streaming HTML5 lexer with `ErrorToken`, `CommentToken`, `DoctypeToken`, `StartTagToken`, `StartTagCloseToken`, `StartTagVoidToken`, `EndTagToken`, `AttributeToken`, `TextToken`, `SVGToken`, `MathToken`, `XMLToken`, `TemplateToken`. It has a dedicated `NewTemplateLexer(r, html.GoTemplate)` that understands `{{`/`}}` and marks tokens with `HasTemplate()`. It is a lexer, not a tree parser; it does not build an element stack or validate nesting. — [pkg.go.dev/github.com/tdewolff/parse/v2/html](https://pkg.go.dev/github.com/tdewolff/parse/v2/html); [html/lex.go](https://github.com/tdewolff/parse/blob/master/html/lex.go#L65-L99) **(confirmed)**
- **Tree-sitter HTML grammar:** error-tolerant CST with byte ranges; good for incomplete markup and editor syntax highlighting; requires tree-sitter runtime/CGo (or purego loading) and grammar maintenance. — [tree-sitter-html](https://github.com/tree-sitter/tree-sitter-html); [go-tree-sitter](https://github.com/tree-sitter/go-tree-sitter) **(confirmed for grammar; build caveat confirmed by binding source/README)**

#### CSS

- **`github.com/tdewolff/parse/v2/css` (v2.25.0, MIT):** streaming CSS3 lexer/parser. `css.NewParser(input, isInline)` returns grammar units (`CommentGrammar`, `AtRuleGrammar`, `BeginAtRuleGrammar`, `EndAtRuleGrammar`, `QualifiedRuleGrammar`, `BeginRulesetGrammar`, `EndRulesetGrammar`, `DeclarationGrammar`, `TokenGrammar`, `CustomPropertyGrammar`, `ErrorGrammar`), with `Offset()` for the current grammar and `Err()` for errors. It exposes a streaming grammar API rather than an exported full AST. `isInline` supports `style="..."` parsing. — [pkg.go.dev/github.com/tdewolff/parse/v2/css](https://pkg.go.dev/github.com/tdewolff/parse/v2/css); [css/parse.go](https://github.com/tdewolff/parse/blob/master/css/parse.go) **(confirmed)**
- **`github.com/gorilla/css` (v1.0.1, BSD-3):** CSS3 scanner with tokens carrying `Line` and `Column`; it normalizes newlines and reports unclosed strings/comments as `TokenError`. Scanner only, no AST. — [pkg.go.dev/github.com/gorilla/css/scanner](https://pkg.go.dev/github.com/gorilla/css/scanner); [scanner.go](https://github.com/gorilla/css/blob/master/scanner/scanner.go#L24-L60) **(confirmed)**
- **`github.com/aymerick/douceur` (v0.2.0, MIT):** CSS parser producing `css.Stylesheet`/`Declaration`; very old (2015) and low maintenance. Usable if an AST is required, but not a good core dependency. — [pkg.go.dev/github.com/aymerick/douceur/parser](https://pkg.go.dev/github.com/aymerick/douceur/parser) **(confirmed for version/license; maturity is inference)**
- **Tree-sitter CSS grammar:** error-tolerant CST; same CGo/toolchain caveats. — [tree-sitter-css](https://github.com/tree-sitter/tree-sitter-css)

#### JavaScript

- **`github.com/dop251/goja` (pseudo-version 2026-12-13, MIT):** pure-Go ECMAScript 5.1 implementation with "most of ES6" work-in-progress. `parser.ParseFile(fset, filename, src, mode)` returns an AST; `ast.Node` has `Idx0()`/`Idx1()` byte positions. Good for JS syntax/AST and scope analysis on ES5-era code; not a full modern JS/TS/JSX parser. — [pkg.go.dev/github.com/dop251/goja/parser#ParseFile](https://pkg.go.dev/github.com/dop251/goja/parser#ParseFile); [goja README](https://github.com/dop251/goja); [ast node positions](https://github.com/dop251/goja/blob/master/ast/node.go#L43-L45) **(confirmed)**
- **`github.com/evanw/esbuild` (v0.28.2, MIT):** pure-Go JS/TS/JSX parser/transform. Public API `api.Transform` returns `Errors []Message`/`Warnings` with `Location{Line, Column, Length}` (line 1-based, column 0-based bytes). It is fast and modern, but the parser/AST packages are internal; there is no public AST. Good for syntax diagnostics, not semantic template analysis. — [pkg.go.dev/github.com/evanw/esbuild/pkg/api#Transform](https://pkg.go.dev/github.com/evanw/esbuild/pkg/api#Transform); [api.go Location](https://github.com/evanw/esbuild/blob/master/pkg/api/api.go#L193-L201) **(confirmed)**
- **`github.com/tdewolff/parse/v2/js` (v2.25.0, MIT):** ECMAScript 2020 lexer and parser (`js.Parse` returns `*js.AST`, `Options{Inline: true}` for expression/statement fragments). The AST has no obvious source-position fields; use the lexer's `parse.Input` offset tracking or error positions for diagnostics. — [pkg.go.dev/github.com/tdewolff/parse/v2/js](https://pkg.go.dev/github.com/tdewolff/parse/v2/js); [js/parse.go](https://github.com/tdewolff/parse/blob/master/js/parse.go#L42-L120) **(confirmed for API; absence of positions is an inspection result)**
- **Tree-sitter JavaScript grammar:** error-tolerant CST with byte ranges; modern syntax coverage depends on grammar version; CGo/build caveat. — [tree-sitter-javascript](https://github.com/tree-sitter/tree-sitter-javascript)

#### Go-template-specific parsers/formatters

- **`text/template/parse`:** the canonical Go-template AST; see Section 1. BSD-3. — [pkg.go.dev](https://pkg.go.dev/text/template/parse)
- **`github.com/ngalaiko/tree-sitter-go-template` (MIT):** tree-sitter grammar for Go templates, including actions, pipelines, variables, `define`/`block`/`template`, and a Helm dialect. Text outside actions is opaque (`text` nodes); HTML/CSS/JS are not parsed. The author has stopped maintaining it; helm-ls uses it (or a fork). 143 stars, 35 forks; last activity not verified. — [GitHub](https://github.com/ngalaiko/tree-sitter-go-template) **(confirmed for grammar/README; maintenance status is the author's statement)**
- **`github.com/gohugoio/gotmplfmt` (v0.5.0, BSD-3):** Go-native HTML-template formatter; see Section 7. Internal packages; CLI. — [GitHub](https://github.com/gohugoio/gotmplfmt)
- **`github.com/a-h/templ` (v0.3.1118, MIT):** templ DSL parser/CST/formatter/LSP; not Go-template syntax, but the best Go-native reference for a CST with positions, partial ASTs on error, and a `Write`-based formatter. Uses Prettier for JS/CSS/attribute formatting. — [pkg.go.dev](https://pkg.go.dev/github.com/a-h/templ/parser/v2); [GitHub](https://github.com/a-h/templ) **(confirmed)**
- **`github.com/miekg/gotmplfmt` (GPL-3):** Go HTML template formatter; license is incompatible with a permissive LSP. — [GitHub](https://github.com/miekg/gotmplfmt) **(confirmed)**

### Inferences

- **Recommended parsing stack:**
  - **Template actions:** stdlib `text/template/parse` (valid docs) + custom tolerant lexer/recovery layer, or a fork with spans/trim preservation.
  - **HTML structure:** `tdewolff/parse/v2/html` with `NewTemplateLexer` for template-aware tokenization, or `x/net/html` on a masked buffer for full HTML5 tree construction. For error-tolerant highlighting/folding, tree-sitter HTML is an alternative.
  - **CSS:** `tdewolff/parse/v2/css` for syntax/grammar units (with `isInline` for style attributes); `gorilla/css` if token positions are needed; `douceur` only if a full AST is essential and the age is acceptable.
  - **JS:** `goja/parser` for ES5-ish AST/semantic analysis; `esbuild` for modern syntax diagnostics; `tdewolff/parse/v2/js` for a pure-Go modern-ish parser without positions; tree-sitter JS for error-tolerant CST.
  - **Mixed-language editor features:** tree-sitter with injections is the most natural fit for highlighting/folding/error recovery, but it does not provide Go types; keep `go/types` as the semantic layer.
  **(inference)**
- **Masking strategy for host-language parsers:** first identify template action spans with a template lexer (respecting strings/raw strings/comments). Replace each action with a same-length placeholder that preserves newlines and does not break the host grammar (e.g., spaces in HTML text, `x`/`0`/`null` in JS expressions, `x` in CSS values, `""` in strings). Parse the masked buffer; map offsets back; parse actions separately with the template parser. This preserves byte offsets and avoids actions changing HTML/CSS/JS structure. **(inference)**
- **For diagnostics, prefer parsers with error recovery and positions:** tree-sitter > tdewolff/x-net tokenizers > stdlib parse for broken input. For semantic analysis, prefer the stdlib AST + `go/types` because it matches Go's actual semantics. **(inference)**
- **CGo policy:** if the LSP must be a single static binary with no C toolchain, avoid tree-sitter as a hard dependency; use it optionally/build-tagged, or use pure-Go tokenizers/parsers. `goja` and `esbuild` are pure Go; `x/net/html` and `tdewolff` are pure Go. **(inference)**

### Gaps

- No comprehensive benchmark of these libraries on template-heavy HTML/CSS/JS, including error recovery/positions.
- Tree-sitter Go-template grammar is unmaintained and treats text as opaque; no grammar combining Go templates + HTML + CSS + JS with injections was found to be mature.
- `x/net/html` has no source positions; offset reconstruction via `Raw()` is an inference that needs testing with entities, raw text, and malformed input.
- `tdewolff` CSS/JS APIs are streaming/AST-specific and not a uniform CST; no position guarantees for all tokens.
- `esbuild` has no public AST; `goja` is ES5.1+ and may reject modern syntax; `tdewolff` JS AST lacks obvious positions.
- `douceur` is stale; `gorilla/css` is scanner-only.
- Licensing of individual tree-sitter grammars should be checked per grammar; the Go binding and core are MIT, the Go-template grammar is MIT.

### Source/version notes and additional gaps

- All Go source citations use the `go1.27.5` tag, matching the current pkg.go.dev docs (published 2026-12-08); the local toolchain was go1.27.4. There may be minor differences between 1.27.4 and 1.27.5.
- gopls citations use the `gopls/v0.25.0` tag (2026-12-04). gopls internals change frequently; line numbers may drift on master.
- gopls's public template docs are stale in at least one place: Hover is listed as TODO but implemented in v0.25.0 source. Do not treat the docs as a complete feature list.
- No public API or official documentation was found for `html/template` contexts/escape analysis; the internals were inspected from source, and the public-API workaround is an inference.
- No official Go template formatter or style guide was found. `gotmplfmt` is a community/Hugo project; its README describes it as focused on overall structure and explicitly not formatting script/style.
- No empirical benchmark or user study was found for semantic template LSP features, dot-type inference accuracy, or formatter safety. The hard cases (dynamic data, dynamic FuncMaps, dynamic template names, build tags, cross-package sets) are fundamentally undecidable in general; any implementation must define suppression/degradation policies.
