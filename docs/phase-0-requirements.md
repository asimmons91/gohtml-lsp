# Phase 0 Requirements — Prototype the Seam

**Status:** Draft for review  
**Date:** December 2026  
**Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)  
**Architecture basis:** [Model B+](../reports/Go%20HTML%20template%20LSP%20architecture.md)

---

## 1. Purpose

Phase 0 is a bounded, disposable spike that retires the architectural unknowns before any production implementation begins. It ends at **Gate 0** with working evidence, decision records, and a go/no-go recommendation.

This document defines what Phase 0 must build, test, measure, and record. It is written for a solo side project: requirements are scoped to the smallest vertical slice that proves the seam, and no durations or delivery dates are implied.

**Requirement language:** **MUST** = required for Gate 0; **SHOULD** = required unless a documented blocker is accepted at Gate 0; **MAY** = optional.

---

## 2. Decisions carried into Phase 0

| Area | Phase 0 choice |
|---|---|
| Inline JS/TS prototype | **Project-aware TypeScript first.** Phase 0 prototypes project-aware virtual TS documents and gathers evidence. The final V1 contract remains a Gate 0 decision; per-script TypeScript is the documented fallback if project-aware TS hits a hard blocker. |
| Volar fallback | **Hard blocker only.** Awkward APIs, debugging cost, or unoptimized performance do not trigger fallback. |
| Go helper depth | **Spans + real dot types.** Tolerant action scanner/parser, JSON-RPC protocol, minimal call-site discovery for one pattern, and real `go/packages` + `go/types` field lookup on the corpus. No full template graph, FuncMaps, or escaping analysis. |
| Corpus | **Hand-written fixture + 2–3 real projects.** |
| Code disposition | **Throwaway spike.** Keep ADRs, fixtures, regression tests, measurements, and lessons; production code starts in Phase 1. |
| Gate 0 metrics | **Correctness invariants are pass/fail; coverage, latency, and memory are advisory baselines.** |
| Tooling | **mise** manages Node and Go versions. **npm** manages Node packages. No pnpm, Yarn, or Bun. |
| Fixture coverage | **Full seam fixture.** Includes actions, HTML, CSS, JS/TS, attributes, event handlers, and `{{if}}`/`{{range}}` branches. Custom delimiters are not part of Phase 0. |

---

## 3. Scope

### 3.1 In scope

- A minimal Volar-based editor server for both `.gotmpl` and `.gohtml` template files.
- Root virtual code, masked HTML, extracted CSS, and project-aware TypeScript virtual documents.
- A minimal Go helper with action spans, one call-site discovery pattern, and real dot-type lookup.
- Bidirectional source maps and region routing for the prototype fixture.
- End-to-end completion paths in an action, CSS, JavaScript/TypeScript, and HTML.
- Minimal diagnostic remapping and placeholder suppression checks.
- Headless Neovim integration with UTF-16 positions.
- Fixture and corpus setup, measurement scripts, Gate 0 report, and ADR-002.

### 3.2 Out of scope

Do not build these in Phase 0:

- Full template graph, `{{define}}`/`{{template}}` navigation, template-set membership, parse-order/override semantics, or dynamic-set handling.
- FuncMap discovery/resolution, undefined template/function diagnostics, or built-in signature databases.
- Contextual-escaping analysis or any fork of `html/template` internals.
- Full template formatter, Prettier integration, or format-on-save behavior.
- Full branch-aware semantic analysis; branches are exercised for masking and mapping only.
- Custom delimiters, non-standard file extensions, or `.html` opt-in policy.
- Auto-discovery across arbitrary project layouts beyond the one chosen call-site pattern.
- Incremental document sync, cancellation infrastructure, pull diagnostics, code actions, rename, references, symbols, folding, inlay hints, semantic tokens, or completion resolve.
- gopls spawning, proxying, or coexistence automation beyond keeping gopls off the template buffer in the Neovim test.
- Mason packaging, cross-platform release binaries, CI matrix, telemetry, or release hardening.
- Template execution of any kind.

---

## 4. Environment and spike hygiene

| ID | Requirement | Acceptance |
|---|---|---|
| **E1** | Repository-level `mise.toml` MUST pin an exact Node LTS version and an exact Go version meeting the 1.25+ floor. Node and Go are obtained through `mise install`; versions are recorded in the Gate 0 report. | `mise install` followed by `mise exec -- node --version` and `mise exec -- go version` works from a clean checkout. |
| **E2** | Node packages MUST be managed with **npm** only. The spike has `package.json` and a committed `package-lock.json`; installs use `npm ci`. No pnpm/Yarn/Bun files or lockfiles are added. | Clean `npm ci` in the spike directory succeeds; no alternate package-manager artifacts exist. |
| **E3** | Volar, TypeScript, HTML/CSS service, and test dependencies MUST be pinned to exact versions in `package.json` and recorded, with licenses, in the Gate 0 report. | Version table exists in the Gate 0 report; lockfile matches. |
| **E4** | Neovim 0.11 or newer MUST be available for the headless integration test. It is not managed by mise in Phase 0. | `nvim --version` is recorded; headless test runs with a minimal init. |
| **E5** | All Phase 0 code MUST live in an isolated spike location (for example `spike/phase0/`) and, if version control is in use, on a dedicated branch or worktree. No production package may import spike code. | Production directories remain free of Phase 0 code; spike README states its throwaway status. |
| **E6** | The spike MUST include a README and one-command scripts for unit/mapping tests and the headless Neovim test. Tests MUST NOT require manual editor interaction or runtime network access once dependencies and corpus checkouts are present. | A clean shell can run the documented commands; failures exit non-zero. |

---

## 5. Fixture and corpus requirements

### 5.1 Full seam fixture

The fixture is a small Go `html/template` project with a typed view model and a template that exercises every Phase 0 boundary. It MUST include:

| ID | Fixture element | Required purpose |
|---|---|---|
| **F1** | A typed Go view model (for example `PageData` with `User User`, `Items []Item`, `Active bool`, `Color string`) and an execution site using the chosen discovery pattern. | Gives the helper a real root dot type. |
| **F2** | Action completion points: at least `{{.User.` for field completion and a complete chain such as `{{.User.Name}}`. | Proves helper completion and replacement ranges. |
| **F3** | Control-flow blocks: `{{if .Active}}...{{else}}...{{end}}` and `{{range .Items}}...{{end}}`, including markup that differs between branches. | Exercises branch region spans, masking, and false-positive suppression. |
| **F4** | HTML regions: tag/attribute completion point, a `class` attribute containing a conditional action, an `href` or `src` attribute containing an action, and a `style` attribute containing an action. | Exercises HTML masking across contexts. |
| **F5** | CSS regions: a `<style>` block with a CSS completion point (property/value) and an action inside a declaration value. | Exercises CSS virtual documents and placeholder mapping. |
| **F6** | JavaScript regions: `<script type="module">` importing from a local project module via a relative path and a `tsconfig` path alias; a JS completion point using an imported symbol; a DOM-global completion point (for example `document.`); an action in a JS expression; and an `on*` event-handler attribute containing JS with an action. | Exercises project-aware TypeScript and the `on*` handler boundary. |
| **F7** | A small project TypeScript setup: `tsconfig.json` with `paths`/`baseUrl`, `DOM` lib, and at least one typed local module exporting a function or type used by the script. | Proves project-aware TypeScript resolution rather than isolated script completion. |
| **F8** | Actions placed directly adjacent to template delimiters and in comments, including a whitespace-trim form (`{{- ... -}}`) and an incomplete action while typing. | Exercises tokens, spans, and boundary anchors. |

Custom delimiters and `{{define}}`/`{{template}}` calls are not required in the main fixture.

### 5.2 Mapping micro-fixtures

Small focused files MUST cover:

- LF and CRLF line endings in the same test matrix.
- Emoji and CJK characters before, inside, and after actions, CSS, and script regions.
- Actions in HTML text, attribute values, CSS values, JS expressions, and JS strings.
- Actions at the very start and end of a file and directly next to `{{`/`}}`.
- Nested branch structures.

### 5.3 Real-project corpus

- **F9:** The corpus MUST contain 2–3 public Go projects that use `html/template`, pinned by URL, commit, and license in a corpus manifest. They may be shallow or sparse checkouts stored outside version control.
- **F10:** Across the corpus, include at least two data shapes (for example a concrete struct and a map/interface/`any`-based model), at least two template discovery patterns (for example `ParseFiles` and `ParseFS`/`embed.FS`), and at least one multi-file template set using `define`/`template`.
- **F11:** The corpus MUST NOT be modified. Any adaptation for testing belongs in the hand-written fixture, not in the corpus projects.
- **F12:** Every corpus project MUST be scanned for action spans and dot completion at minimum. Full TypeScript/CSS mapping is only required on the fixture and micro-fixtures.

---

## 6. Functional requirements

### 6.1 Minimal Volar plugin and virtual documents

| ID | Requirement | Acceptance |
|---|---|---|
| **V1** | The spike MUST represent a template file as a root virtual code with embedded HTML, CSS, and TypeScript/JavaScript virtual documents using Volar's virtual-code model. | Root and embedded codes are inspectable in a debug dump or test. |
| **V2** | HTML MUST be parsed from a same-length masked document: every template action is replaced with a context-appropriate placeholder that preserves line and column positions outside actions. | HTML completion works on the fixture; offsets outside actions map 1:1; no HTML syntax error is caused solely by a placeholder. |
| **V3** | CSS and TypeScript MUST be extracted into virtual documents with segment-based mappings. TypeScript virtual documents MUST be placed in a synthetic path that lets the TypeScript service resolve root-relative imports and project `tsconfig` `paths` against the fixture project. | Imported-symbol completion via both relative import and `paths` alias succeeds; updates to the fixture reflect in the service. |
| **V4** | Source maps MUST be bidirectional and segment-based, distinguishing copied, placeholder, and generated text. They MUST support zero-length anchors for completion at `{{`/`}}` boundaries and return all candidate host ranges for generated positions. | Mapping unit/property tests pass on fixture and micro-fixtures. |
| **V5** | Edits produced inside virtual documents MUST map back to host ranges; any edit that touches placeholder-only text or crosses an action delimiter without an explicit delimiter-preserving transformation MUST be rejected. | Unit tests verify accepted edits change the intended host text and unsafe edits are rejected. |
| **V6** | Region routing MUST select the most specific containing region: inside an action, the helper owns completion; inside `<style>`/`style=`, CSS owns completion; inside `<script>`/`on*`, TypeScript owns completion; elsewhere HTML owns tag/attribute completion. No cross-language completion merge occurs in Phase 0. | Dispatcher unit tests cover each region and boundary. |
| **V7** | Volar MUST be used without patching upstream or vendoring a fork. Any required upstream patch is a hard blocker under the fallback rule. | Dependency tree contains published versions only. |

### 6.2 Go semantic helper

| ID | Requirement | Acceptance |
|---|---|---|
| **G1** | The helper MUST be a separate native Go process communicating over JSON-RPC 2.0 on stdio with explicit framing. It MUST expose a versioned handshake and at least: parse/scan template actions, complete at an action offset, and shut down. | Client can start the helper, complete the handshake, call each method, and shut it down cleanly. |
| **G2** | Protocol positions MUST be UTF-16 `line`/`character` values matching LSP. Internally the helper MAY use Go byte offsets, but conversion MUST happen at the helper boundary and be tested for CRLF, emoji, and CJK. | Boundary round-trip tests pass for all micro-fixture encodings. |
| **G3** | Malformed JSON, unknown methods, invalid positions, missing files, and helper-side errors MUST return structured errors without crashing the helper; logs MUST go to stderr or a file, never stdout. | Fault-injection tests leave the helper alive and the protocol stream valid. |
| **G4** | The action scanner/parser MUST be tolerant of incomplete input while typing and MUST return spans and basic kinds for actions, including field chains, identifiers, comments, whitespace-trim markers, quoted strings containing delimiters, and `if`/`else`/`end`/`range` blocks. It MUST NOT execute templates. | Parser tests cover the fixture, incomplete `{{.User.`, nested branches, trim markers, and strings containing `}}`. |
| **G5** | Minimal call-site discovery MUST implement one common construction pattern end to end (for example `ParseFiles`/`ParseGlob`/`ParseFS` plus `Execute`/`ExecuteTemplate` with constant paths and a data expression). It MUST use `go/packages` with real type information, not hardcoded fixture types, and map a template file to its execution site and root dot type. Unsupported patterns MUST be reported as unresolved. | On at least one real corpus project, the helper identifies the template file, execution site, and root data type; unresolved corpus cases are listed. |
| **G6** | Dot-type lookup MUST resolve a field or method after a dot using `go/types` from the inferred root dot type, following pointers, embedded fields, and exported-field rules. It MUST return candidate labels, kind (field/method), type detail, and declaration location when available. For `any`/interfaces it MUST return methods only or an explicit unknown result; it MUST NOT fabricate fields or emit false field errors. | Completion at `{{.User.` returns the expected fields/methods with correct locations; interface/`any` cases return an explicit degraded result. |
| **G7** | The helper MUST return the replacement range for the identifier being completed alongside the candidate list, in the protocol's UTF-16 coordinates. | Applying the returned edit to the fixture produces the expected action text. |
| **G8** | The helper MUST start lazily, handle request timeouts, and terminate cleanly with its parent process. | Startup/shutdown tests show no orphan process and a bounded response on timeout. |
| **G9** | Helper stages and durations (startup, package load, template parse, dot completion) MUST be logged so the Gate 0 report can record latency baselines. | Logs contain timestamps or durations for each stage. |

### 6.3 Editor server and Neovim integration

| ID | Requirement | Acceptance |
|---|---|---|
| **N1** | The editor server MUST speak LSP over stdio, initialize with UTF-16 position encoding, and support `textDocument/didOpen`, `didClose`, and full-document `didChange`. Incremental sync is out of scope for Phase 0. | Initialize response advertises UTF-16 and full sync; open/change/close work in tests. |
| **N2** | A completion request MUST be routed by the region resolver to the helper, HTML service, CSS service, or TypeScript service, and returned items MUST have labels, kinds where available, and edit ranges in host coordinates. | Completion works at the fixture's action, HTML, style, and script points with expected labels and correctly mapped ranges. |
| **N3** | The server MUST run a minimal diagnostic pass: helper parse diagnostics are published with mapped spans; HTML/CSS/TS diagnostics fully inside action placeholders or crossing action boundaries are suppressed or remapped so placeholder text never produces user-visible errors. | Fixture completion diagnostics contain no placeholder-only errors; an intentionally broken action yields a helper diagnostic at a plausible host span. |
| **N4** | A headless Neovim test MUST start the server, attach one client to a template buffer with `get_language_id`, wait for `LspAttach`, open the fixture, request and assert completions at the required positions, and apply one completion edit to verify the buffer text changes correctly. | `nvim --headless` test exits zero and fails non-zero when an expected item or edit is broken. |
| **N5** | The Neovim test setup MUST NOT attach gopls to template buffers. The server MUST NOT spawn or proxy gopls. | Test asserts gopls is absent from the template buffer's clients. |
| **N6** | If the Go helper is missing, crashes, or times out, the editor server MUST stay alive, return a clear error/no semantic items, and keep HTML/CSS/TS paths working. | Fault-injection test completes an HTML/CSS/TS request after helper termination; no server crash. |
| **N7** | No editor-specific logic may be required for the prototype: filetype detection and client setup belong in the Neovim test config, not in the server's routing semantics. The server MUST NOT require telemetry or runtime network access. | Test config is small and documented; server has no network calls in tests. |

### 6.4 Project-aware TypeScript evidence

| ID | Requirement | Acceptance |
|---|---|---|
| **T1** | Inline `<script type="module">` and classic `<script>` blocks MUST each produce a virtual TypeScript/JavaScript file with its own mapping. `on*` handlers MUST also map to a TypeScript virtual document or a documented equivalent. | Fixture contains distinct virtual codes/maps for all three and debug output shows them. |
| **T2** | With the fixture's `tsconfig.json`, TypeScript completion/hover MUST resolve imported project symbols through both relative paths and `paths` aliases and MUST provide DOM-lib completion. | Completion for the imported symbol and a `document.` member returns the expected items and types. |
| **T3** | Template actions inside JS expressions MUST be replaced with type-safe placeholders (`any`/`null as any`) and actions inside JS strings with string placeholders. TypeScript diagnostics overlapping action spans or placeholders MUST be suppressed; completion inside an action MUST go to the helper, not TypeScript. | Fixture script completes outside actions; action-completion test returns Go fields, not TS items; no placeholder diagnostics are visible. |
| **T4** | The TypeScript project load and completion path MUST be measured with and without a `tsconfig.json`, including startup and memory observations. | Gate 0 report records both measurements with methodology. |
| **T5** | The spike MUST record how project-aware TypeScript behaves for: cross-script references within one template, imports from project files, unresolved imports, and projects without `tsconfig`. Unsupported or weak cases are listed as findings rather than hidden. | Findings section exists in the Gate 0 report and informs ADR-002. |
| **T6** | ADR-002 MUST recommend the V1 inline JS/TS contract based on the Phase 0 evidence: project-aware TypeScript, per-script TypeScript fallback, or an explicitly narrowed variant. If project-aware is selected, the ADR MUST list the V1 scope adjustments; if a hard blocker forces fallback, it MUST record the blocker. | ADR-002 is complete and referenced by the Gate 0 report. |

---

## 7. Gate 0 evidence and acceptance criteria

### 7.1 Mandatory evidence (pass/fail)

- **G0-1 Toolchain reproducibility:** clean setup with `mise install`, `npm ci`, and documented test commands passes on the primary development OS.
- **G0-2 Source-map invariants:** round-trip, boundary-anchor, unsafe-edit rejection, and encoding tests pass for fixture and micro-fixtures.
- **G0-3 Completion paths:** action, HTML, CSS, and project-aware TypeScript completions pass in unit/integration tests; one completion edit is applied successfully in headless Neovim.
- **G0-4 Real dot-type evidence:** at least one real corpus project yields a real `go/types` field/method completion through the helper; remaining corpus results are recorded as resolved or unresolved.
- **G0-5 Neovim contract:** one client attaches, UTF-16 works with emoji/CJK, gopls is not attached, and the headless test is automated.
- **G0-6 Volar go/no-go:** the hard-blocker checklist is evaluated; no upstream patch is used; if a hard blocker exists, fallback is recommended and Phase 1 does not start.
- **G0-7 Diagnostics smoke test:** placeholder-only errors are absent from visible diagnostics; helper parse errors map to plausible spans.
- **G0-8 Decisions and artifacts:** ADR-001 (runtime), ADR-002 (inline JS/TS), Gate 0 report, corpus manifest, fixture, micro-fixtures, and measurement scripts exist.

### 7.2 Advisory baselines (recorded, not pass/fail)

- **Dot-type coverage:** per corpus project, count actions containing a dot expression, and classify resolved concrete, resolved methods-only/interface, and unresolved; record the numerator/denominator and the reason for unresolved cases. Gate 0 sets the V1 minimum target.
- **Latency:** record server cold start, helper startup, package load, template scan, and p50/p95 completion latency for fixture and each corpus project that completes end to end. Include environment details (OS, Node, Go, Neovim, TypeScript, Volar).
- **Memory:** record resident memory of the editor server and helper after initial indexing and after a completion request for the fixture and corpus projects.
- **Known limitations:** list any corpus patterns, TypeScript features, or masking cases not supported by the spike.

### 7.3 Gate 0 report

Write `docs/phase-0-report.md` containing: environment and pinned versions, fixture and corpus manifest summary, architecture/virtual-document diagram, source-map invariant results, completion evidence, project-aware TypeScript findings, dot-type coverage table, latency/memory baselines, Volar go/no-go decision, open limitations, and links to ADR-001 and ADR-002.

---

## 8. Volar fallback rule

Fallback from Volar to a custom virtual-document layer is triggered **only** by a hard blocker:

1. Volar cannot represent the root template virtual code plus the HTML, CSS, and project-aware TypeScript embedded codes needed by the fixture without patching or forking Volar upstream.
2. Volar cannot satisfy the source-map round-trip and safe host-edit invariants on the fixture and micro-fixtures using documented extension APIs.
3. The Volar-based server cannot attach and serve the required completion paths in the headless Neovim test without patching upstream Volar.

Awkward APIs, boilerplate, high debugging cost, or performance below V1 targets are **not** fallback triggers. If a hard blocker occurs, record the exact failing evidence in the Gate 0 report, stop Phase 0 without starting Phase 1, and evaluate a custom virtual-document layer as the next architectural step.

A blocker in project-aware TypeScript is not automatically a Volar blocker: ADR-002 records whether to fall back to per-script TypeScript for V1 and what scope adjustment follows.

---

## 9. Artifacts and disposition

- Phase 0 code lives under `spike/phase0/` and is not production code.
- Keep after Gate 0: `docs/adr/0001-runtime-contract.md`, `docs/adr/0002-inline-js-contract.md`, `docs/phase-0-report.md`, fixtures, micro-fixtures, corpus manifest, mapping tests, measurement scripts, and the headless Neovim test.
- Disposable prototype code and throwaway experiment code may be archived in a tag or deleted after Gate 0 evidence is captured; no Phase 1 package may depend on it.

---

## 10. Definition of Done

Phase 0 is done when all mandatory Gate 0 evidence in Section 7.1 exists, the Gate 0 report and ADRs are written, and one of these outcomes is recorded:

- **Go:** Volar and helper seams pass, ADR-002 selects the inline JS/TS contract (with any V1 scope adjustments), and Phase 1 may begin.
- **Fallback:** a hard blocker is documented and the next architectural step is a custom virtual-document layer; Phase 1 does not begin.
