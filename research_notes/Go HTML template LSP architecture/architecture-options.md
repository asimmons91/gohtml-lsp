# Go HTML Template LSP: Architecture Options and Recommendation

**Scope:** a new editor-agnostic language server for Go's `html/template` (and the shared `text/template` action grammar), covering template actions plus HTML, CSS, and JavaScript, shipping first for Neovim. This is research and design analysis only; no implementation code is proposed here beyond interface sketches.

**Working assumptions (explicit, because the recommendation depends on them):**

- **A1.** The team is small: one to three engineers, not a full-time HTML/CSS/JS language-tooling team.
- **A2.** A single static binary and a no-Node-required install are top-three Neovim UX goals. Node is acceptable only as an optional sidecar for JavaScript/TypeScript.
- **A3.** "JavaScript support" means editing inline `<script>` and event-handler code with useful diagnostics/completion, not full project-wide TypeScript type checking. If full TS/JS intelligence is a launch requirement, architecture B or C becomes preferable.
- **A4.** Full Go type-aware completion for `{{.User.Name}}` is desirable but can ship after v1. v1 can provide template-aware syntax, function/template discovery, and a best-effort Go symbol index.
- **A5.** The project can depend on MIT/BSD-licensed code and data; embedding MDN-derived web data (CC BY-SA) requires legal review.

**Evidence labels:** "Cited" means sourced from a public URL. "Inference" means my judgment from those facts. "Estimate" means an engineering estimate, not a measurement. Effort figures are engineer-weeks for one senior engineer, including tests and docs, excluding design churn; treat them as ±50%.

**Current as of:** December 2026. Go 1.27.5 is the current standard-library documentation set ([pkg.go.dev/html/template](https://pkg.go.dev/html/template)); LSP 3.18 is the current protocol and 3.19 is upcoming ([LSP specifications](https://microsoft.github.io/language-server-protocol/specifications/specification-current)); Neovim 0.12 shipped in March 2026 ([Neovim 0.12 release](https://neovim.io/news/release-0.12/)).

---

## 1. What is the recommended architecture, and what decision framework selects it?

### Takeaway

Recommend **model E: a Go core with a Volar-inspired document graph, embedded template/HTML/CSS analysis, basic in-process JavaScript analysis, and optional child-server adapters for Go (gopls) and JavaScript/TypeScript (tsserver or a future native TS LSP)**. Ship v1 without full JS/TS type intelligence and without gopls-backed Go type inference. Design the child-server seam from day one, so the project can grow toward model C (orchestration) without rewriting the document model.

This is a sequencing decision, not a claim that Go can out-build Microsoft's HTML/CSS/JS services. If JavaScript/TypeScript intelligence is co-equal with HTML/CSS, model B is the better architecture. If a large team needs best-of-breed per language and can absorb packaging complexity, model C is the ceiling. Model D is not viable as the primary architecture because gopls is explicitly not extensible and its template support is deliberately shallow.

### Cited Findings

- LSP is client-driven and document-oriented: the client sends requests for a document URI and position; there is no standard "server pushes a virtual document" or "embedded document" concept. The spec also says it "currently assumes that one server serves one tool" and has no support for sharing one server between tools — [LSP 3.18 specification](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#languageServerProtocol). LSP 3.18 does add `workspace/textDocumentContent`, which lets a server request document content, but that is a content-fetch mechanism, not an embedded-language mechanism — [LSP 3.18, Text Document Content](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent).
- gopls template support works only inside the default `{{`/`}}` delimiters; it does not understand custom delimiters, does not understand scoping (all templates share one global scope), offers definitions/references/completions but not hover, and has no HTML/CSS/JS awareness — [gopls: Support for template files](https://go.dev/gopls/features/templates). Its parser uses `text/template`/`text/template/parse` over the whole file, treating HTML as plain text — [gopls/internal/template/parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). Its completion implementation collects symbols from parsed templates and does keyword/function/variable matching rather than Go type checking — [gopls/internal/template/completion.go](https://github.com/golang/tools/blob/master/gopls/internal/template/completion.go).
- gopls is not an extension platform: "the only way to extend gopls is to modify gopls" — [gopls design document](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md). Its internal packages are not importable as a library.
- templ's LSP is a proxy in front of gopls: it parses `.templ` files, generates Go, keeps a source map, rewrites positions and URIs in both directions, and merges diagnostics — [templ proxy server](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go). It uses full-document sync and regenerates Go on each change — same source, `TextDocumentSyncKindFull` and `DidChange`; it can preload every `.templ` file in the workspace — same source, `preload`. templ's own docs show the editor setup and note that script/style formatting is handed to Prettier — [templ IDE support](https://templ.guide/developer-tools/ide-support/).
- Volar's model is virtual code plus bidirectional source maps: a `VirtualCode` has `snapshot`, `mappings`, optional `embeddedCodes`, and mappings can carry feature flags (completion, diagnostics, navigation, semantic tokens, etc.) — [Volar language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts); [Volar first server guide](https://volarjs.dev/guides/first-server). Its source-map API returns *all* matching source/generated ranges and supports feature filtering — [Volar source-map README](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md). Volar is the framework behind Vue's language tools and is used by Astro's language server — [Vue language tools](https://github.com/vuejs/language-tools); [Astro language tools](https://github.com/withastro/language-tools).
- The mature HTML/CSS services are MIT-licensed Node libraries with broad feature sets (completion, hover, format, links, symbols, folding, selection ranges; CSS also validation, rename, colors) — [vscode-html-languageservice](https://github.com/microsoft/vscode-html-languageservice); [vscode-css-languageservice](https://github.com/microsoft/vscode-css-languageservice). The VS Code HTML language server (`vscode-html-languageserver`) is a Node LSP wrapper and depends on the CSS service — [VS Code HTML server package.json](https://github.com/microsoft/vscode/blob/main/extensions/html-language-features/server/package.json).
- `typescript-language-server` is a thin LSP adapter over `tsserver`; it exists because `tsserver` is not itself LSP — [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server). Its README notes Microsoft is working on TypeScript 7 written natively in Go with an LSP implementation, intended to supersede this project — same source. That is a future option for removing the Node dependency.
- SuperHTML is a Zig HTML validator/formatter/LSP with a syntax-only mode for templated HTML; its README says templated HTML (Jinja/Angular/Mustache) is not supported with full validation, and its VS Code extension bundles a WASM build — [SuperHTML](https://github.com/kristoff-it/superhtml). It demonstrates that a focused HTML LSP can ship as a small native binary/WASM, but it has no Go template semantics.
- Neovim 0.12 added pull diagnostics, workspace diagnostics, inline completion, semantic-token range requests, document links, linked editing, selection ranges, and dynamic registration; `vim.lsp.enable()` starts/stops clients and `:lsp` manages them — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12).
- otter.nvim works around the lack of virtual documents by creating hidden Neovim buffers for embedded code and proxying LSP requests client-side; its README documents that this is a client-side workaround and lists limitations such as single-file mode and diagnostics driven by autocommands — [otter.nvim](https://github.com/jmbuhr/otter.nvim).
- Existing dedicated Go template LSPs are small and fragmented: `yayolande/go-template-lsp` (diagnostics, hover, definition, folding, a type system; 51 stars as of Dec 2026) and `toba/go-template-lsp` (diagnostics, hover, definition, formatting, semantic tokens; archived as of 2026) — [yayolande/go-template-lsp](https://github.com/yayolande/go-template-lsp); [toba/go-template-lsp](https://github.com/toba/go-template-lsp); [GitHub API metadata](https://api.github.com/repos/toba/go-template-lsp). Neither claims embedded HTML/CSS/JS intelligence.

### Inferences

**Decision framework.** Weight the criteria according to the stated constraints. This is a judgment matrix, not a measurement.

Scores are 1–5, where **5 is best** (for effort and maintenance, 5 means least effort/burden).

| Criterion | Weight | A Monolith | B Node/Volar | C Orchestrator | D gopls satellite | E Hybrid Go core |
|---|---:|---:|---:|---:|---:|---:|
| Feature ceiling (HTML/CSS/JS/Go/template) | 25% | 2.5 | 4.5 | 4.8 | 1.5 | 3.8 |
| Neovim install / UX | 20% | 5.0 | 3.5 | 2.0 | 4.5 | 5.0 |
| Effort / time-to-market | 20% | 2.0 | 3.5 | 1.5 | 4.5 | 2.8 |
| Maintenance (5 = low burden) | 15% | 2.0 | 4.0 | 2.0 | 4.5 | 3.0 |
| Latency / footprint | 10% | 5.0 | 2.5 | 2.0 | 4.0 | 4.5 |
| Editor-agnosticism | 10% | 5.0 | 5.0 | 5.0 | 5.0 | 5.0 |
| **Weighted score** | | **3.33** | **3.88** | **2.90** | **3.75** | **3.91** |

The scores favor **E narrowly over B**. Sensitivity matters more than the exact numbers:

- If JavaScript/TypeScript intelligence gets 30–35% weight, **B wins** (its JS ceiling is much higher, and its Node cost is the same tax either way).
- If "no Node at all" is non-negotiable, **E or A** are the only options; E dominates A because A's JS ceiling is worse and its HTML/CSS work is similar.
- If the team is large and process isolation plus best-of-breed per language dominates, **C** can win despite the packaging cost.
- **D** is only rational as a stopgap or as an optional adapter inside E; it cannot deliver the requested HTML/CSS/JS surface.
- **A** is rational only if JS is explicitly cut and HTML/CSS scope is modest; otherwise it is a tar pit.

**Recommendation details:**

1. **Own the document graph in Go.** Parse template actions with `text/template/parse`, build a region tree, and maintain host-to-virtual mappings. This is the part no existing tool gives you correctly for Go templates.
2. **Embed HTML and CSS analysis.** Use [`golang.org/x/net/html`](https://pkg.go.dev/golang.org/x/net/html) (or a custom tolerant tokenizer) plus embedded web-data; use a CSS tokenizer/parser such as [`github.com/tdewolff/parse/v2/css`](https://github.com/tdewolff/parse). Do not attempt to match all of `vscode-html-languageservice` in v1; target the 80% that template authors use.
3. **Keep JavaScript basic in-process for v1.** Tokenization, bracket/string diagnostics, and a small completion set. Do not claim TypeScript parity. Put a `ChildServer` interface behind it so `typescript-language-server` (or the future native TS LSP) can be added in v1.1.
4. **Make gopls an optional child, not the core.** First use it in identity-mapped mode on the host template for `{{}}` symbol completion/definitions (gopls's template support is limited but cheap to try). Later, generate a virtual Go file for type-aware completion. Treat this as an enhancement, never a v1 dependency.
5. **Do not fork gopls.** The maintenance cost is open-ended and the upstream signal is explicitly against extension by plugins. A satellite or child process is the only sane integration.
6. **Ship a thin Neovim plugin, not logic in Lua.** Filetype detection, `vim.lsp.config`, treesitter queries, commands, health check, and docs. All language intelligence stays in the server so other editors get it for free.

```text
Neovim / VSCode / Helix / Zed
            │  LSP (stdio, 3.18)
            ▼
      gohtml-lsp (Go)
      ├── LSP adapter: capabilities, requests, diagnostics
      ├── document store: snapshots, line index, encoding
      ├── template core: actions, template graph, contexts
      ├── region tree + bidirectional source maps
      ├── providers: HTML, CSS, JS (basic), template/Go index
      └── child adapters (optional): gopls, tsserver/TS LSP,
          vscode-html/css servers as a fallback/benchmark
```

**What would change the recommendation:**

- A hard requirement for full TS/JS type checking at launch → **B** (Node/Volar with `vscode-html/css` and `typescript-language-server`).
- A hard requirement for best-in-class HTML/CSS/JS verified against VS Code → **B or C**, with E only if embedded quality is proven by a prototype.
- A team of 5+ with a mandate to own the orchestration layer → **C**.
- A one-person team shipping in under three months → **D** as a stopgap, or a deliberately tiny **A** (template + HTML only, no CSS/JS).

**Effort estimates (not measurements):**

| Model | MVP | v1 | Notes |
|---|---:|---:|---|
| A: Go monolith | 28–40 | 45–65 | Full JS/TS is not realistic; HTML/CSS parity is the long pole. |
| B: Node/Volar | 25–35 | 35–50 | Reuses HTML/CSS/TS services; custom Go template layer remains. |
| C: Orchestrator | 40–55 | 50–70 | Proxy/capability/lifecycle work dominates; packaging is worst. |
| D: gopls satellite | 6–10 (thin) | 18–28 (with HTML/CSS companion) | Fork option: 100+ and ongoing. |
| E: Hybrid Go core | 28–38 | 40–55 | +8–12 for a TS/JS sidecar; +4–8 for gopls Go types. |

### Gaps

- No public benchmark compares completion latency or memory of templ, superhtml, gopls template mode, and the VS Code services on the same Go template corpus. The latency and footprint figures here are estimates from architecture, not measurements.
- No reliable data on how many Neovim users will accept a Node sidecar, or how many already have Node via Mason. The recommendation treats this as a product assumption, not a measured fact.
- TypeScript 7's native Go LSP is announced in the `typescript-language-server` README, but its release date and LSP completeness as of December 2026 are not established here; this is a gap that could materially improve E.
- The licensing consequences of embedding MDN-derived `vscode-custom-data` (CC BY-SA 2.5 content) need legal review; this note flags the issue but does not resolve it.

---

## 2. How do the five architecture models compare on the required dimensions?

### Takeaway

B has the highest realistic feature ceiling for HTML/CSS/JS with the least language-tooling invention; C has the highest theoretical ceiling but the worst integration and packaging cost; E is the best fit for a small team shipping a single-binary Neovim-first server; A is only viable with a deliberately narrow scope; D cannot meet the feature brief. The table below is the summary; the subsections give the evidence and the per-model trade-offs.

### Cited Findings

**Summary matrix.** Ratings are 1–5 (5 best), estimates unless a cited fact supports them. "Footprint" includes runtime and typical warm memory; "latency" is perceived interactive latency after warm-up.

| Dimension | A: Go monolith | B: Node/Volar | C: Orchestrator | D: gopls satellite | E: Hybrid Go core |
|---|---|---|---|---|---|
| Template actions | 5 — own parser, best control | 4 — own parser or Go helper | 4 — own parser | 2 — gopls template mode | 5 — own parser |
| HTML ceiling | 3–4 — reimplement | 5 — vscode-html | 5 — child server | 1–2 — none | 4 — embedded |
| CSS ceiling | 3–4 — reimplement | 5 — vscode-css | 5 — child server | 1 — none | 4 — embedded |
| JS/TS ceiling | 1–2 — tokenizer only | 4–5 — tsserver | 5 — tsserver | 1 — none | 2 basic / 4 with sidecar |
| Go expression ceiling | 2–4 — index or gopls child | 3–4 — gopls child | 4 — gopls child | 3–4 — gopls | 3–4 — optional gopls |
| Effort | High (28–40 MVP) | Medium (25–35 MVP) | Very high (40–55 MVP) | Low (6–10 thin) | Medium-high (28–38 MVP) |
| Runtime footprint | 15–35 MB binary; 50–150 MB RSS | Node 20+ ~50 MB; 50–150 MB deps; 100–300 MB tsserver | 20 MB + gopls + Node servers; 300–700 MB RSS | gopls ~50 MB; low | 20–35 MB binary; 80–200 MB RSS; sidecar optional |
| Startup latency | <100 ms | 300–1000 ms | 1–3 s | 300 ms–2 s (gopls cold) | <100 ms core; sidecar +200–800 ms |
| Completion latency | <10 ms in-process | 20–100 ms warm | 50–200 ms warm, extra IPC | gopls-dependent | <20 ms in-process; child +50–200 ms |
| Packaging / install | Best: one binary, `go install`, Mason | npm/Mason; Node required; bundle possible but large | Worst: 3–4 servers + runtimes + version matrix | Good: binary + gopls | Best core; optional sidecar |
| Crash isolation | One process; panic recovery | One Node process (unless tsserver child) | Best: each child isolated | gopls child isolated | Core + optional child isolated |
| Maintenance | High for HTML/CSS data; JS tar pit | Medium; upstream libs maintained, Volar/TS churn | Highest; protocol/capability/version matrix | Low if satellite; impossible if fork | Medium-high; embedded HTML/CSS maintenance |
| Editor-agnostic | Excellent | Excellent | Excellent but complex capabilities | Excellent | Excellent |
| Neovim UX | Excellent | Good with Mason; Node + memory | Fair: many processes, logs | Good install, poor features | Excellent |
| Licensing | BSD/MIT; MDN data issue | MIT/Apache; Node notices | Same as B + gopls BSD | BSD | BSD/MIT; MDN data issue |
| Key risk | Reimplementing mature services; no JS | Volar is TS-centric; Go templates are not TS | Proxy complexity; child servers don't understand templates | gopls roadmap and shallow template support | HTML/CSS parity; JS gap; dual stack |

**Model A — monolithic Go binary.**

- *Sketch:* one Go process; `text/template/parse` for actions; own tolerant HTML tokenizer/tree; CSS parser; JS tokenizer; in-process completion/hover/diagnostics/formatting; optional gopls child for Go expressions.
- *Evidence:* gopls's template parser is a useful example of action parsing over a whole file, but it is deliberately not HTML-aware — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). SuperHTML shows a focused HTML LSP can be built natively, but also shows the scope: it validates the WHATWG HTML spec, formats, and still only supports templated HTML in syntax-only mode — [SuperHTML](https://github.com/kristoff-it/superhtml). The VS Code HTML/CSS services define the feature bar for completion, hover, links, symbols, folding, and formatting — [vscode-html-languageservice](https://github.com/microsoft/vscode-html-languageservice); [vscode-css-languageservice](https://github.com/microsoft/vscode-css-languageservice).
- *Feature ceiling:* template semantics can be best-in-class because the parser is yours. HTML/CSS can be "good enough" for template authors but will lag the VS Code services on web-data completeness, formatting, and edge cases. JS is tokenizer-level at best; full JS/TS type checking is not realistic.
- *Effort:* 28–40 engineer-weeks for a template+HTML+basic-CSS MVP; 45–65 for a credible v1 with CSS and basic JS. JS parity is effectively unbounded.
- *Footprint/latency:* best in class; no IPC, no Node, no tsserver.
- *Packaging/Neovim:* best; one static binary, `go install`, Mason, no Node. This is a real differentiator.
- *Crash isolation:* one process; a parser panic can take down the server unless every entry point recovers. Fuzzing is mandatory.
- *Maintenance:* owned HTML/CSS data and parsers are a permanent tax. Web data changes; formatting expectations change; JS is a moving target.
- *Licensing:* Go stdlib BSD-3; own code; if embedding `vscode-custom-data`, MDN content is CC BY-SA 2.5 and needs review.
- *Key risks:* underestimating HTML/CSS; JS scope creep; Go type inference; no ecosystem for third-party providers (Tailwind/Emmet).
- *When to choose:* a narrow v1 (template + HTML, CSS later, JS explicitly out) and a hard single-binary requirement.

**Model B — Node/TypeScript server in the Volar style.**

- *Sketch:* Node LSP server; Volar-style `LanguagePlugin`/`VirtualCode`; template parser in TS or a Go helper; `vscode-html-languageservice`, `vscode-css-languageservice`; TypeScript/tsserver for JS/TS; gopls child for Go expressions.
- *Evidence:* Volar provides the virtual-code/embedded-code/source-map machinery and feature-filtered mappings — [Volar first server](https://volarjs.dev/guides/first-server); [Volar language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts); [Volar source-map](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md). Vue and Astro use it — [Vue language tools](https://github.com/vuejs/language-tools); [Astro language tools](https://github.com/withastro/language-tools). Astro's language server depends on `@volar/language-server` plus `volar-service-html`, `volar-service-css`, `volar-service-emmet`, and `volar-service-prettier`, which is a ready-made Node/Volar stack for embedded web languages — [Astro language-server package.json](https://github.com/withastro/language-tools/blob/main/packages/language-server/package.json). Svelte's language tools use a similar virtual-code approach via `svelte2tsx` rather than Volar — [Svelte language tools](https://github.com/sveltejs/language-tools). The HTML/CSS services are mature MIT libraries — [vscode-html-languageservice](https://github.com/microsoft/vscode-html-languageservice); [vscode-css-languageservice](https://github.com/microsoft/vscode-css-languageservice). `typescript-language-server` is the standard LSP bridge to tsserver — [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server).
- *Feature ceiling:* highest realistic for HTML/CSS/JS. Go template semantics are still custom; Go type info still needs gopls or generated Go. Volar's model is TypeScript-centric, so Go template actions are "foreign" virtual code and need a separate service path.
- *Effort:* 25–35 engineer-weeks for MVP if the team knows Volar/TS; 35–50 for v1. Less language invention, more integration and packaging.
- *Footprint/latency:* Node runtime plus dependencies; tsserver is memory-hungry; startup is hundreds of milliseconds to seconds; completion is fast once warm.
- *Packaging/Neovim:* npm/Mason works, but Node is a hard dependency; bundling Node SEA/Bun produces a large binary and complicates cross-compilation. Version skew between server, TypeScript, and tsserver is a support burden.
- *Crash isolation:* one Node process; a tsserver crash can be isolated if it runs as a child, but the language server itself is a single point of failure. Worker threads help but add complexity.
- *Maintenance:* upstream libraries are maintained, but Volar and TypeScript evolve; the Go template layer is yours. Still less maintenance than reimplementing HTML/CSS.
- *Licensing:* MIT (Volar, VS Code services, otter), Apache-2.0 for TypeScript; permissive. Node notices required.
- *Key risks:* Volar's TS assumptions; mapping Go actions into a TS-shaped virtual file; tsserver virtual-document type errors; Node install friction; memory.
- *When to choose:* JS/TS intelligence is a launch requirement, or the team is already a TypeScript language-tooling team.

**Model C — Go or TS orchestrator/proxy.**

- *Sketch:* own document model; spawn gopls plus `vscode-html-languageserver`, `vscode-css-languageserver`, and `typescript-language-server` as children; create virtual documents; translate requests/responses; merge diagnostics.
- *Evidence:* templ proves the proxy pattern for one child (gopls): parse, generate, source-map, rewrite URIs/positions, merge diagnostics — [templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go). otter.nvim proves client-side request routing over hidden buffers, with documented limitations — [otter.nvim](https://github.com/jmbuhr/otter.nvim). The LSP spec explicitly assumes one server per tool and has no server-sharing mechanism — [LSP 3.18](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#languageServerProtocol). There is no mature, general multi-child LSP orchestrator for this exact stack; Volar does the equivalent in-process for TS/CSS/HTML rather than by spawning separate servers — [Volar](https://github.com/volarjs/volar.js).
- *Feature ceiling:* highest theoretical: each language gets its best-in-class server. In practice, child servers do not understand Go template actions, so each must be fed a masked/extracted virtual document, and results must be filtered and mapped. The integration, not the child features, becomes the ceiling.
- *Effort:* 40–55 engineer-weeks for MVP; 50–70 for robust v1. Proxy lifecycle, capabilities, dynamic registration, cancellation, progress, diagnostics, and child restarts are all real work.
- *Footprint/latency:* worst: 3–4 processes and runtimes; 300–700 MB RSS is plausible; startup 1–3 seconds; every completion pays an extra IPC hop.
- *Packaging/Neovim:* worst. The server must locate or bundle gopls, Node, HTML/CSS servers, and tsserver, then manage versions and PATH. Mason can install pieces, but the matrix is large; offline/air-gapped installs are painful.
- *Crash isolation:* best: each child is isolated and restartable. The orchestrator itself is still a single point of failure for routing.
- *Maintenance:* highest: track child protocol changes, capability differences, version skew, and diagnostic semantics. This is a product in itself.
- *Editor-agnostic:* yes, but the capability matrix is large; clients that do not support a child feature simply lose it.
- *Neovim UX:* fair at best; many processes, logs, and restart paths. A single binary that supervises children can hide some of this, but users will notice startup and memory.
- *Licensing:* permissive (MIT/BSD/Apache), but more notices and more distribution surface.
- *Key risks:* proxy complexity; child servers that do not support virtual documents; overlapping mappings; duplicate diagnostics; cancellation/progress leakage; packaging.
- *When to choose:* a larger team with a hard requirement for best-of-breed per language and a willingness to own a runtime supervisor.

**Model D — gopls companion/plugin/fork.**

- *Sketch:* either (a) a satellite server that relies on gopls for all Go/template features and adds a thin editor surface, or (b) a fork of gopls with template/HTML/CSS/JS support.
- *Evidence:* gopls template support is limited to default delimiters, global scope, no hover, no HTML/CSS/JS; missing functions do not produce errors — [gopls templates](https://go.dev/gopls/features/templates). Its parser is `text/template`-based, not `html/template` context analysis — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). gopls is not extensible; the design doc says the only way to extend it is to modify it — [gopls design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md).
- *Feature ceiling:* low for the requested brief. A satellite can add HTML/CSS, but then it is really model E with a gopls adapter. A fork can theoretically do anything, but it inherits gopls's release cadence, internal churn, and test surface.
- *Effort:* 6–10 engineer-weeks for a thin template-only satellite; 18–28 for a satellite plus basic HTML/CSS; 100+ for a fork, with ongoing merge cost.
- *Footprint/latency:* gopls is the main cost; the satellite is small. gopls cold start dominates.
- *Packaging/Neovim:* good: a Go binary plus gopls, which Go users already have. But users may already run gopls on `gotmpl` files, causing duplicate diagnostics and competing features — [nvim-lspconfig gopls config](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- *Crash isolation:* gopls is a child; good.
- *Maintenance:* low for a satellite, impossible for a fork unless the team is funded like the Go team.
- *Licensing:* BSD-3; fine.
- *Key risks:* gopls roadmap is not yours; template support may change or remain shallow; no HTML/CSS/JS; no custom delimiters; no scoping.
- *When to choose:* a stopgap for Go template syntax and navigation while the real server is built; or as the optional Go-expression adapter inside E.

**Model E — hybrid Go core with embedded parsers and optional Node/tsserver.**

- *Sketch:* Go core owns the document graph, template parser, HTML/CSS analyzers, and basic JS; optional child adapters for gopls and tsserver; optional bundled runtime is a later packaging choice, not an architectural requirement.
- *Evidence:* the components exist: `text/template/parse` for actions with byte positions — [text/template/parse](https://pkg.go.dev/text/template/parse); `html/template` documents the context model to mirror — [html/template](https://pkg.go.dev/html/template); `golang.org/x/net/html` provides a tolerant HTML parser; CSS parsers such as `tdewolff/parse` are available; Volar provides the virtual-code/source-map design to copy — [Volar](https://github.com/volarjs/volar.js); templ and superhtml show the Go/Zig native-binary path is viable — [templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go); [SuperHTML](https://github.com/kristoff-it/superhtml).
- *Feature ceiling:* good template semantics and good-enough HTML/CSS; JS basic in-process, high with a sidecar. Less than B/C on JS and web-data completeness, but substantially better than A on JS (because the sidecar is a first-class seam) and better than D on everything.
- *Effort:* 28–38 engineer-weeks for MVP; 40–55 for v1; +8–12 for a TS/JS sidecar; +4–8 for gopls-based Go types.
- *Footprint/latency:* single binary, fast startup, low memory; sidecar only when JavaScript/TypeScript is enabled.
- *Packaging/Neovim:* best core UX; optional sidecar adds a documented dependency rather than a mandatory one.
- *Crash isolation:* core is one process with recovery; sidecar is isolated.
- *Maintenance:* medium-high: embedded HTML/CSS must be maintained; the sidecar interface keeps JS from contaminating the core.
- *Licensing:* BSD/MIT; MDN data issue remains.
- *Key risks:* HTML/CSS parity; JS expectations; dual-stack complexity if the sidecar is poorly isolated; ecosystem providers (Tailwind/Emmet).
- *When to choose:* the stated constraints: Neovim-first, editor-agnostic, small team, single-binary preference, JS secondary.

### Inferences

**Per-model verdicts:**

- **A:** choose only for a deliberately narrow "template + HTML" server with CSS later and JS explicitly out. Do not choose it if you promise JS.
- **B:** choose if JS/TS is a launch requirement or the team is TypeScript-native. It has the best feature-per-effort ratio for web languages, at the cost of Node and Volar's TS-centric model.
- **C:** choose only with a larger team and a strategic need to own the orchestration layer. It is the most expensive way to get the same features that B can get in-process.
- **D:** do not choose as the primary architecture. Use gopls as an optional child inside E for Go expression symbols/definitions, and later for generated-Go type checking.
- **E:** recommended for the stated constraints. It is the only model that combines a single-binary Neovim UX with a credible path to JS/TS and Go type intelligence.

**Why not simply "Go core + spawn vscode-html-languageserver"?** That is model C with one child per web language. It eliminates the need to write HTML/CSS, but it reintroduces Node and packaging complexity, and it still requires masking/template-aware routing. If Node is acceptable, model B is a cleaner version of the same idea because Volar already solves in-process composition and source maps. If Node is not acceptable, model E is the coherent choice. A Go proxy to Node servers is the worst of both worlds for a small team.

**Why not use gopls template support as the core?** Because it does not understand HTML/CSS/JS, does not scope templates, does not support custom delimiters, and has no hover — [gopls templates](https://go.dev/gopls/features/templates). It is a useful optional adapter, not a foundation.

### Gaps

- No head-to-head benchmark of model B vs. E on the same template corpus; the effort and latency estimates are architectural judgments.
- The actual feature gap between embedded Go HTML/CSS and `vscode-html/css-languageservice` is unknown until a prototype is measured. This is the single biggest risk in E.
- The maintenance cost of a gopls fork is not quantified; the 100+ engineer-week figure is an order-of-magnitude estimate, not a bottom-up plan.

---

## 3. What document model, regions, virtual documents, and source maps are needed?

### Takeaway

Use a **host document + region tree + virtual documents + bidirectional, segment-based source maps**, with a hybrid virtual-document strategy:

- **HTML:** a *masked, same-length* virtual document. Replace template actions with context-appropriate placeholders so positions are 1:1 and HTML parsing sees a coherent document.
- **CSS/JS:** *extracted* virtual documents for each `<style>`/`<script>`/`style=`/`on*=` region, with explicit segment maps back to the host.
- **Go/tsserver:** *generated* virtual documents only when needed (gopls generated-Go mode, or a TS sidecar), with mapped anchors and feature filtering.

Model overlapping/nested regions as a tree with a priority stack, not a flat list. Parse template branches as forks so `{{if}}`/`{{range}}`/`{{with}}` do not corrupt the HTML context. Use byte offsets as the canonical internal coordinate and convert to the negotiated LSP position encoding at the boundary.

### Cited Findings

- `text/template/parse` is the public parse tree for both `text/template` and `html/template`; positions are byte offsets in the original input, and the node types cover actions, fields, variables, pipelines, `if`/`range`/`with`/`template`, comments, `break`/`continue` — [text/template/parse](https://pkg.go.dev/text/template/parse). `html/template` uses the same parse tree but adds contextual escaping; its public docs describe the contexts and error codes — [html/template](https://pkg.go.dev/html/template).
- `html/template` treats actions as context-dependent values in HTML, CSS, JavaScript, and URI contexts; examples include `href="/search?q={{.}}"`, `style="border-{{.}}: 4px"`, `<script>var pair = {{.}};</script>`, and event handlers — [html/template Contexts](https://pkg.go.dev/html/template#hdr-Contexts). In Go 1.27, actions inside JavaScript template literals are escaped as expected; the old `ErrJSTemplate` error is deprecated — [html/template JavaScript](https://pkg.go.dev/html/template#hdr-JavaScript).
- `html/template` detects ambiguous contexts across `if`/`range`/`with` branches and template calls, with error codes such as `ErrAmbigContext`, `ErrBranchEnd`, `ErrEndContext`, `ErrRangeLoopReentry`, and `ErrOutputContext` — [html/template ErrorCode](https://pkg.go.dev/html/template#ErrorCode). `Template.Tree` is updated to be HTML-safe after the first execution, so analysis should use a fresh parse tree, not an executed one — [html/template Template](https://pkg.go.dev/html/template#Template).
- `text/template` supports custom delimiters via `Delims`, and nested template definitions/calls via `define`, `block`, and `template` — [text/template](https://pkg.go.dev/text/template). gopls does not support custom delimiters — [gopls templates](https://go.dev/gopls/features/templates).
- LSP positions default to UTF-16 code units and can be negotiated as UTF-8 or UTF-32; the server must convert using the document content, and line endings may be `\n`, `\r\n`, or `\r` — [LSP 3.18 Text Documents](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocuments).
- Volar models embedded languages as nested `VirtualCode` objects (`embeddedCodes`) with `mappings` and a `Mapper` that can return multiple source/generated ranges and filter by feature flags — [Volar language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts); [Volar source-map README](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md).
- otter.nvim's hidden-buffer approach demonstrates the client-side alternative and its limits: each embedded language gets a hidden buffer, requests are redirected by URI/position, and the README lists single-file mode and diagnostics limitations — [otter.nvim](https://github.com/jmbuhr/otter.nvim).

### Inferences

**3.1 Host document.**

```go
type Document struct {
    URI        URI
    Version    int
    LanguageID string
    Text       []byte          // immutable snapshot
    LineIndex  *LineIndex      // byte offset <-> line/character
    Encoding   PositionEncoding // utf-8, utf-16, utf-32
    Project    *Project
}
```

- Keep `Text` immutable per version; edits produce a new `Document`/`Snapshot`. This makes request handling and caching race-free.
- Canonical coordinates are **byte offsets**. Convert to LSP positions only at the protocol boundary, using the negotiated `PositionEncoding`. UTF-16 is the safe default because it is mandatory in LSP; UTF-8 is attractive for a Go server but only if the client offers it.
- The line index stores line-start byte offsets and handles `\n`, `\r\n`, and `\r`. Update incrementally on edits; rebuild only on large changes.

**3.2 Region tree.**

```go
type Region struct {
    ID       RegionID
    Kind     RegionKind   // TemplateAction, TemplateBlock, HTMLText, HTMLTag,
                          // HTMLAttr, HTMLAttrValue, CSSRule, CSSDecl, JSProgram,
                          // JSExpression, JSString, JSONValue, GoExpression, ...
    Host     Range        // byte offsets in host document
    Parent   *Region
    Children []*Region
    Virtual  VirtualID    // optional virtual document/segment
    Context  Context      // HTML/CSS/JS/template context stack
    Flags    FeatureFlags // which providers may serve this region
}
```

- A region tree, not a flat interval list, because `{{if}}` can contain HTML, and an HTML attribute can contain actions, and a JS string can contain an action.
- Each region has a **priority** derived from specificity: `GoExpression` > `JSString`/`CSSValue` > `JSProgram`/`CSSRule` > `HTMLAttrValue` > `HTMLTag` > `HTMLText` > `TemplateBlock`. The dispatcher collects all regions containing the cursor, sorts by priority, and asks providers in order.
- A host offset may belong to several regions. That is normal: `class="a {{if .X}}b{{end}}"` at the `b` is inside HTML attribute value, template block body, and HTML text. The HTML provider handles `b`; the template provider handles `.X`; the dispatcher must not merge unrelated completion lists.
- The region tree is a **syntactic tree of host ranges**, not the HTML tree. Actions can emit HTML structure (`template.HTML`), and branches can open/close tags across each other. Model HTML nodes as a forest per branch, not as a single tree that claims to represent all runtime output; when structure is ambiguous, fall back to text/context-level completion instead of guessing. This is a deliberate limitation: static analysis of `html/template` cannot know the output of an arbitrary `template.HTML` value.

**3.3 Virtual documents: three strategies.**

| Strategy | Used for | Content | Mapping | Trade-off |
|---|---|---|---|---|
| **Masked, same length** | HTML | Host text with actions replaced by context-valid placeholders of equal byte length | Identity; action ranges excluded | Positions stay 1:1; placeholders can change parse in pathological cases; branch handling still needed |
| **Extracted** | CSS, JS, JSON | Only the region text, with actions replaced by valid placeholders | Segment map host↔virtual | Cleaner parser input; every result must be mapped; nested regions need care |
| **Generated** | gopls/TS virtual files | Synthetic Go/TS code, not a copy of host text | Anchor/segment map; feature-filtered | Enables type-aware services; generation and mapping are the hard part |

**HTML masking.** Replace each action with a placeholder that preserves the surrounding grammar:

- HTML text: spaces (same byte length) or a neutral word; spaces are safest because they do not create text nodes that affect tag parsing.
- Attribute value: repeated `x` or `0`; for URL attributes use a safe relative URL like `#`; for `style` use `color:red`; for `on*` use `null`; for `<script>` use `null`; for `<style>` use `0` or a comment.
- Tag name / attribute name: actions here are usually invalid or ambiguous; mask with `div` / `data-x`, report a diagnostic, and do not offer host-language completion inside the action.
- Structural actions (`{{if}}`, `{{range}}`): do not simply replace with spaces and parse the union linearly. Parse each branch as a fork (see 3.4), or at minimum insert branch-boundary markers and parse each branch separately with the incoming context.

**CSS/JS extraction.** For `<style>` and `<script>` (and `style=`/`on*=` attributes), extract the region body into a virtual document. Replace actions with valid placeholders:

- CSS value: `var(--gohtml-placeholder-N)` or `0`; CSS string: `"__gohtml__"`; CSS URL: `url("__gohtml__")`.
- JS expression: `null` or a declared `__gohtml_value_N` of type `any`; JS string: `"__gohtml__"`; JS template literal: `__gohtml__`.
- JSON: `null` or `"__gohtml__"`.

The virtual document has a `Map` whose segments cover only copied host text; placeholders map to the corresponding action range as a zero-length or exact-length anchor. Child-server diagnostics that overlap placeholder ranges are dropped; child-server completion inside a placeholder is redirected to the template/Go provider.

**3.4 Branch-aware parsing (the important part).**

`html/template` statically walks every path through `{{if}}`, `{{range}}`, and `{{with}}` to compute the context at each action; if branches end in different contexts, it reports an error — [html/template ErrorCode](https://pkg.go.dev/html/template#ErrorCode). The language server should mirror this rather than pretending the template is a linear document.

Represent a template block as a fork:

```text
{{if .C}}
  <a href="{{.URL}}">
{{else}}
  <p>{{.Text}}</p>
{{end}}
```

- `IfRegion` has `Branches []Branch`; each branch has a `Body` region list and an `IncomingContext` (the context at the `{{if}}`).
- Parse each branch independently with a copy of the incoming HTML context. The branch body can open/close tags; the end context is recorded.
- At `{{end}}`, compare branch end contexts. If they differ, emit an `ErrBranchEnd`-style diagnostic at the `{{end}}` or at the divergent action; do not merge the branches into one bogus HTML tree.
- For completion inside a branch, use that branch's parse tree and context. For HTML diagnostics, report errors that are true in every branch, or mark branch-specific errors as warnings; avoid claiming a tag is unclosed when the other branch closes it.
- `{{range}}` body is parsed once but marked `Repeated`; duplicate-ID diagnostics inside a repeated body are suppressed. `{{with}}` changes the dot type/scope; record a scope frame.
- `{{template "name" .}}` is a call edge in the template graph; the callee's start context is the caller's context at the call. `{{block}}` is a definition plus a call.

This fork model is also the basis for `html/template`-compatible diagnostics. It is more work than a linear mask, but it prevents the worst false positives and makes completion context-correct.

**3.5 Template graph.**

- Nodes: template definitions (`{{define "name"}}`, `{{block "name" .}}`), the file's top-level template, and synthetic roots for files parsed together.
- Edges: `{{template "name" pipeline}}` calls, with the pipeline's dot type/scope.
- A file can belong to multiple template sets (e.g., parsed by two different handlers); model a `TemplateSet` per parse group, not a single global namespace.
- Cross-file operations (definition, references, rename, diagnostics) use the graph. `html/template` itself looks through template calls to compute context, and reports `ErrNoSuchTemplate` when a callee is missing — [html/template ErrorCode](https://pkg.go.dev/html/template#ErrorCode).

**3.6 Source maps.**

```go
type Mapping struct {
    HostStart, HostEnd       int // byte offsets; HostEnd may equal HostStart for anchors
    VirtualStart, VirtualEnd int
    Kind                     MappingKind // identity, copied, placeholder, generated
    Features                 FeatureFlags
}

type Map interface {
    ToHost(p Position) (Position, bool)
    ToVirtual(p Position) (Position, bool)
    ToHostRange(r Range) (Range, bool)
    ToVirtualRange(r Range) (Range, bool)
    AllAt(p Position) []Mapping // for overlapping/nested regions
}
```

Invariants:

- Segments are sorted by host start and virtual start; no two segments in the same map overlap in the virtual space unless the map is explicitly a multi-map.
- `ToHost` may return multiple candidates when a virtual position lies in a generated/placeholder region; the caller chooses by feature priority. Volar's API returns all matching ranges for exactly this reason — [Volar source-map README](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md).
- Every host byte in a non-action region maps to exactly one virtual byte for masked HTML; action regions are anchors, not copied content.
- Insertions at region boundaries use zero-length mappings with a stable `AnchorID` so completion at `{{`/`}}` is not ambiguous.
- Round-trip property: for every host offset in a copied segment, `ToVirtual` then `ToHost` returns the original offset. Fuzz this.
- Edits returned by providers must be mapped back to host ranges and rejected if they touch a placeholder-only region or cross an action boundary without an explicit intent.

**3.7 Overlap examples.**

**Example 1: actions inside an attribute.**

```html
<div class="card {{if .Active}}active{{else}}inactive{{end}} {{.Extra}}">
```

Regions:

- `HTMLAttrValue` for the whole `class` value.
- `HTMLText` segments `card `, `active`, `inactive`, ` `.
- `TemplateBlock` for `{{if .Active}}...{{end}}` with branches.
- `GoExpression` `.Active`, `.Extra`.

HTML masked document: `class="card                   active        inactive           "` (spaces for actions). The HTML parser sees a class value; completion outside actions returns class-name snippets; completion on `.Active` goes to the template provider. The `{{if}}` fork means the HTML tree has two possible class values; for completion, either branch is acceptable. For diagnostics, do not flag the duplicate `class` value; it is one attribute with conditional content.

**Example 2: CSS inside a style attribute with an action.**

```html
<div style="color: {{.Color}}; border-{{.Side}}: 4px">
```

Regions:

- `HTMLAttrValue` → `CSSDeclList` → `CSSProperty`/`CSSValue`.
- Actions inside CSS property names/values are Go expressions.

The CSS virtual doc: `color: var(--gohtml-1); border-var(--gohtml-2): 4px` is not valid CSS (property name placeholder), so parse the declaration list tolerantly and suppress CSS diagnostics in the property-name placeholder; CSS completion before the colon still works. `{{.Color}}` completion goes to Go. This is a case where the CSS provider's diagnostics are less trustworthy than its completion.

**Example 3: JavaScript inside `<script>` with a template action.**

```html
<script>
  const user = {{.User}};
  if (user.name === "{{.Name}}") { ... }
</script>
```

Regions: `JSProgram` → `JSExpression`/`JSString` + `GoExpression`.

JS virtual doc: `const user = null; if (user.name === "__gohtml__") { ... }`. JS completion outside actions works; hover on `user.name` is JS; completion inside `{{.User}}` is Go. If the action returns a non-JSON type, the placeholder `null` gives wrong JS inference; mark the expression type as `any` via a preamble declaration and accept some imprecision.

**Example 4: JS template literal.**

```html
<script>const msg = `Hello {{.Name}}`;</script>
```

Regions: `JSProgram` → `JSTemplateLiteral` → `GoExpression`. Go 1.27's `html/template` escapes actions inside JS template literals as expected — [html/template JavaScript](https://pkg.go.dev/html/template#hdr-JavaScript). Mask the action with a string fragment; JS completion inside the literal is string content; Go completion on `.Name` is template/Go. If the action is inside `${...}`, html/template documents that as outside the safe subset; emit a warning and still map to Go.

**3.8 Position encoding and edit mapping.**

- Internal byte offsets; LSP line/character conversion uses the negotiated encoding. UTF-16 surrogate pairs and combining characters are the classic off-by-one source; test with emoji, CJK, and combining marks.
- Completion `textEdit` ranges must be mapped back; reject edits whose host range intersects an action unless the provider is the template/Go provider.
- For Go imports or workspace edits, return a `WorkspaceEdit` targeting the Go file, not the template; templ does this for import additions — [templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go).

### Gaps

- No standard LSP representation for a virtual document or an embedded language. `workspace/textDocumentContent` helps a server fetch content, but it does not let a server publish a virtual document to the client — [LSP 3.18](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent). This is an inference from the spec, not a formal statement about all future extensions.
- The exact behavior of `html/template`'s internal context analyzer is not exposed as a public API. Mirroring it is reverse-engineering from docs, source, and behavior; the docs list the error codes but not the full state machine — [html/template](https://pkg.go.dev/html/template).
- The cost of branch-aware parsing on large templates with many nested `if`/`range` blocks is not measured. It could multiply parse work; benchmark before committing to full branch parsing for every keystroke.

---

## 4. Where do template actions interact with HTML/CSS/JS context, and what should completion do at boundaries?

### Takeaway

Treat every `{{...}}` action as an **opaque Go/template region** for HTML/CSS/JS providers, and treat the surrounding text as the host language. Completion dispatch is by the **most specific containing region**, not by a global merge. The host language provider owns everything outside actions; the template/Go provider owns everything inside actions; at the exact boundary, prefer the provider of the text being typed (inside `{{` → template; after `}}` → host). Diagnostics should mirror `html/template`'s contexts and error codes, with confidence labels to avoid false positives where data types are unknown.

### Cited Findings

- `html/template` understands HTML, CSS, JavaScript, and URIs; it rewrites each action pipeline with context-appropriate escapers at parse time, e.g. `href="/search?q={{.}}"` becomes `urlescaper | attrescaper`, while text becomes `htmlescaper` — [html/template Contexts](https://pkg.go.dev/html/template#hdr-Contexts).
- The context table covers HTML text, quoted attributes, URL attributes, event-handler JS strings/expressions, CSS properties/values/strings/URLs, and `<style>` selectors — [html/template Contexts table](https://pkg.go.dev/html/template#hdr-Contexts-1).
- `html/template` treats namespaced attributes as if the namespace were absent, strips a `data-` prefix when determining context, and always treats `xmlns:*` attributes as URLs; for example, `my:href` and `data-href` are URL contexts — [html/template Namespaced and data- attributes](https://pkg.go.dev/html/template#hdr-Namespaced_and_data__attributes).
- `html/template` interprets a subset of JavaScript; actions are safe as standalone values, quoted strings, or template literals without `${...}`, but unsafe in operators, regexps, property keys, property lookups, control flow, and `innerHTML` — [html/template JavaScript](https://pkg.go.dev/html/template#hdr-JavaScript). It also documents `<script type="application/json">` and `application/ld+json` as JSON contexts — same source.
- `html/template` typed strings (`HTML`, `CSS`, `JS`, `JSStr`, `URL`, `Srcset`, `HTMLAttr`) can bypass escaping and are a security risk if used with untrusted content — [html/template Typed Strings](https://pkg.go.dev/html/template#hdr-Typed_Strings).
- gopls's template support is limited to the default delimiters and global scope, with no hover — [gopls templates](https://go.dev/gopls/features/templates). It is not a source of HTML/CSS/JS context.
- SuperHTML's README says templated HTML is not yet supported with full validation and recommends syntax-only mode; this is evidence that generic HTML validators produce false positives on template syntax — [SuperHTML](https://github.com/kristoff-it/superhtml).
- The Helix discussion shows the practical failure mode of running a generic HTML LSP on Go templates: it treats template braces as CSS/JS, formatting breaks the template, and users resort to tree-sitter injections and multiple servers — [Helix discussion #13035](https://github.com/helix-editor/helix/discussions/13035). A Neovim user's guide describes the same formatting pain and the lack of a formatter that understands both HTML and Go actions — [Wiktor Zykubek, Go templates in Neovim](https://wzykubek.xyz/en/blog/guide-for-using-go-templates-in-neovim).

### Inferences

**4.1 Context matrix.**

| Host context | html/template behavior | Provider inside `{{...}}` | Provider outside | Placeholder for host parser | Notes |
|---|---|---|---|---|---|
| HTML text | HTML-escaped | Template/Go | HTML text | spaces | Most common; safe. |
| HTML tag name | Actions generally invalid/ambiguous | Template/Go (diagnostic) | HTML tag | `div` | Flag as unsafe; no HTML completion inside action. |
| HTML attribute name | Conditional attributes are allowed around names; an action as a name is unsafe | Template/Go | HTML attr | `data-x` | Flag; completion outside. |
| Quoted attribute value | Attr-escaped; URL/CSS/JS based on attribute | Template/Go | HTML value / URL / CSS / JS | `x` repeated / context-specific | The key dispatch case. |
| Unquoted attribute value | Attr-escaped | Template/Go | HTML value | `x` | Similar; browser parsing is stricter. |
| URL attribute (`href`, `src`, `action`, `formaction`, `poster`, `cite`, `data`, `srcset`, `xmlns`) | URL filtering; `#ZgotmplZ` on unsafe scheme | Template/Go | URL/path completion (v2) | `#` or `https://example.invalid/` | `srcset` has its own grammar; v1 may treat as text. |
| `style="..."` | CSS declaration list; actions as CSS values | Template/Go | CSS property/value | `color:red` | CSS completion before/after action; diagnostics suppressed in placeholders. |
| `on*="..."` | JS expression/statement; actions as JS values/strings | Template/Go | JS expression | `null` | Event handlers are JS contexts. |
| `<script>` | JS program (for known JS types), JSON for JSON types | Template/Go | JS/JSON | `null` / `"__"` | Unknown `type` may not be escaped as JS; follow docs. |
| `<style>` | CSS stylesheet | Template/Go | CSS | `0` | CSS selectors/declarations. |
| `<textarea>`, `<title>` | RCDATA; HTML-escaped | Template/Go | Text | spaces | No tag completion. |
| HTML comment | Comments stripped from output | Template/Go (diagnostic) | None | spaces | Actions in comments are usually a mistake; warn. |
| JS template literal | String context; actions escaped as string content | Template/Go | JS string | `__gohtml__` | `${...}` is outside the documented safe subset — [html/template JavaScript](https://pkg.go.dev/html/template#hdr-JavaScript). |
| CSS string/URL | CSS string/URL context | Template/Go | CSS value | `"__"` / `url("__")` | Typed `template.CSS`/`URL` can bypass; hover shows type. |

The context classifier must mirror html/template's attribute-name rules: strip a namespace, strip a `data-` prefix, and treat `xmlns:*` as URL. A naive `attr == "href"` check will miss `data-href`, `my:href`, and `xmlns:href` — [html/template Namespaced and data- attributes](https://pkg.go.dev/html/template#hdr-Namespaced_and_data__attributes).

Typed `template.HTML`, `HTMLAttr`, `JS`, `CSS`, and `URL` values can change structure or bypass escaping at runtime. Static analysis cannot know their output; treat an action with one of these types as an **opaque dynamic boundary**: complete the Go expression, hover the type, but do not assume the surrounding HTML/CSS/JS structure after it. A security-oriented lint may warn when a dynamic value is explicitly marked safe — [html/template Typed Strings](https://pkg.go.dev/html/template#hdr-Typed_Strings).

**4.2 Completion behavior at boundaries.**

| Cursor position | Primary provider | Secondary / fallback | Rule |
|---|---|---|---|
| `{{` or `{{i` | Template keywords (`if`, `range`, `with`, `template`, `define`, `block`, `end`, `else`, `break`, `continue`) | Go functions/globals | Do not offer HTML tags. |
| `{{.` / `{{.Fo` | Template fields/methods from Go index or type | Go functions | If no type info, offer indexed field names with a "best effort" label. |
| `{{$` | Template variables | — | Scope-aware from the region tree. |
| `{{"` inside `template`/`define` | Template names from the project graph | New-name snippet | For `{{template "` and `{{define "`. |
| `{{.X | ` | Go template functions from FuncMaps | Built-ins (`printf`, `len`, `index`, `eq`, ...) | Do not offer HTML. |
| `<` / `</` | HTML tag names | — | Inside a branch, use that branch's context. |
| `<div ` | HTML attribute names | — | Do not offer Go unless inside `{{`. |
| `<div class="` | HTML class value / snippets | Tailwind provider later | No Go fields unless inside `{{`. |
| `<a href="` | URL/path completion (v2) | HTML attribute value | If an action is the entire value, suppress URL completion and offer Go fields. |
| `style="color: ` | CSS property/value | — | Inside `{{}}`, Go wins. |
| `<script>const x = ` | JS expression | — | Inside `{{}}`, Go wins. |
| `<script>const x = "` | JS string | — | Inside `{{}}`, Go wins. |
| `{{if .C}}<div>` | HTML tag inside the branch | Template keywords at the `{{if}}` | Branch context, not parent context. |
| `{{end}}` / `}}` boundary | Host language of the following text | Template keywords if still inside action | Use zero-length anchors to disambiguate. |

**Rules:**

1. **No cross-language completion merge at the same position.** Return the most specific provider's list. Merging Go fields into HTML attribute values (or vice versa) produces noise and incorrect text edits.
2. **Inside an action, the host language is invisible.** Even if the action sits in a `<script>` or `style` attribute, the text between `{{` and `}}` is Go template syntax, not JS/CSS. The JS/CSS parser must never see it.
3. **Outside an action, the template language is invisible** except for snippets/keywords at a bare `{{`. HTML/CSS/JS providers operate on the masked/extracted text.
4. **Boundary anchors.** At `{{` with no closing `}}`, the cursor is in an incomplete action: template provider. At `}}` followed by text, the cursor is in host context: host provider. At `{{` immediately after a tag name, template wins; HTML tag completion is only before the `{{`.
5. **Text edit safety.** A completion item whose edit range crosses `{{`/`}}` must be rejected or converted to a snippet that preserves delimiters. Do not let an HTML formatter/complete item delete an action.
6. **Trigger characters.** `{`, `<`, `"`, `'`, `=`, `.`, `|`, `$`, `/`, `:`, `@`, `-`, and space are candidates; make them configurable because Neovim completion plugins and language servers both react to triggers.

**4.3 Diagnostics.**

- **Template parse errors:** exact ranges from `text/template/parse`; high confidence.
- **Context errors:** mirror `html/template` codes (`ErrAmbigContext`, `ErrBranchEnd`, `ErrEndContext`, `ErrRangeLoopReentry`, `ErrOutputContext`, `ErrNoSuchTemplate`) — [html/template ErrorCode](https://pkg.go.dev/html/template#ErrorCode). These are the errors that a generic HTML validator cannot produce and a generic Go linter does not know about.
- **Unsafe JS interpolation:** flag actions in operators, regexps, property keys, property lookups, control flow, `innerHTML`, or JS template literals with `${...}` as warnings, referencing the documented safe subset — [html/template JavaScript](https://pkg.go.dev/html/template#hdr-JavaScript).
- **Unknown functions/templates:** only if the project index is confident. gopls explicitly does not report missing functions — [gopls templates](https://go.dev/gopls/features/templates). Our server can do better, but should label "not found in indexed FuncMaps/templates" as a warning, not a hard error, because FuncMaps can be registered dynamically.
- **Unknown fields:** only when the dot type is known from a confident Go index; otherwise suppress. The template data type is often `any`/`map[string]any`; false positives are worse than silence.
- **HTML diagnostics:** use a tolerant parser. Do not flag optional end tags (`<li>`, `<p>`) as errors; do not flag unclosed tags across branches. SuperHTML deliberately breaks spec compliance to catch typos — [SuperHTML](https://github.com/kristoff-it/superhtml) — but a template server should be more conservative because branches and actions create legitimate ambiguity.
- **CSS/JS diagnostics:** syntax-only in v1; suppress diagnostics overlapping placeholders; map ranges; deduplicate with template diagnostics.
- **Source and code:** set `source: "gohtml"`, stable codes (`template/parse`, `template/context/ambig`, `html/unclosed-tag`, etc.), and tags for unnecessary/deprecated where relevant.

**4.4 Formatting and semantic tokens.**

- **Formatting is the hardest cross-language feature.** Generic HTML formatters reformat Go braces as CSS/JS and corrupt templates — [Helix discussion](https://github.com/helix-editor/helix/discussions/13035); Neovim users report the same — [Wiktor Zykubek](https://wzykubek.xyz/en/blog/guide-for-using-go-templates-in-neovim). templ hands script/style formatting to Prettier, which means an external Node dependency — [templ IDE support](https://templ.guide/developer-tools/ide-support/).
- v1 should use a **conservative, template-aware formatter**: preserve action text byte-for-byte, indent HTML elements/attributes, format CSS/JS subdocuments separately and splice them back. Do not enable format-on-type. Offer optional Prettier (`prettier-plugin-go-template`) as a config choice, not a requirement.
- **Semantic tokens:** merge template/HTML/CSS/JS tokens by priority; LSP semantic tokens should not overlap. Neovim 0.12 supports `textDocument/semanticTokens/range`, which is important for large files — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12). Many Neovim users rely on tree-sitter highlighting; make server semantic tokens optional and do not duplicate tree-sitter's work by default.
- **Security diagnostics:** typed `template.HTML`/`JS`/`URL` bypass escaping; a hover can show the type; an optional lint can warn on dynamic values marked safe. Do not make this a default error.

### Gaps

- `html/template` does not expose its context analyzer, so the context matrix here is reconstructed from documentation and behavior, not from a public API. There may be edge cases (e.g., `srcset`, namespaced attributes, `data-` prefixes) where the implementation differs from the docs; differential testing against `html/template` is required.
- The exact JS parsing subset used by `html/template` is documented but not exported; matching its "safe subset" diagnostics exactly is not guaranteed.
- No user study establishes whether template authors prefer Go completion or HTML completion at ambiguous boundaries such as `class="{{.}}"`; the priority rules are a reasoned default, not measured preference.

---

## 5. How should incremental parsing, caching, large files, and concurrency work?

### Takeaway

Use a **two-tier pipeline**: a fast lexical/context pass for completion (target <10 ms on typical files), and a debounced full semantic pass for diagnostics (target <300 ms after typing pauses). Keep immutable snapshots, parse per document in a worker with cancellation, and cache template/HTML/CSS/JS results keyed by content hash. For large files, degrade gracefully rather than blocking: parse actions and HTML first, lazy-parse CSS/JS, skip expensive formatting/semantic tokens above a size threshold. Do not repeat templ's full-sync/regenerate-on-every-keystroke pattern for large workspaces.

### Cited Findings

- LSP incremental synchronization is a standard `TextDocumentSyncKind.Incremental` with range-based content changes — [LSP 3.18 Did Change](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_didChange). Requests can be cancelled with `$/cancelRequest`, and progress can be reported out of band — [LSP 3.18 Cancellation](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#cancelRequest); [LSP 3.18 Progress](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#progress).
- gopls's template parser comment says "template files are small enough that the code reprocesses them each time; this may be a bad choice for projects with lots of template files" — [gopls parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). That is a direct warning against naive full reparse at scale.
- templ uses full document sync and, on every `DidChange`, reparses the template, regenerates Go, rebuilds the source map, and sends a full Go document to gopls — [templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go). It also preloads the workspace by walking every `.templ` file — same source. This is acceptable for small projects but a scaling risk.
- Volar's `updateVirtualCode` is designed to update a virtual code object from a new snapshot, rather than rebuilding the language server state — [Volar first server](https://volarjs.dev/guides/first-server); [Volar language-core types](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts).
- Neovim 0.12 supports pull diagnostics and semantic-token range requests, which let a server avoid full-document work on every request — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12).

### Inferences

**5.1 Pipeline stages and budgets.**

| Stage | Trigger | Cost target (100 KB template) | Notes |
|---|---|---:|---|
| Apply edit + line index | every `didChange` | <2 ms | Piece table or full copy; update line starts. |
| Lex actions (`{{...}}` scanning) | every edit | <2 ms | Handles strings/raw strings so `}}` inside a string is not a terminator; gopls's `setTokens` is a useful reference — [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go). |
| Parse template AST | every edit | <5 ms | `text/template/parse` with `SkipFuncCheck` or dummy funcs; cache per top-level block. |
| Mask HTML + parse | every edit | <10 ms | Tolerant tokenizer; branch-aware parse may be 2–4×. |
| Extract CSS/JS | every edit, lazy parse | <5 ms | Only reparse regions whose hash changed. |
| Diagnostics | debounce 150–300 ms | <300 ms | Run providers in parallel; cancel stale. |
| Go index | project change / save | seconds, background | Never block completion. |
| Formatting | explicit request | <200 ms | Own formatter; optional external. |
| Semantic tokens | request / viewport | <50 ms for range | Range request preferred. |

All numbers are **estimates** and must be replaced by benchmarks.

**5.2 Fast path vs. slow path.**

- **Fast path (completion, hover, signature help):** use the latest committed snapshot and region tree. If the edit is inside an action, reparse just that action's text (wrap it in the current delimiters) in <1 ms. If the edit is in HTML text, use the last HTML tree and a local token scan around the cursor; if the edit changed tag structure, fall back to a full HTML parse but still return a result within the budget (or return a partial result and let the next request improve it).
- **Slow path (diagnostics, semantic tokens, symbols):** debounce, parse fully, run providers, publish pull diagnostics with a result ID. If a new edit arrives, cancel the old context and discard its results.
- **Never block the JSON-RPC read loop.** Handlers run in goroutines; responses can be out of order (LSP allows this when independent — [LSP 3.18 Message Ordering](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#messageOrdering)).

**5.3 Cache design.**

```go
type DocumentState struct {
    Version     int
    TextHash    [32]byte
    LineIndex   *LineIndex
    Actions     []Action
    TemplateAST map[string]*parse.Tree
    Regions     *region.Tree
    HTML        *html.Tree
    CSS         map[RegionID]*css.Document
    JS          map[RegionID]*js.Document
    Diagnostics []Diagnostic
    Tokens      []SemanticToken
}

type ProjectCache struct {
    TemplateSets map[string]*TemplateSet
    GoIndex      *GoIndex
    Config       *Config
    // LRU for closed documents
}
```

- Key caches by content hash, not just version, so undo/redo and duplicate files can reuse results.
- Reuse unchanged top-level template blocks by comparing hashes of their source slices; `text/template/parse` has no incremental API, so block-level reuse is the practical unit.
- Reuse HTML tokens before/after the edited range if the tokenizer supports resumption; otherwise full HTML tokenization is usually fast enough (<10 ms for 100 KB).
- Lazy CSS/JS parse: only parse a region when a request touches it or diagnostics are due. Cache by `(regionHash, language, config)`.
- LRU-evict closed documents and old project indexes; cap total memory (e.g., 256 MB default, configurable). Use `runtime/debug.SetMemoryLimit` only as a safety net, not as the primary policy.

**5.4 Large files and rapid typing.**

- **Size thresholds (initial defaults, tunable):**
  - >1 MB or >20k lines: disable full semantic tokens and full formatting; keep template/HTML completion.
  - >5 MB: template actions + HTML only; warn once; do not attempt CSS/JS parse unless the cursor is inside a region.
- **Rapid typing:** debounce diagnostics, but do not debounce completion. Use the latest text; if the parse is stale, answer from the lexical fast path. Show stale results only if they are still valid for the current line/region; otherwise return empty rather than wrong.
- **Pull diagnostics:** use `previousResultId` to return `Unchanged` when nothing changed — [LSP 3.18 Pull Diagnostics](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_pullDiagnostics). Neovim 0.12 supports pull diagnostics — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12).
- **Streaming/partial results:** for workspace diagnostics or symbol search, use partial result progress rather than blocking. Not v1 for document features.

**5.5 Concurrency model.**

- One goroutine reads JSON-RPC; each request gets a goroutine and a `context.Context`. A `$/cancelRequest` cancels the matching context.
- Per-document `singleflight` for parse: concurrent requests for the same document/version share one parse.
- Immutable snapshots: handlers capture `*DocumentState`; no locks while parsing. A new edit swaps an atomic pointer; old requests finish or cancel.
- Parse worker pool sized `GOMAXPROCS` (or a small multiple), with a cap to avoid CPU spikes. Project indexing runs on a separate low-priority worker.
- Child servers: one reader goroutine per child, request-ID mapping table, cancellation forwarding, supervisor with restart/backoff. Do not hold the parent request goroutine while waiting on a child without a context timeout.
- Race detector and fuzz tests in CI; parser entry points recover from panics and return an internal error rather than crashing the process.

**5.6 Performance targets (estimates, to be validated).**

- Startup (core, no child): <100 ms.
- Completion p95: <50 ms for a 100 KB template; <150 ms for 1 MB.
- Diagnostics p95 after a 200 ms pause: <300 ms for 100 KB; <1 s for 1 MB.
- Memory: <150 MB for 100 open 100 KB templates; <300 MB with gopls; sidecar adds 100–300 MB.
- Edit apply: <5 ms for 1 MB with a piece table.

### Gaps

- No benchmark exists for branch-aware HTML parsing vs. linear masking on real Go templates; the 2–4× estimate is a guess.
- `text/template/parse` has no incremental API; block-level reuse is a design inference, not a documented capability.
- The memory cost of storing both host text and several virtual documents per open file is not measured; for very large templates, a streaming/piece-table approach may be required.

---

## 6. What project model, configuration, and multi-root design is needed?

### Takeaway

Model each workspace root as a **Project** with its own config, Go index, template sets, and optional gopls child. Discover templates from both configuration and Go source (`ParseFiles`/`ParseGlob`/`ParseFS`, `//go:embed`, `Execute`/`ExecuteTemplate` call sites), plus framework conventions (stdlib, Gin, Echo, Hugo). Treat a file as belonging to one or more **TemplateSets**, not a single global namespace. Ship single-root v1; add multi-root in v1.1 with per-root isolation and `workspace/didChangeWorkspaceFolders`.

### Cited Findings

- Go's `html/template`/`text/template` provide `ParseFiles`, `ParseGlob`, `ParseFS`, `Delims`, `Funcs`, `Execute`, and `ExecuteTemplate`; `ParseFS` accepts `fs.FS`, which is how `embed.FS` templates are loaded — [html/template](https://pkg.go.dev/html/template); [text/template](https://pkg.go.dev/text/template). `go:embed` is the standard way to embed template files into a Go binary — [embed](https://pkg.go.dev/embed).
- LSP has `workspace/workspaceFolders`, `workspace/didChangeWorkspaceFolders`, and `workspace/configuration` requests, which are the standard multi-root and per-scope configuration mechanisms — [LSP 3.18 Workspace Features](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspaceFeatures-inline).
- gopls uses workspace folders and per-folder settings; its `templateExtensions` setting controls which extensions are treated as templates and defaults to empty — [gopls settings](https://go.dev/gopls/settings). nvim-lspconfig already attaches gopls to `gotmpl` files, so a new server must decide whether to coexist or replace it — [nvim-lspconfig gopls](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- Neovim's `root_markers`/`root_dir` and `vim.lsp.config`/`vim.lsp.enable` are the client-side project model; `nvim-lspconfig` uses `go.work`, `go.mod`, and `.git` markers for Go — [nvim-lspconfig gopls](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- The Neovim Go-template guide shows that there is no canonical file extension and users add pattern-based filetype detection for `templates/` and `layouts/` directories — [Wiktor Zykubek](https://wzykubek.xyz/en/blog/guide-for-using-go-templates-in-neovim).

### Inferences

**6.1 Root model.**

```go
type Project struct {
    Root        URI
    Config      *Config
    GoIndex     *GoIndex
    TemplateSets map[string]*TemplateSet
    Gopls       *ChildServer // optional
    JS          *ChildServer // optional
}

type TemplateSet struct {
    ID          string
    Files       []URI
    Definitions map[string]*Definition
    Calls       []Call
    Funcs       map[string]*Func
    DataTypes   map[string]TypeRef // optional
}
```

- Root markers: `go.work` first, then `go.mod`, then `.git`; support a config file as a root marker. For a file outside any root, use single-file mode with the nearest `go.mod` or the file's directory.
- Multi-root: one `Project` per workspace folder; resolve a URI to the longest matching root; never merge template names across roots. `workspace/didChangeWorkspaceFolders` adds/removes projects and shuts down unused children.
- Monorepos: prefer `go.work` as the root; create per-module template sets inside it. If gopls is used, one gopls per `go.work` workspace is usually better than one per module, but measure memory.

**6.2 Template discovery algorithm.**

1. **Explicit config:** `templateExtensions`, `include`/`exclude` globs, `templateDirs`, `templateSets` (name → files/globs), `dataTypes`.
2. **Go call sites:** parse Go files with `go/parser`; find:
   - `template.ParseFiles(...)`, `template.ParseGlob(...)`, `template.ParseFS(...)`, `template.New(...).Parse(...)`, `template.Must(...)`.
   - `Execute`/`ExecuteTemplate` calls; record the template receiver, template name, and data argument expression.
   - `Funcs`/`FuncMap` composite literals and package-level vars; record function names and, if `go/types` is available, signatures.
   - `//go:embed` directives and `embed.FS` variables; resolve patterns to files.
3. **Framework conventions (optional adapters):**
   - stdlib: `templates/`, `*.tmpl`, `*.gotmpl`, `*.gohtml`.
   - Gin: `templates/**/*` (default `LoadHTMLGlob`); Echo: `views/**/*`; Fiber: configurable.
   - Hugo: `layouts/**/*.html`, `partials/`, `shortcodes/`; note Hugo has its own template funcs and layout lookup, so treat it as an adapter, not stdlib semantics.
4. **Fallback:** files under configured dirs with configured extensions; `.html` only if it contains `{{` or is under a known template dir (to avoid hijacking static HTML).
5. **Exclusions:** `vendor/`, `node_modules/`, `.git/`, generated files (`*_templ.go`, `*.pb.go`), and user-configured globs.

**6.3 Association rules.**

- A file can belong to multiple sets (e.g., parsed by two handlers). Do not force a single owner. Diagnostics are the union per set; completion uses the set selected by:
  1. explicit config mapping for the file;
  2. the nearest `Execute`/`ExecuteTemplate` call site for the file's template name;
  3. the set whose definition graph contains the file;
  4. a default set for the directory.
- Template names are scoped to a set. `{{define "x"}}` in two sets are different definitions unless the sets are explicitly merged.
- If no set is found, create a single-file set with the file as its root; completion still works for HTML/CSS and template syntax, but cross-file definitions/references are empty.

**6.4 Go index.**

- **Syntax pass (v1):** [`go/parser`](https://pkg.go.dev/go/parser) over `.go` files; collect FuncMaps, template calls, embed patterns, package names. Fast, tolerant of type errors.
- **Type pass (v1.1):** [`go/packages`](https://pkg.go.dev/golang.org/x/tools/go/packages) with `NeedTypes`/`NeedSyntax` for the packages that contain template call sites; resolve data argument types; cache by package hash. This is essentially a lightweight gopls; keep it optional and cancellable.
- **Data type inference:** from `Execute(w, data)` / `ExecuteTemplate(w, "name", data)`, print the type of `data` using [`go/types`](https://pkg.go.dev/go/types); map template name → type. For `{{define}}` called with a pipeline, propagate the pipeline type at the call site (best effort). Fallback `any`.
- **FuncMap discovery:** `template.FuncMap{"name": fn}` and `Funcs(template.FuncMap{...})`; resolve `fn` via `go/types` for signatures and docs. Include built-ins from `text/template` docs; mark them as built-ins.
- **Invalidation:** watch `**/*.go`, `go.mod`, `go.work`, and config; debounce 500 ms; reindex affected packages, not the world. Use `workspace/didChangeWatchedFiles` if the client supports it; otherwise poll on save/open.

**6.5 Configuration.**

Example `.gohtml-lsp.json` (names illustrative):

```json
{
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl"],
  "templateDirs": ["templates", "views", "layouts"],
  "exclude": ["vendor/**", "node_modules/**", "**/*_templ.go"],
  "delimiters": { "left": "{{", "right": "}}" },
  "templateSets": [
    { "name": "admin", "files": ["templates/admin/**/*.gotmpl"] }
  ],
  "dataTypes": { "templates/index.gotmpl": "example.com/site.PageData" },
  "html": { "enabled": true, "diagnostics": "standard" },
  "css": { "enabled": true },
  "js": { "enabled": false, "mode": "basic" },
  "format": { "enabled": true, "provider": "builtin" },
  "gopls": { "enabled": false, "path": "gopls" },
  "performance": { "maxFileSizeMB": 5, "diagnosticsDebounceMS": 200 }
}
```

- Precedence: LSP `workspace/configuration` (per scope URI) > project config file > user config > defaults. Support `initializationOptions` for clients that cannot do `workspace/configuration`.
- Validate config and report diagnostics on the config file (or `window/showMessage`) for unknown keys.
- Make delimiters configurable; gopls does not support custom delimiters — [gopls templates](https://go.dev/gopls/features/templates) — so this is a differentiator, but it also means the Go adapter cannot be used naively when delimiters differ.

**6.6 Coexistence with gopls and HTML LSPs.**

- A Neovim user may already have gopls attached to `gotmpl` (nvim-lspconfig does this by default) and an HTML LSP attached to `html`. Running our server alongside them produces duplicate diagnostics and competing formatting/completion.
- Recommend in docs:
  - Disable gopls for `gotmpl` when our server is active, or set `gopls.templateExtensions = []`; keep gopls for `.go` files.
  - Disable the generic HTML LSP for `gotmpl`; keep it for plain `.html`.
  - Use `vim.lsp.buf.format({ filter = ... })` to select our formatter.
- Our server can optionally spawn its own gopls child for Go/template symbols, independent of the editor's gopls. This avoids relying on the user's gopls config, at the cost of a second gopls process; make it opt-in (`gopls.enabled`). Prototype this early: gopls may require real files/workspace membership and may not accept a purely virtual template URI, in which case use a temporary file or a generated Go file and map positions.
- If both our server and gopls return template diagnostics, deduplicate by code/range or suppress gopls's template diagnostics in our client docs; the server cannot control another server's diagnostics.

### Gaps

- No standard way to associate a template file with a Go package/data type. `html/template` does not encode the data type in the template; inference from `Execute` call sites is heuristic and can fail for dynamic template names, interfaces, or templates loaded from a database. This is a fundamental limitation, not just an implementation gap.
- Framework conventions (Hugo, Gin, Echo, Fiber) are not standardized; adapters will need per-framework testing and may lag framework releases.
- Multi-root behavior with gopls is not benchmarked; one gopls per root may be memory-heavy in monorepos.

---

## 7. What repository/module structure and core interfaces should be built?

### Takeaway

Use a layered Go repository: public `pkg/` packages for the reusable document model, template parser, regions, source maps, HTML, and CSS; `internal/` for LSP plumbing, feature dispatch, project/config, and child-server adapters; a thin `cmd/gohtml-lsp`; and `editors/nvim/` for the thin Neovim plugin. Keep LSP types out of the language packages, keep child servers behind interfaces, and make every provider testable without a running editor.

### Cited Findings

- gopls's design separates protocol, cache, and feature layers, but its packages are internal and not importable — [gopls design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md). A new server must own its public API and cannot reuse gopls internals.
- templ keeps its LSP under `cmd/templ/lspcmd` with a `proxy` package and its template parser/generator separate — [templ repository](https://github.com/a-h/templ); [templ proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go). This is a useful precedent for keeping parser/generator/proxy layers separate.
- Volar splits `@volar/language-core` (virtual code/mapping), `@volar/language-service` (features), `@volar/language-server` (LSP), and client packages — [Volar README](https://github.com/volarjs/volar.js). The separation is deliberate and worth copying in Go.
- LSP itself separates protocol messages from language features and uses capabilities for optional features — [LSP 3.18 Capabilities](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#capabilities).

### Inferences

**7.1 Repository layout.**

```text
gohtml-lsp/
├── cmd/
│   └── gohtml-lsp/
│       └── main.go              # flags, config load, server start
├── pkg/                         # reusable, LSP-free
│   ├── document/                # Document, Snapshot, LineIndex, edits, encoding
│   ├── region/                  # Region tree, context stack, boundary resolver
│   ├── sourcemap/               # Mapping, Map, identity/segment/composite maps
│   ├── template/                # action scanner/parser, template graph, diagnostics
│   ├── html/                    # tokenizer, tolerant tree, context, completion,
│   │                            # hover, diagnostics, formatter
│   ├── css/                     # tokenizer/parser, completion, hover, diagnostics,
│   │                            # formatter, colors
│   ├── js/                      # basic tokenizer/analyzer; optional child adapter types
│   └── webdata/                 # embedded tag/attribute/property data + generators
├── internal/
│   ├── lsp/                     # JSON-RPC, lifecycle, capabilities, handlers
│   ├── features/                # provider registry, dispatcher, result merging
│   ├── project/                 # roots, config, discovery, Go index, template sets
│   ├── child/                   # ChildServer interface, gopls/tsserver adapters
│   ├── analysis/                # diagnostics aggregation, workspace state
│   └── testutil/                # mock client, fixtures, golden helpers
├── editors/
│   ├── nvim/                    # lua plugin, ftplugin, queries, docs, tests
│   └── vscode/                  # later
├── docs/
│   ├── architecture/
│   └── adr/
├── testdata/                    # template/HTML/CSS/JS fixtures, corpora
├── scripts/                     # codegen for webdata, release helpers
├── go.mod
├── Makefile
└── README.md
```

**7.2 Core interfaces.**

```go
// pkg/document
type Snapshot interface {
    URI() URI
    Version() int
    LanguageID() string
    Text() []byte
    LineIndex() *LineIndex
    Encoding() PositionEncoding
}

// pkg/region
type Resolver interface {
    RegionsAt(pos Position) []*Region
    Deepest(pos Position) *Region
    ContextAt(pos Position) Context
}

// pkg/sourcemap
type Mapper interface {
    ToHost(Position) (Position, bool)
    ToVirtual(Position) (Position, bool)
    ToHostRange(Range) (Range, bool)
    ToVirtualRange(Range) (Range, bool)
    AllAt(Position) []Mapping
}

// internal/features
type Provider interface {
    ID() string
    Languages() []LanguageID
    Complete(ctx context.Context, snap Snapshot, pos Position, cc CompletionContext) ([]CompletionItem, error)
    Hover(ctx context.Context, snap Snapshot, pos Position) (*Hover, error)
    Diagnostics(ctx context.Context, snap Snapshot) ([]Diagnostic, error)
}

type Formatter interface {
    Format(ctx context.Context, snap Snapshot, opts FormatOptions) ([]TextEdit, error)
}

type SemanticTokensProvider interface {
    SemanticTokens(ctx context.Context, snap Snapshot, rng *Range) ([]SemanticToken, error)
}

// internal/child
type ChildServer interface {
    Initialize(ctx context.Context, params InitializeParams) (Capabilities, error)
    DidOpen(ctx context.Context, doc VirtualDocument) error
    DidChange(ctx context.Context, doc VirtualDocument) error
    DidClose(ctx context.Context, uri URI) error
    Complete(ctx context.Context, doc VirtualDocument, pos Position) ([]CompletionItem, error)
    Hover(ctx context.Context, doc VirtualDocument, pos Position) (*Hover, error)
    Diagnostics(ctx context.Context) ([]Diagnostic, error)
    Shutdown(ctx context.Context) error
}
```

- `Provider` should be split into optional interfaces (`HoverProvider`, `DiagnosticProvider`, `DefinitionProvider`, etc.) to avoid a god interface. The sketch shows the shape; the implementation should use small interfaces.
- Internal DTOs (`CompletionItem`, `Hover`, `Diagnostic`, `TextEdit`) are LSP-shaped but not LSP types. `internal/lsp` converts to/from `go.lsp.dev/protocol` or generated types. This keeps `pkg/` reusable by a CLI/linter.
- `Mapper` is per virtual document; a `CompositeMapper` handles nested regions by chaining maps. `AllAt` supports overlapping mappings.
- `Provider` priority is data, not code: a `ProviderRegistry` maps `(language, region kind)` to ordered providers; the dispatcher resolves and merges.

**7.3 Dependency rules.**

- `pkg/*` must not import `internal/lsp` or any LSP library. This keeps parsers/analyzers testable and reusable.
- `internal/features` depends on `pkg/*` and `internal/project`; it must not import `internal/lsp`.
- `internal/lsp` depends on `internal/features`, `internal/analysis`, and protocol types; it is the only package that knows JSON-RPC.
- `internal/child` depends on `pkg/document`, `pkg/sourcemap`, and protocol types; it must not import feature implementations (avoid cycles).
- `cmd` wires everything; no business logic.
- Use `internal/analysis` as the composition root for providers and diagnostics; avoid a global singleton.

**7.4 Build sequence for the skeleton.**

1. `pkg/document` + `pkg/sourcemap` with round-trip tests; no LSP.
2. `pkg/template` action scanner/parser; golden tests against `text/template`.
3. `pkg/region` tree + boundary resolver; property tests.
4. `pkg/html` tokenizer/tree/masking; golden HTML fixtures.
5. `internal/lsp` initialize/didOpen/didChange + a single completion provider; end-to-end test with a mock client.
6. `internal/features` dispatcher + `pkg/css`/`pkg/js` stubs; add providers incrementally.
7. `internal/project` discovery + config; `internal/child` gopls adapter last.
8. `editors/nvim` thin client; `:checkhealth`; integration tests.

### Gaps

- The exact package split will evolve; the important invariant is the dependency direction (`pkg` has no LSP, `internal/lsp` has no parsers). Over-modularizing too early is a risk; start with fewer packages and split when a second consumer appears.
- No decision yet on the LSP types library; choose a permissively licensed, maintained one, or generate types from the 3.18 spec. Avoid importing gopls internal protocol packages.

---

## 8. What is the phased roadmap, what is explicitly cut from v1, and how should testing and release work?

### Takeaway

Ship a **template + HTML internal milestone** in roughly 10–14 engineer-weeks after a 2–3 week skeleton, then add CSS, basic JS, context diagnostics, the Go index, pull diagnostics, semantic tokens, and packaging in another 12–16 weeks, followed by 4–6 weeks of hardening/release work. The first public release lands around **28–39 engineer-weeks**, consistent with the E MVP estimate in §1; v1.1 adds 8–12 weeks. Cut full TS/JS type checking, full Go type inference, multi-root, formatting parity, and third-party providers from the first release. Test with golden/fuzz/property/differential tests, LSP integration tests, and headless Neovim E2E. Release via GoReleaser static binaries, Mason, and nvim-lspconfig; make the Neovim plugin thin.

### Cited Findings

- Neovim 0.12 provides the client features needed for a good first release: pull diagnostics, dynamic registration, semantic-token range, document links, linked editing, selection ranges, and inline completion — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12). Neovim 0.11 introduced `vim.lsp.config`/`vim.lsp.enable` — [Neovim 0.11 release](https://github.com/neovim/neovim/releases/tag/v0.11.0).
- `nvim-lspconfig` and Mason are the standard distribution path for Neovim LSP servers; templ's docs show the expected lspconfig/Mason setup — [templ IDE support](https://templ.guide/developer-tools/ide-support/); [nvim-lspconfig](https://github.com/neovim/nvim-lspconfig); [Mason](https://github.com/mason-org/mason.nvim).
- gopls's design doc emphasizes <100 ms feedback for continuous actions and warns that anything above 200 ms aggravates users — [gopls design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md). That is a useful latency budget for completion and diagnostics.
- templ ships its LSP inside the main `templ` binary and uses lspconfig/Mason for distribution — [templ IDE support](https://templ.guide/developer-tools/ide-support/). This is a packaging precedent for a single Go binary.
- SuperHTML bundles a WASM LSP in its VS Code extension while shipping a CLI for other editors — [SuperHTML](https://github.com/kristoff-it/superhtml). This is a precedent for multi-editor packaging without a Node runtime.
- GoReleaser is a standard Go release tool for cross-platform binaries, checksums, and package manager integration — [GoReleaser](https://goreleaser.com/).

### Inferences

**8.1 Phases.**

| Phase | Duration (estimate) | Deliverables | Exit criteria |
|---|---:|---|---|
| **0. Skeleton** | 2–3 weeks | LSP lifecycle, stdio JSON-RPC, capabilities, document sync (incremental), config load, logging, mock client, CI, benchmark harness, Neovim minimal config | `initialize`/`didOpen`/`didChange`/`shutdown` pass integration tests; Neovim attaches and shows a status message. |
| **1. HTML milestone** | 10–14 weeks | Template action scanner/parser, region tree, masked HTML, HTML tag/attribute/value completion, hover docs, syntax/nesting diagnostics, `{{define}}`/`{{template}}` definition/references, folding, document symbols, conservative formatter, filetype detection, `:checkhealth` | A real Go template project can be edited with HTML completion, template syntax diagnostics, definition navigation, and formatting; no CSS/JS/Go type support. |
| **2. v1 feature complete** | 12–16 weeks | CSS analyzer (properties/values, hover, diagnostics, format), basic JS analyzer (syntax, strings, brackets, basic completion), context analyzer (html/template codes), actions in attributes/script/style, Go FuncMap/template index, pull diagnostics, semantic tokens, linked editing, selection ranges, multi-root? (v1.1), performance hardening, packaging | Feature matrix below; p95 budgets met on 100 KB corpus; packaged binaries + Mason + lspconfig; no known crash/fuzz failures. |
| **3. First public release** | 4–6 weeks hardening | Docs, install paths, compatibility matrix, fuzzing, performance regression gates, release candidates | Clean install on Linux/macOS/Windows; Mason/lspconfig packages; release notes and known limitations. |
| **4. v1.1** | 8–12 weeks | Optional gopls child for `{{}}` symbols/definitions and generated-Go types; optional `typescript-language-server` sidecar; Tailwind/Emmet/htmx provider API or adapter; external Prettier formatter; multi-root; workspace symbols | Go type-aware completion works in projects with known data types; JS sidecar is opt-in and documented; third-party provider story is clear. |
| **5. v2** | open-ended | Full TS/JS via native TS LSP, framework adapters (Hugo/Gin/Echo/Fiber), VSCode extension, remote/SSH, code actions/refactors, workspace diagnostics, i18n | Depends on user demand and maintenance capacity. |

**8.2 v1 feature matrix (must-have vs. later).**

| Feature | v1 | Later | Notes |
|---|---|---|---|
| Template action parsing/diagnostics | ✅ | | `text/template/parse`; custom delimiters config. |
| HTML tag/attribute/value completion | ✅ | | Embedded web data; no Emmet. |
| HTML hover/docs | ✅ | | Subset of MDN data. |
| HTML diagnostics | ✅ | | Tolerant; no optional-tag false positives. |
| CSS completion/hover/diagnostics | ✅ | | Property/value/selector subset; no full spec. |
| Basic JS syntax/completion | ✅ | | Tokenizer-level; no type checking. |
| Full TS/JS type checking | ❌ | v1.1 sidecar | Explicit cut; choose B/C if launch blocker. |
| Go FuncMap/template index | ✅ | | Syntax index; best effort. |
| Go type-aware fields/signatures | ❌ | v1.1 gopls | Generated Go; high complexity. |
| `{{define}}`/`{{template}}` definition/references/rename | ✅ | | Template graph. |
| HTML tag rename/linked editing | ✅ | | Neovim 0.12 supports linked editing. |
| Formatting | ✅ (conservative) | Prettier option | No format-on-type. |
| Semantic tokens | ✅ (optional) | | Don't compete with tree-sitter by default. |
| Pull diagnostics | ✅ | | Push fallback for older clients. |
| Multi-root | ❌ | v1.1 | Single root + single-file mode in v1. |
| Tailwind/Emmet/htmx | ❌ | v1.1+ | Provider API; don't half-implement. |
| Code actions/refactors | ❌ | v2 | Except maybe "add template definition" later. |
| Workspace symbols/diagnostics | ❌ | v1.1/v2 | Expensive; not core editing. |
| VSCode extension | ❌ | v2 | Pure LSP first. |
| Remote/SSH | ❌ | v2 | Should work via stdio; test later. |
| Telemetry | ❌ | opt-in later | Privacy default. |

**8.3 Test strategy.**

1. **Unit tests** per package: tokenizer, parser, region tree, source maps, masking, each provider.
2. **Golden tests**: `testdata/*.gotmpl` with expected regions, diagnostics, completions, semantic tokens, formatted output. Review diffs like snapshots.
3. **Property tests**:
   - Source-map round-trip: every host offset in a copied segment maps to virtual and back.
   - Region tree partitions the host text; no region extends outside its parent.
   - Masked HTML has the same byte length as the host; every action range is excluded.
   - Formatter is idempotent and preserves action bytes.
4. **Fuzzing**: `FuzzTemplateParse`, `FuzzHTMLTokenize`, `FuzzCSSParse`, `FuzzJSParse`, `FuzzSourceMap`, `FuzzMasking`. Go's native fuzzing is sufficient; run short fuzz in CI, long fuzz nightly.
5. **Differential tests**:
   - `html/template`: parse/execute fixtures with sample data; compare context error codes (`ErrAmbigContext`, `ErrBranchEnd`, etc.) and output escaping. Use a fresh parse tree because `Template.Tree` is mutated after execution — [html/template](https://pkg.go.dev/html/template).
   - `text/template`: compare action ASTs/ranges with our scanner.
   - `vscode-html/css` (optional Node harness): compare completion labels/hover text on equivalent masked HTML/CSS; do not require exact ranking, but catch missing common items.
6. **LSP integration tests**: mock client over `net.Pipe`/stdio; initialize, open, change, complete, hover, diagnostics, cancel, shutdown; assert JSON shapes, versions, error codes. Test malformed params and unknown methods.
7. **Neovim E2E**: headless `nvim --headless -u tests/minimal.lua`; start the server with `vim.lsp.config`/`vim.lsp.start`; call `vim.lsp.buf_request_sync`; assert completion labels, diagnostics, formatting; test filetype detection, multiple clients, `:checkhealth`. Run on Neovim 0.11 and 0.12 (and 0.13-dev if available).
8. **Performance benchmarks**: 100 KB and 1 MB templates; 10k-line HTML; many actions; measure p50/p95 completion, diagnostics, semantic tokens, memory. Store results; fail on regression thresholds.
9. **Compatibility matrix**: Go 1.25–1.27 (or last two), gopls v0.21/v0.22+, Neovim 0.11/0.12, Linux/macOS/Windows. Test UTF-16/UTF-8 encodings and CRLF files.
10. **Corpus**: Go stdlib `html/template` tests, Hugo themes, Gin/Echo examples, real-world open-source templates (license-compatible), plus synthetic stress cases (nested if/range, actions in attributes, JS template literals, CSS URLs).
11. **Security tests**: fuzz parsers; cap input sizes; no template execution in production; safe child-process spawning (`exec.Command` with args, no shell); config path validation; no telemetry by default.

**8.4 Release/packaging plan.**

- **Binaries:** GoReleaser for Linux/macOS/Windows, amd64/arm64, `CGO_ENABLED=0`, static; SHA-256 checksums; GitHub Releases. `go install github.com/.../cmd/gohtml-lsp@latest` as a fallback.
- **Neovim:** add `lsp/gohtml_lsp.lua` to `nvim-lspconfig`; add a Mason registry package; document `vim.lsp.config('gohtml_lsp', {...})` and `vim.lsp.enable('gohtml_lsp')`; ship filetype detection and treesitter injection queries; `:checkhealth gohtml`; `:GohtmlStatus`/`:GohtmlRestart`.
- **Filetypes:** `.gotmpl`, `.gohtml`, `.tmpl`, `.tpl` by default; `.html` opt-in or under `templates/`/`layouts/` patterns. Do not steal all `.html` files.
- **Coexistence docs:** disable gopls `gotmpl` and generic HTML LSP for template filetypes; keep them for `.go`/`.html`; format filter examples.
- **Optional sidecar:** `js.enabled=false` default; if enabled, detect `typescript-language-server` and `typescript` on PATH; document install; later consider a bundled native TS LSP (TypeScript 7) — [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server).
- **Versioning:** semver; server version in `initialize.serverInfo`; config schema version; capability changes documented in CHANGELOG. Monthly releases, patch releases for regressions. Implement an LSP 3.17 baseline for Neovim 0.11 and older clients, and use 3.18 features (inline completion, `workspace/textDocumentContent`, newer semantic-token capabilities) only when the client advertises them; never require 3.18 for core editing.
- **Licensing:** include BSD-3 notice for Go stdlib-derived code, MIT notices for Volar/vscode-derived code, Apache-2.0 for TypeScript if sidecar, and attribution for web data; produce an SBOM; legal review for CC BY-SA data.
- **Telemetry:** off by default; if added, opt-in, no source content, document exactly what is collected; crash reports via logs, not automatic upload.
- **Docs:** README with Neovim quickstart, config reference, feature matrix, known limitations, troubleshooting (`:GohtmlStatus`, logs, gopls conflicts), architecture ADRs.

### Gaps

- The phase durations are estimates; the HTML/CSS scope is the biggest uncertainty. A 2-week prototype against 20 real templates should precede committing to the MVP dates.
- No data on how many users need multi-root or Hugo-specific behavior; these may move earlier if the target audience is Hugo-heavy.
- The release plan assumes maintainers can own Mason/lspconfig PRs and a support burden; if not, distribution will be community-driven and slower.

---

## 9. What requirements questions must the user answer before implementation?

### Takeaway

The architecture choice hinges on six questions, in this order: **(1) Is full Go type-aware completion a launch blocker? (2) Is Node acceptable? (3) What does "JavaScript support" mean? (4) How deep must HTML/CSS go? (5) Is a single binary/offline install a hard requirement? (6) Which template dialects/frameworks must work?** Answer these before writing code; the rest are scope details.

### Cited Findings

- gopls's template support is shallow and not extensible, so "use gopls for Go expressions" is not a free win — [gopls templates](https://go.dev/gopls/features/templates); [gopls design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md).
- The VS Code HTML/CSS services set a high bar and are Node-based — [vscode-html-languageservice](https://github.com/microsoft/vscode-html-languageservice); [vscode-css-languageservice](https://github.com/microsoft/vscode-css-languageservice).
- `typescript-language-server` is the standard way to get tsserver over LSP, and it is Node-based — [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server).
- Neovim 0.12 supports the client features needed for a good experience, but users on 0.11 lack pull diagnostics/inline completion/semantic-token range — [Neovim 0.12 news](https://neovim.io/doc/user/news-0.12).
- There is no canonical Go template file extension; the Neovim guide documents the filetype pain and pattern-based workarounds — [Wiktor Zykubek](https://wzykubek.xyz/en/blog/guide-for-using-go-templates-in-neovim).

### Inferences

**Questions, with impact and a default recommendation:**

1. **Go semantics depth.** Must v1 complete fields/methods with real Go types, or is syntax + function/template index enough? *Impact:* if type-aware is a launch blocker, add a gopls generated-Go adapter or choose B/C; it is the largest single feature risk. *Default:* syntax/index in v1, gopls types in v1.1.
2. **Node runtime.** Is a Node dependency acceptable for the core server? *Impact:* if no, eliminate B/C and plan E/A; if yes, B becomes competitive or preferable. *Default:* no Node in core; optional sidecar for JS.
3. **JavaScript/TypeScript depth.** Does "JavaScript support" mean syntax/diagnostics/basic completion, or full TS type checking/imports/refactors? *Impact:* full TS requires tsserver or a native TS LSP; otherwise in-process basic JS is enough. *Default:* basic JS in v1; TS sidecar in v1.1.
4. **HTML/CSS depth.** Must completion/hover/diagnostics/formatting match VS Code, or is a template-focused subset acceptable? *Impact:* matching VS Code implies B/C or a long E roadmap; a subset makes E viable. *Default:* template-focused subset, benchmarked against VS Code for common cases.
5. **Single binary/offline.** Is a single static binary (and no network install) a hard requirement? *Impact:* strongly favors E/A; C is painful; B needs bundling. *Default:* yes for core; optional sidecar may use the network/package manager.
6. **Template dialects/frameworks.** Must v1 support stdlib only, or also Hugo, Gin, Echo, Fiber, custom delimiters, `text/template` non-HTML output? *Impact:* each framework adds discovery/config/function semantics; Hugo is a large adapter. *Default:* stdlib `html/template` + generic Go conventions; Hugo/Gin adapters later.
7. **Formatting.** Is formatting a launch requirement, and which style (gofmt-like HTML, Prettier, superhtml)? *Impact:* formatting is the hardest cross-language feature; a bad formatter corrupts templates. *Default:* conservative built-in formatter; optional Prettier; no format-on-type.
8. **Neovim baseline and completion stack.** 0.11, 0.12, or 0.13-dev? Built-in `vim.lsp.completion`, nvim-cmp, or blink.cmp? *Impact:* pull diagnostics, inline completion, semantic-token range, and document links depend on 0.12; completion UX depends on the plugin. *Default:* 0.11+ support with push diagnostics fallback; test 0.12 as primary.
9. **Project scale and multi-root.** Single Go module or monorepo/`go.work`/multi-root? Max template size? *Impact:* multi-root and large files drive caching/concurrency and child-server count. *Default:* single root v1, multi-root v1.1; 1 MB template target, 5 MB degrade.
10. **Licensing and data.** Can the project embed MIT/BSD code and CC BY-SA web data? Any GPL constraints? *Impact:* determines whether `vscode-custom-data`/MDN data can be used directly or must be regenerated. *Default:* MIT/BSD code; legal review before embedding CC BY-SA data.
11. **Editor roadmap.** Which editors after Neovim (VSCode, Helix, Zed, Emacs), and do they need client-side features beyond standard LSP? *Impact:* if VSCode is next, a VSCode extension may be needed for semantic tokens/virtual docs; standard LSP keeps Helix/Zed simple. *Default:* pure LSP; VSCode extension later.
12. **Maintenance/upstream.** Who owns the server long-term, and is there appetite to contribute to gopls/upstream? *Impact:* a fork is unsustainable for a small team; an optional gopls adapter is sustainable. *Default:* no fork; 1–2 maintainers; plugin API later.

**Decision tree (short):**

```text
Is full TS/JS type checking a launch blocker?
├─ yes → Is Node acceptable?
│        ├─ yes → B (Node/Volar + tsserver + vscode services)
│        └─ no  → C with bundled native TS LSP (high effort) or defer launch
└─ no  → Is a single binary / no-Node install a top-3 requirement?
         ├─ yes → E (recommended): Go core + embedded HTML/CSS + optional JS sidecar
         └─ no  → Is best-in-class HTML/CSS a launch blocker?
                  ├─ yes → B (Node/Volar + vscode services)
                  └─ no  → E or A depending on CSS/JS scope
```

### Gaps

- The user's actual priorities are unknown; the defaults above are reasonable but should be confirmed. In particular, "supports JavaScript" is ambiguous and could mean anything from syntax highlighting to full TS project intelligence.
- There is no accepted benchmark for "good enough" HTML/CSS in a template editor; the answer will come from user testing, not from this analysis.

---

## 10. What prior art and terminology should be kept with the recommendation?

### Takeaway

Keep the prior-art table and glossary close to the design notes: they are the fastest way for a new contributor to understand why the document graph and child-server seam exist, and which projects to compare against when a feature regresses.

### Cited Findings

The prior-art table below is a compact index of the projects cited throughout; each row links to its primary source.

### Prior art at a glance

| Project | Language/runtime | Architecture | Relevant lesson | Source |
|---|---|---|---|---|
| **gopls** | Go | Long-running LSP; package cache; template support via `text/template` parse over whole file | Go semantics are hard; template support is shallow and not extensible; use as optional child, not core | [gopls templates](https://go.dev/gopls/features/templates); [design](https://github.com/golang/tools/blob/master/gopls/doc/design/design.md); [parse.go](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go) |
| **templ LSP** | Go | Own templ parser/generator + gopls proxy + source maps; full sync; preload | Proxy/source-map pattern works; full sync/regenerate is a scaling risk; HTML/CSS/JS intelligence is limited | [proxy](https://github.com/a-h/templ/blob/main/cmd/templ/lspcmd/proxy/server.go); [docs](https://templ.guide/developer-tools/ide-support/) |
| **SuperHTML** | Zig/WASM | Native HTML parser/LSP; syntax-only mode for templated HTML; VS Code bundles WASM | Native binary/WASM is a viable packaging path; generic HTML validation is not enough for templates; no Go semantics | [SuperHTML](https://github.com/kristoff-it/superhtml); [blog](https://kristoff.it/blog/first-html-lsp/) |
| **Volar** | TypeScript | Virtual code, embedded codes, bidirectional source maps, service plugins | Best model for embedded languages; TypeScript-centric; copy the document graph/source-map ideas, not the runtime | [Volar](https://github.com/volarjs/volar.js); [first server](https://volarjs.dev/guides/first-server); [source map](https://github.com/volarjs/volar.js/blob/master/packages/source-map/README.md) |
| **Svelte language tools** | TypeScript/Node | `svelte2tsx` transforms components to TS; position mapping; `vscode-languageserver` | Similar virtual-code approach without Volar; shows the Node/TS path is proven for embedded template languages | [Svelte language tools](https://github.com/sveltejs/language-tools) |
| **vscode-html-languageservice / vscode-css-languageservice** | TypeScript/Node | Reusable language services; LSP wrappers; web data | Mature feature/quality bar; MIT; Node dependency; use as benchmark or optional child | [HTML](https://github.com/microsoft/vscode-html-languageservice); [CSS](https://github.com/microsoft/vscode-css-languageservice); [server package](https://github.com/microsoft/vscode/blob/main/extensions/html-language-features/server/package.json) |
| **typescript-language-server** | TypeScript/Node | LSP adapter over tsserver | Standard JS/TS intelligence; Node; TypeScript 7 native Go LSP is a future alternative | [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server) |
| **otter.nvim** | Lua/Neovim | Hidden buffers + client-side LSP proxy | Client-side virtual docs are possible but fragile; server-side document graph is cleaner | [otter.nvim](https://github.com/jmbuhr/otter.nvim) |
| **go-template-lsp (yayolande)** | Go | Dedicated Go template LSP; diagnostics/hover/definition/type system | Demand exists; small project; no embedded HTML/CSS/JS | [repo](https://github.com/yayolande/go-template-lsp) |
| **go-template-lsp (toba)** | Go | Dedicated Go template LSP; formatting/semantic tokens/func discovery | Demand exists; archived; no embedded HTML/CSS/JS | [repo](https://github.com/toba/go-template-lsp) |

### Glossary

- **Host document:** the real template file the editor opens.
- **Region:** a byte range in the host with a language/context kind.
- **Virtual document:** text generated for a parser/provider that is not the host file.
- **Source map / mapper:** bidirectional position mapping between host and virtual documents.
- **Masking:** replacing actions with same-length placeholders so a host-language parser can run without position shifts.
- **Extraction:** copying only a region's text into a virtual document, with a segment map.
- **Branch fork:** parsing each `{{if}}`/`{{range}}`/`{{with}}` branch from the same incoming context and comparing end contexts.
- **Template set:** a group of files parsed together and sharing a template namespace.
- **Pull diagnostics:** client requests `textDocument/diagnostic`; server returns a report and result ID. Push diagnostics: server sends `textDocument/publishDiagnostics`.

### Inferences

- The prior art splits into two useful reference classes: (a) **document-graph implementations** (Volar, templ) for source maps and request routing, and (b) **language-service implementations** (VS Code HTML/CSS, gopls, SuperHTML) for feature behavior. Model E borrows the first from Volar/templ and the second from the Go/Zig/VS Code projects, without adopting their runtimes.
- The absence of a mature Go-template-aware HTML/CSS/JS server is the opportunity; the presence of two small Go-template-only LSPs is evidence of demand, not evidence that the hard embedded-language problem is solved.

### Gaps

- The prior-art table is a snapshot, not a systematic survey; projects such as `canipls` (Zig HTML/CSS/JS LSP, listed in the LSP implementors page) and various editor-specific template plugins were not evaluated in depth.
- Star counts and archive status are weak adoption signals; no download/usage data was collected for the Go-template LSPs.

---

## 11. Revised recommendation after the scope answers

**Status:** this section supersedes the recommendation in §1–§2; the earlier model analysis remains useful, but the launch constraints and the Go-semantics findings change the answer.

### Takeaway

**Revised recommendation: model B+ — a Volar-first Node/TypeScript server for the editor-facing LSP, using Volar's HTML/CSS/TypeScript services; a native Go semantic helper for Go-template parsing, type analysis, and project inference; and gopls as the sibling Go language server for ordinary Go files.** This is not a single Go binary. Constraint 3 (real JS completion and type checking, not just syntax) makes a TypeScript-based web layer a launch requirement. The Go-semantics findings make a separate Go analyzer mandatory for type-aware template features, because gopls v0.25.0 template support is syntactic only. If a Go-only runtime is non-negotiable, E′ or C are the only paths, and both are higher-effort and higher-risk for the same web feature set.

### Cited Findings

- gopls v0.25.0 template support is syntactic and extension-driven: it parses actions, offers definitions/references/completions, but has no Go type integration, dot-type inference, FuncMap association, hover, or formatting — [gopls templates](https://go.dev/gopls/features/templates); [gopls template parse](https://github.com/golang/tools/blob/master/gopls/internal/template/parse.go); [gopls template completion](https://github.com/golang/tools/blob/master/gopls/internal/template/completion.go).
- `text/template/parse` exposes start byte positions (`Node.Position()`), not end positions, and has no recovery or incremental-parse API; it is not IDE-grade — [text/template/parse](https://pkg.go.dev/text/template/parse). Tree-sitter provides an error-tolerant CST with ranges, but its Go bindings add CGo/build complexity — [Tree-sitter](https://tree-sitter.github.io/tree-sitter/).
- `html/template`'s contextual-escaping logic is unexported; the public API exposes helpers and parse trees, not the context state machine — [html/template](https://pkg.go.dev/html/template); [escape.go](https://cs.opensource.google/go/go/+/go1.27.5:src/html/template/escape.go). Contextual diagnostics require a fork/reimplementation, not a stdlib call.
- Volar's virtual-code and source-map model is proven for embedded web languages; Astro's server uses `@volar/language-server` with `volar-service-html`, `volar-service-css`, `volar-service-typescript`, `volar-service-emmet`, and `volar-service-prettier` — [Astro language-server package.json](https://github.com/withastro/language-tools/blob/main/packages/language-server/package.json); [Volar](https://github.com/volarjs/volar.js). This is the shortest credible path to full HTML/CSS/JS/TS IntelliSense.
- LSP has no standard virtual-document or embedded-document mechanism; an orchestrator must own request/response mapping — [LSP 3.18](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#languageServerProtocol). nvim-lspconfig attaches gopls to `gotmpl` by default, so simply running gopls beside a template server creates competing clients — [nvim-lspconfig gopls](https://github.com/neovim/nvim-lspconfig/blob/master/lsp/gopls.lua).
- Template discovery is best driven by Go call sites: `template.ParseFiles`, `ParseGlob`, `ParseFS`, `Execute`, `ExecuteTemplate`, `Funcs`/`FuncMap`, and `//go:embed`; extensions are fallback hints, not the primary association mechanism — [html/template](https://pkg.go.dev/html/template); [embed](https://pkg.go.dev/embed). `go/packages`/`go/types` are the native tools for resolving call-site data types — [go/packages](https://pkg.go.dev/golang.org/x/tools/go/packages); [go/types](https://pkg.go.dev/go/types).
- Node SEA exists, but bundling Volar, TypeScript, a Go helper, and gopls reliably is much harder than a normal npm package — [Node.js SEA](https://nodejs.org/api/single-executable-applications.html). TypeScript 7's native Go LSP is announced but not established as production-ready here — [typescript-language-server](https://github.com/typescript-language-server/typescript-language-server).

### Inferences

**What changed.** The earlier E recommendation assumed basic JS and treated a single Go binary as a top-three goal. Constraint 3 invalidates the JS assumption: full type checking means TypeScript (or a future native TS LSP). The Go-semantics findings invalidate gopls as the template semantic engine; it can parse syntax but cannot infer dot types, associate FuncMaps, or provide semantic template hover/definition. A separate Go analyzer is required regardless of runtime.

**Reconciling "complement gopls."** Precisely: gopls owns ordinary Go files/actions; the new server owns template semantics and HTML/CSS/JS. The division of labor is:

- **gopls** remains the authority for ordinary `.go` files: package/type checking, Go completion, references, refactors, diagnostics. It stays a sibling Neovim client for `.go`.
- **The new server** owns the template document graph, template semantics, and HTML/CSS/JS. Its Go helper analyzes template-specific Go semantics (`go/packages` + `go/types` + `text/template`) that gopls does not expose.
- **gopls is not proxied as the template backend.** It may be an optional syntactic fallback for `{{...}}`, but type-aware features come from the helper. "Complement" means division of responsibility, not wrapping.

**Where the Go analyzer lives.** It should be **Go core/helper, not duplicated in Node.** `go/packages`/`go/types` depend on the Go toolchain, build tags, module graph, and compiler semantics; a TypeScript reimplementation would be large and divergent. A native helper also reuses `text/template/parse` and builds the call-site-first project model. Node calls it over small JSON-RPC/stdio methods (`ParseTemplate`, `AnalyzeProject`, `CompleteExpression`, `HoverExpression`, `DefinitionExpression`). It is not an LSP server and does not wrap gopls.

**Template parsing.** Use a two-layer approach: a tree-sitter CST (or a custom recovering scanner) for tolerant ranges, error recovery, and IDE traversal; and `text/template/parse`/`html/template`-equivalent logic for semantic validation and contextual-escaping diagnostics. `text/template/parse` alone is insufficient for end positions/recovery; tree-sitter alone does not know template semantics. The `html/template` context state machine must be forked/reimplemented (with differential tests) because it is unexported.

**B+ architecture.** B+ is plain B plus the mandatory Go helper; that is the "better combination." The Node/Volar server is the only editor-facing client for template files, owning the host document, region tree, virtual HTML/CSS/TS documents, source maps, and dispatch. Volar supplies HTML/CSS/TS IntelliSense, including real TypeScript completion/type checking. The Go helper supplies template actions, regions, dot types, FuncMaps, definitions/calls, and project association. gopls stays a sibling for `.go` and is not attached to template buffers; a gopls syntax fallback is optional, not the semantic path.

**Model comparison.**

| Option | Web IntelliSense | Go/template semantics | Runtime/processes | Single binary | V1 effort (est.) | Verdict |
|---|---|---|---|---|---|---|
| **B: Node/Volar, gopls only** | Full HTML/CSS/JS/TS via Volar services | gopls syntactic only; no dot types/FuncMaps | Node + gopls | No | 30–42 weeks | Insufficient for semantic template features |
| **B+: Node/Volar + native Go helper** | Full HTML/CSS/JS/TS | Go helper owns `go/packages`/`go/types`/template graph | Node + Go helper + gopls | No | 34–50 weeks | **Recommended** |
| **E′: Go core + embedded HTML/CSS + Node TS sidecar** | Only as good as Go HTML/CSS; Node only for JS | Go core owns Go semantics | Go + Node TS + gopls | Core yes; full no | 45–65 weeks | Not v1: rebuilds mature HTML/CSS, still needs Node |
| **C: Go orchestrator + child HTML/CSS/JS servers + gopls** | Full via children | Go helper or gopls + proxy | Go + 2–3 Node servers + gopls | No | 50–70 weeks | Only if Go-owned orchestration/process isolation is hard requirement |

E′ fails the launch bar unless its embedded Go HTML/CSS reaches near-VS Code quality, a large and uncertain reimplementation; if it spawns `vscode-html/css` servers, it becomes C with a Go supervisor. C is the highest-ceiling/most expensive option; B+ gets the same web features in one Node process plus one Go helper, so C only wins on process isolation or a Go-first mandate.

**Neovim clients.** Use **one template client** (B+) plus **gopls as a sibling for `.go`**. Do not attach gopls to template buffers: nvim-lspconfig does so by default, and its syntactic template features would compete. Document disabling gopls for `gotmpl`/`gohtml` or setting `templateExtensions = []`. A two-client template setup is a transition/debug mode only: it cannot coordinate diagnostics or mapping and lacks semantic template types.

**Install/versioning and single binary.** B+ ships as an npm package with Node LTS (`engines`), pinned TypeScript/Volar versions, a platform-specific Go-helper package (or WASM for parsing; native for `go/packages`), and gopls installed separately via Mason/Go with a minimum version. A single Go binary is not achievable in v1 without a Node SEA/Bun bundle, which would still need gopls and worsen upgrades/debugging. If single-binary is non-negotiable, E′/C are the only paths; full TS still needs Node unless TypeScript 7's native LSP is production-ready.

**Latency/source maps.** B+ has one Node process for web languages, Volar's proven mapping layer, one Go-helper hop, and gopls only for `.go`. That is fewer moving parts than C and avoids E′'s two full mapping stacks. Expect roughly 300–800 ms startup, 20–100 ms warm completion, and 250–500 MB RSS; all estimates. Keep the Volar web map and the helper's template map separate; a gopls fallback maps directly to action ranges.

**Realistic v1 effort.** B+ is roughly **34–50 engineer-weeks**: Volar/regions 8–12; HTML/CSS/TS services 4–6; Go helper (`go/packages`/`go/types`, template graph, call-site discovery, config) 12–16; tree-sitter/recovery/context diagnostics 6–10; Neovim/packaging/perf/tests 6–10. Add 6–10 weeks if generated-Go type checking or full Go field completion is launch-critical. B is cheaper only if semantic template Go features are out of scope; E′/C are materially more expensive.

**Decision summary.** Choose **B+** for the stated constraints. Choose plain **B** only if gopls's syntactic template features suffice and a TypeScript parser port is acceptable. Choose **C** only if Go-owned orchestration and child-process isolation are hard requirements. Choose **E′** only if a Go-only core is strategic and the team accepts rebuilding HTML/CSS plus a later Node dependency. Do not choose D.

### Gaps

- The gopls v0.25.0 finding comes from the Go-semantics track; this section reconciles it with public gopls docs/source but did not re-run gopls against a template corpus.
- The Go helper's protocol/lifecycle (per workspace vs per root, restarts) needs a prototype; `go/packages` load cost on large repos is unmeasured.
- Tree-sitter's Go-template grammar quality and CGo/cross-platform cost are unbenchmarked; a custom recovering scanner may win for v1.
- Effort/memory are estimates; 34–50 weeks assumes an experienced TS/Volar engineer plus a Go engineer, not a generalist.

---

*End of notes. All URLs were accessed in December 2026. Effort and score figures are estimates, not measurements; cited facts are linked inline.*
