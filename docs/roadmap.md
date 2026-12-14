# gohtml-lsp: High-Level Roadmap to V1

**Status:** Draft for review  
**Date:** December 2026  
**Architecture basis:** [Model B+](../reports/Go%20HTML%20template%20LSP%20architecture.md) — one editor-facing Node/TypeScript Volar LSP, one native Go semantic helper, gopls as a sibling for ordinary Go files.  
**Planning approach:** Solo developer side project. Phases are ordered by risk and exit gates; no dates or durations are committed.

---

## 1. Purpose

This document turns the model B+ architecture report into a phased V1 plan for a solo side project. It records the decisions already made, the one product decision deferred to Phase 0 (the inline JavaScript/TypeScript contract), the provisional defaults for non-blocking choices, and the gates that must be passed before V1 is released.

Progress is measured by working evidence at each gate, not by dates or hours. Scope is intentionally trimmed where needed so the project remains finishable.

---

## 2. Locked decisions

| Area | Decision |
|---|---|
| Architecture | **Model B+.** A Node/TypeScript LSP server built Volar-style owns the template buffer, virtual HTML/CSS/TypeScript documents, source maps, routing, diagnostics, and formatting. A native Go helper owns template parsing, template sets, FuncMaps, `go/packages` + `go/types` analysis, contextual escaping, and conservative formatting. |
| gopls relationship | **Complement, do not wrap.** gopls remains the editor's server for `.go` files only. It is not attached to template buffers and is not the template backend. The template server does not spawn or proxy gopls. |
| Runtime and install | **Accepted B+.** Editor server is an npm package on Node LTS; the Go helper ships as platform-specific binaries with a `go install` fallback; gopls is installed separately. A single Go binary is a non-goal for V1. |
| Editor contract | **One client-facing LSP server per template buffer.** Target LSP 3.17 baseline, UTF-16 positions, editor-agnostic with Neovim as the first client. Optional internal child processes stay hidden behind the server. |
| Template semantics | **Full report baseline in V1:** template graph and cross-file definitions, FuncMaps and built-ins, dot-type inference, contextual-escaping diagnostics, and undefined template/function checks. |
| Template discovery | **Infer from Go call sites plus config override.** Primary discovery walks `ParseFiles`, `ParseGlob`, `ParseFS`, `embed.FS`, `Execute`, and `ExecuteTemplate`; dynamic sets degrade conservatively. |
| Support matrix | **Linux, macOS, and Windows; Node LTS; Neovim 0.11+ (0.12+ for pull diagnostics); Go 1.25+ floor**, with supported Go versions pinned for the escaping fork. |
| Working mode | **Solo side project, gate-driven.** No fixed release date. Work proceeds phase by phase, and V1 scope may be trimmed between phases if needed. |
| Phase 0 tooling | **mise + npm.** mise pins exact Node LTS and Go versions; npm manages Node packages with a committed lockfile. Neovim 0.11+ is installed separately for headless tests. |
| Inline JS/TS contract | **Deferred to Gate 0 (Phase 0).** V1 must deliver real JavaScript completion and type checking. Phase 0 prototypes **project-aware TypeScript first**; at Gate 0, choose the final V1 boundary between project-aware TypeScript and per-script TypeScript fallback. If project-aware TypeScript is selected, adjust V1 scope before Phase 2 scope is frozen. |

### 2.1 Provisional defaults (confirm at Gate 0)

These choices are not blocking. They follow the architecture report unless changed at Gate 0.

| Area | Provisional default |
|---|---|
| Template files | `.gotmpl`, `.gohtml`, `.tmpl`; `.html` is opt-in to avoid hijacking ordinary HTML. |
| Custom delimiters | Supported in V1 via config and constant `.Delims` discovery. |
| Formatting | Conservative built-in template formatter, opt-in; format-on-save off by default; Prettier optional for CSS/JS. |
| Diagnostics | Push in V1; pull only later, never both to the same client. |
| Go-field rename from Go | V1.1 code action or documented limitation; template-name/variable rename is in V1. |
| Multi-root workspaces | V1.1; single root plus single-file mode in V1. |
| Framework adapters | Hugo, Gin, Echo, Fiber, and similar adapters are post-V1. |

### 2.2 Explicit V1 cuts

Project-wide TypeScript refactors and cross-file TS rename, Go-field rename initiated from Go, multi-root workspaces, workspace diagnostics, inline completion, inlay hints, Emmet/Tailwind providers, framework adapters, telemetry, and an aggressive formatter.

---

## 3. V1 definition of done

V1 is a single editor-facing server that makes a real Go `html/template` project coherently editable from Neovim first, and from any LSP client that supports the baseline capabilities.

| Region | V1 outcome |
|---|---|
| Template actions | Parse diagnostics with spans; completion, hover, definition, references, and rename for templates, variables, functions, and fields; symbols and folding. |
| Template semantics | Cross-file template graph; set membership and overrides; FuncMap and built-in signatures; dot-type inference from execution sites; contextual-escaping and undefined template/function diagnostics. |
| HTML | Tag/attribute/value completion and hover, nesting diagnostics, symbols, folding, formatting, links, and branch-aware suppression of false positives. |
| CSS | Property/value/selector completion, hover, diagnostics, colors, rename, folding, and formatting for `<style>` and `style=`. |
| JavaScript/TypeScript | Completion, hover, signature help, diagnostics/type checking, local definition/references/rename, folding, and formatting for script regions and `on*` handlers, at the boundary selected at Gate 0. |
| Cross-cutting | One diagnostic publisher, one formatting provider, merged symbols/folding, code actions, UTF-16 end to end, clean Neovim coexistence with gopls. |

**Performance targets:** server ready in under 1 second (helper and gopls lazy); completion p95 under 150 ms typical and under 300 ms large; first syntax diagnostics under 300 ms with 300–500 ms semantic debounce; under 500 MB typical memory and under 1 GB for large TypeScript projects. No template execution and no project-local binaries by default.

**Release gate:** all V1 must-haves pass on the real-project corpus; source-map and parser fuzz/property tests pass; escaping differential tests match the standard library corpus; packaged installs work on Linux, macOS, and Windows; a clean Neovim install passes `:checkhealth` and the headless integration suite.

---

## 4. Roadmap at a glance

| Phase | Milestone | Primary outcome | Exit gate |
|---|---|---|---|
| 0. Prototype the seam | **M0 — Gate 0** | Prove Volar + Go helper + region/source-map model on a thin vertical slice; decide the inline JS contract | Gate 0 decisions signed off; Volar go/no-go; dot-type coverage measured; latency baseline recorded |
| 1. Developer preview | **M1 — v0.1** | A real Go template project is editable with HTML/CSS/JS services, template navigation, diagnostics, formatting, and Neovim attach | Installable preview; core feature vertical slice works; no gopls conflict |
| 2. V1 feature complete | **M2 — Feature freeze** | Full V1 feature matrix, semantic analysis, escaping diagnostics, TypeScript checking at the Gate 0 boundary, hardening | All must-haves pass the corpus; performance targets hold; fuzz/differential suites pass |
| 3. Release hardening | **M3 — V1 release** | Docs, packaging, compatibility matrix, release candidates, known limitations | Clean install on all supported platforms; no release blockers |

Phases are sequential gates, not a schedule. Phase 0 is a bounded spike; Phase 1 begins only after Gate 0 passes, and each later phase is expanded only after the previous gate passes. There is no committed V1 date.

```text
Phase 0 ──► Gate 0 ──► Phase 1 (v0.1) ──► Phase 2 (feature complete) ──► Phase 3 (V1)
```

---

## 5. Phase details

### Phase 0 — Prototype the seam

**Objective:** retire the architectural unknowns before committing to further scope.

**Detailed requirements:** [Phase 0 Requirements](phase-0-requirements.md).

**Status:** Spike implemented; Gate 0 review pending. Evidence and open items are in the [Phase 0 report](phase-0-report.md) and [ADR-002](adr/0002-inline-js-contract.md).

**Deliverables**

- A throwaway Volar language plugin for a template file type: root virtual code plus masked HTML and extracted CSS/JS/TS embedded codes.
- A minimal Go helper with a tolerant action scanner/parser, a small JSON-RPC protocol, and one working request path.
- A region tree and segment-based bidirectional source maps, with tests for `{{`/`}}` boundaries, branches, and placeholders.
- End-to-end completion in one action, one `<style>`, and one `<script>`, tested through headless Neovim with UTF-16 positions.
- A small real-project corpus for measuring dot-type coverage, mapping correctness, and startup/completion latency.

**Gate 0 — decisions and exit criteria**

1. **Volar fit:** prove Volar can host a non-TypeScript root language with acceptable correctness and developer experience; apply the hard-blocker-only fallback rule.
2. **Inline JS/TS contract:** Phase 0 prototypes project-aware TypeScript first, then Gate 0 chooses the V1 boundary:
   - **Project-aware TypeScript per template:** module resolution and inference across the template's scripts and project; includes `<script>` and `on*` handlers, DOM lib, `tsconfig`, and imports.
   - **Per-script TypeScript fallback:** per-script completion, hover, signature help, diagnostics, DOM lib, `tsconfig` when resolvable, `<script>` and `on*` handlers, imports where resolvable; no project-wide refactors.
   - The selected contract must still provide real JS completion and type checking; Phase 0 selects the boundary, not whether JS is included. If project-aware TypeScript is selected, adjust V1 scope before Phase 2 scope is frozen; if it hits a hard blocker, record the fallback to per-script TypeScript.
3. **Source maps:** round-trip invariants hold across branches, placeholders, and action boundaries on the prototype corpus.
4. **Dot-type coverage:** measure what fraction of actions on the corpus resolve to concrete types; set the V1 minimum coverage target.
5. **Performance:** record helper project-load, template-parse, and completion latency baselines against the performance targets; treat correctness invariants as pass/fail and measurements as advisory baselines.
6. **Confirm provisional defaults:** project-model scope (`ParseFiles`/`ParseGlob`/`ParseFS`/`embed.FS`/`Execute`/`ExecuteTemplate`, extension policy, custom delimiters) and formatting scope.

**Gate 0 is a go/no-go:** if the Volar seam or the Go helper's semantic path fails its exit criteria, stop and revisit the architecture before starting Phase 1.

### Phase 1 — v0.1 developer preview

**Objective:** make a real Go template project usable end to end through one Neovim client.

**Deliverables**

- Template action parsing and diagnostics; template graph and call-site discovery V1; hover and definition for templates, variables, and functions.
- Masked HTML plus HTML/CSS/TypeScript embedded virtual documents using the Phase 0 seams.
- Initial dot-type inference, FuncMap resolution, and conservative undefined-template/function diagnostics where the set is known complete.
- Conservative built-in formatter, opt-in; optional Prettier for CSS/JS if enabled.
- npm package for the editor server, platform helper binaries, `go install` fallback, basic Neovim plugin/config, and `:checkhealth`.
- Headless Neovim integration tests, LSP conformance tests, and a first real-project fixture corpus.

**Exit gate**

- A representative Go template project is editable with HTML/CSS/TS completion, template navigation, diagnostics, and formatting.
- One client attaches to template buffers; gopls stays on `.go` files and does not duplicate template diagnostics.
- Install works on the primary development platform; unsupported/degraded paths show clear messages.

### Phase 2 — V1 feature complete

**Objective:** complete the V1 feature matrix and retire the high-risk semantic and mapping work.

**Deliverables**

- Full V1 feature matrix from Section 3: completion/hover/signature, definition/references, rename, code actions, symbols, folding, document links, diagnostics, and formatting with a single provider per capability.
- Branch-aware template analysis for `{{if}}`/`{{range}}`/`{{with}}`, call-edge propagation for `{{template}}`/`{{block}}`, and conservative handling of dynamic sets and dynamic FuncMaps.
- Full dot-type inference policy (concrete, interface, union, unknown), FuncMap/built-in signatures, undefined template/function checks, and the contextual-escaping analyzer forked from `html/template` under BSD terms.
- JavaScript/TypeScript intelligence at the Gate 0 contract; branch- and placeholder-aware diagnostic suppression.
- Cross-platform packaging, performance hardening, fuzz/property suites, differential escaping and parser tests, and documentation of known limitations.

**Exit gate (feature freeze)**

- All V1 must-haves pass on the real-project corpus; coverage target from Gate 0 is met or explicitly waived.
- Completion and diagnostic latency targets hold on representative small and large projects.
- Source-map, parser, and escaping differential tests pass without crash or invariant failures.
- Packaged installs work on Linux, macOS, and Windows.

### Phase 3 — V1 release hardening

**Objective:** ship a clean, supportable V1.

**Deliverables**

- Installation docs for Neovim, npm, Mason/lspconfig, `go install`, and gopls coexistence; `:checkhealth` coverage for missing Node, Go toolchain, or gopls.
- Compatibility matrix (OS, Node LTS, Neovim, Go), migration/known-limitations notes, and release checklist.
- Regression gates, release candidates, final corpus pass, and support/issue templates.

**Exit gate**

- Clean install from scratch works on every supported platform/toolchain combination.
- No release-blocking bugs; release notes and known limitations are published.

---

## 6. Work areas and critical path

For a solo side project these are areas of the codebase, not independent workstreams. Phase 0 touches each area only as far as needed to prove the seam; later phases deepen them.

| Area | Scope | Main phases |
|---|---|---|
| **A. Editor server / Volar** | Document store, region tree, virtual codes, source maps, routing, HTML/CSS/TS services, formatting provider, LSP lifecycle | 0 → 1 → 2 → 3 |
| **B. Go helper** | Scanner/parser, call-site discovery and template sets, `go/packages` + `go/types`, dot types, FuncMaps, escaping fork, helper formatter | 0 → 1 → 2 |
| **C. Neovim, packaging, CI** | Filetypes and `get_language_id`, lspconfig/Mason, npm and helper binaries, CI, health checks, release tooling | 0 → 1 → 2 → 3 |
| **D. Quality and corpus** | Real-project fixtures, golden/differential/fuzz tests, headless Neovim suite, performance gates | 0 → 1 → 2 → 3 |

**Critical path:** document graph and source maps → template graph and dot-type inference → contextual-escaping analyzer → packaging and release hardening. Web service integration (HTML/CSS/TypeScript) can be interleaved with helper semantics, but V1 cannot ship until the semantic path and the source-map path both pass their gates.

**Sequencing note:** source maps and the document graph come first; template graph and dot-type inference next; the escaping analyzer before feature freeze; packaging and hardening last. Areas A and B can be interleaved so that each phase ends with an end-to-end feature rather than a large integration step.

---

## 7. Top risks and gates

| Risk | Where addressed | Mitigation |
|---|---|---|
| Volar cannot cleanly host a Go-template root language | Gate 0 | Bounded spike with explicit fallback threshold; keep the custom layer thin; pin Volar versions; fall back to a custom virtual-document layer if required. |
| Inline JS contract is ambiguous or balloons | Gate 0 | Choose per-script vs project-aware TS in Phase 0; if project-aware is selected, adjust V1 scope before Phase 2 scope is frozen; define what "real JS type checking" means in the ADR. |
| Source maps are off by one at boundaries | Gate 0 and continuous | Segment-based bidirectional maps; zero-length anchors; property/fuzz round-trip tests; reject edits crossing action boundaries or placeholders; test emoji/CJK/CRLF. |
| Dot-type coverage is low on real projects | Gate 0 metric and Phase 2 | Measure on the corpus in Phase 0; use `go/packages` overlays and caching; interfaces get methods-only; `gotype:`/config hints; never emit false field errors; set a minimum coverage target. |
| Escaping fork drifts from Go releases | Phase 2 | Isolate `internal/escape`; pin supported Go versions; differential corpus in CI; BSD notices; treat new Go releases as test triggers. |
| Install complexity (Node + helper + gopls) | Phase 1 and Phase 3 | Platform helper binaries via npm optional dependencies; `go install` fallback; Mason recipe; `:checkhealth`; clear degradation when Go/gopls is missing. |
| gopls remains attached to template buffers and duplicates diagnostics | Phase 1 | Document excluding template filetypes from gopls; keep `templateExtensions = []`; formatter filter; health check warning. |
| Untrusted workspace executes code | All phases | Never execute templates; pin TypeScript/tsserver; no project-local binaries by default; workspace-trust guidance. |

---

## 8. Decision log and next actions

### Decided

- Model B+ runtime and install contract accepted.
- gopls is a sibling for `.go` files only; template buffers belong to the new server.
- V1 includes the full template-semantics baseline: graph, FuncMaps, dot types, escaping diagnostics, and undefined template/function checks.
- Template discovery is inferred from Go call sites with config override.
- Support matrix: Linux, macOS, Windows; Node LTS; Neovim 0.11+ (0.12+ for pull diagnostics); Go 1.25+ floor, pinned for the escaping fork.
- Solo side project: gate-driven, no fixed release date.
- Inline JS/TS contract deferred to Gate 0.

### Open at Gate 0

| Open item | Gate 0 output |
|---|---|
| Inline JS/TS contract (per-script vs project-aware) | ADR selecting the V1 boundary; if project-aware is chosen, list the V1 scope adjustments |
| Volar fit and fallback threshold | Go/no-go memo with measured criteria |
| Dot-type coverage target on the corpus | Numeric coverage target and measurement report |
| Confirm project-model scope and formatting scope | Signed-off defaults or changes |
| Optional licensing/security review of forked escape code and web data | Recorded approval or follow-up |

### Immediate next step

Start Phase 0 as a bounded, timeboxed spike. Do not freeze Phase 1 or V1 scope until Gate 0 has produced the inline JS/TypeScript ADR, the Volar go/no-go result, the source-map invariants, and the dot-type coverage baseline.

---

## 9. References

- [Go HTML template LSP architecture report](../reports/Go%20HTML%20template%20LSP%20architecture.md) — model B+ architecture, feature matrix, prior art, risks, and sources.
- [Phase 0 Requirements](phase-0-requirements.md) — detailed requirements, fixture/corpus scope, evidence, and Gate 0 acceptance criteria.
- Research notes: `research_notes/Go HTML template LSP architecture/` (`prior-art.md`, `go-semantics.md`, `neovim-lsp.md`, `architecture-options.md`).
