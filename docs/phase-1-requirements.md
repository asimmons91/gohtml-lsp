# Phase 1 Requirements — v0.1 Developer Preview

- **Status:** Implemented — v0.1 local developer preview; evidence in [Phase 1 Report](phase-1-report.md)
- **Date:** 2026-12-14
- **Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Gate 0 baseline:** [Phase 0 Report](phase-0-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md) and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Purpose

Phase 1 turns the Phase 0 seam into an installable **v0.1 developer preview** that makes a real Go `html/template` project usable end to end through one Neovim client. It starts from the conditional Gate 0 pass, builds production code in the model B+ layout, and closes the Gate 0 entry risks: large-module loading latency, source-map edit validation/fuzzing, and TypeScript boundary evidence.

Phase 1 is not V1 feature completeness. Its bar is a trustworthy developer preview with fast degradation, static template semantics, project-aware TypeScript, conservative diagnostics, opt-in formatting, and a local install path.

**Requirement language:** **MUST** = required for the v0.1 exit gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional.

## 2. Decisions carried into Phase 1

| Area | Phase 1 decision |
|---|---|
| Loading strategy | **Hybrid scoped + fast degrade.** A cheap Go AST scan finds candidate packages; only relevant packages are type-loaded lazily; no LSP request blocks on package loading; Go semantic results degrade fast until the index is ready. |
| Template semantics | **Static graph + FuncMaps + dot types.** Cross-file `define`/`block`/`template` navigation, static FuncMaps, direct dot chains, and conservative undefined checks when the set is complete. No branch-aware flow typing, dynamic-set resolution, or escaping analysis in v0.1. |
| TypeScript | **Project-aware TypeScript accepted** (ADR-002). When no `tsconfig.json` exists, synthesize defaults (ES2022/ESNext, DOM, `allowJs`/`checkJs`, Bundler resolution) with config overrides; measure startup and memory. |
| Diagnostics | **Conservative.** High-confidence parse/type/HTML/CSS/TS errors. Undefined template/function/FuncMap diagnostics appear only when the relevant set is complete; uncertain dynamic cases are suppressed. |
| Formatting | **Conservative template formatter + optional Prettier.** Built-in helper formatter is opt-in; format-on-save is off by default; Prettier for CSS/JS is config-gated and optional. |
| File types | **`.gotmpl`, `.gohtml`, `.tmpl` by default; `.html` only by explicit config.** No automatic `.html` hijacking. |
| Project config | **`.gohtml-lsp.json`** at the workspace root. Precedence: CLI > `initializationOptions` > project file > `workspace/configuration` > defaults. |
| Packaging / Neovim | **Local developer preview.** `npm pack` tarball, helper binary for the primary dev OS with `go install` fallback, basic Lua plugin/config and `:checkhealth`. No public npm publish or Mason package in Phase 1. gopls remains separately installed. |
| Acceptance corpus | Keep the Phase 0 corpus and **add one medium public project** with static call sites and multi-file templates as the v0.1 acceptance target. |
| Delimiters | Standard `{{ }}` only in v0.1. Custom delimiters remain V1 scope for Phase 2 unless the acceptance project requires them. |
| Workspace model | Single workspace root plus single-file mode. Multi-root workspaces remain V1.1. |

## 3. Goals and non-goals

### 3.1 Goals

- A representative real Go template project can be edited in Neovim with one client: HTML/CSS/TS completion, template action completion, template navigation, conservative diagnostics, and opt-in formatting.
- The server responds immediately when Go indexing is cold; the ~29 s blocking first-completion case does not recur.
- Source-map edits are validated, tested, and fuzzed before formatting/code actions ship.
- A local developer-preview package installs and attaches cleanly on the primary development OS.
- `:checkhealth gohtml_lsp` explains missing Node, helper, TypeScript, or gopls pieces and clear degraded behavior is available.

### 3.2 Non-goals for v0.1

- Branch-aware flow typing, dynamic template-set resolution, or call-edge dot-type propagation.
- Contextual-escaping diagnostics or any `html/template` escaping fork.
- Template `{{define}}`/`{{template}}` rename, code actions, references, workspace symbols, or multi-root workspaces.
- Project-wide TypeScript refactors, cross-file TypeScript rename, or `tsc` build semantics for inline scripts.
- Go-field rename initiated from Go; framework adapters (Hugo/Gin/Echo/Fiber); automatic `.html` support.
- Custom delimiters, format-on-save by default, aggressive formatting, public npm release, Mason packaging, or cross-platform release binaries.
- Any template execution in tests, analyzers, or formatting.

## 4. Entry criteria

- Phase 0 artifacts and the conditional Gate 0 report are available as reference; production code MUST NOT import from `spike/phase0/`.
- Toolchain remains pin-managed: root `mise.toml` pins Node 26.13.1 and Go 1.27.4; npm only; TypeScript stays `<7` for Volar 2.x.
- Gate 0 entry risks are explicit Phase 1 work: scoped loading/caching, fast degrade, source-map edit validation/fuzzing, TypeScript boundary measurements.
- Existing Phase 0 fixtures and pinned corpus checkouts remain usable as regression evidence.

## 5. Production layout

Phase 1 introduces the production workspace alongside the throwaway spike:

```text
gohtml-lsp/
├── package.json                 # npm workspaces: packages/*
├── package-lock.json
├── mise.toml
├── packages/
│   ├── protocol/                # helper protocol schema + generated TS/Go types
│   ├── language-server/         # @gohtml/language-server editor server
│   └── nvim/                    # basic Lua plugin, filetypes, commands, health
├── gohelper/                    # production Go module
│   └── cmd/gohtml-go-helper/
├── fixtures/                    # seam/micro fixtures (promoted from Phase 0 as needed)
├── corpus/                      # manifest + measured results
├── testdata/                    # acceptance fixtures/corpus adapters
├── docs/adr/
├── docs/phase-1-report.md       # created at Phase 1 exit
└── spike/phase0/                # throwaway reference; unchanged except fixes
```

- The helper protocol schema MUST be the single source of truth; generate TypeScript and Go types from it and test that both sides agree.
- The editor server MUST compile to JavaScript for runtime; `tsx` is development-only, not a runtime dependency of the preview package.
- Shared fixtures/corpus data MAY be copied or referenced from the spike, but production packages MUST NOT import `spike/phase0` code.

## 6. Functional requirements

### 6.1 Editor server and document graph

| ID | Requirement | Acceptance |
|---|---|---|
| **S1** | The server MUST speak LSP over stdio, negotiate UTF-16, handle `didOpen`/`didChange`/`didClose` with both full and incremental changes, and never rely on editor-specific hacks. | LSP conformance tests cover initialize, full change, incremental change, close, shutdown, malformed params, and unknown methods. |
| **S2** | A Volar language plugin MUST own `.gotmpl`, `.gohtml`, and `.tmpl` buffers (plus `.html` only when project config opts in), producing a root template virtual code plus masked HTML, CSS, and TS/JS embedded codes. | Unit tests inspect root/embedded codes for every supported extension; `.html` is absent without config. |
| **S3** | Source maps MUST be bidirectional and segment-based, distinguishing copied, placeholder, and generated text, with boundary anchors for `{{`/`}}`. | Round-trip, boundary, CRLF, emoji/CJK, and generated-offset tests pass. |
| **S4** | A dedicated **source-map edit validator** MUST map virtual edits/ranges to host edits and reject any edit that touches placeholder-only text or crosses an action delimiter without an explicit delimiter-preserving transformation. It MUST be used by completion and formatting edit paths. | Unit, property, and fuzz tests reject placeholder/action-crossing edits and accept safe edits; formatter cannot corrupt actions. |
| **S5** | Region routing MUST select the most specific containing region: action → helper; `<style>`/`style=` → CSS; `<script>`/`on*` → TypeScript; elsewhere HTML. At most one completion provider owns a region; no cross-language completion merge. | Routing tests cover each region and boundaries; completion inside a script action never returns TS items. |
| **S6** | The server MUST cache immutable document snapshots, cancel stale requests, and ensure a late helper/index response cannot overwrite a newer document version. | Request/version concurrency tests show stale responses are ignored or cancelled. |
| **S7** | The server MUST keep HTML/CSS/TS and template syntax features alive when the Go helper is missing, crashes, or times out; helper failures are logged and the helper restarts lazily. | Fault-injection tests complete HTML/CSS/TS/template-syntax requests while the helper is down and show recovery after restart. |

### 6.2 Project model, configuration, and loading

| ID | Requirement | Acceptance |
|---|---|---|
| **P1** | Phase 1 MUST read `.gohtml-lsp.json` at the workspace root. The schema supports: `templateRoots`, `templateExtensions`, `exclude`, `templateSets`, `dataTypes`, `tsconfig`, `format`, `diagnostics`, `go.buildTags`, and `helper.path`/`helper.timeoutMs`. Unknown fields warn, never crash. | Config parser tests cover defaults, every field, unknown fields, malformed JSON, and invalid types. |
| **P2** | Defaults: template roots = workspace root; template extensions = `[".gotmpl", ".gohtml", ".tmpl"]`; `.html` accepted only when explicitly added to `templateExtensions` (and covered by roots/include); formatter disabled; Prettier disabled; diagnostics conservative; UI/CLI paths do not override project semantics. | Default-config tests; no `.html` attachment without explicit config. |
| **P3** | Precedence MUST be CLI > `initializationOptions` > project file > `workspace/configuration` > defaults. Project-file and template-tree changes MUST be watched by the server/reloaded without restart; config diagnostics are surfaced clearly. | Precedence matrix tests; reload test changes config and observes new behavior. |
| **P4** | Call-site discovery MUST use a cheap Go AST scan before type loading: it finds candidate packages and static `ParseFiles`, `ParseGlob`, `ParseFS` (with statically resolvable `embed.FS`/constant patterns when available), `template.New`/`Must`/`Funcs` chains, `Clone` where statically resolvable, and `Execute`/`ExecuteTemplate` data expressions. Static paths resolve relative to the Go package directory. | Discovery tests cover static patterns, multi-file sets, missing files, dynamic paths/names, and `Funcs` chains; unresolved cases are marked partial. |
| **P5** | `go/packages` type loading MUST be scoped to candidate packages and lazy/cached per module root/build configuration. It MUST NOT type-load the entire module when a smaller candidate set is sufficient. Standard library/packages cache misses and load errors MUST degrade gracefully. | Large-module tests demonstrate no `./...` type load for scoped discovery and successful candidate-only loading on acceptance project. |
| **P6** | Package loading MUST run asynchronously and be cancellable. Completion, hover, definition, diagnostics, and formatting MUST NOT wait for `go/packages.Load`; cold semantic requests return available/degraded results and trigger background indexing. | Performance/fault tests show request latency stays within budget while a slow package load is simulated; semantic items appear after indexing finishes. |
| **P7** | `templateSets` and `dataTypes` config overrides MUST take precedence over inferred sets/types. Dynamic or incomplete sets remain marked partial. | Override tests prove config fixes an otherwise unresolved template file. |
| **P8** | The server MUST support one workspace root and single-file mode. Multi-root workspace support is deferred. | Conformance tests cover one root and a single-file buffer outside a root (clear degraded behavior). |

### 6.3 Template graph, semantics, and navigation

| ID | Requirement | Acceptance |
|---|---|---|
| **T1** | The tolerant scanner/parser MUST cover standard `{{ }}` actions, comments, trim markers, strings containing delimiters, incomplete actions, and `if`/`else`/`end`/`range`/`with`/`define`/`block`/`template` keywords. Parse diagnostics have host spans. | Unit tests on fixtures/micro cases and invalid templates; helper and editor spans agree. |
| **T2** | The helper MUST build a template graph from discovered sets: file roots, `define`/`block` definitions, `template`/`block` call edges, parse order, and overrides. Dynamic sets are marked partial. | Graph tests cover cross-file calls, define/block overrides, missing templates, and duplicate/overridden definitions. |
| **T3** | Static FuncMaps MUST be resolved from composite literals and `.Funcs(...)` chains per set, including signatures and Go declaration locations. Built-in template functions MUST be known. Dynamic FuncMaps suppress completeness-dependent diagnostics. | Hover/definition tests for FuncMap functions and built-ins; undefined-function diagnostic only when map is complete. |
| **T4** | Dot-type inference MUST infer root types from `Execute`/`ExecuteTemplate` data expressions and resolve direct `.Field`/`.Method` chains using `go/types`, including pointers, structs, embedded fields, exported fields/methods, interfaces/methods-only, and unknown/map cases. It MUST NOT fabricate fields or emit false field errors. | Fixture tests plus acceptance project reach the 80% target for direct dot actions with supported static call sites; unresolved/dynamic cases are reported. |
| **T5** | Hover and definition MUST work for template names, lexical template variables (`$`, range/with bindings), FuncMap functions, and dot fields/methods; locations use UTF-16 ranges and cross-file paths. | LSP tests verify hover/definition for each category, including cross-file definitions. |
| **T6** | Undefined template/function checks MUST be conservative: publish only when the template set/FuncMap is known complete; suppress when dynamic or incomplete. Control-flow branches are parsed for spans/graph but not flow-typed. | Clean fixture/corpus runs produce no false undefined diagnostics; controlled incomplete-set tests publish diagnostics. |
| **T7** | `dataTypes`/`templateSets` overrides and `gotype:`-style hints (if supported) are fallback sources when inference is unknown; the UI/result reports unknown rather than guessing. | Override and unknown-result tests; explicit unknown reason returned by helper. |

### 6.4 Embedded HTML, CSS, and TypeScript/JavaScript

| ID | Requirement | Acceptance |
|---|---|---|
| **E1** | Masked HTML MUST preserve length/offsets and provide tag/attribute/value completion, hover, and HTML diagnostics at the fixture and acceptance project without placeholder false positives. | LSP tests for tag/attribute completion and HTML diagnostics; placeholder suppression tests. |
| **E2** | CSS `<style>` and `style=` virtual documents MUST provide property/value/selector completion, hover, diagnostics, colors where supported, and folding/formatting through Volar CSS. | Tests mirror Phase 0 CSS evidence plus diagnostics/format path and action placeholders. |
| **E3** | Project-aware TypeScript MUST resolve `tsconfig` paths, relative imports, DOM lib, `<script>` blocks, and `on*` handlers. Actions become context-safe placeholders with completion/verification mappings disabled. | Acceptance and fixture tests prove imported-symbol completion, DOM completion, action routing, and clean diagnostics. |
| **E4** | When no `tsconfig.json` exists, the server MUST synthesize defaults (ES2022/ESNext, DOM, `allowJs`/`checkJs`, Bundler resolution) with project/config overrides. Results for with-tsconfig, without-tsconfig, unresolved imports, and cross-script references MUST be measured and documented. | Test matrix and Phase 1 report evidence table; no placeholder diagnostics in any case. |
| **E5** | TypeScript diagnostics MUST be mapped to host ranges; diagnostics wholly inside action placeholders are suppressed. Project-wide TypeScript refactors, cross-file TS rename, and `tsc` build semantics are out of scope. | Clean fixture zero diagnostics; broken script error maps to host range; placeholder-only diagnostic suppression test. |

### 6.5 Diagnostics

| ID | Requirement | Acceptance |
|---|---|---|
| **D1** | Diagnostics policy is conservative: high-confidence parse/type/HTML/CSS/TS errors; undefined template/function/FuncMap diagnostics only on complete sets; dynamic/uncertain cases suppressed. Severity for undefined checks is configurable (`warning` default; `error`/`off` allowed). | Mode tests for warning/error/off and suppression on partial sets. |
| **D2** | One diagnostic publisher MUST dedupe by `(URI, range, code, message)`, preserve source/origin, use stable codes (`template/parse`, `template/undefined`, `html/...`, `css/...`, `ts/...`), and never double-publish via both push and pull transports. | Diagnostic conformance tests with intentional duplicates; Neovim receives one diagnostic per issue. |
| **D3** | Placeholder/action-overlapping diagnostics from HTML/CSS/TS services MUST be suppressed or remapped; diagnostics crossing template branches are reported only when true across branches. | Placeholder overlap, branch, and clean-fixture tests. |
| **D4** | Invalid config, missing helper, missing Go toolchain, or helper timeout MUST surface as clear log/status/health information rather than crashing or emitting bogus template diagnostics. | Fault-injection tests for each degradation mode. |

### 6.6 Formatting

| ID | Requirement | Acceptance |
|---|---|---|
| **F1** | A conservative built-in template formatter MUST be implemented in the helper. It indents HTML/template structure, preserves action bodies byte-for-byte, preserves comments, supports LF and CRLF, skips raw `<pre>`/`<textarea>`/`<script>`/`<style>` bodies unless optional embedded formatting is enabled, returns one edit or a minimal non-overlapping edit set, and makes no edits on parse errors. | Golden tests, idempotence/property tests, action-byte preservation tests, CRLF/Unicode cases. |
| **F2** | Formatting is opt-in: `format.enabled` defaults false; the server returns no formatting edits unless enabled; the Neovim plugin never installs format-on-save by default. Manual formatting is documented. Documented accepted deviation: Volar capabilities are static, so `documentFormattingProvider` may remain advertised while disabled and return no edits. | Default config test returns no formatting; enabled config test formats fixture; plugin test shows no format autocmd. |
| **F3** | Optional Prettier integration for CSS/JS is gated by `format.prettier` (default false). If Prettier is unavailable or fails, the template formatter still succeeds without corrupting actions/placeholders, and the degradation is logged clearly. | Tests with Prettier disabled, enabled/available, and enabled/missing. |
| **F4** | Formatting MUST use the source-map edit validator and MUST NOT edit inside `{{ ... }}` or placeholder-only regions. | Edit-validator tests integrated with formatter output. |

### 6.7 Packaging, Neovim plugin, and health

| ID | Requirement | Acceptance |
|---|---|---|
| **N1** | The editor server MUST be installable from a local `npm pack` tarball on the primary development OS. The tarball contains compiled JS (no `tsx` runtime) and a helper binary for the primary OS, or locates a helper built with `go install`/configured path. The server CLI supports `--stdio` and reports version/help. | Clean temp-directory install of the tarball runs `gohtml-lsp --stdio` and passes LSP initialize. |
| **N2** | Helper discovery order: config `helper.path` > `GOHTML_HELPER_BIN` > packaged primary-OS binary > `PATH` (`gohtml-go-helper`). If missing, template syntax/HTML/CSS/TS work and Go semantic features degrade with a clear message. | Discovery matrix and missing-helper degradation tests. |
| **N3** | A basic Neovim plugin under `packages/nvim/` MUST support Neovim 0.11+: filetype detection for `.gotmpl`, `.gohtml`, `.tmpl` → `gotmpl`; `get_language_id` returns `gotmpl` for gotmpl/`template` filetypes; opt-in `.html` attachment only when both project config and plugin opt-in enable it; uses `vim.lsp.config`/`vim.lsp.start`; never attaches gopls to template buffers. | Headless Neovim tests cover extension filetypes, `get_language_id`, `.html` opt-in/off, one client, no gopls, and attach/reuse. |
| **N4** | `:checkhealth gohtml_lsp` MUST check Neovim version, Node availability/version, helper presence and initialize handshake, TypeScript SDK, project config validity, gopls-on-template conflict, and tsconfig presence; each result is OK/WARN/ERROR with an actionable message. | Health tests simulate healthy, missing helper, missing tsconfig, invalid config, and gopls conflict states. |
| **N5** | The plugin MUST expose a basic attach/setup entrypoint and documentation; no public npm publication, Mason recipe, public release, or cross-platform helper binaries are required in Phase 1. | README/quickstart verified by a clean local install and documented commands. |
| **N6** | One client-facing server: the plugin MUST NOT require users to attach separate HTML/CSS/TS clients for template buffers. Formatting is invoked explicitly/filtered to `gohtml_lsp`. | Headless Neovim test asserts exactly one client on template buffers and filtered formatting. |

### 6.8 Performance and degradation targets

| ID | Requirement | Target / acceptance |
|---|---|---|
| **PERF1** | Server initialization MUST NOT wait for Go package loading. | Initialize completes in under 1 s on the acceptance project and large corpus; recorded in Phase 1 report. |
| **PERF2** | No LSP completion, hover, definition, diagnostics, or formatting request may block on `go/packages.Load`. Cold semantic requests return fast degraded/partial results and trigger background indexing. | Simulated slow-load and corpus tests: request p95 stays under 300 ms; no timeout failure; semantic items appear once ready. |
| **PERF3** | Warm completion targets follow the architecture report: typical p95 under 150 ms, large project p95 under 300 ms. | Measured in LSP/Neovim benchmark suite on fixture and acceptance project. |
| **PERF4** | On the Phase 1 acceptance project, the first semantic dot completion becomes available within 2 s of opening the project (target; measured). | Timed integration test; if missed, record reason and fix before exit unless waived. |
| **PERF5** | On the two large Phase 0 corpus projects, the blocking first-completion baselines (~29.1 s and ~9.6 s) must not recur. Scoped index latency is measured; target is under 5 s for the scoped candidate set, with fast-degrade allowed meanwhile. | Corpus scan and LSP timing evidence; Phase 1 report records before/after. |
| **PERF6** | Document edits MUST reparse only affected virtual documents; they MUST NOT reload Go packages unless Go files changed. | Incremental edit benchmark/test shows no package reload on template edits. |

## 7. Testing and acceptance

### 7.1 Required commands

From the production workspace root:

- `npm ci`
- `npm run typecheck`
- `npm run test:go` (production helper tests)
- `npm test` (unit, property/fuzz smoke, LSP conformance)
- `npm run test:neovim` (headless Neovim)
- `npm run test:all`
- `npm run pack:preview` (build + pack local tarball)
- `npm run corpus:scan` (with pinned checkouts)

### 7.2 Test layers

- **Unit:** scanner/parser, config schema/precedence, source-map/edit validator, template graph, FuncMap resolution, dot inference, formatter, helper discovery.
- **Property/fuzz:** source-map round-trip and unsafe-edit rejection, scanner no-crash fuzz, formatter idempotence/action-byte preservation, helper JSON-RPC malformed-input fuzz.
- **LSP conformance:** initialize/capabilities, full and incremental didChange, completion/hover/definition/formatting, diagnostics dedupe/suppression, helper failure/restart, unknown methods, malformed params.
- **Headless Neovim:** plugin filetypes and `get_language_id`, `.tmpl` mapping, `.html` opt-in, one client/no gopls, completion at action/CSS/TS/HTML boundaries, hover/definition, formatting filtered to `gohtml_lsp`, diagnostics, `:checkhealth` states, plugin/helper configuration.
- **Performance:** cold start, slow-load fast degrade, warm p95, acceptance first semantic completion, large-corpus scoped index, incremental edit no-reload.
- **Acceptance:** real-project workflow on the added medium static-call-site project plus existing `golang/example` fixture; corpus results recorded.

### 7.3 Acceptance workflow

On the acceptance project in Neovim:

1. Open a template file; exactly one `gohtml_lsp` client attaches; gopls is absent from template buffers.
2. Complete HTML, CSS, TS (project import/path alias + DOM), and a Go dot action; apply a completion edit.
3. Hover/definition for a cross-file template definition, a template variable, a FuncMap function, and a Go field/method.
4. Receive no false undefined diagnostics on a complete set; see conservative diagnostics on an intentionally broken action; no placeholder diagnostics.
5. Enable formatting in `.gohtml-lsp.json`, run filtered formatting, confirm actions unchanged and output idempotent; confirm default config does not format automatically.
6. Run `:checkhealth gohtml_lsp`; verify healthy, missing-helper, and invalid-config states.
7. Measure first semantic completion and warm completion latency; verify the 29 s blocking baseline is gone.

## 8. v0.1 exit gate

All MUST requirements pass, and:

- The local preview tarball installs cleanly on the primary development OS and attaches in Neovim.
- The acceptance project satisfies the workflow in Section 7.3 and the 80% dot-type target for supported static call sites.
- Fast-degrade/load requirements pass; the Phase 0 blocking baselines do not recur.
- Source-map edit validation/property/fuzz tests pass.
- TypeScript boundary evidence (with/without `tsconfig`, unresolved imports, cross-script references, startup/memory) is recorded.
- No Phase 0 regression on fixture/micro/corpus scans; diagnostic dedupe and suppression hold.
- `docs/phase-1-report.md` records evidence, measurements, limitations, and remaining Phase 2 work; roadmap and ADRs are updated.

## 9. Phase 1 artifacts

- Production packages and helper under the new workspace layout.
- Updated `docs/phase-1-report.md` with acceptance, performance, and boundary evidence.
- Updated `spike/phase0` only as historical reference; no production dependency.
- ADR updates as needed for config schema and loading strategy; accepted ADR-002 remains the TypeScript baseline.
- Local `npm pack` preview tarball produced by `npm run pack:preview` (not committed).
- Updated corpus manifest/results including the new medium acceptance project.
