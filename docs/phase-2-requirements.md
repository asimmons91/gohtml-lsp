# Phase 2 Requirements — V1 Feature Complete

- **Status:** Implemented — feature-freeze evidence in [Phase 2 Report](phase-2-report.md)
- **Date:** 2026-12-15
- **Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 1 baseline:** [Phase 1 Requirements](phase-1-requirements.md) and [Phase 1 Report](phase-1-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Purpose

Phase 2 completes the V1 feature matrix and retires the high-risk semantic and mapping work started in Phase 1. It starts from the merged v0.1 developer preview and requires no Phase 0/1 regression.

**Requirement language:** **MUST** = required for the Phase 2 feature-freeze exit gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional.

## 2. Decisions carried into Phase 2

| Area | Phase 2 decision |
|---|---|
| Runtime/architecture | Model B+ remains locked: Node/TypeScript Volar editor server + native Go helper + gopls sibling for `.go` files only. |
| Dynamic discovery | Static resolution MUST be extended through common helper/factory wrappers and embedded-string/`ParseFS` patterns, plus framework adapters for Hugo, Gin, Echo, and Fiber. Framework-specific adapters are in Phase 2 scope. |
| Dot types and unions | Conservative typed model: concrete types resolve fully; interfaces expose methods only; unions expose safe common members or a labeled union/unknown result; dynamic sets/types MUST NOT emit false field errors. |
| Branch and call analysis | Full branch-aware analysis for `if`/`range`/`with`, call-edge dot propagation through `template`/`block`, cycle handling, and conservative suppression for dynamic FuncMaps and dynamic sets. |
| Rename/references and code actions | References/rename MUST cover template names, lexical variables, and FuncMap functions. Go dot fields remain read-only (hover/definition). Minimal code actions cover template-set/config association fixes. |
| Contextual escaping | Maintain an isolated BSD-licensed `html/template` escaping fork pinned to Go 1.25–1.27, with differential tests per supported Go version. Match stdlib error codes/severity; suppress ambiguous contexts conservatively. |
| Custom delimiters | Supported via project config and constant `.Delims` discovery across template sets; parser, source maps, formatter, rename, diagnostics, and escaping MUST honor configured delimiters. |
| Diagnostics transport | Capability-gated pull diagnostics MUST be supported alongside push diagnostics; the server MUST use exactly one transport per client and never publish both. |
| Packaging | Platform helper binaries MUST be delivered via npm optional platform packages plus `go install` fallback, targeting Linux, macOS, and Windows on amd64 and arm64. |
| Performance | Concrete budgets are mandatory: degraded cold requests < 300 ms; warm semantic completion p95 < 100 ms; diagnostics refresh < 1 s after edit; large-project semantic readiness target < 5 s with bounded caches/memory. |
| TypeScript | Project-aware per-template TypeScript (ADR-002) remains accepted. Per-script isolation for separate `<script>` blocks is accepted; project-wide TS refactors and cross-file TS rename remain out of scope. |
| Formatting | Conservative built-in formatter and Prettier limited to action-free CSS/JS blocks remain accepted; formatting remains opt-in and off by default. |
| Phase 1 accepted deviations | Formatting capability remains statically advertised with no edits when disabled; `gotype:` comments remain out of scope (`dataTypes`/`templateSets` cover hints). |
| Deferred items | Multi-root workspaces, Go-field rename initiated from Go, and framework adapters beyond the named four remain later scope. |

## 3. Goals and non-goals

### 3.1 Goals

- A real Go template project with dynamic template construction, framework usage, branch-heavy templates, and contextual escaping is editable with the full V1 feature matrix.
- Semantic results are conservative and actionable: no fabricated fields/signatures, no false escaping or undefined diagnostics.
- Cross-platform preview packages install and run on Linux, macOS, and Windows (amd64/arm64) with the packaged or `go install` helper.
- Mapping, parser, escaping, and rename/code-action edits are validated by property/fuzz and differential tests before feature freeze.

### 3.2 Non-goals

- Multi-root workspaces, workspace diagnostics, inline completion, inlay hints, Emmet/Tailwind providers, telemetry, or an aggressive formatter.
- Project-wide TypeScript refactors, cross-file TypeScript rename, or arbitrary `tsc` build semantics for inline scripts.
- Go-field rename initiated from Go (template-side Go fields remain read-only).
- Framework adapters beyond Hugo, Gin, Echo, and Fiber unless explicitly added later.
- Executing Go templates, project functions, or user code in analyzers, differential tests, or escaping checks.

## 4. Entry criteria

- Phase 1 (`v0.1`) is merged on `main`; CI is green and the Phase 1 report evidence is the regression baseline.
- Existing production workspace and generated protocol contracts remain the base; no production package may import `spike/phase0`.
- Phase 1 accepted deviations listed above remain accepted unless explicitly changed.
- Corpus manifest checkouts remain pinned; new corpus projects are added with pinned commits and licenses.

## 5. Production layout and artifacts

Phase 2 extends the existing workspace layout:

```text
gohtml-lsp/
├── packages/
│   ├── protocol/                # generated TS/Go protocol types
│   ├── language-server/         # Volar editor server, services, source maps
│   ├── nvim/                    # plugin, health, formatting/rename integration
│   └── platform-*/              # optional npm platform helper packages
├── gohelper/
│   ├── cmd/gohtml-go-helper/
│   └── internal/
│       ├── engine/              # discovery, semantics, references/rename, symbols
│       ├── adapters/            # Hugo/Gin/Echo/Fiber discovery adapters
│       └── escape/              # isolated html/template escaping fork
├── corpus/                      # manifest + measured results
├── fixtures/                    # Phase 1 fixtures + Phase 2 semantic/framework probes
├── scripts/                     # corpus, packaging, cross-platform verification
└── docs/phase-2-report.md       # created at Phase 2 exit
```

- Protocol additions MUST be generated from `packages/protocol/protocol.json`; TS and Go types MUST agree.
- Escaping code MUST be isolated under `gohelper/internal/escape/` with BSD notices and pinned Go-version sources.
- Platform helper packages MUST be optional npm dependencies; installing the server package on an unsupported platform MUST degrade with clear diagnostics rather than failing install.

## 6. Functional requirements

### 6.1 Project model, loading, and discovery

| ID | Requirement | Acceptance |
|---|---|---|
| **P1** | Preserve the Phase 1 config schema and precedence (CLI > `initializationOptions` > project file > `workspace/configuration` > defaults). Phase 2 adds `delimiters` configuration and adapter-specific settings under the project file; unknown fields warn and never crash. | Config parser tests cover Phase 1 fields plus delimiters/adapter fields, invalid values, and precedence. |
| **P2** | Static discovery MUST resolve constant template paths through common helper/factory wrappers, assignment chains, `template.New`/`Must`/`Funcs`/`Clone`/`Delims`/`Option` chains, `ParseFiles`, `ParseGlob`, `ParseFS`, `embed.FS`, and `Execute`/`ExecuteTemplate`. | Discovery tests cover wrapper chains, helper functions, factory functions, constant variables, embedded templates, and multi-file sets; unresolved dynamic cases remain explicitly partial. |
| **P3** | Framework adapters MUST detect and map template roots, layouts/partials, and execution data for Hugo, Gin, Echo, and Fiber using syntax/type-aware Go analysis and documented framework conventions. Adapter failures or ambiguous configurations MUST degrade to config overrides and MUST NOT guess types. | Adapter fixture tests prove at least one real project per adapter resolves sets and root data; ambiguous/unsupported patterns remain partial with a reason. |
| **P4** | Dynamic string templates and dynamic `ParseFS`/`ParseFiles` patterns SHOULD be recognized where statically analyzable (constant concatenation, format calls, global constants, config-free maps); otherwise they remain partial and suppress completeness-dependent diagnostics. | Dynamic-discovery tests distinguish resolved, partial, and unknown cases with explicit status reasons. |
| **P5** | `go/packages` loading MUST remain scoped, cached, cancellable, and non-blocking. New discovery/adapter analysis MUST not reintroduce whole-module loading or late-index overwrite races. | Slow-load fault tests show cold requests return within 300 ms; cancellation and stale-generation tests pass; large corpus load remains bounded. |
| **P6** | Existing `templateSets`/`dataTypes` overrides MUST take precedence over inferred sets/types and remain the escape hatch for dynamic or framework patterns. | Override tests prove config fixes unresolved template files and adapter ambiguities. |
| **P7** | Custom delimiters MUST be configurable per project/template set and statically discoverable from constant `.Delims(...)` calls across `New`/`Clone`/`Funcs` chains. Invalid delimiter pairs (empty, equal, malformed) MUST report config diagnostics and not crash. | Config/discovery tests cover default and custom delimiters, constant inference, conflicting sets, and invalid pairs. |

### 6.2 Template graph, semantics, and navigation

| ID | Requirement | Acceptance |
|---|---|---|
| **T1** | The parser/scanner MUST support configured custom delimiters in addition to `{{ }}`, including comments, trim markers, strings containing delimiters, and incomplete actions. Helper and editor spans MUST agree. | Scanner/parser tests cover custom delimiters across actions, comments, strings, and invalid input; LSP diagnostics map to host ranges. |
| **T2** | The template graph MUST handle file roots, `define`/`block` definitions, `template`/`block` call edges, parse order/overrides, cycles, and per-set dynamic members. Graph queries MUST not loop on recursive template calls. | Graph tests cover cross-file calls, overrides, cycles, and dynamic members; definition remains deterministic. |
| **T3** | Static FuncMaps MUST resolve composite literals and `.Funcs(...)` chains with full signatures and declaration locations; built-ins MUST have signatures and hover. Dynamic FuncMaps MUST suppress completeness-dependent undefined-function diagnostics. | Hover/signature/definition tests for FuncMap and built-ins; dynamic FuncMap suppression tests. |
| **T4** | Dot-type inference MUST implement the full conservative policy: concrete structs/pointers/fields/methods; interfaces expose method sets only; unions expose only safe common members or a labeled union/unknown; maps/dynamic types return unknown without fabricated fields; generic/alias/embedded types resolve or degrade explicitly. | Unit/fixture tests for concrete, interface, union, map, unknown, embedded, pointer, and alias cases; no false field diagnostics. |
| **T5** | Branch-aware analysis MUST track control-flow and lexical scopes across `if`/`else`/`range`/`with` and declarations (`:=`), including pipeline variable bindings, shadowing, branch-local types, and branch merges. Branch-dependent types stay conservative when branches disagree. | Branch tests cover if/else merges, range element/index variables, with pipelines, shadowing, and dynamic branches; completion/undefined diagnostics respect branch state. |
| **T6** | Call-edge propagation MUST propagate data types/flow context into `template`/`block` invocations across files, including recursive/cyclic calls and multiple call sites. Dynamic template names or inconsistent sets MUST degrade conservatively instead of guessing. | Cross-file propagation tests, recursive call tests, multiple call-site tests, and dynamic-name suppression tests. |
| **T7** | Completion, hover, and signature help MUST cover template keywords, template names, lexical variables, FuncMap functions, built-ins, dot fields/methods, and call arguments with UTF-16 ranges. | LSP tests cover each category at action boundaries and custom delimiter boundaries. |
| **T8** | Undefined template/function checks MUST remain conservative: publish only when the relevant set/FuncMap is complete; suppress on dynamic sets, dynamic FuncMaps, unresolved adapters, and incompatible branches. | Clean corpus produces no false undefined diagnostics; incomplete/dynamic fixtures stay suppressed; controlled complete-set tests publish expected diagnostics. |

### 6.3 References, rename, symbols, folding, document links, and code actions

| ID | Requirement | Acceptance |
|---|---|---|
| **R1** | References and rename MUST work for template names (`define`/`block`/`template`), lexical variables, and FuncMap functions, including cross-file references within a set and conflict detection for overridden/duplicate names. | LSP conformance and fixture tests verify reference lists, valid edits, conflict/refusal cases, and UTF-16 ranges. |
| **R2** | Rename edits MUST use the source-map edit validator and reject edits crossing action delimiters or placeholder-only regions; no rename may silently change Go source files. Go dot fields remain read-only. | Rename edit validator/property tests reject unsafe/action-crossing edits; template/Golang files remain unchanged for read-only fields. |
| **R3** | Template document symbols and folding MUST include template definitions, block structure, and file roots; document links MUST connect template calls/definitions when resolvable. Custom delimiters MUST be honored. | Symbol/folding/link tests cover cross-file sets, nested control flow, custom delimiters, and incomplete files. |
| **R4** | Minimal code actions MUST include quick fixes for missing/incomplete template-set association (e.g. add a template set/data type/root config for a file or adapter ambiguity) and safe config-association fixes surfaced by diagnostics. Code actions MUST not perform arbitrary refactors or execute templates. | Code-action tests verify quick-fix edits for unresolved template/function/set diagnostics and reject unsafe edits. |

### 6.4 Contextual escaping

| ID | Requirement | Acceptance |
|---|---|---|
| **ESC1** | An isolated `html/template` contextual-escaping analyzer fork MUST live under `gohelper/internal/escape/`, include BSD license/NOTICE files, and be pinned to Go 1.25–1.27 source behavior. It MUST never execute templates or user functions. | License checks, package isolation tests, and no-execution static/runtime checks pass; API is independent of `text/template/parse` execution. |
| **ESC2** | Escaping analysis MUST cover HTML text/attributes, URL and URL-query contexts, JS and CSS contexts, RCDATA/comments, style/script raw text, and branch/context mismatches, producing stdlib-compatible error codes/severity mapped to template host ranges. | Context fixture tests and differential tests against a safe stdlib oracle across supported Go versions match error codes/contexts; ambiguous/positionless cases are suppressed or explicitly degraded. |
| **ESC3** | Escaping diagnostics MUST integrate with branch-aware analysis and custom delimiters: branch merges across incompatible contexts report conservative diagnostics; custom delimiters parse identically for escaping and navigation. | Branch-crossing escaping tests, custom-delimiter escaping tests, CRLF/Unicode range tests, and clean-fixture zero-false-positive tests pass. |
| **ESC4** | Escaping diagnostics MUST remain separable from existing parse/undefined diagnostics with stable codes (`template/context/...` or documented stdlib-derived codes), configurable severity behavior, and single-publisher dedupe. | Diagnostic snapshots/conformance tests verify codes, severity/defaults, dedupe, and push/pull transport parity. |

### 6.5 Embedded HTML, CSS, and TypeScript/JavaScript

| ID | Requirement | Acceptance |
|---|---|---|
| **E1** | Full V1 feature matrix for embedded HTML/CSS/TS MUST provide completion, hover, signature help, definition/references within the accepted scope, diagnostics, symbols/folding, document links where supported, colors, and formatting through Volar services. | Service conformance tests cover each capability on fixtures and corpus; no duplicate providers. |
| **E2** | TypeScript MUST remain project-aware per template/script per ADR-002 and per-script isolated for separate `<script>` blocks. Branch-/placeholder-aware diagnostic suppression MUST suppress false positives caused by template actions/control flow while preserving real errors. | Clean/branch/placeholder/script-boundary tests produce zero false diagnostics; real TS errors map to host ranges; cross-script isolation remains documented/tested. |
| **E3** | JS/TS references and rename MUST be scoped to the script/handler region only; cross-file TS rename and project-wide refactors remain out of scope. | LSP tests verify local script references/rename and reject cross-file/out-of-scope behavior. |
| **E4** | Diagnostics and edits across embedded services MUST use the shared source-map validator and dedupe pipeline; placeholder-only diagnostics/edits MUST be suppressed. | Property/fuzz tests reject placeholder/action-crossing edits and diagnostics; Neovim receives one diagnostic per issue. |

### 6.6 Diagnostics and transport

| ID | Requirement | Acceptance |
|---|---|---|
| **D1** | One diagnostic publisher MUST dedupe by `(URI, range, code, message)`, preserve source/origin, use stable codes for parse, undefined, escaping, config, HTML, CSS, and TS, and never publish duplicate diagnostics. | Conformance tests inject duplicate sources and verify one published diagnostic; Neovim diagnostic assertions match. |
| **D2** | Diagnostics transport MUST be capability-gated: clients advertising pull diagnostics receive pull responses (with Volar compatibility handled); other clients receive push diagnostics. The server MUST NOT use both transports for the same client. | LSP conformance tests cover push-only clients, pull-capable clients (including Neovim 0.12+ behavior), and assert no double publication. |
| **D3** | Severity/diagnostic settings MUST preserve Phase 1 defaults (`warning` for undefined checks, configurable warning/error/off) and extend conservatively for escaping/code-action diagnostics. | Config/severity tests cover defaults and overrides; invalid config values warn and fall back safely. |

### 6.7 Formatting

| ID | Requirement | Acceptance |
|---|---|---|
| **F1** | The conservative formatter MUST preserve Phase 1 behavior (opt-in, LF/CRLF, action byte preservation, raw block skipping, parse-error no-op) and MUST honor custom delimiters and new template constructs. | Golden/property/idempotence tests cover custom delimiters, branch nesting, raw blocks, CRLF/Unicode, parse errors, and action preservation. |
| **F2** | Formatting MUST remain off by default; static capability advertisement/no-op behavior remains accepted. Prettier MUST remain optional and limited to action-free CSS/JS blocks; failure degrades cleanly with logs. | Default/opt-in config tests, Prettier multi-block/idempotence/action-skip/missing tests, and plugin no-format-on-save test. |
| **F3** | All formatting/rename/code-action edits MUST pass source-map validation and reject action/placeholder-crossing edits. | Edit-validator integration tests for formatting and code actions; property/fuzz rejection tests. |

### 6.8 Packaging, Neovim, and health

| ID | Requirement | Acceptance |
|---|---|---|
| **N1** | Cross-platform packaging MUST provide npm optional platform packages containing the native helper for Linux, macOS, and Windows on amd64 and arm64, with package metadata that selects the matching helper at install time. | Pack/install tests on each target platform/arch locate and execute the packaged helper; unsupported platform install degrades clearly. |
| **N2** | Helper discovery MUST retain the Phase 1 order (`helper.path` > `GOHTML_HELPER_BIN` > packaged platform binary > `PATH`), with `go install` fallback documented and tested. Missing helper MUST keep HTML/CSS/TS/template syntax alive and surface clear degradation. | Discovery matrix and missing-helper/orphan-process tests pass across platforms. |
| **N3** | Neovim plugin MUST support pull diagnostics when available (Neovim 0.12+) and push fallback for older clients, keep one client per buffer and filtered formatting, opt-in `.html`, rename/code-action integration, and never attach gopls to template buffers. | Headless Neovim tests on supported versions cover capabilities, pull/push transport, rename/code action, health, and one-client/no-gopls behavior. |
| **N4** | `:checkhealth gohtml_lsp` MUST cover Phase 1 checks plus escaping-fork availability/version compatibility, adapter/config delimiter validity, optional platform package/helper selection, and diagnostics transport state. | Health tests simulate healthy, missing helper/Node/TS, invalid config/delimiters, adapter ambiguity, gopls conflict, and transport states. |

### 6.9 Performance and reliability

| ID | Requirement | Target / acceptance |
|---|---|---|
| **PERF1** | No LSP completion, hover, definition, references, rename, code action, diagnostics, or formatting request may block on `go/packages.Load`. | Slow-load fault tests: cold requests return degraded within 300 ms; semantic results arrive after index completion; cancellation and stale-generation suppression pass. |
| **PERF2** | Warm semantic completion and hover SHOULD be fast on representative small and large projects. | Warm semantic completion p95 < 100 ms on acceptance corpus; large-project p95 target < 300 ms; measured and recorded in Phase 2 report. |
| **PERF3** | Diagnostics refresh after an edit SHOULD complete promptly without stale results. | Diagnostics refresh < 1 s after edit on representative projects; push/pull parity test passes. |
| **PERF4** | Large-project semantic readiness MUST stay bounded with scoped loading, caching, and cancellable background indexing. | Target semantic readiness < 5 s on representative large projects with warm module cache; bounded cache/memory target under 500 MB typical and under 1 GB for large TypeScript projects (no unbounded growth across reloads; record measured RSS). |
| **PERF5** | Document edits MUST reparse only affected virtual documents and MUST NOT reload Go packages unless Go files/config changed. | Incremental edit benchmark/test shows no package reload on template edits; template-only watcher refresh test passes. |

## 7. Testing and acceptance

### 7.1 Required commands

From the production workspace root:

- `npm ci`
- `npm run typecheck`
- `npm run test:go`
- `npm test`
- `npm run test:neovim`
- `npm run test:all`
- `npm run test:pack` (platform-pack metadata/install checks)
- `npm run corpus:scan`

CI MUST run the Phase 2 gates on pull requests and pushes to `main` across the supported OS matrix.

### 7.2 Test layers

- **Unit:** parser/scanner with custom delimiters, discovery/adapters, config, graph, branch/flow analysis, dot types/unions, FuncMaps/built-ins, references/rename, symbols/folding/links, code actions, escaping contexts, formatter, platform helper resolution.
- **Property/fuzz:** source-map round-trip/edit validation for rename/code actions/formatting; scanner/parser fuzz including custom delimiters; formatter idempotence/action preservation; helper JSON-RPC malformed-input fuzz; escaping branch/context property tests.
- **Differential:** parser behavior against `text/template/parse` where safe; escaping analyzer against a safe stdlib oracle per pinned Go 1.25–1.27 version; no template execution/user functions.
- **LSP conformance:** full V1 feature matrix, push/pull diagnostics negotiation, branch/placeholder suppression, UTF-16 ranges, rename/code-action edits, malformed params/unknown methods for all new handlers, helper restart/degradation.
- **Framework/corpus acceptance:** adapter fixtures and real projects for Hugo, Gin, Echo, and Fiber; dynamic-string/wrapper cases; branch/call-edge/escaping corpus; coverage and latency recorded in `docs/phase-2-report.md`.
- **Headless Neovim:** one client/no gopls, pull/push diagnostics, custom delimiters, rename/code actions, health states, formatting, `.html` opt-in.
- **Cross-platform packaging:** CI matrix builds/tests Linux, macOS, and Windows helpers for amd64/arm64; packaged install and `go install` fallback verification.

### 7.3 Acceptance workflow

On the extended V1 acceptance corpus in Neovim:

1. Open a framework and a dynamic/static template project; confirm one client attaches, gopls stays off template buffers, and adapter/dynamic discovery reports resolved/partial status clearly.
2. Exercise completion, hover, signature help, definition, references, rename, symbols, folding, document links, and code actions across template, HTML, CSS, and project-aware TypeScript regions.
3. Exercise branch-aware variable/type flow, `template`/`block` call-edge propagation, conservative unions/interfaces, undefined diagnostics, and custom delimiters.
4. Exercise contextual escaping diagnostics across HTML/JS/CSS/URL contexts and both clean and ambiguous branches with zero false positives on clean fixtures.
5. Verify pull diagnostics on a pull-capable client and push diagnostics on a push-only client; confirm no duplicate diagnostics.
6. Verify formatting opt-in, custom-delimiter formatting, conservative Prettier degradation, and source-map-safe rename/code-action edits.
7. Verify packaged helper installation/fallback and `:checkhealth` states across supported platforms.

## 8. Phase 2 exit gate (feature freeze)

All MUST requirements pass, and:

- All V1 feature-matrix MUST items pass on the real-project corpus; the Gate 0 80% dot-type target is met or explicitly waived with recorded reasons.
- Branch/call-edge, dynamic/framework discovery, custom delimiters, escaping differential tests, and parser tests pass without crash or invariant failures.
- Source-map/edit validation, property/fuzz, and malformed-request conformance tests pass for all new edit/navigation surfaces.
- Performance budgets hold on representative small and large projects; cold degraded requests meet < 300 ms and no Phase 0/1 blocking-load regression recurs.
- Packaged installs work on Linux, macOS, and Windows (amd64/arm64), with `go install` fallback verified.
- Diagnostics transport parity (push/pull) and single-publisher dedupe pass without duplicate publications.
- `docs/phase-2-report.md` records acceptance evidence, corpus measurements, performance, known limitations, and remaining Phase 3 release work; roadmap and ADRs are updated.

## 9. Phase 2 artifacts

- Production implementation updates across protocol, language server, helper, Neovim plugin, platform packages, and CI.
- Isolated `gohelper/internal/escape/` fork with BSD notices and pinned Go-version differential tests.
- Updated protocol schema/generated TS/Go types, config schema (delimiters/adapters), fixtures, framework adapters, and corpus results.
- `docs/phase-2-report.md` with acceptance, performance, escaping differential, packaging, and TypeScript evidence.
- Cross-platform platform package build/install artifacts (generated, not committed) and CI matrix results.
- Updated `docs/roadmap.md`, relevant ADRs, and `AGENTS.md` if Phase 2 decisions change.
