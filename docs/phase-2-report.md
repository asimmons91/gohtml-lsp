# Phase 2 Report — V1 Feature Complete

- **Status:** Implemented — feature-freeze evidence recorded
- **Date:** 2026-12-15
- **Requirements:** [Phase 2 Requirements](phase-2-requirements.md)
- **Roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 1 baseline:** [Phase 1 Requirements](phase-1-requirements.md) and [Phase 1 Report](phase-1-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Summary

Phase 2 completes the V1 feature matrix on top of the Phase 1 developer preview:

- Branch-aware template flow for `if`/`else`/`else if`/`else with`/`range`/`with`, shadowing, pipeline declarations, range key/index variables, and conservative branch merges.
- Call-edge type propagation through `template`/`block` across files, including recursive cycles, multiple call sites, `ExecuteTemplate` targets, and framework render targets.
- Concretisation of the conservative type-set policy: concrete pointers/embedded fields/aliases/methods/interfaces, methods-only interfaces, safe common union members, and dynamic maps/interfaces never fabricating fields.
- Extended static discovery through helper/factory functions, assignment chains, `template.New`/`Must`/`Funcs`/`Clone`/`Delims`/`Option`, `ParseFiles`/`ParseGlob`/`ParseFS`/`embed.FS`, constant concatenation/`fmt.Sprintf`/`strings.Join`/`path.Join`/config-free string maps, and constant `.Delims` calls.
- Framework adapters for Hugo, Gin, Echo, and Fiber with conservative partial status and config overrides.
- Template names, lexical variables, and FuncMap functions references/rename, safe edit validation, symbols, folding, document links, signature help, and minimal config-association code actions.
- An isolated analysis-only contextual escaping fork under `gohelper/internal/escape/` with BSD license/NOTICE, pinned to Go 1.25–1.27 behavior and differential fixtures.
- Custom delimiters across config/per-set/constant discovery, helper scanner/parser, formatting, diagnostics, rename, and editor virtual documents.
- Capability-gated pull diagnostics with push fallback and single-transport enforcement.
- Optional npm platform helper packages for Linux/macOS/Windows amd64/arm64 plus `go install` fallback, and expanded Neovim health/commands.

## 2. Implementation map

| Area | Location |
|---|---|
| Shared protocol schema + generator | `packages/protocol/protocol.json`, `scripts/generate-protocol.mjs` |
| Config, delimiters, adapters, precedence | `packages/language-server/src/config/index.ts` |
| Volar services / routing / edit validation | `packages/language-server/src/server/`, `src/template/` |
| Pull/push diagnostic transport gating | `packages/language-server/src/server/main.ts`, `templateService.ts` |
| Helper client + protocol 0.3.0 | `packages/language-server/src/helper/client.ts`, `gohelper/cmd/gohtml-go-helper/` |
| Flow/type-set analysis | `gohelper/internal/engine/flow.go`, `members.go`, `complete.go`, `navigate.go` |
| Static dynamic discovery/wrappers/factories | `gohelper/internal/engine/discover.go` |
| Framework adapter rules | `gohelper/internal/adapters/` |
| References, rename, symbols, folding, links, code actions | `gohelper/internal/engine/refs.go`, `symbols.go`, `signature.go` |
| Contextual escaping fork | `gohelper/internal/escape/` (`LICENSE`, `NOTICE`, `context.go`, `transition.go`, `attr.go`, `helpers.go`, `analyzer.go`) |
| Optional platform helper packages | `packages/platform-linux-x64/`, `platform-linux-arm64/`, `platform-darwin-x64/`, `platform-darwin-arm64/`, `platform-win32-x64/`, `platform-win32-arm64/` |
| Packaging/cross-build/verification | `scripts/build-helper.mjs`, `scripts/build-platform-packages.mjs`, `scripts/verify-platform-builds.mjs`, `scripts/pack-preview.mjs`, `scripts/verify-pack.ts` |
| Neovim plugin/health | `packages/nvim/lua/gohtml/init.lua`, `lua/gohtml_lsp/health.lua` |

## 3. Verification evidence

### 3.1 Automated suite

From the repository root on Linux (Node 26.13.1, Go 1.27.4, Neovim 0.13.0, 2026-12-15):

```bash
npm ci
npm run typecheck
npm run test:go
npm test
npm run test:neovim
npm run test:all
npm run test:pack
node scripts/build-platform-packages.mjs --all
node scripts/verify-platform-builds.mjs
npm run corpus:scan
npm run perf:measure
```

Results:

- TypeScript typecheck: pass.
- Go tests: pass across `cmd/gohtml-go-helper`, `internal/engine`, `internal/escape`, `internal/position`, and `internal/scan` (including malformed JSON-RPC/fuzz checks, flow/union/adapter/discovery/rename/escaping tests, and warm-latency checks).
- Protocol generator check: pass (`check:protocol`); protocol version `0.3.0` with generated TS/Go agreement.
- TypeScript/LSP/acceptance tests: **59 passing tests**, including Phase 2 LSP tests for navigation, rename, symbols, folding, links, code actions, signature help, custom delimiters, pull/push transport parity, embedded TS diagnostics/local rename/cross-file refusal, embedded HTML/CSS/TS service routing, config-association quick fixes, and sub-second diagnostic refresh.
- Headless Neovim: pass (`NEOVIM_PHASE1_TEST_OK` with Phase 2 coverage: rename, symbols, links, signature help, config code action, custom delimiters, pull diagnostics transport, health checks for Go toolchain/escaping fork/platform helper/delimiters/transport, one client per buffer, no gopls).
- Local pack verification: **packVerify ok** — the installed tarball advertises six optional platform dependencies, installs the host optional platform helper tarball, finds the helper after deleting the bundled copy, and returns semantic completion (`Email`/`Name`/`Role`).
- Cross-build verification: `build-platform-packages.mjs --all` + `verify-platform-builds.mjs` pass for all six Linux/macOS/Windows amd64/arm64 helper targets.
- CI (`.github/workflows/ci.yml`) runs `test:all` + `test:pack` on `ubuntu-latest`, `macos-latest`, and `windows-latest`; Go compatibility tests on Go 1.25/1.26/1.27; Neovim compatibility on 0.11/0.13; and the six-target platform build/metadata verification.

### 3.2 Functional requirement evidence

| Requirement area | Evidence |
|---|---|
| P1 config | Config parser tests cover Phase 1 fields plus global/per-set delimiters, adapter fields, invalid delimiters, unknown fields, escaping severity, deep merge and precedence. LSP test verifies invalid delimiters surface `gohtml/config/delimiters` without crashing. |
| P2/P4/P5 discovery and loading | Go tests cover helper/factory wrappers, assignment chains, `New`/`Must`/`Funcs`/`Delims`/`ParseFiles`/`ParseGlob`/`ParseFS`/`embed.FS`, constant concatenation/`fmt.Sprintf`/string maps, `ExecuteTemplate` targets, and dynamic `ParseFS` partial suppression. Scoped background indexing/cancellation/generation checks and scoped candidate loading remain covered by Phase 1 tests. |
| P3/P6 adapters/overrides | Go tests verify Hugo, Gin, Echo, and Fiber fixtures resolve template sets and render data, ambiguous Hugo themes report partial adapter status without guessing, and config `templateSets`/`dataType` overrides take precedence over inferred root types. |
| P7 custom delimiters | Go scanner/parser tests cover custom delimiter actions, trim markers, comments, strings containing delimiters, and incomplete actions; engine/LSP/formatter tests cover constant `.Delims` discovery, config precedence, per-set delimiters, formatting, diagnostics and invalid delimiter config diagnostics. |
| T1–T8 semantics | Go tests cover branch merges, shadowing, range key/index vars, with/else-if/else-with pipelines, call-edge propagation (cross-file/recursive/multiple calls), pointer/embedded/alias/interface/map/union dot policy, completion categories/signature help, conservative undefined checks and dynamic suppression; LSP tests cover action/template/variable/function behavior and custom delimiters. |
| R1–R4 navigation/editing | Go/LSP/Neovim tests cover cross-file template references/rename, variable references/rename with shadowing, FuncMap references/rename without Go source edits, duplicate/file-root refusal, read-only Go dot fields, action-content edit validation, document symbols, folding, document links, signature help, and `.gohtml-lsp.json` config-association quick fixes. |
| ESC1–ESC4 escaping | `gohelper/internal/escape/` is analysis-only and isolated with BSD `LICENSE`/`NOTICE`; no template execution or user function execution is used. Differential fixture suite in `testdata/escaping_cases.json` covers clean HTML/URL/JS/CSS contexts and stdlib error classes; Go tests cover clean contexts, branch/custom-delimiter escaping, CRLF/emoji mapping, severity config, and corpus clean diagnostics (`0` diagnostics on all four corpus projects). CI runs the Go suite on Go 1.25/1.26/1.27. |
| E1–E4 embedded services | LSP tests exercise HTML/CSS/TS service completion, CSS hover/document colors, TS hover/signature help, document symbols, embedded TS diagnostics, clean branch/placeholder suppression, local script references/rename, and cross-file TypeScript reference/rename refusal. Existing source-map property/fuzz tests continue to pass. |
| D1–D3 diagnostics | Helper/template-service dedupe by range/code/message with stable codes for parse, undefined, undefined-function, escaping (`template/context/...`), and config (`gohtml/config/delimiters`); LSP conformance test verifies a pull-capable client gets `diagnosticProvider`/pull results with zero push publications, while a push client receives push diagnostics and no pull capability. |
| F1–F3 formatting/edits | Go formatter tests cover custom delimiters, idempotence, actions byte preservation, raw blocks, CRLF/Unicode, parse-error no-op; Prettier tests cover action skipping/multi-block/missing fallback and custom-delimiter action analysis is passed through. Rename/code-action template edits pass action-content validation; Go source edits are refused/never emitted. |
| N1–N4 packaging/Neovim/health | Phase 1 pack test verifies the tarball helper; Phase 2 optional platform tarballs, six optional dependencies, `go install` fallback test, missing-helper degradation, cross-build metadata verification, and headless Neovim Phase 2 tests (commands, pull diagnostics on 0.13, push fallback via LSP test, custom delimiters, health states) cover the packaging/plugin contract. |
| PERF1–PERF5 | Cold/degraded request tests remain within budget; Go warm completion test asserts p95 <100 ms (local p95 ~0.14 ms); LSP diagnostics refresh test asserts <1 s; corpus scoped readiness <0.7 s; template-only edits do not reload the Go helper (`template edits refresh without helper reindex` test passes). Measured server RSS during typical/large-TypeScript fixture measurement (`npm run perf:measure`): ~248 MB / ~251 MB (process RSS on Linux, including Volar/TypeScript), below the 500 MB / 1 GB budgets. |

### 3.3 Corpus measurements

Raw results are in [`corpus/results.json`](../corpus/results.json), regenerated on 2026-12-15 with helper protocol 0.3.0 and the Phase 2 discovery/flow engine.

| Project | Files | Actions | Direct dot | Concrete | Dynamic | Unresolved | Index ready (warm) | Completion p95 | Diagnostics |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `gophish` (acceptance) | 15 | 97 | 19 | 8 | 2 | 9 | 651 ms | 0.6 ms | 0 |
| `golang/example` template | 2 | 19 | 8 | 8 | 0 | 0 | 542 ms | 0.6 ms | 0 |
| `kirsle/go-website-template` | 17 | 232 | 64 | 4 | 0 | 60 | 593 ms | 0.3 ms | 0 |
| `oauth2-proxy` pagewriter | 2 | 56 | 25 | 0 | 0 | 25 | 567 ms | 0.3 ms | 0 |

Interpretation:

- **Gophish:** the static `login.html` + `flashes.html` set resolves all 4/4 direct dot actions to the handler's anonymous params struct. Phase 2 wrapper/call discovery additionally resolves 8 direct dot actions total across the project (with 2 dynamic and 9 unresolved dynamic page cases staying conservatively unknown). The dynamic `getTemplate(...)` pages remain explicit partial cases and produce no false diagnostics.
- **golang/example:** all 8/8 direct dot actions resolve concretely; block/define and clone/factory paths remain covered.
- **website-template:** constant/wrapper discovery improves coverage to 4 concrete dot actions; dynamic runtime filenames and map data remain conservative partial cases.
- **oauth2-proxy:** embedded-string/runtime-path templates remain partial; no fabricated fields or false diagnostics.
- **Performance:** scoped index readiness is ~0.54–0.65 s with warm module caches; warm completion p95 is <1 ms; no corpus project produces diagnostics; all four projects have zero escaping false positives.

## 4. Requirement status and documented deviations

All MUST requirements are implemented and exercised. The following limitations/implementation choices are documented:

1. **Framework adapters are conservative:** Gin/Echo/Fiber render calls and Gin `LoadHTMLGlob`/`LoadHTMLFiles` loaders are detected statically; convention-only discovery (`templates/`/`views/`) is marked partial and suppressible, and custom renderers/unsupported helpers stay partial. Hugo layout/partial sets are discovered from `layouts`/`themes`/`hugo.toml`; typed root data requires `adapters.hugo.dataType`, and ambiguous multiple themes remain partial with a reason. Config overrides remain the escape hatch.
2. **Dynamic discovery scope:** static evaluation covers constant values, concatenation, `fmt.Sprintf`/`Sprint`, `strings.Join`, `path`/`filepath.Join`, `strconv.Itoa`, package/local constant assignments, config-free string maps, helper/factory return paths and wrapper execution calls. Arbitrary runtime expressions remain explicitly partial and suppress completeness diagnostics.
3. **Escaping analyzer:** the isolated fork uses `text/template/parse` only to construct syntax trees for analysis; it never executes templates or user functions and does not rewrite/commit parse trees. Parser-failed templates skip escaping analysis so parser diagnostics own malformed input; missing-template escaping errors are deduplicated against the helper's undefined-template diagnostic. Ambiguous/positionless errors are reported at a conservative source location. The analyzer behavior is pinned to Go 1.25–1.27 source semantics and exercised on all three Go minors in CI.
4. **Code actions:** minimal config-association quick fix rewrites `.gohtml-lsp.json` with a `templateSets` entry; it does not perform arbitrary refactors or edit Go source. Template-side code-action/rename edits are validated to stay inside action content and never cross delimiters/placeholders.
5. **Rename/read-only fields:** Go dot fields are read-only and refuse rename; file-root template names and duplicate template names refuse ambiguous template rename; FuncMap rename edits template usages only and never modifies Go `FuncMap` declarations or other Go files. Cross-file TypeScript rename/references outside the template are refused/filtered by the server.
6. **Diagnostics transport:** clients advertising `textDocument.diagnostic` or `workspace.diagnostics` receive pull diagnostics (`diagnosticProvider`) and push notifications are suppressed; other clients receive Volar push diagnostics. Refresh uses `workspace/diagnostic/refresh` when the client advertises refresh support.
7. **Formatting:** conservative formatter and opt-in/off-by-default behavior remain as accepted in Phase 1; Prettier remains limited to action-free CSS/JS blocks and honors custom delimiters for action detection. Formatting capability remains statically advertised with a no-op when disabled.
8. **TypeScript:** project-aware per-template TypeScript and per-script isolation remain accepted (ADR-002); project-wide TypeScript refactors and cross-file rename remain out of scope.
9. **Cross-platform evidence:** all six native helper targets cross-build and package metadata verifies; CI runs the full Node/Go/Neovim suite on Linux, macOS, and Windows, plus Go 1.25–1.27 and Neovim 0.11/0.13 compatibility jobs. Local exit evidence was collected on Linux; platform-specific CI results are the release gate evidence.

## 5. Remaining Phase 3 release work

Phase 3 decisions and detailed requirements are recorded in [Phase 3 Requirements](phase-3-requirements.md); release-hardening implementation evidence and pending release-gate items are recorded in the [Phase 3 report](phase-3-report.md). Remaining release work:

- GitHub Releases-only workflow with lockstep `@gohtml/language-server`/`@gohtml/helper-*` tarballs, `SHA256SUMS`, build provenance attestations, and `gohtml-lsp`/package version consistency; public npm publishing, Mason registry packages, and upstream nvim-lspconfig support are deferred beyond V1.
- Exact compatibility policy and matrix: Linux/macOS/Windows x64/arm64, Node 26 LTS (`>=26.13.1`), Go 1.25–1.27, Neovim 0.11–0.13 with pull diagnostics on 0.12+.
- Manual Neovim setup and GitHub Release installation/migration docs, `go install` fallback docs, issue/support templates, and `docs/compatibility.md`.
- Internal license audit, `THIRD_PARTY_NOTICES.md`, SBOM generation/publication, and security/workspace-trust review of the escaping fork and shipped dependencies.
- `v1.0.0-rc.N` release-candidate gate with frozen-corpus validation, regression/clean-install matrix, release notes/known-limitations publication, final `1.0.0` release, and `docs/phase-3-report.md` evidence.
