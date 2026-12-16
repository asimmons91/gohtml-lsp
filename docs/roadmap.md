# gohtml-lsp: High-Level Roadmap to V1–V1.3

**Status:** V1–V1.2 implemented through Phase 5; V1.2 release validation pending; Phase 6 (V1.3) requirements drafted with decisions recorded in [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md)
**Date:** December 2026  
**Architecture basis:** [Model B+](../reports/Go%20HTML%20template%20LSP%20architecture.md) — one editor-facing Node/TypeScript Volar LSP, one native Go semantic helper, gopls as a sibling for ordinary Go files.  
**Planning approach:** Solo developer side project. Phases are ordered by risk and exit gates; no dates or durations are committed.

---

## 1. Purpose

This document turns the model B+ architecture report into a phased plan for a solo side project: Phases 0–3 cover V1, Phase 4 covers the post-V1 **V1.1 single-binary distribution**, Phase 5 covers the post-V1.1 **V1.2 VS Code extension**, and Phase 6 covers **V1.3 editor/workspace integrations and semantic depth**. It records the decisions already made, including the inline JavaScript/TypeScript contract accepted at Gate 0, the provisional defaults for non-blocking choices, and the gates that must be passed for V1, V1.1, V1.2, and V1.3.

Phase 6 (V1.3) scopes the selected editor/workspace integrations and semantic depth; its decisions are recorded in [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md). Distribution remains GitHub Releases-only for now. Progress is measured by working evidence at each gate, not by dates or hours. Scope is intentionally trimmed where needed so the project remains finishable.

---

## 2. Locked decisions

| Area | Decision |
|---|---|
| Architecture | **Model B+.** A Node/TypeScript LSP server built Volar-style owns the template buffer, virtual HTML/CSS/TypeScript documents, source maps, routing, diagnostics, and formatting. A native Go helper owns template parsing, template sets, FuncMaps, `go/packages` + `go/types` analysis, contextual escaping, and conservative formatting. |
| gopls relationship | **Complement, do not wrap.** gopls remains the editor's server for `.go` files only. It is not attached to template buffers and is not the template backend. The template server does not spawn or proxy gopls. |
| Runtime and install | **Accepted B+.** V1 (Phase 3) ships npm-format server/helper tarballs on Node 26 LTS with a `go install` helper fallback; gopls is installed separately. Phase 4/V1.1 replaces the tarball install with one standalone executable per OS/arch embedding stock Node 26 LTS, the matching Go helper, and the Neovim plugin (still a Node/Volar server, not a pure-Go rewrite). End users provide Go and gopls for regular `.go` tooling. |
| VS Code integration | **GitHub Releases-only Phase 5/V1.2 extension.** Six per-target VSIXs bundle the canonical standalone executable; language ID `gotmpl` covers template files; `.html` opt-in uses workspace `files.associations` plus `.gohtml-lsp.json` `templateExtensions`; minimal VS Code settings plus a `.gohtml-lsp.json` JSON schema; single-root only with remote/WSL/container best-effort; no Marketplace/Open VSX, web, multi-root, or Alpine/musl. |
| Phase 6 / V1.3 extension and workspace scope | Multi-root via VS Code **per-folder clients** (server remains single-root per process); server LSP workspace diagnostics/symbols; degraded in-memory untitled/non-`file:` buffers; opt-in inline completion/inlay hints and editor web integrations; VS Code floor may rise to the lowest stable version required by chosen APIs; remote/WSL/dev-container remains best-effort documented. |
| Distribution expansion (deferred) | **Stay GitHub Releases-only for now.** V1.3 keeps six standalone executables + six target-specific VSIXs and manual GitHub Releases install/upgrade; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update. Expanding distribution channels or target classes is explicitly deferred and requires a new decision/ADR. |
| Editor contract | **One client-facing LSP server per template buffer.** Target LSP 3.17 baseline, UTF-16 positions, editor-agnostic with Neovim as the first client and VS Code added in Phase 5. Optional internal child processes stay hidden behind the server. |
| Template semantics | **Full report baseline in V1:** template graph and cross-file definitions, FuncMaps and built-ins, dot-type inference, contextual-escaping diagnostics, and undefined template/function checks. |
| Template discovery | **Infer from Go call sites plus config override.** Primary discovery walks `ParseFiles`, `ParseGlob`, `ParseFS`, `embed.FS`, `Execute`, and `ExecuteTemplate`; dynamic sets degrade conservatively. |
| Support matrix | **Linux, macOS, and Windows on x64/arm64; Node 26 LTS (>=26.13.1); Neovim 0.11–0.13 (0.12+ for pull diagnostics); Go 1.25–1.27**, with supported Go versions pinned for the escaping fork. |
| Working mode | **Solo side project, gate-driven.** No fixed release date. Work proceeds phase by phase, and V1 scope may be trimmed between phases if needed. |
| Phase 0 tooling | **mise + npm.** mise pins exact Node LTS and Go versions; npm manages Node packages with a committed lockfile. Neovim 0.11+ is installed separately for headless tests. |
| Inline JS/TS contract | **Project-aware TypeScript per template accepted at Gate 0** (ADR-002). V1–V1.2 resolve module imports and `tsconfig` paths against the template's project context, including `<script>` and `on*` handlers and the DOM lib; per-script TypeScript remains the documented fallback. **Phase 6 amends this** to a project-wide TypeScript service with cross-file references/rename (ADR-0005). |

### 2.1 Defaults carried into V1

These defaults were confirmed in Phase 1; Phase 2 changes are recorded in [Phase 2 Requirements](phase-2-requirements.md), Phase 3 release/distribution decisions in [Phase 3 Requirements](phase-3-requirements.md), Phase 4 V1.1 single-binary decisions in [Phase 4 Requirements](phase-4-requirements.md), Phase 5 V1.2 VS Code extension decisions in [Phase 5 Requirements](phase-5-requirements.md), and Phase 6 V1.3 decisions in [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md).

| Area | V1 default |
|---|---|
| Template files | `.gotmpl`, `.gohtml`, `.tmpl`; `.html` is opt-in to avoid hijacking ordinary HTML. |
| Custom delimiters | Supported in V1 via config and constant `.Delims` discovery. |
| Formatting | Conservative built-in template formatter, opt-in; format-on-save off by default; Prettier limited to action-free CSS/JS blocks in V1–V1.2 (Phase 6 extends Prettier to action-containing CSS/JS blocks with strict byte-preservation validation and fallback). |
| Diagnostics | Capability-gated pull diagnostics with push fallback; never both to the same client. |
| Rename from Go | Template-side dot fields are read-only and Go-field rename is deferred from V1 to Phase 6/V1.3, where bidirectional Go/template edits and rename are scoped. Template names, variables, and FuncMap functions rename in V1–V1.2. |
| Multi-root workspaces | Single root plus single-file mode in V1–V1.2; VS Code extension-level per-folder multi-root clients are scoped to Phase 6/V1.3. |
| Framework adapters | Hugo, Gin, Echo, and Fiber adapters are in Phase 2; other framework adapters are post-V1, with Phase 6/V1.3 scoping additional static adapter coverage beyond those four. |
| V1 distribution | GitHub Releases-only tarballs for the server and six platform helpers; manual Neovim setup; `go install` helper fallback. Public npm publishing, Mason registry packages, and upstream nvim-lspconfig support are deferred beyond V1. |
| V1.1 distribution (Phase 4) | Six standalone executables (Linux/macOS/Windows x64/arm64) replacing V1 tarballs; each embeds stock Node 26 LTS runtime, matching Go helper, and `packages/nvim` plugin (`--extract-plugin <dir>`); no Node/npm install or helper download; end users assumed to have Go 1.25–1.27 + `gopls`; ad-hoc macOS signing with documented Gatekeeper/SmartScreen guidance; no public npm/Mason/nvim-lspconfig. |
| V1.2 distribution (Phase 5) | GitHub-Releases-only VS Code extension: six per-target VSIXs (`gohtml-lsp-<version>-vscode-<target>.vsix`) bundling canonical standalone executables; `gotmpl` language and grammar; `.html` via workspace `files.associations` + project `templateExtensions`; minimal VS Code settings + `.gohtml-lsp.json` JSON schema; VS Code minimum floor + current stable policy; single-root, remote/WSL/container best-effort; no Marketplace/Open VSX/auto-update; no Node/npm or helper download. |

### 2.2 Explicit V1 cuts

Project-wide TypeScript refactors and cross-file TS rename, Go-field rename initiated from Go or template-side dot-field rename, multi-root workspaces, workspace diagnostics, inline completion, inlay hints, Emmet/Tailwind providers, framework adapters beyond Hugo/Gin/Echo/Fiber, telemetry, and an aggressive formatter. Phase 6/V1.3 explicitly brings multi-root workspaces, workspace diagnostics/symbols, inline completion, inlay hints, Emmet/Tailwind integration, bidirectional Go/template edits and rename, project-wide TypeScript, additional framework/dynamic discovery, and Prettier action-containing block formatting into scope per [Phase 6 Requirements](phase-6-requirements.md); telemetry and an aggressive reflow formatter remain out of scope. Distribution remains GitHub Releases-only for now.

---

## 3. V1 definition of done

V1 is a single editor-facing server that makes a real Go `html/template` project coherently editable from Neovim first, and from any LSP client that supports the baseline capabilities.

| Region | V1 outcome |
|---|---|
| Template actions | Parse diagnostics with spans; completion, hover, definition, references, and rename for template names, variables, and FuncMap functions; hover/definition for dot fields/methods; symbols and folding. |
| Template semantics | Cross-file template graph; set membership and overrides; FuncMap and built-in signatures; dot-type inference from execution sites; contextual-escaping and undefined template/function diagnostics. |
| HTML | Tag/attribute/value completion and hover, nesting diagnostics, symbols, folding, formatting, links, and branch-aware suppression of false positives. |
| CSS | Property/value/selector completion, hover, diagnostics, colors, rename, folding, and formatting for `<style>` and `style=`. |
| JavaScript/TypeScript | Completion, hover, signature help, diagnostics/type checking, local definition/references/rename, folding, and formatting for script regions and `on*` handlers using the accepted project-aware TypeScript contract. |
| Cross-cutting | One diagnostic publisher, one formatting provider, merged symbols/folding, code actions, UTF-16 end to end, clean Neovim coexistence with gopls. |

**Performance targets:** cold/degraded requests return within 300 ms; server ready in under 1 second (helper and gopls lazy); warm semantic completion p95 under 100 ms on the acceptance corpus and under 300 ms on large projects; diagnostics refresh under 1 second after edit; large-project semantic readiness target under 5 seconds; under 500 MB typical memory and under 1 GB for large TypeScript projects. No template execution and no project-local binaries by default.

**Release gate:** all V1 must-haves pass on the real-project corpus; source-map and parser fuzz/property tests pass; escaping differential tests match the standard library corpus; packaged installs work on Linux, macOS, and Windows; a clean Neovim install passes `:checkhealth` and the headless integration suite.

---

## 4. Roadmap at a glance

| Phase | Milestone | Primary outcome | Exit gate |
|---|---|---|---|
| 0. Prototype the seam | **M0 — Gate 0** | Prove Volar + Go helper + region/source-map model on a thin vertical slice; validate the project-aware TypeScript contract | Gate 0 conditional pass; Volar go/no-go; dot-type coverage measured; latency baseline recorded |
| 1. Developer preview | **M1 — v0.1** | A real Go template project is editable with HTML/CSS/JS services, template navigation, diagnostics, formatting, and Neovim attach | Installable preview; core feature vertical slice works; no gopls conflict |
| 2. V1 feature complete | **M2 — Feature freeze** | Full V1 feature matrix, semantic analysis, escaping diagnostics, TypeScript checking at the Gate 0 boundary, hardening | All must-haves pass the corpus; performance targets hold; fuzz/differential suites pass |
| 3. Release hardening | **M3 — V1 release** | Docs, packaging, compatibility matrix, release candidates, known limitations | Clean install on all supported platforms; no release blockers |
| 4. Single-binary distribution | **M4 — V1.1 release** | One self-contained executable per OS/arch embedding stock Node 26 runtime, Go helper, and Neovim plugin; replace tarballs | Packaging spike/ADR; clean single-download install on all six targets with no Node/npm; helper/plugin extraction/signing/SBOM/attestations verified; no release blockers |
| 5. VS Code extension | **M5 — V1.2 release** | GitHub-Releases-only VS Code extension with six per-target VSIXs bundling canonical executables, `gotmpl` language/grammar, minimal settings + `.gohtml-lsp.json` schema, and `.html` workspace-association opt-in | ADR-0004; six-target VSIX build/verify/clean-install; VS Code minimum/current tests; checksums/attestations/SBOM/notices; no Marketplace publication; no release blockers |
| 6. Editor/workspace & semantic depth | **M6 — V1.3 release** | Multi-root extension clients, server workspace diagnostics/symbols, editor providers, degraded untitled buffers, remote best-effort docs; selected discovery, bidirectional Go/template edits, escaping precision, project-wide TypeScript, and Prettier action-block work | ADR-0005; Phase 6 requirements/tests/corpus/perf; six-target GitHub-Releases-only executables + VSIXs; VS Code minimum/current matrix; zero release blockers |

Phases are sequential gates, not a schedule. Phase 0 is a bounded spike; Phase 1 begins from the conditional Gate 0 baseline with the recorded entry risks, and each later phase is expanded only after the previous gate passes. Phase 4 is the post-V1 V1.1 distribution phase, Phase 5 is the post-V1.1 V1.2 VS Code extension phase, and Phase 6 is the post-V1.2 V1.3 editor/workspace and semantic depth phase; there is no committed release date.

```text
Phase 0 ──► Gate 0 ──► Phase 1 (v0.1) ──► Phase 2 (feature complete) ──► Phase 3 (V1) ──► Phase 4 (V1.1 single binary) ──► Phase 5 (V1.2 VS Code extension) ──► Phase 6 (V1.3 editor/workspace & semantic depth)
```

---

## 5. Phase details

### Phase 0 — Prototype the seam

**Objective:** retire the architectural unknowns before committing to further scope.

**Detailed requirements:** [Phase 0 Requirements](phase-0-requirements.md).

**Status:** Spike implemented; **Gate 0 conditional pass** (2026-12-14). Evidence is in the [Phase 0 report](phase-0-report.md); the inline JS/TS contract is accepted in [ADR-002](adr/0002-inline-js-contract.md).

**Deliverables**

- A throwaway Volar language plugin for a template file type: root virtual code plus masked HTML and extracted CSS/JS/TS embedded codes.
- A minimal Go helper with a tolerant action scanner/parser, a small JSON-RPC protocol, and one working request path.
- A region tree and segment-based bidirectional source maps, with tests for `{{`/`}}` boundaries, branches, and placeholders.
- End-to-end completion in one action, one `<style>`, and one `<script>`, tested through headless Neovim with UTF-16 positions.
- A small real-project corpus for measuring dot-type coverage, mapping correctness, and startup/completion latency.

**Gate 0 — decisions and exit criteria**

1. **Volar fit:** prove Volar can host a non-TypeScript root language with acceptable correctness and developer experience; apply the hard-blocker-only fallback rule.
2. **Inline JS/TS contract:** **accepted: project-aware TypeScript per template** (ADR-002). Module resolution and inference run against the template's project; `<script>` and `on*` handlers, DOM lib, `tsconfig`, and imports are in scope. Per-script TypeScript remains the documented fallback if a hard blocker appears.
3. **Source maps:** round-trip invariants hold across branches, placeholders, and action boundaries on the prototype corpus.
4. **Dot-type coverage:** measured on the corpus; the accepted V1 target is at least **80% of direct dot actions in projects with a supported static call site**. Dynamic/unresolved cases are recorded separately.
5. **Performance:** record helper project-load, template-parse, and completion latency baselines against the performance targets; treat correctness invariants as pass/fail and measurements as advisory baselines.
6. **Provisional defaults:** project-model scope (`ParseFiles`/`ParseGlob`/`ParseFS`/`embed.FS`/`Execute`/`ExecuteTemplate`, extension policy, custom delimiters) and formatting scope remain Phase 1 confirmations.

**Gate 0 result:** **conditional pass.** The Volar seam and Go semantic path passed their core criteria. Phase 1 may begin while closing the recorded entry risks below.

### Phase 1 — v0.1 developer preview

**Objective:** make a real Go template project usable end to end through one Neovim client.

**Detailed requirements:** [Phase 1 Requirements](phase-1-requirements.md).

**Status:** Implemented as the v0.1 local developer preview. Evidence, deviations, corpus numbers, and Phase 2 candidates are in the [Phase 1 report](phase-1-report.md).

**Accepted Phase 1 scope decisions before Phase 2:** formatting capability remains statically advertised with no edits when disabled; `gotype:` comments remain out of scope (config `dataTypes`/`templateSets` cover hints); cross-script TypeScript blocks remain per-script isolated; the formatter remains conservative with Prettier limited to action-free CSS/JS blocks.

**Phase 1 decisions:** hybrid scoped loading with fast degrade; static graph + FuncMaps + direct dot types; synthesized TypeScript defaults without a `tsconfig`; conservative diagnostics; opt-in conservative formatter plus optional Prettier; `.gotmpl`/`.gohtml`/`.tmpl` default with `.html` opt-in; `.gohtml-lsp.json` config; local `npm pack` preview with basic Neovim plugin/health; one added medium static-call-site acceptance project. Custom delimiters remain Phase 2 scope.

**Gate 0 entry risks to close in Phase 1**

- Scoped package loading/caching and bounded partial-index behavior; the ~29 s first-completion corpus case must not remain the default UX.
- Source-map unsafe-edit validation and fuzzing.
- TypeScript boundary evidence for no-`tsconfig`, unresolved imports, and cross-script references.

**Deliverables**

- Scoped project loading/caching with bounded first-request latency and graceful partial results for large modules.
- Source-map edit validation and fuzz/property coverage for placeholders and action boundaries.
- Template action parsing and diagnostics; static template graph and call-site discovery V1; hover and definition for templates, variables, and functions.
- Masked HTML plus HTML/CSS/TypeScript embedded virtual documents using the Phase 0 seams and accepted project-aware TypeScript contract.
- Initial dot-type inference, FuncMap resolution, and conservative undefined-template/function diagnostics where the set is known complete.
- Conservative built-in formatter, opt-in; optional Prettier for CSS/JS if enabled.
- Local npm preview package with compiled server JS, primary-OS helper binary, `go install` fallback, basic Neovim plugin/config, and `:checkhealth`.
- Headless Neovim integration tests, LSP conformance tests, TypeScript boundary evidence, and a medium real-project acceptance corpus.

**Exit gate**

- A representative Go template project is editable with HTML/CSS/TS completion, template navigation, conservative diagnostics, and opt-in formatting.
- One client attaches to template buffers; gopls stays on `.go` files and does not duplicate template diagnostics.
- Install works on the primary development platform; unsupported/degraded paths show clear messages.
- Fast-degrade/load targets pass and the Phase 0 blocking latency baseline does not recur; source-map edit validation/fuzzing and TypeScript boundary measurements are complete.

### Phase 2 — V1 feature complete

**Objective:** complete the V1 feature matrix and retire the high-risk semantic and mapping work.

**Detailed requirements:** [Phase 2 Requirements](phase-2-requirements.md).

**Status:** Implemented as V1 feature complete; evidence, deviations, performance, and remaining release work are in the [Phase 2 report](phase-2-report.md).

**Phase 2 decisions:** dynamic/framework discovery (Hugo/Gin/Echo/Fiber plus helper/embedded-string patterns); conservative branch/call-edge semantics and union model; template/variable/FuncMap rename with read-only Go fields; Go 1.25–1.27 escaping fork with differential tests; custom delimiters; capability-gated pull diagnostics with push fallback; npm optional platform packages plus `go install`; concrete latency/memory budgets.

**Deliverables**

- Full V1 feature matrix from Section 3: completion/hover/signature, definition/references, rename, code actions, symbols, folding, document links, diagnostics, and formatting with a single provider per capability.
- Branch-aware template analysis for `{{if}}`/`{{range}}`/`{{with}}`, call-edge propagation for `{{template}}`/`{{block}}`, and conservative handling of dynamic sets and dynamic FuncMaps.
- Full dot-type inference policy (concrete, interface, union, unknown), FuncMap/built-in signatures, undefined template/function checks, and the contextual-escaping analyzer forked from `html/template` under BSD terms.
- JavaScript/TypeScript intelligence at the accepted project-aware contract; branch- and placeholder-aware diagnostic suppression.
- Cross-platform packaging, performance hardening, fuzz/property suites, differential escaping and parser tests, and documentation of known limitations.

**Exit gate (feature freeze)**

- All V1 must-haves pass on the real-project corpus; coverage target from Gate 0 is met or explicitly waived.
- Completion and diagnostic latency targets hold on representative small and large projects.
- Source-map, parser, and escaping differential tests pass without crash or invariant failures.
- Packaged installs work on Linux, macOS, and Windows.

### Phase 3 — V1 release hardening

**Objective:** ship a clean, supportable V1.

**Detailed requirements:** [Phase 3 Requirements](phase-3-requirements.md).

**Status:** Release-hardening implementation complete; RC/final release validation pending. Evidence is in the [Phase 3 report](phase-3-report.md).

**Phase 3 decisions:** GitHub Releases-only distribution with lockstep `@gohtml/language-server`/`@gohtml/helper-*` tarballs and `gohtml-lsp` CLI, tag-driven `v1.0.0-rc.N` candidates then `v1.0.0`; manual Neovim setup (docs-only; public npm, Mason registry, and upstream nvim-lspconfig deferred); Node 26 LTS (>=26.13.1), Go 1.25–1.27, Neovim 0.11–0.13; internal license audit + SBOM + checksums/provenance attestations.

**Deliverables**

- Installation docs for GitHub Release tarballs, manual Neovim setup, `go install` fallback, and gopls coexistence; `:checkhealth` coverage for toolchain/helper/gopls requirements and degradation.
- Compatibility matrix (Linux/macOS/Windows x64/arm64; Node 26 LTS; Go 1.25–1.27; Neovim 0.11–0.13), migration/known-limitations notes, release notes, issue/support templates, and release checklist.
- Release workflow and verification scripts producing server + six helper tarballs, `SHA256SUMS`, GitHub build provenance attestations, SBOM, and third-party notices.
- Internal license/security audit (including escaping-fork attribution), regression gates, release candidates with frozen-corpus validation, final corpus pass, and clean-install validation across supported targets.

**Exit gate (V1 release)**

- Clean install from scratch works on every supported platform/toolchain combination from GitHub Release artifacts; documented manual Neovim setup and `go install` fallback work.
- At least one `v1.0.0-rc.N` passes the frozen-corpus, compatibility, artifact-integrity, and clean-install gate; final `v1.0.0` repeats the full gate on the final tagged commit.
- No release-blocking bugs; license audit/SBOM, release notes, compatibility matrix, and known limitations are published.
- No public npm/Mason/nvim-lspconfig publication is claimed or required for V1.

### Phase 4 — Single-binary distribution (V1.1)

**Objective:** replace the V1 tarball/Node installation with one downloadable self-contained executable per supported OS/arch that embeds the stock Node 26 runtime, compiled server/assets, matching Go helper, and Neovim plugin.

**Detailed requirements:** [Phase 4 Requirements](phase-4-requirements.md).

**Status:** Single-binary implementation complete; six-target canonical CI and RC/final release validation pending. Evidence is in the [Phase 4 report](phase-4-report.md) and [ADR-0003](adr/0003-single-binary-distribution.md).

**Phase 4 decisions:** Post-V1 Phase 4 (V1.1) replaces V1 tarballs with six standalone executables; packaging approach chosen by spike among `@yao-pkg/pkg --sea`, official Node 26 SEA + postject, and a Go launcher stub (stock unmodified Node 26.13.1 runtime required); target-specific Go helper embedded and extracted to a versioned/hash-keyed user cache; `packages/nvim` embedded with `--extract-plugin <dir>`; end users need no Node/npm/helper download and are assumed to have Go 1.25–1.27 + `gopls` installed; macOS ad-hoc signing with documented Gatekeeper/SmartScreen guidance; checksums, OIDC attestations, SBOM, and notices retained; no public npm/Mason/nvim-lspconfig.

**Deliverables**

- Packaging spike/ADR comparing SEA approaches with size/startup/asset/helper/plugin/signing evidence.
- `pack:binary`/`test:binary` scripts building six target executables with embedded stock Node 26 runtime, server assets, target helper, and plugin tree.
- Helper extraction/cache and `--extract-plugin <dir>` CLI behavior with read-only install, concurrency, corruption, and cache tests.
- Updated release workflow/verification producing only six executables + `SHA256SUMS`, SBOM, notices, and release notes (tarball/npm install path retired); node-free clean-install/smoke matrix for all six targets, macOS ad-hoc codesign verification, and OIDC attestations.
- Updated README/compatibility/migration/known-limitations/release checklist/release notes/issue templates/AGENTS/roadmap and `docs/phase-4-report.md`; notices/SBOM include embedded Node.js runtime and bundled notices.

**Exit gate (V1.1 release)**

- ADR-0003 records the completed packaging spike and selected stock-Node-26 approach.
- `v1.1.0` (after a passing `v1.1.0-rc.N` RC gate) publishes six standalone executables replacing tarballs; no server/helper tarballs or `npm install` install path remain.
- Clean single-download install works on all six OS/arch targets with no Node/npm and no helper package/tarball; manual plugin extraction/Neovim setup works with Go 1.25–1.27 + `gopls` installed.
- Embedded helper extraction/caching, embedded plugin, checksums/attestations, SBOM/notices (including Node runtime license), macOS ad-hoc signatures, full Phase 1–3 regression/corpus/performance, and security/license gates pass with no release-blocking bugs.
- Documentation/migration/release notes/checklist/issue templates/report are published and consistent; no public npm/Mason/nvim-lspconfig publication is claimed.

### Phase 5 — VS Code Extension (V1.2)

**Objective:** add a first-party VS Code extension distributed only through GitHub Releases, using six per-target VSIXs that bundle the canonical standalone executable and preserve the locked Model B+ server/helper behavior without Node/npm installs, helper downloads, or runtime network fetches.

**Detailed requirements:** [Phase 5 Requirements](phase-5-requirements.md).

**Status:** Implemented (2026-12-16) — VS Code extension, six-target VSIX packaging/verification, integration tests, release automation, ADR-0004, and docs complete; PR #15 merged and hosted CI green; V1.2 release validation (`v1.2.0-rc.N`/`v1.2.0`) pending. Decisions are captured in `docs/adr/0004-vscode-extension-distribution.md` and evidence in `docs/phase-5-report.md`.

**Phase 5 decisions:** Post-V1.1 Phase 5 delivers V1.2 (`v1.2.0-rc.N` then `v1.2.0`) with extension ID `asimmons91.gohtml-lsp` and a GitHub-Releases-only VS Code extension (no Marketplace/Open VSX submission or auto-update); six target-specific VSIXs (`gohtml-lsp-<version>-vscode-<target>.vsix`) bundle the canonical matching executable byte-for-byte; language ID `gotmpl` for `.gotmpl`/`.gohtml`/`.tmpl` with TextMate grammar and language configuration; `.html` opt-in requires workspace-scoped `files.associations` (path-scoped glob recommended; `**/*.html` only when all workspace HTML are templates) to `gotmpl` plus `.html` in `.gohtml-lsp.json` `templateExtensions` (never attaches to language `html` by default); VS Code settings stay minimal (executable/helper/cache/config-path overrides and diagnostics) with `.gohtml-lsp.json` as the canonical project config and a contributed JSON schema; settings changes restart the client while project config keeps live reload; single-root workspace with remote/WSL/container best-effort and no web/virtual/multi-root/Alpine/musl/BSD/32-bit support; declare VS Code minimum floor + test current stable; end users still need Go 1.25–1.27 + `gopls`, no Node/npm/helper download, no template execution, no gopls spawn/proxy; checksums/OIDC attestations/SBOM/notices cover executables and VSIXs.

**Deliverables**

- `packages/vscode/` extension package (client, manifest, grammar/language configuration, `.gohtml-lsp.json` JSON schema, README) bundled with pinned dependencies.
- `pack:vscode`/`test:vscode`/`verify:vsix` (or documented equivalents) producing and validating six target VSIXs from canonical target executables, including VSIX content, target/version/manifest, executable byte equality, permissions/bootstrap, signing, secrets, licenses, SBOM, and notices.
- Updated release workflows for V1.2 tags building/attesting/uploading/publishing six executables + six VSIXs + `SHA256SUMS` + SBOM + notices, with draft/verified publication, duplicate guards, RC/final gate, and six-target canonical VSIX clean-install/VS Code smoke matrix at the declared VS Code minimum and current stable versions.
- End-user documentation (`docs/vscode.md` plus README/install/configuration/usage/troubleshooting/compatibility/known-limitations/release notes/checklist/issue templates) covering manual VSIX install/upgrade/uninstall, no Marketplace, target selection, checksum/attestation verification, Go/gopls prerequisites, `.html` workflow, settings/commands/setup diagnostics, formatting opt-in, remote/web/Alpine limitations, and signing/SmartScreen caveats.
- `docs/adr/0004-vscode-extension-distribution.md` with accepted Phase 5 decisions; `docs/phase-5-report.md` with build/VSIX/integration/VS Code-version/signing/integrity/SBOM/license/regression evidence and deviations; updated roadmap/AGENTS/docs status.

**Exit gate (V1.2 release)**

- ADR-0004 records the Phase 5 packaging/distribution decisions; all Phase 5 MUST requirements pass.
- GitHub Release `v1.2.0` (after passing `v1.2.0-rc.N` gate) publishes six standalone executables, six target-specific VSIXs, `SHA256SUMS` covering executables/VSIXs/SBOM/notices, CycloneDX SBOM, third-party notices, and release notes; no Marketplace/Open VSX publication, tarballs/npm install path, or runtime download requirement exists.
- Every supported target installs the canonical matching VSIX and runs the extension + bundled executable with no external Node/npm or helper package; Go 1.25–1.27 and `gopls` remain the only separately installed toolchain prerequisites for full Go tooling.
- VS Code language/grammar/schema contributions, minimal settings, setup diagnostics/commands, `.html` workspace-association opt-in, formatting opt-in, LSP feature parity, single-root/remote best-effort/web limitations, helper cache/degradation, checksums/attestations/SBOM/notices, signing, and no-gopls-on-template behavior are verified with zero release-blocking bugs.
- Full Phase 1–4 regression/corpus/performance/security/license gates plus Phase 5 extension/VSIX/clean-install gates pass; docs, ADR, report, roadmap, and AGENTS are published and consistent.

### Phase 6 — Editor/Workspace Integrations and Semantic Depth (V1.3)

**Objective:** start from the V1.2 release baseline and close the selected post-V1.2 editor/workspace integrations and semantic/editing gaps without changing the GitHub-Releases-only distribution model.

**Detailed requirements:** [Phase 6 Requirements](phase-6-requirements.md).

**Status:** Requirements drafted (2026-12-16) — Phase 6 decisions recorded in [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md); implementation not started and begins after the V1.2 release baseline.

**Phase 6 decisions:** Deliver **V1.3** (`v1.3.0-rc.N` then `v1.3.0`) with GitHub-Releases-only artifacts (six standalone executables + six target-specific VSIXs; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update/new targets). Editor/workspace integrations are the primary focus: multi-root VS Code workspaces via **one independent client/server/helper per trusted local `file:` folder** (single-root server contract preserved); workspace diagnostics and symbols as **capability-gated server LSP capabilities**; degraded in-memory untitled/non-`file:` buffers with conservative local features and no implicit disk root/Go inference; inline completion/inlay hints through standard LSP where available plus minimal VS Code UX; opt-in Emmet/Tailwind/editor web integration; remote/WSL/dev-container remains best-effort documented. The VS Code minimum floor may rise to the lowest stable version supporting the chosen editor APIs, recorded consistently in manifest/types/lockfile/docs/ADR/CI. Semantic/editing scope includes deeper static framework/dynamic discovery with config overrides only (no template/user-code execution), **both-direction** Go/template validated edits and rename (including a coordinated Go-initiated command without spawning/proxying/attaching gopls), escaping/diagnostic precision, **project-wide TypeScript** cross-file references/rename (amending ADR-002), and Prettier formatting for action-containing CSS/JS blocks under strict byte-preservation validation with fallback. Conservative formatter remains default; formatting stays opt-in/off by default; no automatic format-on-save; no aggressive reflow formatter.

**Scope workstreams (requirements IDs in [Phase 6 Requirements](phase-6-requirements.md))**

| Workstream | Scope |
|---|---|
| A. Multi-root extension | Per-folder clients/config/helper lifecycle, folder commands/logs, settings/config isolation, multi-root docs/tests (`P6-MR1`–`P6-MR4`) |
| B. Workspace diagnostics/symbols | Server `workspace/diagnostic` and `workspace/symbol` capability-gated/bounded/cancellable; per-folder scoping/aggregation (`P6-WS1`–`P6-WS4`) |
| C. Editor providers | Inline completion, inlay hints/type hints, Emmet/Tailwind/editor web integration, VS Code floor policy (`P6-ED1`–`P6-ED4`) |
| D. Untitled/non-`file:` buffers | Degraded in-memory editing, explicit suppression/status, save transition, non-blocking updates (`P6-UB1`–`P6-UB4`) |
| E. Remote/WSL docs | Best-effort setup/verification docs and host-aware setup diagnostics (`P6-REM1`–`P6-REM2`) |
| F. Discovery depth | New static adapters/loader patterns, bounded static evaluation, precise partial suppression, scoped loading (`P6-DISC1`–`P6-DISC4`) |
| G. Go/template edits | Bidirectional rename/edits with validated Go AST planner, coordinated Go command, bounded code actions, inlay type hints, edit safety (`P6-EDIT1`–`P6-EDIT5`) |
| H. Diagnostic precision | Exact/fallback escaping locations, malformed/parser-failed handling, dynamic suppression, Go 1.25–1.27 differential tests (`P6-DIAG1`–`P6-DIAG4`) |
| I. Project-wide TypeScript | Shared TS project/service, cross-file references/rename, cross-script semantics, web data/config parity, performance, ADR-0002 amendment (`P6-TS1`–`P6-TS6`) |
| J. Formatting depth | Prettier action-masking/byte-preservation validation and fallback, opt-in/default config compatibility, source-map safety (`P6-FMT1`–`P6-FMT3`) |

**Deliverables**

- Extension multi-root client manager, per-folder settings/commands/logs, untitled/non-`file:` document handling, opt-in editor providers/Emmet-Tailwind integration, and updated VS Code floor/dependency/test matrix.
- Server/helper workspace diagnostics/symbols, shared project-wide TypeScript service, degraded in-memory mode, extended static discovery/adapters, validated Go AST edit planner, escaping precision improvements, and Prettier action-block masking/validation with generated protocol additions.
- New fixtures/corpus cases, property/fuzz/differential tests, Neovim/VS Code integration suites, docs/ADR updates (including ADR-0005 and ADR-0002/ADR-0004 amendment references), and `docs/phase-6-report.md`.
- V1.3 lockstep version/release updates: `v1.3.0-rc.N` → `v1.3.0`, six executables + six VSIXs + checksums/SBOM/notices/release notes/attestations under GitHub Releases-only distribution, release-dry-run and six-target clean-install/VS Code smoke gates.

**Exit gate (V1.3 release)**

- ADR-0005/ADR-0002/ADR-0004 references are published; all Phase 6 MUST requirements have tests/evidence and no release-blocking bugs remain.
- Multi-root extension, workspace diagnostics/symbols, editor providers, degraded untitled buffers, remote best-effort docs, discovery depth, bidirectional Go/template edits, escaping precision, project-wide TypeScript, and Prettier action-block formatting pass automated/manual evidence as specified.
- All Phase 1–5 functional/compatibility/corpus/performance/security/license/SBOM/notices/binary/VSIX/release-dry-run gates remain green; VS Code minimum/current matrix and six-target canonical clean-install/VS Code smoke pass.
- `v1.3.0-rc.N` and final `v1.3.0` reuse the six-target GitHub-Releases-only asset contract with checksums, SBOM, notices, release notes, and attestations; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update or new target/channel exists.
- Docs, compatibility/known limitations, roadmap, AGENTS, ADRs, release notes/checklist, and Phase 6 report are consistent with shipped V1.3 behavior.

---

## 6. Work areas and critical path

For a solo side project these are areas of the codebase, not independent workstreams. Phase 0 touches each area only as far as needed to prove the seam; later phases deepen them.

| Area | Scope | Main phases |
|---|---|---|
| **A. Editor server / Volar** | Document store, region tree, virtual codes, source maps, routing, HTML/CSS/TS services, formatting provider, LSP lifecycle, embedded runtime/path adaptation, workspace/editor capabilities, project-wide TS service | 0 → 1 → 2 → 3 → 4 → 6 |
| **B. Go helper** | Scanner/parser, call-site discovery and template sets, `go/packages` + `go/types`, dot types, FuncMaps, escaping fork, helper formatter, Go AST edit planner, discovery depth | 0 → 1 → 2 → 6 |
| **C. Editor integrations, packaging, CI** | Filetypes and `get_language_id`, lspconfig/Mason, npm/helper tarballs, single-binary packaging/plugin extraction/cache/signing, VS Code extension client/VSIX packaging, CI, health checks, release tooling, multi-root/editor providers/untitled support | 0 → 1 → 2 → 3 → 4 → 5 → 6 |
| **D. Quality and corpus** | Real-project fixtures, golden/differential/fuzz tests, headless Neovim suite, binary clean-install matrix, VS Code extension/VSIX clean-install matrix, performance gates, workspace/multi-root/edit/TS/formatting fixtures | 0 → 1 → 2 → 3 → 4 → 5 → 6 |

**Critical path:** document graph and source maps → template graph and dot-type inference → contextual-escaping analyzer → packaging and release hardening → Phase 4 single-binary distribution → Phase 5 VS Code extension distribution → Phase 6 editor/workspace integrations and semantic depth. Web service integration (HTML/CSS/TypeScript) can be interleaved with helper semantics; Phase 6/V1.3 cannot ship until multi-root/workspace/editor/untitled behavior and the selected semantic/edit/TypeScript/formatting gates pass without regressing Phase 1–5 behavior or the per-target VSIX/executable integrity.

**Sequencing note:** source maps and the document graph come first; template graph and dot-type inference next; the escaping analyzer before feature freeze; packaging and V1 hardening next; single-binary distribution in Phase 4 after V1 ships; the GitHub-Releases-only VS Code extension in Phase 5 after the V1.1 baseline; Phase 6 starts after the V1.2 release baseline with editor/workspace integrations (workstreams A–E) as the primary focus, while selected semantic/editing requirements (F–J) are delivered in the same V1.3 scope. Areas A and B can be interleaved so that each phase ends with an end-to-end feature rather than a large integration step.

---

## 7. Top risks and gates

| Risk | Where addressed | Mitigation |
|---|---|---|
| Volar cannot cleanly host a Go-template root language | Gate 0 | Bounded spike with explicit fallback threshold; keep the custom layer thin; pin Volar versions; fall back to a custom virtual-document layer if required. |
| Project-aware TypeScript balloons V1 scope | Gate 0 resolved; Phase 1 | Accepted ADR-002; keep the contract to per-template TypeScript project context, not project-wide refactors; re-baseline if a hard blocker appears. |
| Source maps are off by one at boundaries | Gate 0 and continuous | Segment-based bidirectional maps; zero-length anchors; property/fuzz round-trip tests; reject edits crossing action boundaries or placeholders; test emoji/CJK/CRLF. Add the missing unsafe-edit validator in Phase 1. |
| Dot-type coverage is low on real projects | Gate 0 metric and Phase 2 | Measure on the corpus; target at least 80% for supported static call sites; use `go/packages` overlays and caching; interfaces get methods-only; `gotype:`/config hints; never emit false field errors. |
| Large-module first-completion load is unusably slow | Phase 1 entry blocker | Scoped package loading, caching, and bounded partial results before Phase 1 is called usable. |
| Escaping fork drifts from Go releases | Phase 2 | Isolate `internal/escape`; pin supported Go versions; differential corpus in CI; BSD notices; treat new Go releases as test triggers. |
| Install complexity (Node + helper + gopls) | Phase 1, Phase 3, and Phase 4 | V1 tarballs + `go install` fallback + manual setup + `:checkhealth`; Phase 4/V1.1 replaces tarballs with one standalone executable per target embedding stock Node 26 runtime, helper, and plugin; Go/gopls remain user-installed for `.go` tooling. |
| Single-binary packaging/runtime extraction fails, bloats, or breaks signing | Phase 4 | Run stock-Node-26 SEA packaging spike/ADR; embed/verify helper+plugin assets; cache-extraction/permissions/concurrency tests; macOS ad-hoc signing + Gatekeeper/Windows SmartScreen docs; per-target size/startup/RSS gates and full regression clean-install matrix. |
| VSIX embeds a native executable with platform/mode/signing constraints, causing launch failures or bloated release assets | Phase 5 | Use six per-target VSIXs bundling byte-identical canonical executables; pin `vsce`/harness/deps; verify target/version/manifest and executable hash in artifact tests; preserve or safely bootstrap/verify Unix executable modes/permissions and macOS signatures; record sizes and run six-target clean-install; document Gatekeeper/SmartScreen/remote-host target requirements. |
| `.html` opt-in conflicts with VS Code built-in HTML language services or duplicates diagnostics | Phase 5 | Keep `.html` out of language contributions/default associations; require workspace-scoped `files.associations` (path-scoped glob recommended) -> `gotmpl` plus project `templateExtensions` `.html`; never attach to language `html` by default; test both opt-ins and no duplicate HTML providers. |
| Extension settings override `.gohtml-lsp.json` or settings/config layers drift | Phase 5 | Keep VS Code settings minimal (executable/helper/cache/config-path/diagnostics); do not send server config defaults via `initializationOptions`; filter extension-only keys from `workspace/configuration`; keep project file canonical and live-reloading; restart client on settings changes with tests. |
| VSIX/SBOM/notices/license/release asset drift as extension dependencies and artifacts are added | Phase 5 | Reuse canonical executable byte-for-byte; pin lockfile/tool versions; extend release inventory/checksum/attestation/SBOM/notices/license/secret-scan validation to six VSIXs and bundled extension deps; block release on any target/asset/metadata failure. |
| Multi-root per-folder clients duplicate processes/config/cache state or leak templates across folders | Phase 6 | Per-folder isolated client/server/helper/config lifecycle; folder-labeled logs/commands; lazy startup/shutdown and multi-root integration tests; single-root server contract preserved. |
| Workspace diagnostics/symbols and project-wide TypeScript exceed latency/memory budgets or duplicate diagnostics | Phase 6 | Server capability gating, cancellation/result caps/caching, indexed generation invalidation, existing performance/memory/diagnostic-transport gates, large-project fixtures. |
| Bidirectional Go/template and project-wide TS edits corrupt action bytes, Go/TS files, or apply partially | Phase 6 | Go AST planner + source-map/`actionsPreserved` validation, atomic all-or-nothing edits, refusal on ambiguity/incomplete sets, property/fuzz and cross-file integration tests; gopls never spawned/proxied. |
| Prettier action-block masking changes template action bytes or emits unsafe edits | Phase 6 | Strict action masking/round-trip validation, fallback to conservative/no edit, byte-preservation property/fuzz/idempotence tests, formatting remains opt-in/off by default. |
| Raising the VS Code floor breaks existing compatibility claims or CI coverage | Phase 6 | Determine floor from chosen stable APIs; update manifest/types/lockfile/compat docs/ADR and run minimum + current-stable CI matrix across Linux/macOS/Windows. |
| gopls remains attached to template buffers and duplicates diagnostics | Phase 1 | Document configuring gopls `filetypes` without `gotmpl`/`template`; formatter filter; health check warning. Do not clear gohtml-lsp's own `templateExtensions`. |
| Untrusted workspace executes code | All phases | Never execute templates; pin TypeScript/tsserver; no project-local binaries by default; workspace-trust guidance. |

---

## 8. Decision log and next actions

### Decided

- Model B+ runtime and install contract accepted.
- gopls is a sibling for `.go` files only; template buffers belong to the new server.
- V1 includes the full template-semantics baseline: graph, FuncMaps, dot types, escaping diagnostics, and undefined template/function checks.
- Template discovery is inferred from Go call sites with config override.
- Support matrix: Linux, macOS, Windows on x64/arm64; Node 26 LTS (>=26.13.1); Neovim 0.11–0.13 (0.12+ for pull diagnostics); Go 1.25–1.27 fixed for the escaping fork.
- Solo side project: gate-driven, no fixed release date.
- Inline JS/TS contract: **project-aware TypeScript per template accepted** (ADR-002); per-script fallback documented.
- Gate 0: **conditional pass** (2026-12-14).
- Dot-type target: **at least 80%** of direct dot actions in projects with a supported static call site.
- Large-module first-completion load: **Phase 1 entry blocker**.
- Phase 3 distribution: **GitHub Releases only for V1** using the existing `@gohtml/language-server`/`@gohtml/helper-*` names and `gohtml-lsp` CLI; manual Neovim setup only (public npm, Mason registry, and upstream nvim-lspconfig deferred); internal license audit + SBOM + checksums/provenance attestations; `v1.0.0-rc.N` candidates then `v1.0.0`.
- Phase 4 (V1.1) distribution: **replace V1 tarballs with six standalone executables** (Linux/macOS/Windows x64/arm64) embedding stock Node 26 LTS runtime, matching Go helper, and `packages/nvim` plugin (`--extract-plugin <dir>`); packaging approach selected via stock-Node-26 SEA spike/ADR among `@yao-pkg/pkg --sea`, official Node SEA + postject, and Go launcher; helper extracted to version/hash cache with override precedence preserved; end users need no Node/npm/helper download and are assumed to have Go 1.25–1.27 + `gopls`; macOS ad-hoc signing/document warnings; checksums/OIDC attestations/SBOM/notices retained; no public npm/Mason/nvim-lspconfig.
- Phase 6 (V1.3) direction: scope editor/workspace integrations and selected semantic/editing depth per [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md): multi-root via extension per-folder clients, server workspace diagnostics/symbols, degraded in-memory untitled buffers, opt-in inline/inlay/editor providers with a floor that may rise to the lowest stable required version, both-direction validated Go/template edits without gopls spawn/proxy, project-wide TypeScript, static discovery depth, escaping precision, and Prettier action-block formatting; **distribution remains GitHub Releases-only for now** (six executables + six target VSIXs; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update/new target classes) and expanding distribution requires a new decision/ADR.
- Phase 5 (V1.2) distribution: **GitHub-Releases-only VS Code extension** with six per-target VSIXs bundling canonical standalone executables byte-for-byte; version lockstep `v1.2.0-rc.N` then `v1.2.0`; language ID `gotmpl` with TextMate grammar/language configuration; `.html` opt-in via workspace-scoped `files.associations` (path-scoped glob recommended; `**/*.html` only when all workspace HTML are templates) -> `gotmpl` plus `.html` in `.gohtml-lsp.json` `templateExtensions`; minimal VS Code settings + contributed `.gohtml-lsp.json` JSON schema; client restart on settings changes and live project-config reload; single-root with remote/WSL/container best-effort, no web/virtual/multi-root/Alpine/musl/BSD/32-bit; VS Code minimum floor + current stable tested; no Marketplace/Open VSX/auto-update; Go 1.25–1.27 + `gopls` still user-installed; checksums/OIDC attestations/SBOM/notices extended to VSIXs and bundled extension dependencies.

### Phase 1 entry risks

| Item | Status / expectation |
|---|---|
| Scoped package loading, caching, and bounded partial results | Must be addressed before Phase 1 is considered usable; the ~29 s first-completion corpus case is the reference failure. |
| Source-map unsafe-edit validation and fuzzing | Must be added in Phase 1 alongside the first formatting/code-action paths. |
| TypeScript boundary evidence | Measure no-tsconfig, unresolved-import, and cross-script reference cases in Phase 1. |
| Project-model scope and formatting defaults | Resolved in the Phase 1 requirements: `.html` opt-in, JSON config, opt-in formatter, conservative diagnostics; custom delimiters move to Phase 2. |
| Optional licensing/security review of forked escape code and web data | Can follow later; no Phase 0 dependency. |

### Immediate next step

Phase 2 is implemented as V1 feature complete; see [Phase 2 Report](phase-2-report.md) for evidence, corpus measurements, deviations, and remaining release work. Phase 3 decisions and detailed requirements are recorded in [Phase 3 Requirements](phase-3-requirements.md), and release-hardening implementation evidence is recorded in the [Phase 3 report](phase-3-report.md). Phase 4 single-binary packaging/verification/docs are implemented per [Phase 4 Requirements](phase-4-requirements.md), with evidence in the [Phase 4 report](phase-4-report.md) and [ADR-0003](adr/0003-single-binary-distribution.md). Phase 5 VS Code extension implementation is complete per [Phase 5 Requirements](phase-5-requirements.md), with decisions in [ADR-0004](adr/0004-vscode-extension-distribution.md) and local/integration evidence in the [Phase 5 report](phase-5-report.md); V1.2 RC/final release validation remains pending. Phase 6 (V1.3) requirements and decisions are recorded in [Phase 6 Requirements](phase-6-requirements.md) and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md); implementation begins after the V1.2 release baseline, with editor/workspace integrations first and semantic/editing workstreams in the same V1.3 scope. Distribution stays GitHub Releases-only for now.

---

## 9. References

- [Go HTML template LSP architecture report](../reports/Go%20HTML%20template%20LSP%20architecture.md) — model B+ architecture, feature matrix, prior art, risks, and sources.
- [Phase 0 Requirements](phase-0-requirements.md) — detailed requirements, fixture/corpus scope, evidence, and Gate 0 acceptance criteria.
- [Phase 1 Requirements](phase-1-requirements.md) — v0.1 developer-preview scope, decisions, functional requirements, performance targets, and exit gate.
- [Phase 1 Report](phase-1-report.md) — v0.1 implementation evidence, corpus measurements, deviations, and known limitations.
- [Phase 2 Requirements](phase-2-requirements.md) — V1 feature-complete requirements and exit gate.
- [Phase 2 Report](phase-2-report.md) — V1 feature-freeze evidence, corpus measurements, deviations, and remaining release work.
- [Phase 3 Requirements](phase-3-requirements.md) — V1 release-hardening distribution, compatibility, integrity, audit, and release-candidate requirements.
- [Phase 3 Report](phase-3-report.md) — release-hardening implementation evidence and pending RC/final release gate items.
- [Phase 4 Requirements](phase-4-requirements.md) — V1.1 single-binary packaging, embedding/extraction, signing, release, migration, and compatibility requirements.
- [Phase 4 Report](phase-4-report.md) — single-binary implementation evidence, spike results, deviations, and pending RC/final release-gate items.
- [Phase 5 Requirements](phase-5-requirements.md) — V1.2 GitHub-Releases-only VS Code extension requirements, decisions, packaging/VSIX, compatibility, testing, and exit gate.
- [Phase 5 Report](phase-5-report.md) — VS Code extension implementation evidence, local/integration verification, and pending V1.2 release gates.
- [Phase 6 Requirements](phase-6-requirements.md) — V1.3 editor/workspace integrations and semantic depth requirements, decisions, workstreams, tests, and exit gate.
- [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md) — accepted Phase 6 editor/workspace, cross-language edit, project-wide TypeScript, formatting, and distribution guardrail decisions.
- [Known Limitations](known-limitations.md) — published current feature, editor/workspace, and distribution limitations.
- [ADR-0004](adr/0004-vscode-extension-distribution.md) — accepted GitHub-Releases-only VS Code extension distribution/packaging decision.
- [ADR-0003](adr/0003-single-binary-distribution.md) — selected Node 26 SEA single-binary packaging decision.
- Research notes: `research_notes/Go HTML template LSP architecture/` (`prior-art.md`, `go-semantics.md`, `neovim-lsp.md`, `architecture-options.md`).
