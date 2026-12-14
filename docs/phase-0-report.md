# Phase 0 Report — Gate 0 Evidence

- **Status:** **Gate 0 conditional pass** — accepted 2026-12-14
- **Date:** 2026-12-14
- **Requirements:** [Phase 0 Requirements](phase-0-requirements.md)
- **Roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md)
- **Spike:** [`spike/phase0/`](../spike/phase0/)

## 1. Summary

The Phase 0 seam works end to end. One editor-facing Volar LSP serves `.gotmpl` and `.gohtml` buffers, routes template actions to a native Go helper, and resolves embedded HTML/CSS/TypeScript through Volar services. The helper performs real `go/packages` + `go/types` dot-type completion, not a fixture lookup table. Neovim attaches one client, negotiates UTF-16, and applies a helper completion edit correctly.

Project-aware TypeScript also works on the seam fixture: module aliases from `tsconfig` `paths`, relative imports, DOM lib completion, and `on*` handlers resolve through TypeScript. No Volar hard blocker was found and no upstream patch was needed, so the hard-blocker fallback rule was not triggered.

The main caveat is corpus semantic coverage. The small official Go example resolves all 8 direct dot actions to concrete types; the larger real projects use dynamic template paths or embedded template strings, so their dot actions are recorded as unresolved by the intentionally narrow Phase 0 call-site discovery. This is a coverage limitation, not a crash or mapping failure.

**Disposition:** Gate 0 is a **conditional pass** (2026-12-14). ADR-002's project-aware TypeScript contract is accepted, and the V1 dot-type target is at least **80% of direct dot actions in projects with a supported static call site**. Phase 1 may start while closing the recorded entry risks: source-map unsafe-edit validation/fuzzing and large-module loading/caching. The ~29 s first-completion case must not remain the default UX.

## 2. Environment

| Component | Version |
|---|---|
| OS | Linux x86_64 (development host) |
| mise | 2026.12.7 |
| Node | 26.13.1 (pinned in `mise.toml`) |
| npm | 11.20.0 |
| Go | 1.27.4 (pinned in `mise.toml`; helper module declares Go 1.25 floor) |
| Neovim | 0.13.0 (0.11+ required) |
| TypeScript | 6.0.3 (Volar requires TypeScript <7) |
| Volar | 2.4.33 |
| volar-service-html / css / typescript | 0.0.72 |
| Helper protocol | 0.1.0 |
| Dependency licenses | Volar/Volar services MIT; `vscode-html-languageservice` / `vscode-css-languageservice` MIT; TypeScript Apache-2.0; corpus BSD-3-Clause, MIT, MIT |

## 3. Implemented seam

- **Editor server:** `src/server/main.ts` creates the Volar server, TypeScript project, HTML/CSS/TypeScript services, and the template service plugin. It pins `positionEncoding` to UTF-16.
- **Language plugin:** `src/server/languagePlugin.ts` handles `.gotmpl` and `.gohtml` and exposes TypeScript extra service scripts for embedded script/handler codes.
- **Document graph:** `src/template/virtualCode.ts` creates a root `gotmpl` virtual code, a same-length masked HTML virtual code, extracted CSS documents (`<style>`, `style=`), script documents, and `on*` handler documents. Formatting is disabled on all mappings until a single template formatter owns requests; placeholder mappings also disable completion, navigation, semantic features, and verification.
- **Template service:** `src/server/templateService.ts` routes completion inside actions to the Go helper and publishes helper parse diagnostics. Outside actions it returns no result so HTML/CSS/TypeScript services answer.
- **Go helper:** `gohelper/` implements an NDJSON JSON-RPC 2.0 helper with a tolerant action scanner, UTF-16/byte conversion, static `ParseFiles`/`ParseGlob` call-site discovery, `go/types` dot lookup, and lazy project caching.
- **Fixtures:** `fixtures/seam/` is the full-seam Go project (`page.gotmpl`, `page.gohtml`, `clean.gotmpl`, HTML probes, project-aware TypeScript imports, `tsconfig`). `fixtures/micro/` covers CRLF, emoji/CJK, edge actions, and nested branches.

The helper protocol is intentionally small: `initialize`, `parseTemplate`, `completeAction`, `shutdown`. Stdout carries protocol messages only; logs go to stderr. The helper never executes templates.

## 4. Verification evidence

### 4.1 Automated suite

```bash
cd spike/phase0
npm run test:all
```

Result on 2026-12-14:

- TypeScript typecheck: pass.
- Go tests: pass (`scan`, `position`, `project`, helper protocol).
- TypeScript unit + LSP integration: **31 passing tests**, including 10 LSP vertical-slice subtests.
- Headless Neovim: **NEOVIM_TEST_OK**.

The Neovim test starts the server with `node --import tsx ... --stdio`, opens `.gotmpl` and `.gohtml` files, asserts one `gohtml_lsp` client per buffer, asserts no `gopls` attachment, verifies UTF-16 positions on an emoji/CJK line, applies an action completion edit, and verifies TypeScript completion still works after the resulting incremental didChange.

Regression coverage also asserts that formatting requests return no edits without crashing the server; non-event `on*`-prefixed attributes (`only`, `once`, `one`) do not become TypeScript handler documents; non-BMP action text and Unicode lowercase expansions preserve mask length and embedded ranges; inline handlers allow `return`; JS actions use an `any`-typed placeholder; cursor positions before action content degrade safely; a timed-out helper client kills the stuck helper and restarts it for the next request; and failed helper initialization terminates the spawned process instead of leaking it.

### 4.2 Completion evidence

| Boundary | Evidence |
|---|---|
| Template action | `{{.User.}}` returns `Email`, `Name`, `Role` from `PageData.User` via real `go/types`; applying `Email` produces `{{.User.Email}}`. |
| Action inside script | `const user = {{.User}};` completion returns the Go root field `User`, not TypeScript items. |
| CSS block | Completion on the blank line inside `.card` returns CSS properties including `color` and `display`. |
| `style=` attribute | Action placeholder becomes `red` inside a synthetic `.gohtml-style { ... }` rule. |
| HTML tag/attribute | Masked HTML returns `div` tag completion and `class`/`id` attribute completion. |
| Project-aware TypeScript | `web.` returns `formatRole`/`ROLES` through `@web/*`; hover on `formatUser` resolves `./web/user`; `console.` returns DOM members in both script and `on*` handler. |
| `.gohtml` | Same action completion pipeline as `.gotmpl`. |

### 4.3 Source maps and UTF-16

`test/template.test.ts` and `test/micro.test.ts` verify:

- The HTML mask preserves document length and removes action delimiters.
- Copied segments round-trip host ↔ generated with Volar `SourceMap`.
- Placeholder mappings have completion/verification/navigation disabled, so placeholders cannot produce user-visible completion or diagnostics.
- CRLF line endings are preserved.
- Emoji/CJK text maps correctly; the Neovim test sends UTF-16 character 55 for an action after `😀 日本語`.
- Boundary positions at action start/end map to the correct side of the action.
- The clean full-seam fixture publishes **zero** diagnostics; a broken action publishes `template/parse` at the host range.

### 4.4 Corpus baseline

Corpus checkouts are pinned in [`spike/phase0/corpus/manifest.json`](../spike/phase0/corpus/manifest.json); raw measurements are in [`spike/phase0/corpus/results.json`](../spike/phase0/corpus/results.json).

| Project | Files | Actions | Direct dot actions | Concrete | Dynamic | Unresolved | First completion includes project load |
|---|---:|---:|---:|---:|---:|---:|---:|
| `golang/example` template | 2 | 19 | 8 | 8 | 0 | 0 | 3.8 s |
| `kirsle/go-website-template` | 17 | 232 | 64 | 0 | 0 | 64 | 29.1 s |
| `oauth2-proxy` pagewriter | 2 | 56 | 25 | 0 | 0 | 25 | 9.6 s |

Unresolved reasons in the two larger projects are dominated by **no supported template call site** (dynamic `ParseFiles` paths or embedded template strings), plus two unsupported identifier prefixes in `go-website-template`. After the first completion, helper responses are sub-millisecond when the project index is cached.

**Interpretation:** the semantic path is proven on a real project with static call sites. The corpus confirms the expected Phase 1 work: wider call-site discovery, scoped package loading/caching for large modules, and explicit degradation when the template set is dynamic.

## 5. Gate 0 checklist

| Item | Status | Notes |
|---|---|---|
| G0-1 Toolchain reproducibility | **Pass on primary host** | `mise install`, `npm ci`, and documented test commands pass on Linux. Cross-platform packaging is Phase 3. |
| G0-2 Source-map invariants | **Partial** | Round-trip, boundary, CRLF, emoji/CJK, and placeholder-suppression tests pass. A dedicated unsafe-edit validator and fuzz pass remain open. |
| G0-3 Completion paths | **Pass** | Action, CSS, HTML, project-aware TS, `on*`, and `.gohtml` paths pass. |
| G0-4 Real dot-type evidence | **Pass** | 8/8 direct dot actions resolve concrete types in `golang/example`; unresolved corpus cases are recorded. |
| G0-5 Neovim contract | **Pass** | One client, UTF-16, filetypes, edit application, no gopls, incremental didChange follow-up. |
| G0-6 Volar go/no-go | **Pass** | No upstream patches or hard blockers; fallback rule remains documented. |
| G0-7 Diagnostics smoke test | **Pass** | Zero diagnostics on the clean fixture; broken action maps a helper diagnostic to the host range. |
| G0-8 Decisions/artifacts | **Pass (conditional)** | ADR-001 and accepted ADR-002 exist, along with this report, the corpus manifest, fixtures, and measurement scripts. Conditional-pass entry risks are recorded for Phase 1. |

## 6. Conditional-pass follow-ups

1. **Project-aware TypeScript is accepted (ADR-002).** Keep Phase 1 scope aligned with the per-template project-context contract; the per-script fallback remains documented.
2. **Add source-map unsafe-edit validation and fuzzing in Phase 1.** Placeholder mappings currently prevent completion from reaching placeholders, but there is no dedicated edit validator for future formatting/code actions.
3. **V1 dot-type target is 80%** of direct dot actions in projects with a supported static call site. Dynamic/unresolved cases remain recorded separately.
4. **Confirm project-model and formatting provisional defaults during Phase 1.** The roadmap's `.html` opt-in, custom-delimiter, formatter, and diagnostics defaults remain provisional.
5. **Large-module load is a Phase 1 entry blocker.** Solve scoped `go/packages` loading, caching, and bounded partial-index behavior; the ~29 s first-completion corpus case is the reference failure.
6. **Complete TypeScript boundary measurements.** TypeScript without a `tsconfig`, unresolved imports, and cross-script references were not fully measured in Phase 0; add them to the Phase 1 evidence.
7. **Optional licensing/security review.** The future escaping fork will use BSD-licensed Go standard-library code. Phase 0 does not yet fork or ship it.

## 7. Known limitations / non-goals

- Helper completion supports direct dot expressions only; block arguments, FuncMaps, template graphs, and contextual escaping are Phase 1 scope.
- Call-site discovery supports static `ParseFiles`/`ParseGlob`; dynamic paths, embedded template strings, and `ParseFS` are unresolved.
- `.html` is not auto-associated; Phase 0 targets `.gotmpl` and `.gohtml`.
- No template formatter, custom delimiters, template navigation, or full diagnostics engine.
- Project-aware TypeScript is proven on the fixture, not yet on a large real project; no-tsconfig, unresolved-import, and cross-script reference cases remain Phase 1 measurements.
- Phase 0 code is throwaway and must not be promoted to production without the Phase 1 rewrite/decision.
