# AGENTS.md

gohtml-lsp is an editor-agnostic LSP for Go `html/template`, covering template actions plus embedded HTML/CSS/JS. The repository is **pre-V1.1 release**: Phases 0, 1, and 2 (V1 feature complete) are implemented; Phase 3 V1 release-hardening tooling/docs are implemented in `docs/phase-3-requirements.md` / `docs/phase-3-report.md`, with RC/final release validation next; Phase 4 V1.1 single-binary packaging/verification/docs are implemented in `docs/phase-4-requirements.md` / `docs/phase-4-report.md` (see also `docs/adr/0003-single-binary-distribution.md`), with six-target canonical CI and RC/final release validation pending; Phase 5 V1.2 VS Code extension requirements are drafted in `docs/phase-5-requirements.md`, with implementation pending the V1.1 baseline. V1.1 distribution replaces V1 tarballs with six standalone executables embedding stock Node 26.13.1, the matching Go helper, and the Neovim plugin; end users are assumed to have Go 1.25–1.27 and `gopls` installed for regular `.go` tooling. No public npm/Mason/nvim-lspconfig packages are published; project license is MIT (`LICENSE`).

## Read first

- `docs/roadmap.md` — current scope, decisions, phases, and gates.
- `docs/phase-1-requirements.md` — v0.1 requirements and exit gate.
- `docs/phase-1-report.md` — v0.1 implementation evidence, deviations, corpus measurements, and known limitations.
- `docs/phase-2-requirements.md` — Phase 2 V1 feature-complete requirements.
- `docs/phase-2-report.md` — Phase 2 feature-freeze evidence, deviations, performance, and remaining release work.
- `docs/phase-3-requirements.md` — Phase 3 V1 release-hardening distribution, compatibility, integrity, audit, and release-candidate requirements.
- `docs/phase-3-report.md` — Phase 3 implementation evidence and pending RC/final release-gate items.
- `docs/phase-4-requirements.md` — Phase 4 post-V1 V1.1 single-binary distribution requirements (embedded stock Node 26 runtime, Go helper, Neovim plugin, extraction/cache/signing/release gates).
- `docs/phase-4-report.md` and `docs/adr/0003-single-binary-distribution.md` — Phase 4 implementation evidence, spike decision, deviations, and pending release-gate items.
- `docs/phase-5-requirements.md` — Phase 5 V1.2 GitHub-Releases-only VS Code extension requirements (per-target VSIX packaging, extension client/language/schema/config, compatibility, tests, and exit gate).
- `docs/compatibility.md`, `docs/release-checklist.md`, and `docs/known-limitations.md` — V1.1 compatibility matrix, release gate checklist, and published limitations.
- `docs/phase-0-report.md` — Gate 0 evidence and conditional-pass follow-ups.
- `docs/adr/` — ADR-001 (runtime contract), accepted ADR-002 (project-aware inline JS/TS contract), and accepted ADR-003 (single-binary distribution packaging).
- `packages/language-server/README.md` — server CLI, local pack, and Neovim setup.
- `reports/Go HTML template LSP architecture.md` — model B+ rationale.
- `research_notes/Go HTML template LSP architecture/` — raw evidence, not decisions. It contains superseded recommendations (for example model E); if it conflicts with `docs/`, follow `docs/`.

## Current state and commands

- `mise.toml` pins Node 26.13.1 and Go 1.27.4. Run `mise install`, then `npm ci` at the repository root.
- Production workspace: `packages/protocol`, `packages/language-server`, `packages/nvim`, and root `gohelper/`. `spike/phase0/` is historical reference only; production code must not import it.
- Root commands: `npm run build` (protocol + helper + bundled server JS), `npm run typecheck`, `npm run test:go`, `npm test` (TS unit/LSP/acceptance + release/phase4 unit tests), `npm run test:neovim`, `npm run test:all`, `npm run test:pack` (source/dev preview tarball, verify packaged helper + semantic completion), `npm run pack:binary` (full signed six-target build + metadata; requires native macOS for Darwin signing or native CI artifact aggregation), `npm run pack:binary:dev` (local non-macOS development build using `--allow-unsigned-darwin` + finalization for metadata checks), `node --no-warnings scripts/pack-binary.mjs --target <label>` (single-target CI build), `npm run pack:binary:finalize` (finalize checksums/SBOM/notices/release notes from six built executables), `npm run test:binary` / `npm run verify:binary` (metadata/target binary/plugin/helper-cache/no-Node LSP+Neovim/degradation verification), `npm run test:release` (local binary-release dry-run using `pack:binary:dev` + `test:binary`), `npm run check:licenses`, `npm run check:notices`, `npm run check:security` (runtime npm audit + Go module verification), `npm run generate:notices`, `npm run generate:sbom`, and `npm run version:set -- <X.Y.Z[-rc.N]>` (lockstep manifest/lockfile version bump).
- `npm run pack:binary` builds standalone executables on native targets embedding stock Node 26.13.1, server JS/deps/TypeScript assets, matching Go helper, and `packages/nvim` (`--extract-plugin <dir>`, also extracts the root `LICENSE`); non-macOS hosts fail closed on Darwin signing unless `--allow-unsigned-darwin` is passed (development-only, skips automatic finalization; `pack:binary:dev` chains explicit dev finalization). `pack:preview` remains a source-development-only local tarball helper (stages the root `LICENSE` into the tarball). Helpers live in a version/target/hash user cache (`GOHTML_CACHE_DIR` override); cache pruning only touches version-shaped app cache entries. The installed CLI is `gohtml-lsp [--stdio] [--config path]`, plus `--version`, `--extract-plugin DIR [--force]`, `--print-helper-path`, `--print-manifest`.
- GitHub Actions CI (`.github/workflows/ci.yml`) runs `npm run test:all` + `test:pack` on Linux/macOS/Windows, Node 26 min/latest, Go 1.25–1.27, Neovim 0.11–0.13, platform builds, corpus/perf gates, a six-target native single-binary build/verify matrix, and a `release-dry-run` job that downloads all six executables, finalizes metadata, and verifies `SHA256SUMS`/SBOM/notices/release notes on pull requests and pushes to `main`. `.github/workflows/release.yml` validates version tags/RC gate, runs the reusable CI gate pinned to the validated SHA, builds six native executables, finalizes/attests release assets, clean-installs canonical executables on all six targets with Node/npm hidden from the packaged executable/test environment while runners retain Node/Go/Neovim tooling, publishes `v1.1.0-rc.N` prereleases or `v1.1.0` via draft upload with post-publish checksum/attestation verification (automatic publish after gates pass). Release process is in `docs/release-checklist.md`; end-user compatibility is embedded stock Node 26.13.1, Go 1.25–1.27 + `gopls` installed separately, Neovim 0.11–0.13 on Linux/macOS/Windows x64/arm64 (`docs/compatibility.md`).
- Corpus checkouts live under `.corpus/` and are gitignored. `npm run corpus:fetch` then `npm run corpus:scan`; results go to `corpus/results.json`. Never modify corpus checkouts. `gophish` is the Phase 1 acceptance target.
- Neovim plugin lives in `packages/nvim`; setup via `require('gohtml').setup({...})`; health check is `:checkhealth gohtml_lsp`.

## Locked architecture (do not relitigate without an explicit user decision)

- **Model B+:** a Node/TypeScript Volar LSP owns template buffers; a native Go helper owns template/Go semantics; gopls remains a sibling for `.go` files only. Phase 4/V1.1 embeds a stock Node 26 runtime inside a standalone executable; it is not a pure-Go rewrite.
- Never attach gopls to template buffers, and never spawn or proxy gopls from the template server.
- One client-facing LSP per template buffer. No multi-client-per-region design, no pure-Go rewrite, and no single Go binary for V1.
- LSP positions are UTF-16 end to end; the Go helper may use byte offsets internally.
- Never execute Go templates in tests, analyzers, or escaping checks.
- Use npm only for Node packages (no pnpm/Yarn/Bun); TypeScript must stay `<7` because Volar 2.x requires it.

## Implementation guardrails

- **Protocol types are generated:** edit `packages/protocol/protocol.json` and run `npm run generate:protocol`; never hand-edit `packages/protocol/src/index.ts` or `gohelper/internal/protocol/types.go`. `check:protocol` runs in `pretest`.
- **Scoped loading + fast degrade:** the helper does a cheap Go AST candidate scan and lazily type-loads candidate packages in a background goroutine. Do not reintroduce blocking `go/packages.Load` on LSP requests; keep generation checks so stale index results cannot overwrite a newer config.
- **Routing/ownership:** inside template actions only the helper answers; embedded HTML/CSS/TS services own everything outside actions. Embedded Volar mappings have `format: false` so only the root template formatter runs; keep it that way.
- **Source-map safety:** placeholder mappings stay disabled; formatting/code actions must preserve action bodies byte-for-byte via `sourceMap.ts` validation; do not bypass `actionsPreserved`.
- **File types/config:** `.gotmpl`, `.gohtml`, `.tmpl` are defaults; `.html` requires both an explicit `.gohtml-lsp.json` `templateExtensions` entry and the plugin `html = true` opt-in. `.html` is never auto-enabled. Config precedence is CLI > `initializationOptions` > project file > `workspace/configuration` > defaults.
- **TypeScript:** project-aware TS is accepted (ADR-002). Missing `tsconfig.json` gets synthesized defaults through the virtual tsconfig wrapper in `server/tsconfig.ts`; config `tsconfig` overrides are object/string. Keep this path working for no-tsconfig projects.
- **Formatting is opt-in:** `format.enabled` defaults false and the plugin never installs format-on-save. The formatter is conservative; Prettier only runs on action-free CSS/JS blocks and must degrade cleanly when missing.
- **Phase 1 deviations are documented** in `docs/phase-1-report.md` (always-advertised formatting capability, watcher coverage, single-file mode, no `gotype:` comments, conservative formatter). Update that report if behavior changes.

## Git and PR workflow

- Use Conventional Commits for commit messages: `<type>[optional scope]: <summary>` (for example `feat(server): add template navigation`, `fix(helper): bound workspace fallback`, `docs: update Phase 1 report`). Keep commits focused and write the summary in the imperative mood.
- Name branches with a matching conventional type prefix and lowercase kebab-case, for example `feat/phase-2-discovery`, `fix/helper-timeout`, `refactor/scoped-index`, or `docs/config-guide`. Do not use bare phase names for new branches.
- After opening a pull request, run the `@code-review` skill (`.opencode/skills/code-review/SKILL.md`) against the PR. Post each actionable finding as a comment on that PR (inline on the affected file/line when possible), not only in chat. When a finding is fixed, rerun the documented checks, push the fix, reply on that finding's comment/conversation with the fix and commit reference, and mark the conversation resolved. Update the PR description/comments so they reflect the final state.
- Automatically code review every PR as soon as it is opened, and complete at least two rounds of code review and fixes before merge. Every review round, including the automatic review on PR open, must use the `@code-review` skill (`.opencode/skills/code-review/SKILL.md`); rerun the relevant checks after each round so changes meet correctness requirements and bugs are sufficiently found.

## Documentation conventions

- This is a solo side project. Roadmap and planning docs are gate-driven: do not add engineering-week/duration estimates, owners, lane leads, staffing, or team/calendar commitments.
- When behavior or decisions change, update `docs/roadmap.md`, the relevant phase requirements/report, and the relevant ADR together so they do not contradict each other.
- Gate artifacts: `docs/adr/0001-runtime-contract.md`, `docs/adr/0002-inline-js-contract.md`, `docs/phase-0-report.md`, `docs/phase-1-report.md`.
