# Research: Prior art for a Go `html/template` language server

Scope: editor-agnostic, Neovim-first LSP for Go `html/template` files with Go-template, HTML, CSS, and JavaScript regions. Research performed 2026-12-14. Version anchors: gopls `v0.25.0` released 2026-12-11; templ latest tag observed `v0.3.1118`; Volar.js repo pushed 2026-12-06; Svelte language-tools pushed 2026-12-11. Claims below are marked as confirmed (source-backed) or inference. Negative findings are explicitly labelled; they are search results as of the date, not proofs of non-existence.

## 1. gopls template support: extensions, features, package association, gaps

### Takeaway
gopls has first-class but deliberately shallow `text/template` support: it recognizes configured file extensions, parses the whole file with `text/template` (not `html/template`), and offers completion, definition, references, semantic tokens (opt-in), and parse-error diagnostics **only inside `{{ ... }}`**; the template package also implements hover and document highlight for template symbols. It is **off by default** (`templateExtensions` defaults to `[]`), does **not** associate templates with Go packages, and has **no HTML/CSS/JS awareness or contextual-escaping analysis**. This is the baseline a new server must not duplicate; the useful work starts exactly where gopls stops.

### Cited Findings

**Activation and file types**
- gopls supports files parsed by `text/template` or `html/template`; recognition is by **file extension**, configured by `templateExtensions`; an empty list disables template support, and the default is empty because Go templates have no canonical extension — [Gopls: Support for template files](https://go.dev/gopls/features/templates); [settings.md `templateExtensions`](https://github.com/golang/tools/blob/master/gopls/doc/settings.md).
- gopls "recognizes both `"tmpl"` and `"gotmpl"`" as template language kinds, and clients may still need editor-side association (VS Code example: `"files.associations": { ".mytemplate": "gotmpl" }`) — [Gopls: Support for template files](https://go.dev/gopls/features/templates). Gopls' own file classification is extension-driven via `templateExtensions`; the language kind matters for routing the file to gopls, but the extension must be in `templateExtensions` for template features to activate.
- There is no standardized LSP language ID for Go templates. In practice: gopls docs name `tmpl`/`gotmpl`; nvim-lspconfig uses the Neovim filetype `gotmpl`; the VS Code Go extension uses `gotmpl` and users add `files.associations` for custom extensions — [Gopls docs](https://go.dev/gopls/features/templates), [nvim-lspconfig `gopls.lua`](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- Adding `html` to `templateExtensions` makes gopls treat every `.html` file in the view as a Go template; this is the obvious conflict point with an HTML language server and should be an explicit, opt-in choice — inference from the extension-based classification in [settings.md](https://github.com/golang/tools/blob/master/gopls/doc/settings.md) and [feature page](https://go.dev/gopls/features/templates).
- Template support was made generally available in gopls v0.7.4 (2021), with completion, syntax highlighting, jump-to-definition, find-references, and diagnostics — [gopls v0.7.4 release](https://github.com/golang/tools/releases/tag/gopls/v0.7.4).
- The original feature request is golang/go#36911, "support language features for text/template, html/template", opened 2020-01-30 and closed 2021-11-23 — [golang/go#36911](https://github.com/golang/go/issues/36911).
- gopls' feature index lists "Template files: files parsed by `text/template` and `html/template`" under non-Go file support — [Gopls: Index of features](https://go.dev/gopls/features).

**What works inside `{{ ... }}`**
- Support "works inside the default `{{` delimiters"; parsing permits custom delimiters, but "gopls does not know how to do that" — [Gopls: Support for template files](https://go.dev/gopls/features/templates).
- Documented features: diagnostics for template parse errors (missing functions do **not** produce errors), syntax highlighting, definitions (no scoping; all templates considered one global scope), references (same scoping limitation), completions — [Gopls: Support for template files](https://go.dev/gopls/features/templates).
- Semantic tokens are implemented for template files but "disabled by default"; enabling requires `semanticTokens: true` (VS Code alias `ui.semanticTokens`) — [Gopls: Support for template files](https://go.dev/gopls/features/templates). There is a documentation conflict: the generated settings reference still says `semanticTokens` defaults to `true` — [settings.md](https://github.com/golang/tools/blob/master/gopls/doc/settings.md) — while nvim-lspconfig notes that "since v0.22.0 gopls no longer advertises semantic tokens to clients by default" and sets `semanticTokens = true` client-side to preserve prior behavior — [nvim-lspconfig `gopls.lua`](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua). Treat "off by default in practice since v0.22" as the operational fact and the settings.md default as stale/contradictory.
- Hover is implemented in source for template symbols (`function:`, `variable:`, `constant`, `field` text), even though the current feature page does not list it — [gopls/internal/template/implementations.go](https://github.com/golang/tools/blob/master/gopls/internal/template/implementations.go). Older documentation listed hover, semantic tokens, symbol search, and document highlight as TODO — [translated older gopls template doc](https://golang.com.tw/gopls/features/templates).
- Workspace symbol search is still explicitly TODO in the current docs — [Gopls: Support for template files](https://go.dev/gopls/features/templates).

**How gopls implements it (important architectural boundary)**
- Template support lives in `gopls/internal/template`, with files `completion.go`, `highlight.go`, `implementations.go`, `parse.go`, `symbols.go` — [directory listing](https://github.com/golang/tools/tree/master/gopls/internal/template). There is no `format.go`.
- The parser imports `text/template` and `text/template/parse`, not `html/template` — [gopls/internal/template/parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). Consequence: gopls has no HTML tokenizer, no HTML tree, no CSS/JS parser, and cannot know the HTML context of an action.
- `parseBuffer` scans for matched `{{`/`}}` tokens (handling strings and raw strings), blanks out incomplete `{{` so typing does not produce spurious errors, then calls `template.New("").Parse(...)` — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go).
- Missing functions are suppressed: on `function "foo" not defined`, gopls injects a no-op function with that name and retries parsing, so unknown functions are not diagnostics — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go); the docs confirm "Missing functions do not produce errors" — [feature page](https://go.dev/gopls/features/templates).
- Diagnostics are only template parse errors, one per file, mapped to the whole line; the source comment says "There is only one per file. The errors are not always helpful. For instance `{ {end}}` will likely point to the end of the file." — [implementations.go](https://github.com/golang/tools/blob/master/gopls/internal/template/implementations.go).
- Definition "Results only for variables and templates" and searches only `parseSet(snapshot.Templates())`; it does not resolve Go declarations — [implementations.go](https://github.com/golang/tools/blob/master/gopls/internal/template/implementations.go).
- Completion collects symbols from **template files only** (`filterSyms` over parsed template symbols) and adds built-in globals/keywords; it does not query Go package symbols — [completion.go](https://github.com/golang/tools/blob/master/gopls/internal/template/completion.go).
- Template files are associated with the **snapshot/view**, not a Go package: `Snapshot.Templates()` iterates `s.files.all()` and filters `FileKind == file.Tmpl` — [gopls/internal/cache/snapshot.go](https://github.com/golang/tools/blob/master/gopls/internal/cache/snapshot.go). The design doc describes a per-language package (`template`) dispatched from the server by file kind, alongside `mod`, `work`, and `golang` — [gopls design/implementation.md](https://github.com/golang/tools/blob/master/gopls/doc/design/implementation.md).
- Template parsing is described as "small enough that the code reprocesses them each time"; there is no persistent template index — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go).

**Known gaps / limits**
- No formatting of template files: formatting is not listed among supported features — [feature page](https://go.dev/gopls/features/templates); the template package has no formatter — [directory listing](https://github.com/golang/tools/tree/master/gopls/internal/template). Inference: gopls formatting requests on template files are not useful.
- No HTML, CSS, or JavaScript language features. This is structural, not a missing option: the file is parsed as `text/template` and no HTML/CSS/JS parser is imported — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go); the feature page mentions only Go-template features — [feature page](https://go.dev/gopls/features/templates).
- No contextual escaping diagnostics. `html/template`'s escaper is context-sensitive across HTML text, attributes, URLs, CSS, and JS — [html/template docs](https://pkg.go.dev/html/template) — but gopls parses with `text/template`, so it cannot compute escaping contexts or flag unsafe placements (e.g., an action inside a JS template literal). Confirmed parser choice; consequence is inference.
- No package/FuncMap association: templates are workspace/view-global, and missing functions are stubbed — [snapshot.go](https://github.com/golang/tools/blob/master/gopls/internal/cache/snapshot.go), [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go).
- No custom delimiters, despite `text/template` supporting them — [feature page](https://go.dev/gopls/features/templates).
- No workspace symbols — [feature page](https://go.dev/gopls/features/templates). No rename/code actions/signature help/inlay hints/folding are documented for templates.
- The implementation is internal to gopls (`gopls/internal/template`), not a reusable public library — [directory listing](https://github.com/golang/tools/tree/master/gopls/internal/template).

### Inferences
- gopls template support is best understood as "Go-template syntax intelligence inside actions", not "HTML template language support". A new server can coexist with gopls by taking ownership of template documents while gopls keeps `.go` files; alternatively it can use gopls as a Go-symbol oracle.
- Because gopls treats all templates in a view as one global scope and never associates them with packages, any per-package FuncMap, data-shape, or `ParseFiles` association must come from a new layer.
- Because gopls uses `text/template.Parse`, `html/template`'s context-sensitive escaper is never run. A new server that runs the real `html/template` parser/executor would expose a class of errors gopls cannot see. This is the strongest non-duplicative, security-relevant differentiator.
- gopls' lenient missing-function stubbing is a deliberate UX choice, but it means "undefined function" is not diagnosed. A FuncMap-aware server can diagnose it accurately, which is complementary rather than duplicative.

### Gaps
- Exact gopls behavior for hover/document highlight/references on Go identifiers inside templates was not exhaustively tested; source shows Definition only searches template symbols, so Go-symbol navigation is absent. No official compatibility matrix of template features exists.
- The `semanticTokens` default is contradictory between the feature page, settings.md, and nvim-lspconfig; the actual behavior may depend on gopls version and client capability. Verify against gopls v0.25.0 before relying on it.
- No source found describing gopls' handling of `.html` files configured as templates alongside an HTML LSP; behavior is likely "gopls treats the whole file as text/template", but not tested.

## 2. templ's language server: architecture, embedded languages, source maps, packaging, lessons

### Takeaway
templ ships a **single Go binary** (`templ lsp`) that is an LSP **proxy in front of gopls**: it generates `_templ.go` in memory, rewrites `.templ` URIs and positions to generated-Go positions via a bidirectional source map, forwards requests to gopls, and maps responses back. It owns templ syntax parsing/formatting but does **not** implement CSS/JS language services; it delegates `<script>`/`<style>` formatting to Prettier and documents attaching separate HTML/Tailwind LSPs for markup intelligence. This is the closest architectural precedent for a Go-embedded-HTML LSP, and its main lesson is that proxying gopls plus an explicit source map is viable — but code generation is a templ-specific crutch that `html/template` does not have.

### Cited Findings

**Architecture**
- `templ lsp` "starts its own instance of gopls" by default; `-gopls-remote` connects to or creates a shared gopls daemon — [templ CLI docs](https://templ.guide/developer-tools/cli).
- `cmd/templ/lspcmd/main.go` starts gopls via `pls.NewGopls`, creates a `proxy.NewSourceMapCache()` and `proxy.NewDiagnosticCache()`, creates a gopls client, then a `proxy.NewServer` that forwards to gopls, and finally an LSP server facing the editor — [main.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/main.go).
- The proxy's own comment states the design: "Since the editor is working on `templ` files, and `gopls` works on Go files, the job of this code is to rewrite incoming requests to adjust the file names from `*.templ` to `*_templ.go` and to remap the line/character positions ... This code also rewrites the responses back from gopls to do the inverse operation" — [proxy/server.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go).
- `SourceMapCache` maps `.templ` URI -> `*parser.SourceMap` — [sourcemapcache.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/sourcemapcache.go).
- `parser.SourceMap` is bidirectional: `SourceLinesToTarget`, `TargetLinesToSource`, plus `SourceSymbolRangeToTarget`/`TargetSymbolRangeToSource` for symbol ranges — [parser/v2/sourcemap.go](https://github.com/a-h/templ/blob/main/parser/v2/sourcemap.go).
- The LSP wire layer is a fork of the `go-language-server` repos; the repo vendors its own `lsp/jsonrpc2` and `lsp/protocol` — [lsp/README.md](https://github.com/a-h/templ/blob/main/lsp/README.md), [lsp directory](https://github.com/a-h/templ/tree/main/lsp).
- The LSP exposes a debug HTTP server (`-http=localhost:7474`) that shows "the mapping between templ files and Go source code" — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/).

**Embedded languages and formatting**
- templ's parser owns HTML-like element/attribute syntax (templ is an HTML templating language), and the generator emits Go; the LSP uses parser + generator on demand — [templ repo](https://github.com/a-h/templ), [lspcmd main.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/main.go).
- Formatting of `<script>` and `<style>` elements "is handed off to prettier"; without `prettierd`, `prettier`, or `npx` on PATH, those elements are not formatted — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/). This confirms templ does not have native CSS/JS formatters or language services.
- For HTML intelligence, templ users are told to attach **other** LSPs to the `templ` filetype: `html-lsp` with `filetypes = { "html", "templ" }`, `htmx-lsp`, and `tailwindcss` with `includeLanguages = { templ = "html" }` — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/). Tailwind requires a `tailwind.config.js` and content globs including `*.templ` — same source.
- Emmet in VS Code is enabled by mapping `emmet.includeLanguages: { templ: "html" }` — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/).
- Formatting in Neovim with multiple attached LSPs is a known pain point; templ docs recommend a custom `templ fmt` job because `vim.lsp.buf.format` can involve multiple clients — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/).

**Packaging and editor integration**
- Distribution is a single `templ` binary with subcommands (`generate`, `fmt`, `lsp`); VS Code extension and JetBrains plugin are clients; Neovim config is in nvim-lspconfig, Mason, and mason-lspconfig — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/), [templ CLI docs](https://templ.guide/developer-tools/cli).
- Latest tag observed on 2026-12-14: `v0.3.1118`; repo is MIT-licensed, ~10.6k stars — [templ tags](https://github.com/a-h/templ/tags), [templ repo](https://github.com/a-h/templ).
- templ's LSP is not a general HTML/template server: it only handles `.templ` syntax, and relies on gopls for Go semantics — [proxy/server.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go).

### Inferences
- The proxy pattern is proven for "language X with embedded Go expressions": generate Go, keep a source map, forward everything to gopls. It gives templ full Go type/completion behavior without reimplementing Go.
- The pattern does **not** transfer directly to `html/template` because there is no synthetic Go file to generate: template actions are evaluated reflectively against a `FuncMap`/data value, not compiled into Go. A new server can still use gopls as a symbol oracle, but it cannot proxy whole-document positions to a generated Go file.
- templ's format delegation shows the packaging trade-off: a single Go binary is possible, but full CSS/JS formatting/intelligence drags in Node (Prettier). A new project that promises single-binary core should treat Node services as optional sidecars.
- templ's users already attach unrelated HTML/Tailwind LSPs to the same buffer. That works only because templ's HTML-like syntax is close enough to HTML for those servers; Go template `{{...}}` would be parse errors to an HTML server. This is evidence of demand for, and the limits of, the multi-LSP-on-one-buffer workaround.

### Gaps
- No authoritative feature matrix for templ LSP (exact list of completions/hover/definition/diagnostics) was found; its README is one line and docs focus on setup. The proxy source confirms request forwarding, but per-feature templ-native behavior was not exhaustively traced.
- No benchmarks or issue data on source-map failure rates/edge cases (multi-line expressions, generated code drift) were collected.
- templ's handling of CSS/JS diagnostics (as opposed to formatting) is not documented; evidence indicates none.

## 3. Other Go template language servers and editor plugins

### Takeaway
No dedicated LSP for Go `html/template` was found. The landscape is: gopls (Go-template actions only), templ (a different Go HTML templating language with a gopls proxy), SuperHTML (a Zig HTML LSP with its own templating language), and editor-side syntax highlighting/tree-sitter. JetBrains GoLand has proprietary built-in Go template support, but it is not an LSP and not reusable. This is a genuine greenfield gap, not a crowded market.

### Cited Findings
- A web search for `"gotmpl" language server LSP neovim` returned only gopls/nvim-lspconfig configuration material and tree-sitter templ results, not a dedicated gotmpl server — search performed 2026-12-14; representative results: [nvim-lspconfig gopls config with `gotmpl` filetype](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua), [templ IDE docs](https://templ.guide/developer-tools/ide-support/).
- gopls is the only Go-team template LSP; its scope is documented in §1 — [Gopls: Support for template files](https://go.dev/gopls/features/templates).
- SuperHTML is "HTML Validator, Formatter, LSP, and Templating Language Library" written in Zig, MIT-licensed; its templates are valid HTML with scripted attributes (e.g. `<ul :loop="$page.tags">`), not Go `{{...}}` — [superhtml repo](https://github.com/kristoff-it/superhtml), [Zine/SuperHTML blog](https://kristoff.it/blog/zine-ssg-zig), [LICENSE](https://github.com/kristoff-it/superhtml/blob/main/LICENSE).
- SuperHTML's author claims it is "the first language server for HTML that implements the whole HTML spec" and the first HTML LSP that reports syntax errors; it deliberately deviates from the spec where auto-closing tags would hide editing mistakes — [The First HTML LSP That Reports Syntax Errors](https://kristoff.it/blog/first-html-lsp).
- SuperHTML ships a VSCode extension that bundles a **WASM build** of the language server, so no CLI install is needed; it also ships native binaries and supports Neovim — [superhtml README](https://github.com/kristoff-it/superhtml), [Ziggit announcement](https://ziggit.dev/t/superhtml-a-html-language-server/4993).
- JetBrains GoLand has built-in Go template editing support (completion, navigation, refactoring), described in a 2018 JetBrains blog post that is cited in the gopls feature request — [JetBrains: Go templates made easy](https://blog.jetbrains.com/go/2018/12/14/go-templates-made-easy/), [golang/go#36911](https://github.com/golang/go/issues/36911). It is proprietary and not an LSP.
- templ's editor ecosystem includes a VS Code extension, JetBrains plugin, Neovim tree-sitter parser, Helix built-in support, and Emacs `templ-ts-mode` — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/), [templ-ts-mode](https://github.com/danderson/templ-ts-mode).
- Neovim's `gotmpl` tree-sitter grammar and queries exist, but they cover template actions, not a full HTML/CSS/JS document model — see §5.

### Inferences
- The absence of a dedicated `html/template` LSP after gopls' 2021 template release suggests either (a) gopls' action-level support is "good enough" for most users, or (b) the hard part (HTML/CSS/JS + package association + escaping) has not been worth building. The existence of templ and SuperHTML shows demand for richer HTML templating DX, but in different language ecosystems.
- A new server should not compete with gopls on Go-template action syntax; it should compete on whole-document HTML/CSS/JS correctness, package/FuncMap awareness, and escaping diagnostics.
- SuperHTML is the best proof that a single-binary, spec-aware HTML LSP with formatting is viable and appreciated; its missing pieces (Go templates, CSS/JS intelligence) are exactly the proposed project's scope.

### Gaps
- No evidence of a maintained VS Code extension or LSP dedicated to `html/template` beyond gopls; search results were sparse. This is a negative finding, not exhaustive proof.
- Mason registry contents were not independently audited; templ docs state Mason/mason-lspconfig support, and nvim-lspconfig has configs for gopls/html/cssls/ts_ls/emmet/tailwind — [templ IDE docs](https://templ.guide/developer-tools/ide-support/), [nvim-lspconfig lsp directory](https://github.com/neovim/nvim-lspconfig/tree/master/lsp). Exact package names/versions in Mason were not verified.
- Emacs support for Go templates specifically (as opposed to templ) was not verified; only `templ-ts-mode` and generic tree-sitter modes were confirmed.

## 4. Multi-language / embedded-language servers and frameworks: how they decompose and merge

### Takeaway
The mature pattern is **virtual documents + source maps + service plugins**: a language-owned front end parses the file, emits one virtual document per embedded language (TS/JS, CSS, HTML), records mappings to the original offsets, runs each language service against its virtual document, and maps results back. Volar generalizes this into a framework; Svelte and Astro build on similar ideas. All are TypeScript/Node, MIT-licensed, and not embeddable in a Go binary. The architectural lesson transfers; the code does not.

### Cited Findings

**Volar (Vue, Astro, generic embedded-language framework)**
- Volar.js is MIT-licensed, ~1.3k stars, actively pushed (2026-12-06) — [volarjs/volar.js](https://github.com/volarjs/volar.js).
- `@volar/language-core` defines `LanguagePlugin` with `createVirtualCode`/`updateVirtualCode`/`disposeVirtualCode`; a `VirtualCode` has `id`, `languageId`, `snapshot`, `mappings`, optional `embeddedCodes`, and optional `linkedCodeMappings` — [language-core types.ts](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts), [Languages reference](https://volarjs.dev/reference/languages).
- Embedded languages are represented by a `VirtualCode` whose `embeddedCodes` property contains child `VirtualCode` instances — [Languages reference: Embedded languages](https://volarjs.dev/reference/languages).
- `@volar/source-map` provides `Mapping` with `sourceOffsets`, `generatedOffsets`, `lengths`, and arbitrary `data`; `SourceMap` maps positions both ways and supports filtering by mapping data — [@volar/source-map](https://www.npmjs.com/package/@volar/source-map), [source-map package](https://github.com/volarjs/volar.js/tree/master/packages/source-map).
- `@volar/language-service` is a plugin system: each `ServicePlugin` declares capabilities and implements LSP-shaped methods (`provideCompletionItems`, `provideHover`, etc.); each request iterates registered plugins, translates coordinates through virtual mappings, and aggregates results — [Services reference](https://volarjs.dev/reference/services), [Language Service System (DeepWiki)](https://deepwiki.com/volarjs/volar.js/4-language-service-system).
- `@volar/language-server` is the LSP layer over the language service; `@volar/vscode` is the VS Code client — [Volar README](https://github.com/volarjs/volar.js).
- Volar's docs describe the canonical decomposition for an HTML-like language: "if you were to implement a Volar language server for HTML, you would likely end up with three different services, one for general HTML support, one for CSS support and one for JavaScript support, the latter two being used for `<style>` and `<script>` tags respectively" — [Services reference](https://volarjs.dev/reference/services).
- Astro's language server is "powered by Volar"; Astro language tools provide definition, hover, completion, signatures, syntax highlighting, folding, and Emmet — [withastro/language-tools README](https://github.com/withastro/language-tools). That repo is no longer used for active development; content moved to `withastro/astro/packages/language-tools` — same README.
- Vue's official language tooling is Volar-based (`vuejs/language-tools`); a third-party comparison describes the resulting design as virtual TypeScript generation plus source mapping for Vue SFCs — [vuejs/language-tools](https://github.com/vuejs/language-tools), [Volar architecture comparison](https://www.mironsoft.de/en/blog/vue-volar-vs-vue-language-server-comparing-ide-tooling).
- Svelte's language tools are a separate LSP implementation: the repo contains "a library implementing the Language Server Protocol (LSP)" and a VS Code extension; it handles `.svelte` files mixing HTMLx and JavaScript — [sveltejs/language-tools README](https://github.com/sveltejs/language-tools). Svelte is MIT-licensed and actively maintained (pushed 2026-12-11) — same repo.
- Angular's language service is a TypeScript-based service integrated into the TypeScript/IDE toolchain, rather than a Volar-style generic framework — [Angular Language Service docs](https://angular.dev/tools/language-service). (See Gaps: exact standalone-LSP status not independently verified.)

**Standalone HTML/CSS/JS servers**
- `vscode-html-languageservice` is "the language smarts behind the HTML editing experience of Visual Studio Code and the Monaco editor"; it provides completion, hover, formatting, links, symbols, folding, and selection ranges, but "does not cover syntax highlighting" (VS Code uses TextMate grammars) — [README](https://github.com/microsoft/vscode-html-languageservice).
- `vscode-css-languageservice` provides CSS/LESS/SCSS validation, completion, hover, definition, references, highlights, links, symbols, code actions, colors, rename, folding, and selection ranges; it also does not cover syntax highlighting — [README](https://github.com/microsoft/vscode-css-languageservice).
- `typescript-language-server` is "a thin LSP interface" over the TypeScript `tsserver` API, because VS Code's TypeScript extension does not speak LSP; it exists so other editors can use tsserver — [README](https://github.com/typescript-language-server/typescript-language-server).
- Microsoft publishes the HTML **library** (`vscode-html-languageservice`, npm `5.6.2`, MIT), not a standalone HTML server; the npm name `vscode-html-languageserver` is a "placeholder published defensively to prevent dependency confusion" and is explicitly "not an active package" — [npm registry](https://registry.npmjs.org/vscode-html-languageserver), [npm library](https://registry.npmjs.org/vscode-html-languageservice). The standalone `vscode-html-language-server` binary commonly used by Neovim is extracted from VS Code by the community project `vscode-langservers-extracted`, which also provides `vscode-css-language-server`, `vscode-json-language-server`, and `vscode-eslint-language-server`, MIT-licensed — [vscode-langservers-extracted README](https://github.com/hrsh7th/vscode-langservers-extracted).
- `emmet-language-server` is a separate MIT-licensed Node language server for Emmet abbreviation expansion — [olrtg/emmet-language-server](https://github.com/olrtg/emmet-language-server). Emmet itself is an abbreviation expander, not a validator/type checker; VS Code documents it as an editor feature — [VS Code Emmet docs](https://code.visualstudio.com/docs/editor/emmet).
- SuperHTML is a native Zig LSP that validates the full HTML spec and formats HTML; it supports a templating language, and no CSS/JS analysis is documented — [superhtml repo](https://github.com/kristoff-it/superhtml), [blog](https://kristoff.it/blog/first-html-lsp).

**Merging behavior**
- Volar aggregates capabilities and results across service plugins; plugins declare capabilities up front so the server can advertise features and trigger characters — [Language Service Context and Plugins (DeepWiki)](https://deepwiki.com/volarjs/volar.js/4.1-language-service-context-and-plugins).
- Volar maps results back through `Mapper.toSourceRange` with `fallbackToAnyMatch` for ranges that cross mapping boundaries — [language-core types.ts](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts).
- Neovim, by contrast, does not merge LSP results into one virtual document: it attaches multiple clients to one buffer and lets the client combine completions/diagnostics; formatting must be filtered to one client — see §5.

### Inferences
- Volar's model is the right reference architecture for a Go template server: one source document -> a virtual "go-template actions" document, a virtual HTML document, virtual CSS documents per `<style>`, virtual JS documents per `<script>`/event handler, with mappings. Services can be native Go or delegated.
- Volar/Svelte/Astro cannot be embedded in a Go binary. They are Node/TypeScript programs that assume a JS ecosystem, `tsconfig`, npm resolution, etc. A Go implementation must re-create the document graph/source map and either implement services natively or orchestrate Node sidecars.
- The framework precedent also shows the feature set users expect: completion, hover, definition, references, diagnostics, symbols, folding, formatting, semantic tokens, and embedded-language delegation. A new server that only does template actions will feel like gopls.

### Gaps
- Angular's current architecture (whether it exposes a true LSP or only a tsserver plugin/VS Code extension) was not verified from source in this pass; treat the Angular claim as lower confidence.
- Svelte's exact delegation to `vscode-css-languageservice`/`vscode-html-languageservice` was not verified from its package manifests in this pass; only its README-level architecture is cited.
- No source found on how Volar handles formatting across multiple embedded services (e.g., conflict resolution when HTML and CSS formatters both edit overlapping ranges); this is relevant to a new server but was not investigated.

## 5. Neovim-specific prior art: what users do today

### Takeaway
Neovim users today combine three layers: (1) gopls attached to `gotmpl` for Go-template actions, (2) nvim-treesitter `gotmpl` for highlighting (which injects HTML/JS only inside `html`/`js` function-call string literals, not general markup), and (3) optionally unrelated `html`, `cssls`, `ts_ls`, `tailwindcss`, or `emmet_language_server` clients attached to the same buffer. There is no plugin that partitions a Go template buffer into Go/HTML/CSS/JS regions with proper source maps. otter.nvim is the closest generic mechanism, but it relies on tree-sitter captures and hidden buffers and has known latency/formatting limits.

### Cited Findings

**gopls in nvim-lspconfig**
- nvim-lspconfig's `gopls` config attaches to `{ "go", "gomod", "gowork", "gotmpl" }` — [gopls.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- That config sets only `semanticTokens = true`; it does **not** set `templateExtensions`, so with gopls' default `[]`, template features are disabled even though gopls is attached to `.gotmpl` files — [gopls.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua), [settings.md](https://github.com/golang/tools/blob/master/gopls/doc/settings.md). This is a concrete, easily fixed configuration gap and evidence that "attached" does not mean "working template support".
- nvim-lspconfig notes the gopls semantic-token default change since v0.22 and compensates client-side — [gopls.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).

**HTML/CSS/JS clients**
- nvim-lspconfig's `html` config runs `vscode-html-language-server --stdio` (from `vscode-langservers-extracted`) with `filetypes = { "html" }` and init options `provideFormatter = true`, `embeddedLanguages = { css = true, javascript = true }`, `configurationSection = { "html", "css", "javascript" }` — [html.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/html.lua). The `embeddedLanguages`/`configurationSection` options show the standalone HTML server has some notion of embedded CSS/JS, but the service itself is an HTML language service, not a CSS/JS analyzer — [vscode-html-languageservice README](https://github.com/microsoft/vscode-html-languageservice).
- nvim-lspconfig provides `cssls`, `ts_ls`, `tailwindcss`, and `emmet_language_server` configs, so users can attach those to the same buffer — [nvim-lspconfig lsp directory](https://github.com/neovim/nvim-lspconfig/tree/master/lsp).
- templ's Neovim docs explicitly recommend attaching `html`, `htmx`, and `tailwindcss` LSPs to the `templ` filetype alongside templ's own LSP — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/). This is the de facto "multi-LSP on one buffer" pattern for a Go HTML templating language.
- Neovim 0.11+ supports native LSP configuration via `vim.lsp.config()` and `vim.lsp.enable()`, with multiple clients allowed per buffer — [Neovim LSP docs](https://neovim.io/doc/user/lsp.html). nvim-lspconfig's role is now mainly to supply `lsp/*.lua` definitions consumed by that native API — [Neovim 0.11 LSP changes](https://neovim.io/doc/user/lsp.html).
- When multiple LSPs are attached, `vim.lsp.buf.format` may invoke more than one formatter; templ's docs work around this by shelling out to `templ fmt` and reloading the buffer — [templ IDE support docs](https://templ.guide/developer-tools/ide-support/). Neovim's `vim.lsp.buf.format({ filter = ... })` is the general mechanism for choosing a client — [Neovim LSP docs](https://neovim.io/doc/user/lsp.html).

**tree-sitter `gotmpl`**
- nvim-treesitter's `gotmpl` injections only inject into the first string argument of `printf`, `js`, and `html` function calls, plus comments; e.g. `{{ js "var a = 1 + 1" }}` -> JavaScript, `{{ html "<h1>hello</h1>" }}` -> HTML — [queries/gotmpl/injections.scm](https://github.com/nvim-treesitter/nvim-treesitter/blob/master/queries/gotmpl/injections.scm).
- The `gotmpl` highlight queries cover template identifiers, function calls, builtins, operators, delimiters, and actions; they do not define HTML tag/attribute captures for the surrounding document — [queries/gotmpl/highlights.scm](https://github.com/nvim-treesitter/nvim-treesitter/blob/master/queries/gotmpl/highlights.scm).
- Consequence: ordinary HTML markup around `{{...}}` is not parsed as HTML by the `gotmpl` parser; only the string arguments to `html`/`js` get embedded highlighting. This is a major highlighting/intelligence gap for real `html/template` files.
- nvim-treesitter's parser ecosystem includes a Go template grammar (`tree-sitter-go-template`) and a templ grammar; templ's docs recommend `:TSInstall templ` — [templ IDE docs](https://templ.guide/developer-tools/ide-support/), [nvim-treesitter](https://github.com/nvim-treesitter/nvim-treesitter).

**otter.nvim**
- otter.nvim creates hidden "otter buffers" per embedded language, populated from tree-sitter injection captures, and forwards LSP requests from the main buffer to those buffers; it keeps line numbers aligned by inserting blank lines, a technique borrowed from Quarto's VS Code extension — [otter.nvim README](https://github.com/jmbuhr/otter.nvim).
- It supports hover, signature help, definition, completion (nvim-cmp source), diagnostics, and formatting, with configurable pre/post buffers and whitespace handling — [otter.nvim README](https://github.com/jmbuhr/otter.nvim).
- Known limitations: diagnostics often do not appear until save; hover/definition require `otter.ask_{action}()` wrappers rather than `vim.lsp.buf.*`; formatting can replace too much code in JS/TS; languages that depend on project-specific configuration (e.g. Rust) work poorly; formatting requires `textDocument/rangeFormatting` — [b0o's otter.nvim notes](https://gist.github.com/b0o/59a46ecfdb1196312da0c92273b56aa8), [otter.nvim README](https://github.com/jmbuhr/otter.nvim).
- otter.nvim's design is explicitly a library/toolkit, not a language-specific server; it depends on a tree-sitter query that captures both the language and the embedded code — [otter.nvim README](https://github.com/jmbuhr/otter.nvim), [LibHunt discussion](https://libhunt.com/posts/1250796-otter-nvim-lsp-features-for-embedded-languages-e-g-code-chunks-in-markdown).
- For `gotmpl`, otter would only see the injections that nvim-treesitter defines (the `html`/`js` string arguments), not general markup; so it does not solve the general Go-template HTML problem — inference from the injection query.

**Other editors**
- Helix has built-in templ support (merged in PR 8540, after 23.05) — [templ IDE docs](https://templ.guide/developer-tools/ide-support/).
- Emacs has `templ-ts-mode` for templ files, requiring the templ tree-sitter parser — [templ-ts-mode](https://github.com/danderson/templ-ts-mode).
- Vim/Neovim users can configure `templ` LSP via `vim-lsp` or nvim-lspconfig; templ docs include both — [templ IDE docs](https://templ.guide/developer-tools/ide-support/).

### Inferences
- The Neovim status quo is "many clients, no shared document model". Each client independently parses the raw buffer; an HTML client sees `{{...}}` as text/errors, a Go client sees HTML as template text, and CSS/JS clients see neither unless separately attached. There is no cross-client source mapping.
- A Neovim-first server should present as **one** LSP client for the template buffer, with a single `vim.lsp.config('gohtml', { filetypes = { 'gotmpl', 'tmpl', 'html' }, root_markers = { 'go.mod', '.git' } })`, and should own formatting to avoid the multi-formatter problem templ documents.
- The `gotmpl` injection query is a useful precedent for region detection but is too narrow: it only recognizes explicit `html`/`js` calls. A new parser must treat the whole document as HTML-with-actions and classify `<style>`, `<script>`, `style=`, `on*=` regions.
- otter.nvim's hidden-buffer approach is a workaround for editors/servers that cannot virtualize documents. A native server with real source maps should beat it on latency, diagnostics freshness, and formatting correctness.

### Gaps
- No Neovim plugin specifically for `html/template` + HTML/CSS/JS with region-aware LSP was found; only generic multi-client setups and otter.nvim. Negative finding.
- Exact behavior of `vscode-html-language-server` on `{{...}}` (does it error, ignore, or format around it?) was not tested; it is an HTML parser, so template actions are likely text or parse errors — inference.
- Mason package availability for a hypothetical new server is unknown; templ docs state Mason support, but the registry was not audited.

## 6. HTML/CSS/JS language service libraries: runtime, license, embeddability

### Takeaway
The mature HTML/CSS language services are **TypeScript libraries** (MIT) that run under Node; the standalone servers are community-extracted Node binaries. TypeScript's language service is Node-only and requires a `tsserver` project. None can be linked into a Go binary. Practical options are: (a) implement native Go parsers/analyzers for the subset you need, (b) spawn Node sidecars over LSP (packaging cost), or (c) use Go-native parsers (`x/net/html`, `tdewolff/parse`, `esbuild`) that provide syntax/AST but not full editor intelligence.

### Cited Findings

| Component | Language/runtime | License | What it provides | Embeddable in Go? |
|---|---|---|---|---|
| `vscode-html-languageservice` | TypeScript / Node | MIT — [README](https://github.com/microsoft/vscode-html-languageservice) | HTML completion, hover, format, links, symbols, folding, selection; no syntax highlighting | No: JS library, Node APIs. Could run under a JS runtime, but not linkable. |
| `vscode-css-languageservice` | TypeScript / Node | MIT — [README](https://github.com/microsoft/vscode-css-languageservice) | CSS/LESS/SCSS validation, completion, hover, definition, references, highlights, links, symbols, code actions, colors, rename, folding, selection | No, same as above. |
| `typescript-language-server` | TypeScript / Node, wraps `tsserver` | MIT — [README](https://github.com/typescript-language-server/typescript-language-server) | LSP over tsserver: completion, diagnostics, navigation, refactors, inlay hints, code lenses | No: requires Node + TypeScript project + tsserver. |
| `vscode-html-language-server` / `vscode-css-language-server` | Node binaries extracted from VS Code | MIT — [vscode-langservers-extracted](https://github.com/hrsh7th/vscode-langservers-extracted) | Standalone stdio servers wrapping the above libraries | No: separate Node process (could be a sidecar). |
| SuperHTML | Zig native, WASM build for VS Code | MIT — [LICENSE](https://github.com/kristoff-it/superhtml/blob/main/LICENSE) | Full HTML spec validation, formatting, LSP; own templating language | No Go embedding; can run as a sidecar binary. WASM build is proof of portable packaging. |
| Emmet language server | TypeScript / Node | MIT — [repo](https://github.com/olrtg/emmet-language-server) | Emmet abbreviation expansion | No; sidecar only. |
| `golang.org/x/net/html` | Go | BSD-3-Clause — [pkg.go.dev](https://pkg.go.dev/golang.org/x/net/html) | HTML tokenizer/parser, node tree | Yes; parser only, no completion/validation UX. |
| `github.com/tdewolff/parse/v2` | Go | MIT — [repo](https://github.com/tdewolff/parse) | Low-level HTML/CSS/JS lexers/parsers | Yes; building blocks, not language services. |
| `github.com/evanw/esbuild` | Go | MIT — [repo](https://github.com/evanw/esbuild) | JS/TS parser, transform, bundler; syntax diagnostics | Yes as a library (Go), but no type-aware completions/hover. |
| `github.com/dop251/goja` | Go | MIT — [repo](https://github.com/dop251/goja) | ECMAScript runtime in Go | Yes, but running a JS language service inside it is impractical (Node APIs, tsserver). |
| `golang.org/x/tools/go/packages` | Go | BSD-3-Clause — [pkg.go.dev](https://pkg.go.dev/golang.org/x/tools/go/packages) | Load/type-check Go packages, syntax/types info | Yes; key for FuncMap/package association without gopls. |
| `html/template` / `text/template` | Go stdlib | BSD-3-Clause — [pkg.go.dev/html/template](https://pkg.go.dev/html/template) | Parse/execute templates; contextual escaping in `html/template` | Yes; can be used for real parse/escape diagnostics. |

Additional findings:
- `vscode-html-languageservice` sources its element/attribute data from `microsoft/vscode-custom-data` — [README](https://github.com/microsoft/vscode-html-languageservice). A Go reimplementation would need an equivalent HTML/CSS data set; SuperHTML instead encodes the HTML spec — [superhtml repo](https://github.com/kristoff-it/superhtml).
- `vscode-html-languageservice` explicitly does not do syntax highlighting; VS Code uses TextMate grammars — [README](https://github.com/microsoft/vscode-html-languageservice). A new server must provide semantic tokens or rely on tree-sitter/TextMate for highlighting.
- SuperHTML's VSCode extension bundles a WASM build, demonstrating that a non-Node language server can be shipped to VS Code without a separate binary — [superhtml README](https://github.com/kristoff-it/superhtml). A Go server could similarly be compiled to WASM for browser/VS Code web, but native is simpler for Neovim.
- `html/template`'s escaper understands HTML, CSS, JavaScript, and URI contexts and rewrites actions at parse time (`urlescaper`, `attrescaper`, `htmlescaper`); it returns `ZgotmplZ` for unsafe CSS/URL content — [html/template docs](https://pkg.go.dev/html/template). This is the semantic model a Go-native template analyzer can reuse directly.
- Third-party analysis reports that `html/template` refuses some ambiguous contexts rather than guessing — for example, an action inside a JavaScript template literal — [analysis of html/template script escaping](https://dixon.cx/blog/go-html-template-script-tag-escaping.html). The precise Go-version behavior was not verified against the standard library source in this pass; a server should surface errors from `html/template` rather than reimplement its rules.

### Inferences
- A "single Go binary, no Node" product can cover Go-template actions, HTML structure, CSS/JS **syntax** diagnostics, and contextual escaping using Go libraries. It cannot match TypeScript's type-aware JS intelligence or the full CSS feature set without significant work.
- The pragmatic architecture is tiered: native Go core for template/HTML/CSS/JS syntax and escaping; optional Node sidecars for full `vscode-html-languageservice`/`vscode-css-languageservice`/`tsserver` features when installed. This keeps Neovim-first, single-binary defaults while allowing power users to opt into deeper JS/CSS.
- WASM is a viable distribution path for VS Code web (SuperHTML proves it), but not necessary for the Neovim-first MVP.
- `html/template`'s own parser is the best source of truth for escaping; reimplementing its context state machine would be risky and duplicative. Use it, with synthetic FuncMaps and template sets, and map its errors back to source positions.

### Gaps
- No Go port of `vscode-html-languageservice` or `vscode-css-languageservice` was found. Negative finding.
- Exact license/runtime of `vscode-html-language-server` as packaged by `vscode-langservers-extracted` is MIT per its README, but the bundled VS Code sources carry their own MIT license; redistribution obligations were not analyzed.
- No benchmark of embedding a JS engine (goja) plus a JS language service was found; judged impractical, but not measured.
- The completeness of `tdewolff/parse` and `esbuild` for CSS/JS editor features (error recovery, position mapping) was not evaluated in depth.

## 7. Concrete gaps a new LSP can fill without duplicating gopls

### Takeaway
The non-duplicative core is: **whole-document semantics for `html/template`** — a real HTML tree with template actions, embedded CSS/JS regions, package/FuncMap association, and `html/template` contextual-escaping diagnostics. gopls should remain the Go-symbol/type oracle for `.go` files (or be queried per symbol); the new server should own `.gotmpl`/`.tmpl`/template `.html` documents. Formatting, workspace symbols, cross-file template graph, and Neovim-native single-client integration are additional gaps.

### Cited Findings / Gap Analysis
1. **No HTML structure awareness in gopls.** gopls parses templates with `text/template`, so it cannot validate tag nesting, attribute names, unclosed elements, or HTML contexts — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go), [feature page](https://go.dev/gopls/features/templates). A new HTML-aware parser fills this. SuperHTML demonstrates users value real HTML syntax errors — [blog](https://kristoff.it/blog/first-html-lsp).
2. **No CSS/JS intelligence in gopls or templ.** gopls has no CSS/JS parser; templ delegates script/style formatting to Prettier and tells users to attach separate LSPs — [templ IDE docs](https://templ.guide/developer-tools/ide-support/). A new server can provide region-aware CSS/JS diagnostics/completion (native subset or sidecar).
3. **No contextual escaping diagnostics.** `html/template` is context-sensitive across HTML/CSS/JS/URI — [html/template docs](https://pkg.go.dev/html/template). gopls uses `text/template`, so it cannot run the escaper. A new server can run `html/template.Parse`/`Execute` with synthetic data and FuncMap stubs to flag unsafe actions before runtime. This is security-relevant and clearly not duplicative.
4. **No package/FuncMap association.** gopls' `Snapshot.Templates()` returns all template files in the view, and missing functions are stubbed — [snapshot.go](https://github.com/golang/tools/blob/master/gopls/internal/cache/snapshot.go), [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). A new server can statically analyze `template.ParseFiles`, `ParseGlob`, `embed.FS`, `template.New(...).Funcs(...)`, and map templates to packages and function sets. `go/packages` makes this feasible in Go — [go/packages](https://pkg.go.dev/golang.org/x/tools/go/packages). This enables accurate completion/hover/definition and "undefined function" diagnostics that gopls deliberately does not produce.
5. **No template graph / workspace symbols.** gopls docs list workspace symbol as TODO; definitions are global-scope and template-only — [feature page](https://go.dev/gopls/features/templates), [implementations.go](https://github.com/golang/tools/blob/master/gopls/internal/template/implementations.go). A new server can model `{{define}}`, `{{template}}`, `{{block}}`, cross-file references, unused templates, and render-site data shapes.
6. **No template formatting.** gopls has no template formatter — [feature page](https://go.dev/gopls/features/templates), [directory listing](https://github.com/golang/tools/tree/master/gopls/internal/template). templ has its own formatter but delegates CSS/JS to Prettier — [templ IDE docs](https://templ.guide/developer-tools/ide-support/). A single formatter over the whole document (actions + HTML + embedded CSS/JS) avoids multi-formatter conflicts.
7. **No single Neovim client for the whole document.** Today users attach gopls + html + cssls + ts_ls/tailwind and get independent, often conflicting parses — [templ IDE docs](https://templ.guide/developer-tools/ide-support/), [nvim-lspconfig html.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/html.lua). A single server with proper filetypes/root markers and formatting ownership is a better UX. otter.nvim is the closest generic workaround but has latency/formatting limits — [b0o notes](https://gist.github.com/b0o/59a46ecfdb1196312da0c92273b56aa8).
8. **No HTML/CSS/JS source-mapped delegation in Go.** Volar proves the virtual-document/service-plugin model — [Volar docs](https://volarjs.dev/reference/services), [language-core](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts); no Go implementation of this model for HTML templates was found. This is an architectural gap, not just a feature gap.
9. **gopls' template feature is off by default and misconfigured in Neovim.** `templateExtensions` defaults to `[]`; nvim-lspconfig attaches gopls to `gotmpl` but does not set the option — [settings.md](https://github.com/golang/tools/blob/master/gopls/doc/settings.md), [gopls.lua](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua). A new server can work out of the box with a sensible default set (`gotmpl`, `tmpl`, `gohtml`, `html` opt-in) and document coexistence with gopls.

### Inferences
- The safest product boundary is: **new server owns template documents; gopls owns `.go` documents.** For Go symbols referenced from templates, the new server can either (a) call gopls LSP methods (`workspace/symbol`, `textDocument/definition`, `textDocument/hover`) against the module, or (b) load packages with `go/packages` and resolve FuncMap identifiers directly. Option (b) avoids a second LSP hop and works when gopls is not running, but duplicates some gopls work; option (a) is more aligned with "don't duplicate gopls".
- If gopls template support is enabled simultaneously, users will get duplicate diagnostics/completions. The new server should either recommend disabling `templateExtensions` for gopls, or merge/dedupe gopls template results if it proxies them.
- The strongest MVP differentiators, in order: (1) HTML structure validation inside templates, (2) `html/template` escaping diagnostics, (3) FuncMap/package-aware completion and undefined-function diagnostics, (4) formatting, (5) CSS/JS region diagnostics. Full CSS/JS completion can be phase 2 via sidecars.
- A native Go HTML parser plus `html/template`'s escaper gives most of (1) and (2) without Node; SuperHTML shows the value of strict HTML validation, and `html/template` gives the exact Go semantics.

### Gaps
- No user research was conducted on which missing feature (HTML validation vs escaping vs FuncMap completion vs formatting) users prioritize. The ordering above is an inference from tool capabilities and pain points, not measured demand.
- No evidence on how often real projects use non-default delimiters, `.html` template extensions, or dynamic `ParseFiles` patterns; these affect parser/association design.
- No data on performance budgets for large template trees (hundreds of files) or on incremental parsing requirements; gopls reparses templates each time and calls them "small enough" — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). A new server may need a persistent index.

## 8. Cross-cutting lessons and recommended architecture

### Takeaway
Build a Go-native **document graph**: parse the template file once into a tree that interleaves HTML nodes, template actions, and embedded CSS/JS regions; maintain bidirectional offset mappings; run feature providers per region; merge results at the LSP boundary. Use gopls/`go/packages` only for Go symbol/type resolution. Follow templ's single-binary/proxy discipline, Volar's virtual-document/service model, and SuperHTML's strict-validation stance; avoid otter.nvim-style hidden buffers and avoid Node-only dependencies in the core.

### Cited Findings
- templ proves a single Go binary can host an LSP and delegate Go semantics to gopls via source-mapped proxying — [main.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/main.go), [proxy/server.go](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go).
- Volar proves the virtual-document + service-plugin + mapping architecture for embedded languages — [Languages](https://volarjs.dev/reference/languages), [Services](https://volarjs.dev/reference/services), [language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts).
- SuperHTML proves strict HTML validation + formatting + single-binary/WASM packaging is viable and valued — [repo](https://github.com/kristoff-it/superhtml), [blog](https://kristoff.it/blog/first-html-lsp).
- otter.nvim proves hidden-buffer forwarding works but has freshness/formatting/config limitations — [README](https://github.com/jmbuhr/otter.nvim), [notes](https://gist.github.com/b0o/59a46ecfdb1196312da0c92273b56aa8).
- vscode-html/css-languageservice define the feature bar for HTML/CSS (completion, hover, format, links, symbols, folding, selection, validation/rename/colors for CSS) — [HTML README](https://github.com/microsoft/vscode-html-languageservice), [CSS README](https://github.com/microsoft/vscode-css-languageservice).
- `html/template` provides the exact contextual escaping semantics a Go template server should reuse — [docs](https://pkg.go.dev/html/template).
- Neovim 0.11+ native LSP supports multiple clients per buffer and formatting filters; a single well-behaved client is simpler than orchestrating several — [Neovim LSP docs](https://neovim.io/doc/user/lsp.html).

### Inferences
- Recommended layering:
  1. **Document layer (Go):** scanner/parser for `html/template` that preserves source offsets; HTML tree builder; region classifier for `<style>`, `<script>`, `style=`, `on*=`; embedded CSS/JS tokenizers; bidirectional source map.
  2. **Go-semantic layer:** `go/packages` (or gopls LSP calls) to resolve the package, `FuncMap`, template sets from `ParseFiles`/`ParseGlob`/`embed`, and symbol definitions.
  3. **Feature layer:** completion/hover/definition/references/diagnostics/symbols/folding/formatting/semantic tokens, implemented per region and merged; escaping diagnostics from `html/template`.
  4. **LSP layer:** one stdio server, editor-agnostic; Neovim config first-class (`gotmpl`, `tmpl`, `gohtml`, opt-in `html`), VS Code/Helix/Emacs clients later.
  5. **Optional sidecars:** Node `vscode-html-language-server`, `vscode-css-language-server`, `typescript-language-server`, `emmet-language-server` for advanced features; never required for core.
- Avoid generating Go code like templ: `html/template` has no compile step; the document graph is the source of truth.
- Avoid attaching unrelated HTML/CSS/JS LSPs to the same buffer by default; that is the workaround the new server replaces. Document how to disable/avoid duplicates.
- For Neovim, ship an `nvim-lspconfig`-style config and Mason package; set `root_markers = { 'go.mod', '.git' }`; own formatting; provide tree-sitter queries/injections for HTML/CSS/JS regions as a fallback for users without the LSP.

### Gaps
- No prototype/benchmark exists to validate the document-graph design on real `html/template` corpora (Hugo, Grafana, Kubernetes, etc.); parser edge cases (actions in attributes, `<script>` type=text/template, nested templates, `{{/* comments */}}`) are unmeasured.
- No decision was made on gopls integration mechanism (LSP calls vs `go/packages`); both are viable, with different startup/latency/duplication trade-offs.
- No analysis of VS Code web/WASM constraints for a Go server; native binary + WASM may require separate builds.
