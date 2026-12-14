# Build one server, split the runtime

**Build model B+: one editor-facing Node/TypeScript language server in the Volar style, one native Go semantic helper, and gopls as a sibling for ordinary Go files.** This is the only architecture that satisfies the four fixed decisions at once: full HTML/CSS/JavaScript IntelliSense at launch, genuine complementarity with gopls, an editor-agnostic protocol surface, and a Neovim-first installation path. The editor sees one client per template buffer; Volar owns the virtual HTML/CSS/TypeScript documents and source maps, while the Go helper owns template actions, sets, FuncMaps, dot types, and escaping that gopls cannot provide. **A single Go binary is not achievable for this v1 without bundling a JavaScript runtime and still shipping gopls separately**, so single-binary is a scope trade-off, not an architecture option. The estimated cost is **34–50 engineer-weeks**, with the Go helper and source-map correctness as the hard parts.

## 1. Build B+, not a bigger gopls

The recommendation is unambiguous. The client-facing process is a **Node/TypeScript LSP server** built on Volar's virtual-code and service-plugin model. It owns the host document, region tree, virtual HTML/CSS/TypeScript documents, source maps, request routing, diagnostics, and formatting, using `volar-service-html`, `volar-service-css`, and `volar-service-typescript` ([Astro language-server package.json](https://github.com/withastro/language-tools/blob/main/packages/language-server/package.json); [Volar services](https://volarjs.dev/reference/services)). A **native Go helper** runs as a child process and speaks a small JSON-RPC protocol, not LSP. It loads Go packages with `go/packages`, resolves types with `go/types`, parses actions with `text/template/parse` plus a tolerant scanner, builds template sets from Go call sites, infers dot types, resolves FuncMaps, and runs a forked escaping analysis. **gopls remains the editor's Go language server for `.go` files only**; it is not attached to template buffers and is not proxied as the template backend.

The split follows the language boundary. Node is right for web languages because the mature implementations are TypeScript libraries and full JavaScript type checking means the TypeScript language service. Go is right for template semantics because `go/packages`, `go/types`, and `text/template` have no faithful TypeScript equivalents, and template discovery is fundamentally an analysis of Go call sites.

```text
Neovim / VS Code / Helix / Eglot
              │  one LSP client for template buffers
              ▼
   gohtml-lsp editor server (Node/TypeScript, Volar)
   ├── document store: snapshots, versions, line index, UTF-16 boundary
   ├── Go-template language plugin: root VirtualCode + embeddedCodes
   ├── region tree + routing: actions, HTML, CSS, JS/TS, JSON
   ├── Volar services: HTML, CSS, TypeScript, (Emmet/Prettier optional)
   ├── diagnostic aggregation, dedupe, formatting owner
   └── helper client (JSON-RPC/stdio)
              │
              ▼
   gohtml-go-helper (native Go, not an LSP server)
   ├── go/packages + go/types project index
   ├── template scanner/parser, template sets, call graph
   ├── dot-type inference, FuncMap/builtin resolution
   ├── contextual-escaping analysis (BSD fork of html/template)
   └── conservative template formatter

   gopls (sibling, editor-managed) ── only .go, go.mod, go.work
```

The four fixed decisions settle the rest: B+ is not a gopls proxy, not a multi-client setup, and not a gopls fork. It uses the editor's gopls for `.go`, the helper for template semantics, and Volar for web languages. The earlier research note recommended model E, a Go core with embedded HTML/CSS and basic JavaScript, explicitly conditioned on JavaScript being secondary; that section supersedes E once full JavaScript type checking is a launch requirement. **E′—a Go core with embedded HTML/CSS plus a Node TypeScript sidecar—still needs Node, still rebuilds mature HTML/CSS, and costs more for a lower web ceiling.** It is the fallback only if a Go-owned core is strategic, not because it is cheaper.

What would change the recommendation is narrow. If a single Go binary were non-negotiable and JavaScript were cut to syntax and basic completion, E′ becomes coherent and v1 must be renegotiated. If Go-owned process isolation were mandatory, C becomes defensible. If gopls's syntactic template features were declared sufficient, plain B is cheaper. None holds here.

## 2. gopls stops where the template begins

gopls has first-class but deliberately shallow Go-template support. It recognizes configured extensions, parses the whole file with `text/template`, and offers completion, definition, references, and parse-error diagnostics **inside `{{ ... }}` only** ([gopls template support](https://go.dev/gopls/features/templates)). Its template package imports `text/template/parse`, not `html/template`, and does not use `go/types` ([gopls parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go); [gopls completion.go](https://github.com/golang/tools/blob/master/gopls/internal/template/completion.go)). Each file is parsed independently into one global pool: there is no template-set identity, package association, parse order, or override model. Completion matches symbols seen anywhere in the workspace; definition searches only template variables and names; missing functions are stubbed; diagnostics are one parse error per file, often mapped to a whole line; formatting is a no-op ([gopls format.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/server/format.go#L19-L38)).

The consequence is precise: **gopls can tell you that `{{if}}` is malformed; it cannot tell you that `.User.Name` is invalid for the `PageData` passed at the execution site, that `{{template "missing"}}` has no definition in this set, that `formatDate` is not in the FuncMap registered for this template, or that an action sits in an ambiguous URL context.** Those are the features that make a template language server worth building, and they all require a semantic model gopls does not have.

| Responsibility | gopls | New server | Go helper |
|---|---|---|---|
| Ordinary `.go` files | **Owner**: type checking, completion, references, refactors, diagnostics | None | None |
| Template action syntax | Partial: parse errors, global symbols | **Owner**: routing, diagnostics, features | **Owner**: tolerant parse, spans, graph |
| Template sets and call sites | None | **Owner**: project model presentation | **Owner**: `go/packages` + AST analysis |
| Dot types, FuncMaps, escaping | None; dummy function stubs | None | **Owner**: `go/types` + inference + fork |
| HTML/CSS/JS | None | **Owner**: Volar services | None |
| Formatting and navigation | Formatting none; navigation template-scoped only | **Owner**: one whole-document edit | **Owner**: formatter, `types.Object` positions |

"Complement" means division of responsibility, not wrapping. gopls stays the authority for Go packages and ordinary Go editing; the helper independently loads the same packages for template questions. That duplicates some Go loading, but gopls exposes no "type at this action" request, its internals cannot be imported, and its design document says extending it means modifying it ([gopls design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md); [gopls module](https://pkg.go.dev/golang.org/x/tools/gopls@v0.25.0)). A gopls child would still not solve dot types.

One limitation is explicit: **renaming a Go struct field from the Go side will not update template references in v1.** gopls owns Go rename and knows nothing about templates; the helper can find template occurrences, but gopls's rename does not invoke it. V1 renames template names and variables from the template side; Go-field rename across templates is a v1.1 code action or a documented limitation. This is the price of complementarity, smaller than replacing gopls.

## 3. Requirements: one document, four languages, one owner

The requirements are organized by region because the architecture is a routing problem as much as a parsing problem. "Full HTML/CSS/JS IntelliSense" here means completion, hover, diagnostics, symbols, folding, formatting, and navigation inside HTML, CSS, and JavaScript, with **TypeScript language-service completion and type checking for `<script>` and event-handler code**. It does not mean project-wide TypeScript refactors, cross-file TS rename, or full `tsc` build semantics for arbitrary inline scripts; those are v1.1 or later.

| Region / language | V1 must have | Owner | Notes |
|---|---|---|---|
| Template actions | Parse diagnostics with spans; completion for keywords, variables, functions, template names; hover; definition/references for templates and variables; rename of template names/variables; folding; symbols | Go helper, routed by editor server | Tolerant parser; `SkipFuncCheck`; custom delimiters |
| Template semantics | Template graph across files; set membership; parse order/overrides; FuncMap signatures; built-ins; dot-type inference from execution sites; undefined template/function diagnostics | Go helper | The main differentiator |
| Contextual escaping | `html/template` context/escape diagnostics, including ambiguous branches, bad HTML context, missing templates, unsafe JS interpolation, typed safe strings | Go helper, forked analyzer | No template execution |
| HTML | Tag/attribute/value completion; hover docs; syntax/nesting diagnostics; document symbols; folding; formatting; document links; optional linked editing | Volar HTML service | Actions masked; branch-aware suppression |
| CSS | Property/value/selector completion; hover; diagnostics; colors; rename; folding; formatting; links | Volar CSS service | `<style>` and `style=`; actions placeholdered |
| JavaScript/TypeScript | Completion; hover; signature help; diagnostics/type checking; definition/references/rename within the script region; folding; formatting | Volar TypeScript service | Virtual TS/JS file per script; DOM lib; project `tsconfig` when available |
| Cross-cutting | One diagnostic publisher; merged symbols/folding; code actions; pull diagnostics capability-gated; workspace symbols later | Editor server | Dedupe, priority, source labels |

The non-functional requirements are as important as the feature list because they determine whether the server feels native in Neovim.

| Requirement | Target (estimate unless cited) | Rationale |
|---|---|---|
| Startup | Server ready in <1 s; helper and gopls lazy | Do not block `initialize` on indexing |
| Completion latency | p95 <150 ms typical, <300 ms large; never block the JSON-RPC loop | gopls treats 100 ms as a budget and >200 ms as noticeable ([gopls settings](https://go.dev/gopls/settings)) |
| Diagnostics | First syntax pass <300 ms; semantic pass debounced 300–500 ms | Neovim debounces changes 150 ms by default |
| Memory | <500 MB typical with TypeScript service and helper; <1 GB large TS project | TypeScript servers can reach 1–2 GB in large repos ([typescript-language-server issue #472](https://github.com/typescript-language-server/typescript-language-server/issues/472)) |
| Editor portability | LSP 3.17 baseline; 3.18 capability-gated; UTF-16 mandatory | VS Code only accepts UTF-16; Eglot/Helix/Neovim offer it |
| Installation | npm/Mason server, platform helper binary, optional `go install`; gopls separate | No Go toolchain for web features; Go semantics need `go` |
| Licensing | BSD/MIT code; legal review of web data | Data provenance is not automatic |
| Security | No template execution; no project-local binaries by default; pinned TypeScript; workspace trust guidance | Template functions can execute arbitrary code |

The fixed user decisions are constraints: **gopls is complemented, runtime is chosen here, v1 includes full HTML/CSS/JS with real JS type checking, and template associations are inferred from Go code with config overrides.** Assumptions are a team fluent in TypeScript/Volar and Go, Node LTS acceptable, Go 1.25+/Neovim 0.11+ as the floor, and BSD/MIT dependencies with a legal review of web data.

**Evidence conventions used throughout:** "confirmed" means supported by the cited protocol, source, or documentation; "inference" means a design judgment from those facts; "estimate" means an engineering estimate in engineer-weeks for one senior engineer, including tests and documentation, with roughly ±50% uncertainty. Version snapshot: LSP 3.18, Go 1.27.x documentation, gopls v0.25.0, Neovim 0.13 current with 0.11 as baseline, Volar and the VS Code language services as of December 2026.

## 4. Prior art: copy the graph, not the runtime

The prior art splits into two classes. **Document-graph implementations** show how to compose embedded languages: Volar, Vue, Astro, Svelte, templ. **Language-service implementations** show what good features look like: gopls, the VS Code HTML/CSS services, TypeScript, SuperHTML. The recommendation borrows the first class's architecture and the second class's services, without adopting their runtimes wholesale.

| Project | Runtime / architecture | Lesson for this project |
|---|---|---|
| templ | Go binary; own parser/generator; gopls proxy with bidirectional source maps; Prettier for script/style | Proves source-mapped proxying works for generated Go; `html/template` has no generated Go to proxy; single binary still drags in Node for web formatting |
| SuperHTML | Zig native HTML LSP; strict HTML validation; WASM build; syntax-only templated HTML | Native binary and strict HTML validation are valued; generic HTML validation false-positives on templates; no Go semantics or embedded CSS/JS |
| Volar / Vue | TypeScript; `VirtualCode`, `embeddedCodes`, bidirectional source maps, service plugins | The proven model for embedded web languages; TypeScript-centric; use it for the editor-facing server |
| VS Code HTML/CSS services | TypeScript/Node libraries; MIT | Feature bar and reusable services; no Go port; Node dependency |
| otter.nvim | Lua; hidden buffers and client-side request forwarding | Client-side virtualization works but has freshness, formatting, and single-file limits; server-side graph is cleaner |
| tree-sitter `gotmpl` | C/Rust grammar; opaque text outside actions; injections only in `html`/`js` string arguments | Good highlighting, not semantics; grammar is narrow and the Go-template grammar is unmaintained |

The strongest lesson is from Volar. A `VirtualCode` has a snapshot, mappings, optional `embeddedCodes`, and feature flags on mappings; its source map returns all matching ranges and can filter features ([Volar language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts); [Volar source-map README](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md)). That is the shape needed here: a root template virtual code, an HTML embedded code with actions masked, CSS codes per `<style>`/`style=`, and TypeScript codes per `<script>`/`on*=`. Astro's server composes the same Volar stack with HTML, CSS, TypeScript, Emmet, and Prettier services, which is the exact stack B+ proposes; Svelte's language tools prove the Node/TypeScript virtual-code path without Volar ([Astro language-server package.json](https://github.com/withastro/language-tools/blob/main/packages/language-server/package.json); [Svelte language tools](https://github.com/sveltejs/language-tools)).

templ and SuperHTML mark the two limits. templ proves a single Go binary can proxy gopls through a source map, but it generates Go, so it has a real Go file to proxy; `html/template` does not compile to Go, and templ still delegates script/style formatting to Prettier and tells users to attach separate HTML/Tailwind LSPs ([templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go); [templ IDE support](https://templ.guide/developer-tools/ide-support/); [templ ADR 0002](https://github.com/a-h/templ/blob/main/docs/adr/0002-prettier-attribute-formatting.md)). SuperHTML proves a focused native HTML LSP can ship as a binary or WASM and that users value real HTML errors, but its templated mode is syntax-only and has no Go template semantics, CSS, or JavaScript ([SuperHTML](https://github.com/kristoff-it/superhtml)). A Go reimplementation of the VS Code HTML/CSS services would be multi-year work with a lower ceiling.

otter.nvim is the cautionary tale for client-side virtualization: hidden buffers, blank lines, single-file mode, autocommand-driven diagnostics, and formatting difficulties; columns are not preserved for inline constructs ([otter.nvim](https://github.com/jmbuhr/otter.nvim)). A server-side graph avoids those failures. Tree-sitter is excellent for highlighting and incomplete code, but its Go-template grammar treats text outside actions as opaque, has no HTML/CSS/JS grammar, and adds CGo/build complexity ([tree-sitter-go-template](https://github.com/ngalaiko/tree-sitter-go-template); [tree-sitter Go binding](https://github.com/tree-sitter/go-tree-sitter)). **Tree-sitter is not a dependency of the semantic path.** Neovim users keep it for highlighting; the server uses Volar/TypeScript for web syntax and a custom tolerant Go scanner for actions.

## 5. Hard constraints force one client-facing server

The decisive constraint is the protocol's document model. **LSP 3.18 has no embedded-language abstraction.** A `TextDocumentItem` carries exactly one `languageId`; a `DocumentSelector` matches language, scheme, or glob, not a region; static capabilities cannot declare a document selector ([LSP 3.18 TextDocumentItem](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentItem); [DocumentFilter](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#documentFilter)). `workspace/textDocumentContent` fetches content; it is not a virtual-document mechanism ([LSP 3.18 textDocumentContent](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent)). A Neovim maintainer states it directly: LSP is project-centric and "language injection is simply not a thing" in the protocol ([Neovim issue #26783](https://github.com/neovim/neovim/issues/26783)).

The client-side consequences are severe. **Eglot supports one LSP server per buffer**; its manual says multiple servers "are not directly supported by Eglot's architecture" and recommends an external multiplexer such as `rass` ([Eglot multi-server support](https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html)). Neovim can attach multiple clients, but completion and code actions are merged, diagnostics are kept per client with no cross-client dedupe, formatting runs every matching client sequentially, rename tries clients until one succeeds, and semantic tokens are per client ([Neovim `buf.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L703-L758); [Neovim `diagnostic.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231)). VS Code selects one formatting provider and aggregates diagnostics from separate collections; Helix merges some features but orders others by array position ([Helix languages](https://docs.helix-editor.com/languages.html)).

| Editor | Multiple servers per buffer | Formatting behavior | Diagnostics behavior | Position encoding |
|---|---|---|---|---|
| Neovim 0.13 | Yes | All matching clients sequentially | Per-client namespaces; no dedupe | Offers UTF-8, UTF-16, UTF-32 |
| VS Code | Yes | One provider selected by score | Separate collections; push/pull can double-report | UTF-16 only |
| Eglot | **No**; external `rass` required | One server | One server | Offers UTF-32, UTF-8, UTF-16 |

**A product that requires users to assemble gopls + HTML + CSS + TypeScript clients is not editor-agnostic.** Eglot users need `rass`; Neovim users get duplicate diagnostics, multiple formatters, and nondeterministic rename, and one server cannot fix another's output. The only portable design is **one client-facing server that owns the template buffer**, with optional internal child processes hidden behind it. That is Volar's model, and it is why B+ uses it.

UTF-16 is the second hard boundary. LSP positions are UTF-16 code units by default; UTF-16 is mandatory, and VS Code accepts only UTF-16 ([LSP Position](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#position); [vscode-languageclient](https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/client.ts#L2180)). Neovim prefers UTF-8 but offers UTF-16, so selecting UTF-16 works everywhere and matches Volar/TypeScript offsets ([Neovim protocol.lua](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L360-L364)). The recommendation is **UTF-16 for v1**, byte offsets inside the helper, and conversion at the helper boundary; UTF-8 negotiation can follow if profiling justifies it.

The Go-side constraints reinforce the split. gopls is not extensible; its internals are not importable; its template support is syntactic and global. `text/template/parse` exposes start byte positions only, no end positions, no error recovery, no incremental parsing, and its `String()` method drops trim markers and comments ([text/template/parse](https://pkg.go.dev/text/template/parse); [parse node.go](https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go)). `html/template`'s context state machine and escaper are unexported; the public API exposes `Error`/`ErrorCode` and a rewritten tree after execution, but no "context at this action" query ([html/template](https://pkg.go.dev/html/template); [escape.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go)). A server needs its own spans, graph, and context analysis; the stdlib is a syntax source, not an IDE API.

The web-side constraints point the same way. The mature HTML/CSS services are MIT-licensed TypeScript libraries, and `typescript-language-server` exists because `tsserver` is not LSP ([vscode-html-languageservice](https://github.com/microsoft/vscode-html-languageservice); [vscode-css-languageservice](https://github.com/microsoft/vscode-css-languageservice); [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server)). None links into a Go binary. Volar already solves in-process composition and source maps for this class of problem, so **the runtime choice follows from the v1 JavaScript requirement plus the single-client constraint**, not from a language preference.

## 6. Options A-E: B+ wins on the fixed constraints

Five architecture families were evaluated, plus the revised B+ and the Go-core-with-Node-sidecar variant E′. The table compares them on the dimensions that the user decisions make non-negotiable.

| Option | Web IntelliSense | Template/Go semantics | Single binary | V1 effort (estimate) | Verdict |
|---|---|---|---|---|---|
| **A. Pure Go monolith** | Reimplemented HTML/CSS; JS tokenizer/basic only | Best control; own parser | Yes | 45–65 weeks | Fails full JS v1 |
| **B. Node/Volar + gopls sibling** | Full via Volar services | gopls syntactic only; no dot types/FuncMaps | No | 30–42 weeks | Web excellent, template semantics insufficient |
| **B+. Node/Volar + native Go helper + gopls sibling** | Full via Volar services | Helper owns `go/packages`/`go/types`/template graph | No | 34–50 weeks | **Recommended** |
| **C. Orchestrator + child HTML/CSS/JS servers + gopls** | Full via children | Helper or gopls + proxy | No | 50–70 weeks | Highest ceiling; packaging/proxy burden |
| **D. gopls satellite or fork** | None or thin HTML/CSS | gopls syntactic; fork unsustainable | Satellite yes | 6–10 thin; 18–28 with HTML/CSS; 100+ fork | Cannot meet brief |
| **E′. Go core + embedded HTML/CSS + Node TS sidecar** | Lower than Volar unless near-VS Code reimplementation | Go core owns semantics | Core yes; full no | 45–65 weeks | Still needs Node; worse web ceiling |

**A is a tar pit for this brief.** SuperHTML shows a focused native HTML LSP can be good, but it also shows the scope: HTML validation and formatting, no embedded CSS/JS, and templated HTML only in syntax mode. Reimplementing the VS Code HTML/CSS services in Go would consume the v1 budget before JavaScript, and A's JS ceiling is tokenizer-level.

**B is the right web architecture with the wrong template backend.** It gets HTML/CSS/TypeScript from Volar in one process, but if gopls is the only backend, dot types, FuncMaps, template sets, escaping, and formatting remain missing. **B+ adds the missing helper:** one editor-facing process, one native Go child, and the editor's gopls sibling. It has fewer moving parts than C and a higher web ceiling than E′.

**C has the highest theoretical ceiling and the worst integration cost.** It needs a supervisor for child HTML/CSS/JS servers: configuration, capabilities, positions/URIs, diagnostics, cancellation, progress, restarts. LSP has no multiplexing layer, and child servers do not understand template actions, so each needs a masked document. `rass` proves it is possible but needs per-server message hooks and stale-diagnostic handling ([rass](https://github.com/joaotavora/rassumfrassum)). **D cannot meet the brief:** a gopls satellite inherits syntactic-only templates, and a fork inherits internal churn.

**E′ is the honest single-binary compromise, and it still fails full JS without Node.** A Go core can own template semantics and a good-enough HTML/CSS subset, but that subset lags the VS Code services unless the team rebuilds them. Adding a Node TypeScript sidecar gets JavaScript back, but now there are two mapping stacks, two runtimes, and the same Node dependency as B+, with a lower web ceiling. If E′ spawns the VS Code servers instead of reimplementing them, it becomes C with a Go supervisor.

The single-binary question deserves a direct answer. **A single Go binary is not achievable for full JS v1 without a fragile bundled runtime.** Node single-executable applications exist, but bundling Volar, TypeScript, a Go helper, and gopls is much harder than an npm package plus a platform helper; native modules, cross-compilation, upgrades, and debugging get worse ([Node.js SEA](https://nodejs.org/api/single-executable-applications.html)). A bundle still needs gopls and a Go toolchain. If a single Go binary is a hard requirement, scope must change to **E′ with JavaScript syntax/basic only**, giving up v1 type checking; or wait for TypeScript 7's native Go LSP, announced but not established; or accept a bundled Node runtime and its support burden. No architecture satisfies both "single Go binary" and "full JS v1" today without one of those trade-offs.

## 7. Recommended architecture: Volar for the web, Go for the template

### 7.1 Process model and components

The editor server is a Node LTS process. It speaks LSP over stdio, owns the document store, and runs Volar in-process. The Go helper is a lazy child speaking a versioned JSON-RPC protocol over stdio, never LSP to the editor. gopls is the editor's sibling for `.go`; the template server does not spawn or proxy it. A template buffer uses the editor server, the helper, and gopls only if a Go file is open; there are no child HTML/CSS/JS servers.

```text
Editor ── one LSP client ──► gohtml-lsp (Node/TS)
                              ├─ document store + UTF-16 boundary
                              ├─ Volar: root template + HTML/CSS/TS embedded codes
                              ├─ routing, diagnostics, formatting
                              └─ helper client ── JSON-RPC/stdio ──► gohtml-go-helper
                                                                      ├─ go/packages + go/types
                                                                      ├─ template graph + dot types
                                                                      └─ escape analysis + formatter
Editor ── Go client ────────► gopls (sibling; .go only)
```

The helper protocol should be small and versioned: `initialize`, `analyzeProject`, `didChange`, `parseTemplate`, `complete`, `hover`, `definition`, `references`, `rename`, `diagnostics`, `documentSymbols`, `format`, and `shutdown`. Project analysis returns a generation-numbered snapshot; template requests carry text or a hash. Go locations use `{uri, range}` with UTF-16 positions from the helper; template edits use byte offsets that Node maps to UTF-16. The protocol is independent of LSP types and testable without an editor.

The internal seams are two small interfaces: a `TemplateService` (complete, hover, definition, references, rename, diagnostics, symbols, format over a snapshot and offset) and a `VirtualDocumentProvider` (virtual codes and mappings for a snapshot). Both are mockable and keep Volar and the helper at arm's length.

### 7.2 Document graph and region tree

The host document is immutable per version: URI, language ID, version, bytes, a line index for `\n`/`\r\n`/`\r`, and negotiated encoding. Internal positions are byte offsets; conversion to UTF-16 happens only at the LSP and helper boundaries. Immutable snapshots make requests race-free: a request captures a snapshot, a new edit swaps an atomic pointer, and stale requests finish or cancel.

The region tree is a tree of host ranges, not the HTML tree. Each region has an ID, a kind (`TemplateAction`, `TemplateBlock`, `HTMLTag`, `HTMLAttr`, `CSSRule`, `JSProgram`, `GoExpression`, and so on), a host range, parent/children, an optional virtual-document ID, context, and feature flags. A host offset can belong to several regions; at `class="a {{if .X}}b{{end}}"`, the `b` is inside an attribute value, a template block, and HTML text. The dispatcher chooses the most specific by priority: `GoExpression` > `JSString`/`CSSValue` > `JSProgram`/`CSSRule` > `HTMLAttrValue` > `HTMLTag` > `HTMLText` > `TemplateBlock`.

```text
Host: <div class="card {{if .Active}}active{{else}}inactive{{end}} {{.Extra}}">
└─ HTMLTag div
   └─ HTMLAttr class
      └─ HTMLAttrValue "card {{if ...}}active{{else}}inactive{{end}} {{.Extra}}"
         ├─ HTMLText "card "
         ├─ TemplateBlock if
         │  ├─ Branch then: HTMLText "active"
         │  └─ Branch else: HTMLText "inactive"
         ├─ HTMLText " "
         └─ GoExpression ".Extra"
```

The HTML service builds an HTML tree from the masked document; the region tree stays a syntactic host-range tree, not a claim about runtime output. An action can emit HTML (`template.HTML`), branches can open and close tags across each other, and an arbitrary Go value can produce anything. When structure is ambiguous, the server falls back to text/context behavior rather than guessing.

### 7.3 Virtual documents, masking, and source maps

Three strategies are used. **Masked, same-length HTML** replaces actions with equal-length placeholders, preserving newlines, so the HTML parser sees a coherent document and positions stay 1:1 outside actions. **Extracted CSS/JS/TS** copies only the region body, replaces actions with valid placeholders, and records a segment map. **Generated TypeScript** is a virtual file with a language ID, synthetic path, and mappings. Masking is preferred for HTML because it preserves positions; extraction is preferred for CSS/JS because their grammars cannot tolerate HTML text; generation is required for TypeScript because the language service needs a file.

HTML masking is context-sensitive: spaces in text, `x`/`0` in attribute values, `#` or a safe relative URL for URL attributes, `color:red` for `style`, `null` for `on*`/`<script>`, `0` for `<style>`. An action in a tag or attribute name is masked with `div`/`data-x`, diagnosed, and given no host completion. CSS/JS extraction uses `var(--gohtml-placeholder-N)` or `0`, quoted placeholders, `url("__gohtml__")`, and `null`/`any` for JS expressions. Placeholders anchor to action ranges; overlapping diagnostics are dropped, and completion inside redirects to the helper.

Source maps are segment-based and bidirectional. Each mapping has host and virtual ranges, a kind (identity, copied, placeholder, generated), and feature flags. `ToHost` may return multiple candidates when a virtual position lies in generated or placeholder text; the caller chooses by priority, which is why Volar's map returns all matching ranges. Invariants: segments sorted; copied host bytes map one-to-one; round trips return the original offset; boundary insertions use zero-length anchors so completion at `{{`/`}}` is unambiguous. Provider edits are mapped back and rejected if they touch placeholder-only text or cross an action boundary without intent.

### 7.4 Branch-aware template analysis

`html/template` walks every path through `{{if}}`, `{{range}}`, and `{{with}}` to compute the context at each action and reports an error when branches end differently ([html/template ErrorCode](https://pkg.go.dev/html/template#ErrorCode)). The server mirrors that model. A template block becomes a fork with an incoming context and branches; each branch is parsed independently with a copy of the incoming context, and end contexts are compared at `{{end}}`. A mismatch produces an `ErrBranchEnd`-style diagnostic. Completion uses the branch's tree and context; HTML diagnostics report only errors true in every branch, and a tag is not called unclosed when another branch closes it.

`{{range}}` parses its body once but marks it repeated, so duplicate-ID diagnostics are suppressed. `{{with}}` changes dot and pushes a scope frame. `{{template}}` is a call edge; the callee starts in the caller's context. `{{block}}` is a definition plus a call. Large nested templates can multiply parse work, so cap branch depth and fall back to a linear context for pathological files.

### 7.5 Project model and Go semantic helper

Go templates are runtime objects: a file can join several sets, a set can span files, names can be overridden, and `ParseFiles`/`ParseFS` paths are resolved at runtime. gopls pools every configured file into one global namespace; the new server must not. **Go call sites are the primary discovery mechanism; extensions and directories are hints.** The helper loads packages with `packages.Load`, walks ASTs for calls resolving to `text/template`/`html/template` symbols, constant-folds string arguments, maps `embed.FS` patterns with `Package.EmbedFiles`/`EmbedPatterns`, and builds a `TemplateSet` per allocation or receiver chain ([go/packages](https://pkg.go.dev/golang.org/x/tools/go/packages); [go/types Info](https://pkg.go.dev/go/types#Info); [embed](https://pkg.go.dev/embed)).

A set records files, definitions with parse order and precedence, FuncMaps, delimiters, options, clones, and execution sites; an execution site records the set, template name, data expression type, and caller. Definition nodes are `{{define}}`/`{{block}}` bodies; call edges are `{{template}}`/`{{block}}`; a file can belong to multiple sets. Dynamic names, dynamic FuncMaps, and `AddParseTree` mark a set incomplete, so completeness-dependent diagnostics are suppressed. Project config can override associations with explicit `templateSets` and `dataTypes`.

Type analysis is progressive. Root dot types come from `Execute`/`ExecuteTemplate` data expression types. Dot types propagate over invocation edges to a fixpoint with `Unknown`, `Dynamic` (method set only), `Concrete(T)`, and `Union(...)`. Field chains resolve pointers, interfaces, structs, string-keyed maps, and embedded fields with `types.LookupFieldOrMethod`; methods respect exported/addressability rules and arity; pipelines append the previous result as the last argument; built-ins are approximated; variables use a lexical scope stack. When dot is `any` or an interface, completion offers methods only. GoLand's `gotype:` comment and per-template config are fallbacks ([golang/go#36911](https://github.com/golang/go/issues/36911); [JetBrains Go templates](https://blog.jetbrains.com/go/2018/12/14/go-templates-made-easy/)).

Loading is staged. A shallow load discovers candidate packages; Go files are parsed for template API calls; only packages with call sites or exported template values, plus plausible importers, are type-loaded. Cache by package hash and build configuration, load overlays, never mix type objects across loads, and index in the background with cancellation.

### 7.6 Template-specific differentiators

These are the features that justify the project rather than duplicating gopls. They should be the v1 emphasis, not an afterthought.

| Differentiator | How it works | Confidence policy |
|---|---|---|
| Template graph and cross-file definitions | Nodes for `define`, `block`, file roots, and sets; edges for `template`/`block` calls; parse order and overrides; names in the selected set | High when the set is complete; mark dynamic sets partial; all names possible for dynamic `ExecuteTemplate` |
| FuncMap and built-in resolution | Composite literals and `Funcs` calls resolved through `go/types`; built-ins from `text/template` docs; signatures and docs | High when the FuncMap is static; suppress undefined-function errors when dynamic |
| Dot-type inference | Root types from execution sites; propagation over call edges; concrete fields/methods; interfaces methods-only | High for concrete; label unknown/union explicitly |
| Contextual escaping diagnostics | Fork of `html/template`'s context/escape analysis, driven by the helper's trees; no execution | High for `ErrorCode` cases; conservative for positionless errors |
| Undefined template/function diagnostics | Set-complete and FuncMap-complete checks; `ErrNoSuchTemplate` equivalent | Warning/error only when complete; never guess |

The escaping analyzer is the most delicate. `html/template`'s context state machine is unexported; the public API exposes `Error`/`ErrorCode` and a rewritten `Tree` only after `Execute`, which can run user functions ([html/template](https://pkg.go.dev/html/template); [escape.go](https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go)). Using `Execute` as an oracle is unsafe. The helper should **fork the BSD-licensed escape analysis** (`context.go`, `transition.go`, `escape.go`, `attr.go`, `js.go`, `css.go`, `url.go`, `html.go`, `content.go`, `error.go`), adapt it to its own trees, and differential-test it against the stdlib. Pin it to supported Go versions and treat Go releases as a test trigger; a lightweight context stack handles interactive completion.

Formatting has no canonical answer. `go/format` is Go-only, gopls returns no template edits, and `parse.Tree.String()` drops trim markers, expands `block`, and omits comments ([text/template/parse](https://pkg.go.dev/text/template/parse); [gopls format.go](https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/server/format.go#L19-L38)). Hugo's `gotmplfmt` is the closest Go-native prior art: a conservative HTML-template indenter with no script/style formatting and no options ([gotmplfmt](https://github.com/gohugoio/gotmplfmt)). V1 should implement a similar helper formatter, preserve action bytes, skip `pre`/`textarea`/`script`/`style`, support ignore directives, and return one edit. Optional Prettier for CSS/JS is config-gated; `miekg/gotmplfmt` is GPL-3 and unsuitable ([Hugo discourse](https://discourse.gohugo.io/t/new-official-go-template-formatter-for-vs-code/57043); [miekg/gotmplfmt](https://github.com/miekg/gotmplfmt)).

### 7.7 Request routing and capability ownership

Routing is by the **most specific containing region**, never a global merge. Inside an action, the host language is invisible: text between `{{` and `}}` is Go template syntax even in a `<script>` or `style` attribute. Outside an action, the template language is invisible except for snippets at a bare `{{`. At the boundary, the provider of the text being typed wins; an edit crossing `{{`/`}}` is rejected or converted to a delimiter-preserving snippet.

| LSP feature | Primary owner(s) | Routing rule | Merge/dedupe policy |
|---|---|---|---|
| Completion and hover | Helper, HTML, CSS, TS/JSON | Deepest region; action → helper; `<style>` → CSS; `<script>` → TS; tag/attr → HTML | No cross-language merge; dedupe identical labels; hover first non-empty by priority |
| Definition | Helper (template/Go), TS, CSS | Action symbol → helper; JS symbol → TS; CSS symbol → CSS | Union locations; dedupe by URI/range |
| References | Helper, TS, CSS | Template/Go objects → helper; JS/CSS locals → service | Union; dedupe; mark partial when dynamic |
| Rename | Helper, TS, CSS | Template names/variables → helper; script locals → TS; CSS selectors → CSS | Single owner by region; no cross-owner merge; WorkspaceEdit |
| Diagnostics | All providers, one publisher | Each provider returns diagnostics; server publishes | Dedupe by URI/range/code/message; suppress branch/placeholder false positives |
| Symbols and folding | Helper, HTML, CSS, TS | Merge all regions; fold from host ranges | Sort symbols; union folds; drop overlapping duplicates |
| Semantic tokens | Helper, HTML, CSS, TS (optional) | Merge by priority | No overlapping tokens; capability-gated; off by default for tree-sitter users |
| Formatting | Helper/parent only | Whole document | Single owner; children never whole-doc |
| Code actions | Helper, HTML, CSS, TS | By region and diagnostic source | Merge; dedupe title/kind/edit; resolve with originating provider |
| Document links | HTML, CSS, TS | By region | Merge; dedupe URI/range |

Diagnostics have one publisher. The server collects template parse/semantic/escaping diagnostics from the helper, HTML/CSS/TypeScript diagnostics from Volar, and project/config diagnostics, then dedupes by `(URI, range, code, message)`. It preserves origin in `source` and uses stable codes such as `template/parse`, `template/context/ambig`, `template/undefined`, `html/unclosed-tag`, `css/syntax`, `ts/type`. HTML errors crossing template control flow are suppressed or downgraded; CSS/JS errors overlapping placeholders are dropped. It uses one transport per client: push for v1, pull only when advertised and not also pushed, because Neovim combines push and pull without dedupe ([Neovim issue #40774](https://github.com/neovim/neovim/issues/40774)).

Formatting has one owner. The server advertises `documentFormattingProvider`, calls the helper formatter, optionally formats CSS/JS with Prettier, splices, and returns one `TextEdit[]`. Child range formatting is clamped to its region and never rewrites actions. This avoids Neovim's sequential multi-client formatter and prevents an HTML formatter from reformatting Go braces as CSS.

### 7.8 Configuration and packaging

Configuration is project-first because it behaves the same in every editor. The project file (`.gohtml-lsp.toml` or `.json`) defines extensions, include/exclude globs, template sets, delimiters, data-type overrides, Go build tags, TypeScript `tsconfig`/lib, formatting, diagnostic strictness, helper/gopls paths, and performance limits. Precedence is **CLI flags > `initializationOptions` > project file > `workspace/configuration` > defaults** for project semantics; editor preferences such as format-on-save stay in the editor. The server watches the project and template tree itself, because Linux Neovim does not advertise file-watch registration ([Neovim protocol.lua](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L631-L636)).

Packaging follows the split. The editor server is an npm package with a `bin` entry and Node LTS `engines`. The helper ships as platform-specific optional dependencies with checksums, like esbuild's binaries, plus a `go install` fallback. gopls is installed separately through Mason or `go install`; the server checks a minimum version in `:checkhealth`. Mason supports npm and Go sources but does not model "this server needs gopls and Node," so the install docs and health check must handle the matrix ([Mason registry CONTRIBUTING](https://github.com/mason-org/mason-registry/blob/main/CONTRIBUTING.md)).

On Neovim, map `.gotmpl`, `.gohtml`, and `.tmpl` to `gotmpl` with `vim.filetype.add`, and set `get_language_id` to return `gotmpl` even when the filetype is `template`; `.html` remains opt-in. Exclude template filetypes from gopls (nvim-lspconfig attaches gopls to `gotmpl` by default) or set `templateExtensions = []`, keeping gopls for `.go` ([nvim-lspconfig gopls](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua)). The server selects UTF-16, so Neovim's UTF-8 preference is harmless. Format with `vim.lsp.buf.format({ name = 'gohtml_lsp' })` or a filter, because Neovim otherwise formats with every matching client ([Neovim LSP](https://neovim.io/doc/user/lsp/)). Diagnostics use one namespace and push in v1.

The helper needs a Go toolchain for `go/packages` because it shells out to `go list`; Go users already have one. Without it, template syntax, HTML, CSS, and TypeScript still work, but dot types, FuncMaps, and Go definitions degrade with a warning. Without Node, there is no editor server. Without gopls, Go files lose their Go server, but template features are unaffected.

## 8. Module boundaries: two runtimes, one protocol

The repository should be a small monorepo with a Node workspace, a Go module for the helper, and a thin Neovim plugin. The boundary is the helper protocol, not a shared in-process API. Keeping the web graph in TypeScript and the Go semantics in Go avoids both a Node-Go FFI and a Go reimplementation of Volar.

```text
gohtml-lsp/
├── pnpm-workspace.yaml
├── package.json
├── packages/
│   ├── protocol/                 # JSON schemas + generated TS/Go types
│   │   └── src/helper.ts
│   ├── language-server/          # @gohtml/language-server (Node/TS)
│   │   ├── src/server.ts         # LSP lifecycle, capabilities, handlers
│   │   ├── src/document/         # snapshots, line index, UTF-16 mapping
│   │   ├── src/virtual/          # Volar plugin, VirtualCode, embeddedCodes
│   │   ├── src/regions/          # region tree, context, priority resolver
│   │   ├── src/routing/          # provider dispatch, completion/hover/...
│   │   ├── src/services/         # HTML/CSS/TS/JSON wrappers
│   │   ├── src/helper/           # JSON-RPC client, lifecycle, cache
│   │   ├── src/diagnostics/      # aggregation, dedupe, suppression
│   │   ├── src/format/           # whole-document formatting owner
│   │   └── src/config/           # project file, precedence, watcher
│   └── nvim/                     # thin Lua plugin: filetype, lspconfig, health
├── gohelper/                     # native Go module
│   ├── cmd/gohtml-go-helper/
│   ├── internal/project/         # packages.Load, call sites, sets
│   ├── internal/template/        # scanner, parser, spans, graph
│   ├── internal/types/           # dot inference, FuncMaps, pipelines
│   ├── internal/escape/          # BSD fork of html/template analysis
│   ├── internal/format/          # conservative formatter
│   └── internal/protocol/        # JSON-RPC types, versioning
├── testdata/                     # fixtures, corpora, golden outputs
├── docs/adr/                     # architecture decisions
└── scripts/                      # release, web-data generation, checksums
```

The dependency rules are the architecture in miniature. `packages/language-server` owns LSP types and never imports Go; it depends on `packages/protocol` and Volar/web services. `packages/nvim` contains no language logic, only filetypes, `vim.lsp.config`, commands, and health checks. `gohelper` is a standalone Go module with no LSP dependency; it depends on `go/packages`, `go/types`, `text/template`, and the forked escape package, and exposes only the helper protocol. `packages/protocol` is the single source of truth for message shapes; generate TypeScript and Go types from one schema. `internal/escape` must not import the rest of the helper, so it can be replaced or audited independently.

## 9. Request flows: five completions and the rest

The routing rules become concrete in five completion scenarios that cover the hard boundaries. Each assumes the document graph is current; otherwise the server answers from the last committed snapshot and cancels stale work.

**Completion inside `{{.}}`.** The user types `<h1>{{.Na}}</h1>`. The region tree marks `{{...}}` as a `TemplateAction` and `.Na` as a `GoExpression`. The server sends the helper the URI, text, byte offset, and context. The helper scans the action, parses it with `SkipFuncCheck`, resolves the dot type from the execution site (for example `PageData` from `ExecuteTemplate(w, "index", PageData{...})`), and calls `types.LookupFieldOrMethod` for `Na`. It returns `Name` and `Nav` with Go declaration locations. The server maps the byte edit to UTF-16, sets `kind: Field`, and returns only those items; if the dot is `any`, it returns methods only and says fields are unknown, unless a `gotype:` hint or project `dataTypes` entry supplies a type.

**Completion after a dot in an action.** The user types `{{.User.` in a template executed with `PageData`. The helper parses the pipeline, resolves `.User` to `*User`, and completes fields and methods after pointer indirection. Interfaces yield method sets; string-keyed maps yield known keys; unions yield an intersection or a labeled union. The edit replaces only the identifier after the dot, and the server rejects any edit crossing the action delimiter.

**Completion inside `<style>`.** For `<style>.card { color: {{.Color}}; }</style>`, the CSS virtual document is `.card { color: var(--gohtml-1); }`, with a segment map and an anchor for the action. Outside the action, the CSS service completes properties/values; inside `{{.Color}}`, the helper completes Go fields. CSS diagnostics overlapping the placeholder are dropped. The same logic applies to `style="..."`, with the declaration list wrapped in a synthetic rule.

**Completion inside `<script>`.** For `<script>const user = {{.User}}; console.</script>`, the TypeScript virtual document is `const user = null as any; console.` with a mapping and an action placeholder. After `console.`, TypeScript completes DOM/JS globals and console methods; inside `{{.User}}`, the helper completes Go fields. TypeScript diagnostics run on the virtual file with the DOM lib and project `tsconfig` when resolvable. Because the action is `any`, properties of `user` are not inferred; actions in JS strings become string placeholders, and actions in property keys or operators are flagged as outside the documented safe subset. The virtual path should live under the template's directory (for example `.gohtml/<name>.script-1.ts`) so imports resolve; inline classic scripts get real TypeScript checking, but not project-wide inference.

**Tag/attribute completion near an action.** For `<div class="card {{if .Active}}active{{end}} {{.Extra}}">`, the cursor at `<di` routes to HTML tag completion; at `class="`, to attribute-value completion; inside `{{if .Active}}`, to template keywords and Go fields; after `}}`, back to HTML. The branch fork means conditional class content; the server does not flag a duplicate class attribute or an unclosed tag because one branch differs. An action in a tag or attribute name gets an "unsafe name position" diagnostic and a `div`/`data-x` mask, not host completion.

The non-completion flows follow the same routing. Hover on `{{.User.Name}}` asks the helper for the Go type and declaration. Definition on `{{template "header"}}` asks the helper for the template definition, including cross-file sets and overrides. References union helper occurrences and dedupe by range. Rename on a template name returns a helper `WorkspaceEdit`; TypeScript locals and CSS selectors go to their services. Diagnostics aggregate once after the debounce; formatting is one helper call and one edit.

## 10. Testing: differential where the semantics live

The test strategy is layered because the failure modes differ: source maps fail at boundaries, template semantics fail on dynamic Go, web services fail on masked text, and editor integration fails on attachment, encoding, and formatting ownership.

| Layer | What it proves | Concrete tests |
|---|---|---|
| Unit | Parsers, region tree, maps, routing, inference | Scanner spans; action parsing; region containment; map round-trip; dot resolution; FuncMap lookup; provider dispatch |
| Golden | Feature output is stable and reviewable | Fixtures with expected completions, hovers, diagnostics, symbols, folding, formatted output |
| Differential | The fork matches Go semantics | `html/template` error codes/output on a corpus; `text/template` AST/ranges; gopls template baseline; VS Code HTML/CSS service labels on equivalent masked input |
| LSP conformance | Protocol shapes, capabilities, encoding, cancellation | Initialize with UTF-16-only/UTF-8-first/omitted encodings; didOpen/didChange; completion/hover/definition; push/pull diagnostics; code action/resolve; formatting; rename; malformed params; unknown methods |
| Headless Neovim | The first client actually works | Attach, filetype/get_language_id, completion, diagnostics, formatting filter, gopls coexistence, UTF-16/emoji/CRLF, workspace/applyEdit |
| Fuzzing/property | No crashes, no invalid spans, no mapping inversions | Random bytes through scanner/region tree; random edits incremental vs full; random Unicode byte↔UTF-16; map round-trip; formatter idempotence and action-byte preservation |
| Performance | Budgets hold on realistic corpora | 100 KB and 1 MB templates; 10k-line HTML; many actions; p50/p95 completion, diagnostics, memory, startup; regression gates |
| Security | No code execution or unsafe child behavior | No template execution; pinned tsserver; no project-local binaries; path validation; fuzz parsers; command allowlist |

Differential tests are the most valuable because they catch subtle errors. Compare the escaping fork with the standard library across URL attributes, `srcset`, namespaced and `data-` attributes, JS strings/template literals, CSS strings/URLs, RCDATA, comments, and branch mismatches. The stdlib harness must use stub functions and zero values and never call project functions; even then `Execute` can run user code, so restrict the FuncMap to known-safe stubs. Compare the helper's parser with `text/template/parse` for valid actions and with expected spans for invalid ones, because the stdlib has no end positions.

Headless Neovim tests should follow Neovim's own pattern: `vim.lsp.start`, open a fixture, set filetype, wait for `LspAttach`, and assert on clients, diagnostics, completion, and formatting. Test `get_language_id` explicitly, because `.tmpl` defaults to `template` ([Neovim filetype.lua](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/filetype.lua#L1343)). Add a second fake client to encode Neovim's merge semantics: separate diagnostic namespaces, merged completion, sequential formatting, first-success rename. That test protects the one-client decision by showing what happens without it.

## 11. Roadmap: prototype the seam, then earn v1

The roadmap is ordered by risk. The riskiest assumptions are that Volar can host a Go-template plugin cleanly, that the helper can infer useful dot types on real projects, and that source maps survive branching and embedded regions. Prototype those before committing to a schedule.

| Phase | Duration (estimate) | Deliverables | Exit criteria |
|---|---|---|---|
| 0. Prototype the seam | 3–5 weeks | Volar language plugin for `.gotmpl`; root virtual code + HTML/CSS/TS embedded codes; region tree; helper scanner/parser; one completion path per region; Neovim attach | Completion works inside an action, inside `<style>`, and inside `<script>`; mappings round-trip; no editor-specific hacks |
| 1. v0.1 developer preview | 8–12 weeks | Template actions, template graph, masked HTML, CSS/TS services, hover/definition, diagnostics, conservative formatter, call-site discovery v1, npm/helper packaging, Neovim plugin | A real Go template project is editable with HTML/CSS/TS completion, template navigation, and formatting; Go dot types may be partial |
| 2. v1 feature complete | 14–20 weeks | Full feature matrix; dot-type inference; FuncMaps; escaping fork; undefined template/function diagnostics; branch-aware parsing; TypeScript type checking; code actions; symbols/folding; pull diagnostics; performance hardening | All v1 must-haves pass on the corpus; p95 budgets; no crash/fuzz failures; packaged install works on Linux/macOS/Windows |
| 3. Release hardening | 4–6 weeks | Docs, install paths, Mason/lspconfig, compatibility matrix, fuzzing, regression gates, release candidates | Clean install; `:checkhealth`; known limitations; release notes |
| 4. v1.1 | 6–10 weeks | Multi-root; Go-field rename across templates; workspace symbols; richer TS project context; optional Prettier; framework adapters | Go type-aware features work in projects with known data types; TS context is documented; multi-root tested |
| 5. Later | open-ended | Hugo/Gin/Echo/Fiber adapters; VS Code extension; native TS LSP if viable; plugin/provider API; remote/SSH | Demand-driven |

The v1 cuts are explicit: **no Go-field rename initiated from Go, project-wide TypeScript refactors, Hugo/Gin/Echo/Fiber adapters, multi-root, workspace diagnostics, inline completion, inlay hints, Emmet/Tailwind provider, or telemetry.** Custom delimiters stay because `text/template` supports them and gopls does not. `.html` templates are opt-in to avoid hijacking ordinary HTML. Formatting is conservative and off by default for format-on-save until it has a corpus.

The section 6 effort table is the baseline: **34–50 engineer-weeks for v1**, with the Go helper and source-map/region work largest. Phase durations sum to 29–43 weeks before buffer; the difference is integration and real-template mismatch. A team of two to four engineers with TypeScript/Volar and Go experience is assumed; a generalist team should add 30–50%.

## 12. Risks: the web layer is reusable, the seams are not

The risks cluster at the seams: the Volar plugin boundary, the Node-Go helper boundary, and the template-HTML boundary. The web services are mature; the custom seams are where the schedule slips.

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| Inline `<script>` type checking is weaker than users expect | High / high | Prototype TypeScript service on real templates early; define "real type checking" as per-script TS diagnostics/completion; synthesize virtual files under the template directory; document project-wide limits |
| Volar's TypeScript-centric model fights a non-TS root language | Medium / high | Spike a minimal Go-template plugin; keep the custom service thin; contribute fixes upstream; pin Volar versions; fall back to a custom virtual-document layer if needed |
| Go helper project load is slow or memory-heavy | Medium / high | Shallow discovery first; type-load only packages with template calls; overlays; caching; background indexing; cancellation; progress |
| Dot-type coverage is low because projects use `any`/`map[string]any` | High / medium | Methods-only for dynamic; `gotype:`/config hints; honest "unknown" UI; never false-positive field errors |
| Escaping fork drifts from Go releases | Medium / high | Isolate `internal/escape`; pin supported Go versions; differential corpus in CI; BSD notices; budget maintenance |
| Source maps are off by one at boundaries | High / high | Property/fuzz round-trip tests; zero-length anchors; Volar Labs-style debug view; reject unsafe edits; test emoji/CJK/CRLF |
| Branch-aware HTML produces false positives | Medium / medium | Parse branches independently; report only errors true in all branches; downgrade branch-specific issues; cap pathological nesting |
| Neovim install is too complex (Node + helper + gopls) | Medium / high | npm optional platform binaries; `go install` fallback; Mason package; `:checkhealth`; one-command installer; clear degradation |
| gopls remains attached to template buffers and duplicates diagnostics | High / medium | Document excluding `gotmpl`; `templateExtensions = []`; formatter filter; health check warns; never rely on gopls template features |
| Untrusted workspace executes code via TypeScript/template funcs | Medium / high | No template execution; pin tsserver; disable project-local binaries/plugins by default; workspace-trust guidance; restrict Go env/network |
| Team lacks one of TypeScript/Volar or Go depth | Medium / high | Pair a TS language-tooling engineer with a Go analysis engineer; prototype gates; budget consulting |

The top two risks are **dot-type coverage** and **source-map correctness**. Coverage determines whether the headline template feature feels magical or empty; mapping determines whether every other feature is trustworthy. The escaping fork is third: it is the security-relevant differentiator and the piece most likely to be underestimated, because the stdlib code looks self-contained until it is adapted to a different tree and position model.

## 13. Open questions with defaults

The following questions remain genuinely open. Each has a recommended default so implementation can proceed without blocking on a product decision.

| Question | Recommended default | Why |
|---|---|---|
| Is Node acceptable as the editor-server runtime? | **Yes**; native Go helper; gopls sibling | Full JS v1 requires TypeScript; a Go-only server cannot meet it without a fragile bundle |
| Is a single Go binary a hard requirement? | **No** | It would force a JS scope cut to syntax/basic, contradicting v1 |
| What exactly does "real JS type checking" mean? | Per-script TypeScript diagnostics/completion/hover/signature; project `tsconfig` when available; no project-wide TS refactors | Meets the requirement without pretending inline scripts are a full TS project |
| Neovim minimum version? | **0.11+**, with 0.12+ for pull diagnostics and newer features | 0.11 introduced native `vim.lsp.config`; 0.12 added pull diagnostics |
| Go-field rename from the Go side? | **v1.1** code action or documented limitation | gopls owns Go rename and cannot see templates; cross-server coordination is out of v1 |
| Multi-root workspaces? | **v1.1**; single root plus single-file mode in v1 | Multi-root adds per-folder config, caches, and helper lifecycle |
| `.html` templates? | Opt-in only, or under configured `templates/`/`layouts/` globs | Avoid hijacking ordinary HTML and conflicting with HTML LSPs |
| Custom delimiters? | **Supported in v1** via project config and constant `.Delims` discovery | Cheap differentiator; gopls does not support them |
| Formatting style? | Conservative built-in indentation; no format-on-type; optional Prettier for CSS/JS | No canonical formatter; a bad formatter corrupts templates |
| Diagnostic transport? | Push in v1; pull capability-gated later; never both to the same client | Neovim push/pull dedupe is unresolved |
| Team/timeline? | 2–4 engineers, 34–50 engineer-weeks for v1 | Estimates assume both TS/Volar and Go experience |

Two questions should be escalated before the prototype ends. **If the team cannot accept Node at all**, the only coherent path is E′ with JavaScript syntax/basic, and v1 must be renegotiated in writing. **If inline-script type checking requires a full TS project per template**, narrow v1 to per-script TS diagnostics and completion, deferring project-wide inference.

## Conclusion: own the seam, rent the web

The web-language services are commodities; Volar, the VS Code HTML/CSS libraries, and TypeScript exist and are maintained elsewhere. The defensible work is the seam: a correct document graph for Go templates, a Go semantic helper that understands template sets, FuncMaps, dot types, and contextual escaping, and a single-client contract that behaves the same in Neovim, VS Code, Helix, and Eglot. Teams that rebuild the web services in Go spend their schedule on mature libraries; teams that route templates through gopls inherit a syntactic, global, type-blind model.

B+ is a product bet, not a runtime preference: it spends complexity where the product can beat existing tools—whole-document template semantics and a portable single-server experience—and rents everything else. Drop either full JavaScript type checking or native template semantics from v1 and the architecture should change. While both stand, B+ is the only coherent design.

## 14. Sources

Version snapshot: LSP 3.18; Go 1.27.x; gopls v0.25.0 (December 2026); Neovim 0.13 current, 0.11 baseline; Volar, VS Code language services, templ, and SuperHTML as of December 2026. Effort and latency figures are estimates unless a source is cited for a measurement.

**Protocol and editors**

| Source | URL | Why it matters |
|---|---|---|
| LSP 3.18 specification | https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/ | Document model, positions, capabilities, lifecycle |
| Eglot multi-server support | https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html | One server per buffer; `rass` workaround |
| Neovim issue #40774 | https://github.com/neovim/neovim/issues/40774 | Push/pull diagnostic duplication |
| rassumfrassum | https://github.com/joaotavora/rassumfrassum | Single-server multiplexer complexity |

**Go and gopls**

| Source | URL | Why it matters |
|---|---|---|
| gopls template support | https://go.dev/gopls/features/templates | Documented feature surface and limits |
| gopls design | https://github.com/golang/tools/blob/master/gopls/doc/design/design.md | Not extensible; only modify |
| text/template/parse | https://pkg.go.dev/text/template/parse | AST, byte positions, modes |
| html/template | https://pkg.go.dev/html/template | Contexts, escaping, public API |
| html/template ErrorCode | https://pkg.go.dev/html/template#ErrorCode | Escape diagnostic codes |
| Go LICENSE | https://github.com/golang/go/blob/master/LICENSE | BSD-3 for fork |
| go/packages | https://pkg.go.dev/golang.org/x/tools/go/packages | Load modes, embed files, type info |
| text/template | https://pkg.go.dev/text/template | Actions, variables, FuncMaps, pipelines |
| embed | https://pkg.go.dev/embed | `embed.FS` template sources |
| golang/go#36911 | https://github.com/golang/go/issues/36911 | Original template feature request and gotype hint |
| JetBrains Go templates | https://blog.jetbrains.com/go/2018/12/14/go-templates-made-easy/ | `gotype:` convention prior art |

**Embedded languages and prior art**

| Source | URL | Why it matters |
|---|---|---|
| vscode-html-languageservice | https://github.com/microsoft/vscode-html-languageservice | HTML feature bar |
| vscode-css-languageservice | https://github.com/microsoft/vscode-css-languageservice | CSS feature bar |
| typescript-language-server | https://github.com/typescript-language-server/typescript-language-server | LSP over tsserver; TS 7 note |
| templ proxy | https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go | Source-mapped gopls proxy |
| templ IDE support | https://templ.guide/developer-tools/ide-support/ | Prettier delegation and multi-LSP advice |
| templ ADR 0002 | https://github.com/a-h/templ/blob/main/docs/adr/0002-prettier-attribute-formatting.md | Prettier dependency for script/style |
| Astro language-server package.json | https://github.com/withastro/language-tools/blob/main/packages/language-server/package.json | Volar + HTML/CSS/TypeScript/Emmet/Prettier service stack |
| Volar services | https://volarjs.dev/reference/services | Service-plugin composition model |
| Volar language-core types | https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts | `VirtualCode`, `embeddedCodes`, mapping feature flags |
| Volar source-map README | https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md | Bidirectional multi-range mapping |
| Svelte language tools | https://github.com/sveltejs/language-tools | Node/TypeScript virtual-code path without Volar |
| SuperHTML | https://github.com/kristoff-it/superhtml | Native HTML LSP; templated HTML only in syntax mode |
| otter.nvim | https://github.com/jmbuhr/otter.nvim | Client-side hidden-buffer virtualization and its limits |
| tree-sitter-go-template | https://github.com/ngalaiko/tree-sitter-go-template | Opaque text outside actions; narrow grammar |
| tree-sitter Go binding | https://github.com/tree-sitter/go-tree-sitter | CGo/build trade-off |
| typescript-language-server issue #472 | https://github.com/typescript-language-server/typescript-language-server/issues/472 | Reported memory cost of TypeScript servers |
| gotmplfmt | https://github.com/gohugoio/gotmplfmt | Conservative Go-native template formatter |
| miekg/gotmplfmt | https://github.com/miekg/gotmplfmt | GPL-3 formatter; unsuitable for permissive server |
| Hugo formatter discussion | https://discourse.gohugo.io/t/new-official-go-template-formatter-for-vs-code/57043 | Prettier Go-template plugin maintenance concerns |

**Additional protocol and editor sources**

| Source | URL | Why it matters |
|---|---|---|
| LSP 3.18 TextDocumentItem | https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentItem | One `languageId` per document |
| LSP 3.18 DocumentFilter | https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#documentFilter | Selectors match language/scheme/glob, not regions |
| LSP 3.18 workspace/textDocumentContent | https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent | Content fetch, not virtual documents |
| LSP 3.18 Position | https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#position | UTF-16 position semantics |
| Neovim issue #26783 | https://github.com/neovim/neovim/issues/26783 | LSP has no language-injection mechanism |
| Neovim `buf.lua` | https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L703-L758 | Formatting runs all matching clients sequentially |
| Neovim `diagnostic.lua` | https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231 | Per-client diagnostic namespaces |
| Neovim `protocol.lua` (position encodings) | https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L360-L364 | Advertised position encodings |
| Neovim `protocol.lua` (file watching) | https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L631-L636 | Dynamic watched-file registration disabled on Linux |
| Neovim LSP documentation | https://neovim.io/doc/user/lsp/ | `vim.lsp.config`, clients, formatting, diagnostics |
| Neovim `filetype.lua` | https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/filetype.lua#L1343 | `.tmpl` maps to `template` |
| VS Code language client position encodings | https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/client.ts#L2180 | VS Code accepts UTF-16 only |
| Helix languages documentation | https://docs.helix-editor.com/languages.html | Multi-server merge and formatting order |

**Additional Go and gopls sources**

| Source | URL | Why it matters |
|---|---|---|
| gopls template parse | https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go | `text/template` parsing and dummy-function stubs |
| gopls template completion | https://github.com/golang/tools/blob/master/gopls/internal/template/completion.go | Global symbol matching without Go types |
| gopls format | https://github.com/golang/tools/blob/gopls/v0.25.0/gopls/internal/server/format.go#L19-L38 | No formatting for template files |
| gopls module | https://pkg.go.dev/golang.org/x/tools/gopls@v0.25.0 | Version anchor; internal packages not importable |
| gopls settings | https://go.dev/gopls/settings | `templateExtensions` default and latency budgets |
| text/template/parse node.go | https://github.com/golang/go/blob/go1.27.5/src/text/template/parse/node.go | Start-only positions and node types |
| html/template escape.go | https://github.com/golang/go/blob/go1.27.5/src/html/template/escape.go | Unexported context/escape analysis and tree rewrites |
| go/types Info | https://pkg.go.dev/go/types#Info | Types, definitions, uses, selections |

**Packaging, install, and runtime sources**

| Source | URL | Why it matters |
|---|---|---|
| Node.js single executable applications | https://nodejs.org/api/single-executable-applications.html | Bundling trade-off for a single binary |
| Mason registry CONTRIBUTING | https://github.com/mason-org/mason-registry/blob/main/CONTRIBUTING.md | npm/Go package schema and dependency limits |
| nvim-lspconfig gopls | https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua | gopls attaches to `gotmpl` by default |

All URLs were accessed in December 2026. The version snapshot above applies to the linked sources.
