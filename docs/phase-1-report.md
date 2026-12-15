# Phase 1 Report — v0.1 Developer Preview

- **Status:** Implemented — v0.1 developer preview; exit-gate evidence recorded
- **Date:** 2026-12-14
- **Requirements:** [Phase 1 Requirements](phase-1-requirements.md)
- **Roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Gate 0 baseline:** [Phase 0 Report](phase-0-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md)

## 1. Summary

Phase 1 is implemented in the production workspace layout: `packages/protocol`, `packages/language-server`, `packages/nvim`, and root `gohelper/`, with `spike/phase0/` retained as throwaway reference. The preview covers the Phase 1 v0.1 workflow:

- `.gotmpl`, `.gohtml`, and `.tmpl` by default; `.html` only through project config plus plugin opt-in.
- Go template action completion with real `go/types` dot lookup, static template graph navigation, FuncMap hover/definition, lexical variable hover/definition, and conservative undefined template/function diagnostics.
- Embedded HTML/CSS/TypeScript through Volar, including project-aware TypeScript with the fixture `tsconfig`, synthesized defaults when no `tsconfig.json` exists, and config `tsconfig` object overrides.
- Scoped background indexing with fast degrade: the Phase 0 blocking first-completion latency does not recur.
- Source-map edit validation and property/fuzz tests for placeholders and action boundaries.
- Opt-in conservative formatter plus optional Prettier for action-free CSS/JS blocks.
- Local `npm pack` preview tarball with a packaged primary-OS helper binary, basic Neovim plugin, and `:checkhealth gohtml_lsp`.
- Acceptance target: `gophish/gophish` (MIT) added to the pinned corpus; its static `login.html` + `flashes.html` multi-file set resolves all 4 direct dot actions, with dynamic page templates recorded as unresolved/partial.

## 2. Implementation map

| Area | Location |
|---|---|
| Shared helper protocol schema + generator | `packages/protocol/protocol.json`, `scripts/generate-protocol.mjs` |
| Shared protocol types | `packages/protocol/src/index.ts`, `gohelper/internal/protocol/types.go` |
| Editor server | `packages/language-server/src/server/` |
| Config/precedence/schema | `packages/language-server/src/config/index.ts` |
| Template scanning/masking/virtual docs | `packages/language-server/src/template/` |
| Source-map edit validator | `packages/language-server/src/template/sourceMap.ts` |
| Optional Prettier integration | `packages/language-server/src/format/prettier.ts` |
| Synthesized/overridden tsconfig | `packages/language-server/src/server/tsconfig.ts` |
| Helper client (NDJSON JSON-RPC) | `packages/language-server/src/helper/client.ts` |
| Native Go helper | `gohelper/cmd/gohtml-go-helper/`, `gohelper/internal/engine/` |
| Neovim plugin + health | `packages/nvim/` |
| Local pack script | `scripts/pack-preview.mjs`, `scripts/verify-pack.ts` |
| Corpus fetch/scan | `scripts/fetch-corpus.ts`, `scripts/scan-corpus.ts`, `corpus/` |
| Fixtures | `fixtures/phase1/`, `fixtures/micro/` |

## 3. Verification evidence

### 3.1 Automated suite

From the repository root:

```bash
npm ci
npm run test:all
npm run test:pack
```

Results on 2026-12-14:

- TypeScript typecheck: pass.
- Go tests: pass (`gohelper/internal/engine`, `position`, `scan`, helper protocol/malformed-input/fuzz).
- Protocol generator check: pass (`check:protocol`).
- TypeScript/LSP/acceptance tests: **47 passing tests**.
- Headless Neovim: **NEOVIM_PHASE1_TEST_OK**.
- Local pack verification: **packVerify ok** (`gohtml-lsp 0.1.0`, packaged `bin/linux-x64/gohtml-go-helper`, semantic completion `Email`/`Name`/`Role` from the installed tarball with no external helper env).
- GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm run test:all` and `npm run test:pack` on pull requests and pushes to `main`.

### 3.2 Functional evidence

| Requirement area | Evidence |
|---|---|
| Config schema/precedence | Unit tests cover defaults, every field, unknown fields, invalid types, malformed JSON, CLI args, deep-merge precedence, and `ConfigManager.reload`; LSP tests edit `.gohtml-lsp.json`, custom `--config` files, and changed template roots, observing formatting, `.html` opt-in, and tsconfig override reloads without restart. |
| File types | LSP and headless Neovim tests cover `.gotmpl`, `.gohtml`, `.tmpl`, and opt-in `.html`. Neovim filetypes: `gotmpl`, `gotmpl`, `gotmpl`, `html` with language ID `gotmpl`. |
| Completions | Action (`Email`/`Name`/`Role`), CSS (`color`/`display`), HTML tag/attribute, TS paths/DOM, script action → helper, `on*` handler, and `.gohtml`/`.tmpl` paths. |
| Template graph/navigation | Cross-file `{{template "card" .}}` definition resolves to `partials.gotmpl`; FuncMap `upper` hover + `strings.go` definition; `$role` hover/definition; `.User.Name` field hover. |
| Undefined diagnostics | Temp project test: complete static set with `{{template "missing" .}}` and unknown function emits `template/undefined` and `template/undefined-function`; `diagnostics.undefined=error` sets severity 1; `off` suppresses; dynamic FuncMap suppresses undefined-function checks; template comments produce no false undefined-function diagnostics. |
| Template functions | Static `template.FuncMap` literal through `.Funcs(...)` resolves signatures/locations; built-ins (`printf`, `and`, etc.) known; `ParseFS` + `//go:embed` test resolves two embedded files and FuncMap. |
| TypeScript boundaries | Fixture with `tsconfig` resolves `@web/*` paths, relative imports, DOM, script and `on*`; no-tsconfig project synthesizes ES2022/ESNext + DOM + `allowJs`/`checkJs` + Bundler defaults and resolves a relative module + DOM; config `tsconfig` object with `paths` resolves `@lib/util`; unit test covers string-path `tsconfig` override, real-tsconfig pass-through, and extension globs. Unresolved import emits mapped TS2307; cross-script reference across separate script blocks is isolated (TS2304 when one is a module) and documented below. |
| Source-map validation/fuzz | Validator rejects placeholder ranges/insertions and host edits overlapping or inside actions; accepts copied ranges/boundaries; 120-iteration deterministic property test over random documents/regions/edits passes. |
| Formatting | Opt-in config test formats misindented `.gotmpl` to 2-space indentation with actions preserved; default formatting returns no edits; formatter unit/property tests cover idempotence, CRLF, raw blocks (including single-line raw elements), parse-error no-op, action-byte preservation; Prettier tests cover enabled/disabled/action-skipping/multiple-block idempotence/missing fallback. |
| Neovim | Plugin auto-attaches one `gohtml_lsp` client per buffer, UTF-16 on emoji/CJK, no gopls, completions, hover/definition, diagnostics, `:GohtmlFormat`, `:checkhealth gohtml_lsp`, helper/tsconfig/config/node/TypeScript/gopls-conflict health states. |
| Packaging | Tarball contains compiled `dist/cli.js`, packaged helper, README, package.json; temp install passes CLI version and packaged-helper semantic completion. |
| Degradation | Missing-helper test: action completion fails fast, HTML/CSS/TS and local template syntax diagnostics still work. Cold workspace test: completion returns `status=indexing` in under 100 ms without fabricated items. Single-file test outside a Go module uses file-directory fallback and keeps embedded CSS working. |
| Conformance/faults | LSP rejects malformed completion/hover/definition params and unknown methods without crashing; helper tests cover malformed JSON/params, notifications, truncation/exit, and fuzz malformed `parseTemplate` params; parse diagnostics are deduped. |

### 3.3 Corpus and acceptance measurements

Raw results: [`corpus/results.json`](../corpus/results.json). Manifest: [`corpus/manifest.json`](../corpus/manifest.json).

| Project | Files | Actions | Direct dot actions | Concrete | Dynamic | Unresolved | Index ready (warm) | Completion p95 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `gophish` (acceptance) | 15 | 97 | 19 | 4 | 0 | 15 | 708 ms | 0.7 ms |
| `golang/example` template | 2 | 19 | 8 | 8 | 0 | 0 | 561 ms | 0.5 ms |
| `kirsle/go-website-template` | 17 | 232 | 64 | 0 | 0 | 64 | 618 ms | 0.3 ms |
| `oauth2-proxy` pagewriter | 2 | 56 | 25 | 0 | 0 | 25 | 619 ms | 0.4 ms |

Interpretation:

- **Gophish acceptance:** the static `login.html` + `flashes.html` set resolves 4/4 direct dot actions (`.Title`, `.Token`, `.Type`, `.Message`) to the handler's anonymous params struct. The remaining 15 direct dot actions live in dynamic `getTemplate(...)` pages, which are intentionally unresolved/partial. LSP acceptance measurement on `login.html`: first action request returned in ~1.1 s at worst on warm caches (and 27–34 ms in the large-corpus cold-request probes), semantic completion `Title` present in the first or next response, hover `field Title`, definition to `controllers/route.go`.
- **Unresolved reasons:** dominated by **no supported template call site** (dynamic paths, embedded-string templates, helper wrappers) — expected Phase 2 discovery work. `website-template` also has two unsupported identifier prefixes.
- **`golang/example`:** the helper's candidate scan included a second package (`outyet` in the upstream repo) that fails to load from the module cache; the load error is recorded in `helperError` but nonfatal and does not affect the template package (8/8 concrete).
- **Load blocker:** the Phase 0 blocking baselines (~29.1 s website-template, ~9.6 s oauth2-proxy) no longer block LSP requests. First action completion in LSP probes returned in 27–34 ms and the background scoped index became ready in ~0.6 s with warm module caches. On the first-ever gophish run, Go module downloads took ~25 s in the background while requests remained nonblocking; the second run reached ready in 0.7 s. Scoped index ready is well under the 5 s target once modules are available.
- **Performance targets:** LSP init ~273–287 ms; warm completion p95 at helper level ≤0.7 ms in corpus scan; acceptance semantic completion under 2 s on warm caches; no request blocks on `go/packages.Load`.

## 4. Requirement status and documented deviations

All MUST items are implemented and exercised, with these explicit implementation notes/deviations:

1. **Formatting provider advertisement (accepted before Phase 2):** Volar capabilities are static, so `documentFormattingProvider` remains advertised; when `format.enabled` is false, the plugin returns no edits. This keeps config reload (enabling formatting without restart) working while preserving opt-in behavior; no dynamic capability registration is planned.
2. **Template-tree watcher coverage:** end-to-end LSP tests cover config/custom template-root reloads, Go reindexing, and template-only refresh without reloading Go packages. Recursive `fs.watch` remains platform-dependent and logs clearly when unavailable.
3. **Single-file mode:** implemented and covered by dedicated helper fallback and LSP single-file tests.
4. **Diagnostics transport:** Phase 1 uses Volar's push path because template diagnostics are marked `interFileDependencies: true` and the server refreshes when indexing completes; duplicate push/pull publication does not occur.
5. **Prettier scope (accepted before Phase 2):** Prettier is optional and skips any CSS/JS block containing template actions, preserving them byte-for-byte; action-containing blocks use the conservative formatter path only.
6. **`gotype:` comments (accepted out of scope before Phase 2):** not implemented; `dataTypes` and `templateSets` config overrides cover the type-hint use case.
7. **Formatter style (accepted before Phase 2):** line-based conservative indentation, not a full HTML reflow engine; raw `<script>`, `<style>`, `<pre>`, and `<textarea>` bodies are preserved; parse errors produce no edit.

## 5. Known limitations / Phase 2 candidates

- Dynamic call sites (helper wrappers, framework renderers, embedded-string templates, dynamic `ParseFS` patterns) remain unresolved; widen discovery in Phase 2.
- No branch-aware flow typing, call-edge dot-type propagation, or dynamic-set unioning; those are Phase 2 semantics.
- No contextual-escaping analyzer; Phase 2 scope.
- No rename, references, code actions, workspace symbols, document links, folding beyond services, or multi-root workspaces.
- Cross-script sharing (accepted before Phase 2): separate `<script>` blocks are separate virtual documents/modules; a symbol declared in one block is not visible in another (TS2304 observed). Per-script isolation remains the documented behavior.
- Formatter is conservative; Prettier integration is limited to action-free embedded CSS/JS blocks.
- Packaging is local npm tarball + primary-OS helper only; no public npm, Mason, or cross-platform binaries.
- Public API/plugin setup is still a developer-preview surface and may change.

## 6. Next step

Phase 1 is complete as a v0.1 developer preview. The next phase is Phase 2 (V1 feature complete); detailed requirements are drafted in [Phase 2 Requirements](phase-2-requirements.md): widen project discovery (including framework adapters), add branch-aware analysis and contextual escaping, complete navigation/diagnostics/formatting scope, and harden cross-platform packaging.
