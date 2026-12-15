# Phase 4 Report — V1.1 Single-Binary Distribution

- **Status:** Implementation complete — PR CI green across six native targets/release dry-run; tag RC/final release validation pending
- **Date:** 2026-12-15
- **Requirements:** [Phase 4 Requirements](phase-4-requirements.md)
- **ADR:** [ADR-0003 Single-Binary Distribution Packaging](adr/0003-single-binary-distribution.md)
- **Roadmap:** [High-Level Roadmap to V1.1](roadmap.md)
- **Phase 3 baseline:** [Phase 3 Requirements](phase-3-requirements.md) and [Phase 3 Report](phase-3-report.md)

## 1. Summary

Phase 4 implements the V1.1 single-binary distribution path on top of the V1 feature-complete server/helper baseline:

- Added a stock-Node-26 SEA packaging pipeline using Node 26.13.1's built-in `--build-sea` (`mainFormat: module`, `useVfs`, compressed `vfsArchive`) in `scripts/pack-binary.mjs`. Each executable embeds stock Node 26.13.1, the compiled server bundle + runtime dependencies/TypeScript assets, the target Go helper, `packages/nvim`, notices/license files, and an embedded asset manifest.
- Added official Node runtime acquisition/checksum verification: `scripts/node-runtime-checksums.json` pins official Node 26.13.1 archive SHA-256 values from Node's `SHASUMS256.txt`; `scripts/node-runtime.mjs` downloads/verifies/extracts per-target Node binaries.
- Added embedded helper extraction/cache (`packages/language-server/src/runtime.ts`, `paths.ts`): reads the target helper from SEA VFS, verifies its SHA-256, atomically extracts to a version/target/helper-hash-keyed user cache with permissions/corruption/concurrency/Windows-lock handling, prunes stale version/target/hash caches safely (24h age/lock-aware, never unrelated dirs), extracts embedded TypeScript SDK assets to the real-filesystem cache for SEA runs (needed for reliable TypeScript lib resolution on Windows), and preserves `helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH` semantics with graceful degradation.
- Added embedded Neovim plugin extraction: `gohtml-lsp --extract-plugin <dir>` (idempotent same-version extraction, writes the project `LICENSE` alongside the plugin, fails on differing files with actionable `--force` guidance), plus `--print-helper-path` and `--print-manifest` diagnostics; CLI `--version`/help preserve `--stdio`/`--config`.
- Updated Neovim health: detects packaged executable manifests, reports embedded Node/TypeScript runtime and embedded helper extraction path/handshake, keeps Go/gopls prerequisite warnings/errors, and preserves source/tarball health behavior.
- Updated release automation and docs for the V1.1 asset contract: six executables (`gohtml-lsp-<version>-<target>[.exe]`) replacing V1 tarballs, `SHA256SUMS`, CycloneDX SBOM including Node runtime/npm/Go/escaping fork/plugin, notices including the MIT project license, Node.js runtime license/third-party texts, runtime npm third-party notices (`ThirdPartyNoticeText.txt`/`thirdpartynotices.txt`), Go module `PATENTS`, escaping fork BSD attribution, and plugin notices, and binary release notes.
- Added `scripts/verify-binary.ts` and `test:binary` covering manifest/version/help/plugin extraction/idempotence/conflicts, helper cache/corruption/truncation/stale-cache/unrelated-directory preservation/concurrency/read-only/renamed/symlink/read-only install/no-Node environment, pinned Node binary hash validation, secret scanning of metadata/packaging inputs/extracted payloads/executables, LSP template/CSS/TypeScript smoke, a packaged-executable regression run of the Phase 1/2 LSP suites (`lsp.test.ts`, `phase2.test.ts`, `acceptance.test.ts`) plus concurrent packaged LSP helper initialization, headless Neovim smoke with extracted plugin and packaged executable, helper-extraction-failure degradation, macOS signature checks, per-target startup/extraction/RSS measurements (`--report` JSON plus CI step summaries/artifacts), and complete release metadata/checksum/SBOM/notices/release-notes validation.
- Hardened packaging/runtime: `pack-binary` asserts host Node matches pinned 26.13.1, verifies cached/extracted Node binary hashes against pinned `binarySha256` values per target, fails closed on non-macOS Darwin signing unless `--allow-unsigned-darwin` is explicitly passed for a development-only unsigned build (which skips finalization), and scans VFS packaging inputs for secrets from `scripts/secret-scan.mjs`. Helper extraction prunes only version-shaped cache directories and stale target/hash entries under the current version (never unrelated user directories under `GOHTML_CACHE_DIR`), uses a lock plus atomic rename/revalidation so concurrent processes cannot unlink a valid helper, and handles Windows rename/lock retries. CLI `--extract-plugin` no longer consumes option tokens as directories, and `--extract-plugin DIR` now writes the root `LICENSE` alongside the plugin.
- Updated Neovim health so packaged checks run only after `--print-manifest` confirms an embedded executable; source/tarball `gohtml-lsp` commands are no longer misreported as embedded, embedded extraction is not probed when an explicit `helper.path`/`GOHTML_HELPER_BIN` override is configured, and source/packaged helper status remains accurate.
- Updated CI/release workflows: native six-runner binary build matrix, canonical artifact finalize job with Unix executable mode restoration after artifact upload, canonical-binary six-target clean-install matrix with Node/npm hidden from the packaged executable/test environment and Go/Neovim/`gopls` present on a minimal PATH, pinned corpus fetch for packaged acceptance coverage and pre-server-bundle build for fail-closed secret scans, a `release-dry-run` CI job that downloads all six executables and verifies finalize/metadata/checksums/SBOM/notices/release notes on PR/main, a `binary-compat` matrix covering Go 1.25–1.27 with Neovim 0.11–0.13 and per-Go pinned `gopls` versions on packaged executables, macOS ad-hoc signing/verification, provenance attestations, draft atomic publication, and post-publish checksum/attestation/asset verification; V1 tarball release path retired.
- Project license is MIT at the root `LICENSE` (duplicate package-level LICENSE copies removed to keep a single project license file); the root license is embedded in each executable, extracted with the plugin, reproduced in `THIRD_PARTY_NOTICES.md`, and staged into the source preview tarball without adding duplicate source files. Pinned Node.js license text is at `licenses/node/LICENSE` for embedded-runtime notice/SBOM compliance. MIT is compatible with this project's dependencies (MIT/ISC/Apache-2.0/BSD-3-Clause; embedded Node.js MIT + notices; Go escaping fork BSD-3-Clause).

## 2. Implementation map

| Area | Location |
|---|---|
| SEA packaging/finalization | `scripts/pack-binary.mjs`, `scripts/node-runtime.mjs`, `scripts/node-runtime-checksums.json` |
| Binary verification | `scripts/verify-binary.ts`, `packages/language-server/test/neovim/release_smoke.lua` |
| Embedded runtime/cache/plugin extraction | `packages/language-server/src/runtime.ts`, `packages/language-server/src/paths.ts`, `packages/language-server/src/cli.ts`, `packages/language-server/src/config/index.ts` |
| Neovim health for packaged executable | `packages/nvim/lua/gohtml_lsp/health.lua` |
| Release metadata/licensing | `scripts/release-inventory.mjs`, `scripts/generate-notices.mjs`, `scripts/generate-sbom.mjs`, `scripts/generate-release-notes.mjs`, `LICENSE`, `licenses/node/LICENSE` |
| Workflows | `.github/workflows/ci.yml`, `.github/workflows/release.yml` |
| Docs | `README.md`, `docs/install.md`, `docs/configuration.md`, `docs/usage.md`, `docs/troubleshooting.md`, `packages/language-server/README.md`, `packages/nvim/README.md`, `packages/nvim/doc/gohtml-lsp.txt`, `docs/compatibility.md`, `docs/known-limitations.md`, `docs/release-checklist.md`, `docs/release-notes-template.md`, `docs/adr/0003-single-binary-distribution.md`, `.github/ISSUE_TEMPLATE/` |

## 3. Spike and local verification evidence

- **Packaging spike:** ADR-0003 records the candidate comparison and selection of official Node 26 SEA (`--build-sea` with ESM/VFS/archive) per the project-owner packaging decision; `@yao-pkg/pkg --sea` was rejected due extra packager dependency/Node 26 pkg-fetch target gap; Go launcher stub rejected due custom extraction/process complexity with no size benefit. Node 26.13.1 built-in SEA prototype ran a real server bundle, packaged regression suites, and Neovim smoke from VFS. Rejected candidates were evaluated structurally without full runnable prototypes/measurements; this is recorded below as an accepted SPK1 scope deviation.
- **Local six-target build:** `node --no-warnings scripts/pack-binary.mjs --all --allow-unsigned-darwin` built all six standalone executables from pinned official Node 26.13.1 archives; finalization was run separately with `--finalize-only` (the Darwin outputs are development-only unsigned on Linux and skip automatic finalization; native macOS CI ad-hoc signs/verifies them):
  - `linux-x64`: `163,196,032` bytes (~155.6 MiB; embedded Node binary `150,348,872` bytes, `sha256 d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9`);
  - `linux-arm64`: `162,692,144` bytes;
  - `darwin-x64`: `160,793,348` bytes; `darwin-arm64`: `157,588,644` bytes;
  - `win32-x64.exe`: `112,790,344` bytes; `win32-arm64.exe`: `100,583,752` bytes.
  - Linux x64 manifest: target `linux-x64`, Node `26.13.1`, helper SHA-256 verified in manifest, TypeScript `6.0.3`. Local measurements across runs: cold startup 260–275 ms, warm startup 258–278 ms, first helper extraction 314–340 ms, warm helper lookup 303–332 ms, server RSS peak ~287–295 MiB during the LSP TypeScript fixture smoke (within the <500 MB typical budget); first-start extraction is <1 s. Native per-target startup/extraction/RSS measurements are emitted by `verify-binary --report` and collected by CI summaries/artifacts.
- **Hosted PR CI evidence (run 49493112200, commit 3db644b, all checks green):** six-target native builds (macOS ad-hoc signed), canonical artifact finalize, `release-dry-run` metadata verification, six-target clean-install (Node/npm hidden from packaged executable/test env; Go 1.25–1.27/Neovim 0.11–0.13 `binary-compat` with per-Go pinned `gopls`), packaged regression suites + headless Neovim smoke on every target, corpus fetch/acceptance coverage, and release metadata validation all passed. Per-target measurements from the CI binary reports:

| Target | Executable size | Cold startup | Warm startup | First helper extraction | Warm helper lookup | Server RSS |
|---|---|---|---|---|---|---|
| `linux-x64` | 163,196,032 B (~155.6 MiB) | 305 ms | 298 ms | 361 ms | 343 ms | 317,108 KiB (~310 MiB) |
| `linux-arm64` | 162,696,240 B (~155.2 MiB) | 243 ms | 241 ms | 288 ms | 284 ms | 313,500 KiB (~306 MiB) |
| `darwin-x64` | 162,150,384 B (~154.6 MiB) | 1553 ms | 1070 ms | 1142 ms | 1160 ms | 233,852 KiB (~228 MiB) |
| `darwin-arm64` | 157,898,288 B (~150.6 MiB) | 647 ms | 415 ms | 530 ms | 488 ms | 297,728 KiB (~291 MiB) |
| `win32-x64` | 112,794,440 B (~107.6 MiB) | 430 ms | 420 ms | 556 ms | 538 ms | 207,560 KiB (~203 MiB) |
| `win32-arm64` | 100,587,848 B (~95.9 MiB) | 594 ms | 504 ms | 648 ms | 595 ms | 202,328 KiB (~198 MiB) |

  First-start helper extraction is <1 s on every target (1.14 s helper+first-run on the slower Intel macOS runner; Linux/Windows <=648 ms), cache hits reuse the verified helper, and server RSS stays within the <500 MB typical budget on all targets.
- **Local target verification:** `npm run verify:binary -- --target linux-x64 --report ...` passed with complete metadata:
  - `--version`/`--help`/`--print-manifest`/`--extract-plugin` fresh+idempotent+conflict+`--force`/`--print-helper-path`;
  - manifest/version/embedded Node/helper/TypeScript metadata checks;
  - plugin byte-equality against `packages/nvim` plus extracted `LICENSE` equality with the root `LICENSE`, and secret scan of extracted plugin/helper/executable;
  - helper cache path/hash, reuse, corruption recovery, stale-cache pruning while preserving unrelated `GOHTML_CACHE_DIR` directories, 4-way concurrent extraction, concurrent packaged LSP starts, read-only install directory, renamed and symlink invocation, no files written beside executable;
  - no-Node/no-npm sanitized PATH (minimal temp PATH with only `go`/`nvim`/`gopls` symlinks/copies; no Node/helper resolution), no helper package/tarball/env;
  - LSP template completion/hover/definition/diagnostics + CSS/TypeScript service completion;
  - packaged-executable regression suites (`lsp.test.ts`, `phase2.test.ts`, `acceptance.test.ts`) pass against the binary (embedded helper, project-aware TypeScript/no-tsconfig/tsconfig overrides, diagnostics, navigation, custom delimiters, formatting, helper outage/stub cases);
  - headless Neovim smoke with extracted plugin and `cmd = { binary, '--stdio' }`: one client/no gopls, UTF-16, diagnostics 0, navigation/completion, commands, formatting no-op default, `.html` opt-in, `:checkhealth` embedded helper handshake;
  - helper-extraction-failure degradation: CSS/TypeScript completion and local `template/parse` diagnostics still work with clear error.
- **Local metadata generation/validation:** `node --no-warnings scripts/pack-binary.mjs --finalize-only` + `verify:binary --metadata-only` validated 8 checksummed assets (six executables + SBOM + notices), license inventory (8 project/plugin components, 26 npm, 3 Go modules, Node 26.13.1, escaping fork), 39-component CycloneDX SBOM, notices with project MIT license, Node.js license text, runtime npm third-party notices and Go `PATENTS`, and binary release notes. Native macOS signing/clean-install and per-target Linux/macOS/Windows measurements are captured by the hosted six-target CI/release matrix and remain pending.
- **Source/unit tests:** `npm run test:all` (71 TS tests including Phase 4 config/release/secret-scan/notices/symlink-safety/workflow checks + headless Neovim health test), `npm run test:pack` (source preview including `LICENSE`), `npm run test:release` (local dev dry-run: signed/unsigned six-target build + finalize + host binary verification), `check:licenses`, `check:notices`, and `check:security` pass locally.
- **Corpus and performance:** `npm run corpus:scan` scanned all four pinned corpus projects (`gophish` 15 files/97 actions, `golang-example-template` 2/19, `kirsle-go-website-template` 17/232, `oauth2-proxy-pagewriter` 2/56) with 0 diagnostics; `npm run perf:measure` measured `typical-ts` ready 838 ms / 248 MB RSS and `large-ts-blocks` ready 868 ms / 251.6 MB RSS, within the Phase 2/3 budgets.

### Documented deviations

- **Executable size (SHOULD <=150 MB):** four Linux/macOS targets exceed 150 MB decimal because unmodified stock Node 26.13.1 binaries dominate the executable (Linux x64 Node binary alone is `150,348,872` bytes / ~150.3 MB decimal); native signed macOS builds are slightly larger than local unsigned cross-builds:
  - `linux-x64`: `163,196,032` bytes (~163.2 MB / ~155.6 MiB);
  - `linux-arm64`: `162,696,240` bytes (~162.7 MB / ~155.2 MiB);
  - `darwin-x64`: `162,150,384` bytes (~162.2 MB / ~154.6 MiB);
  - `darwin-arm64`: `157,898,288` bytes (~157.9 MB / ~150.6 MiB);
  - `win32-x64.exe`: `112,794,440` bytes (~112.8 MB / ~107.6 MiB); `win32-arm64.exe`: `100,587,848` bytes (~100.6 MB / ~95.9 MiB), below the target.
  Accepted as a documented deviation under `EXE5`; all MUST requirements and stock-Node/checksum constraints take precedence.
- **Spike scope (SPK1):** the project owner explicitly selected official Node 26 SEA (`--build-sea`) as the packaging approach; the official SEA path has a runnable real-payload prototype with measurements/regression/Neovim evidence, while rejected candidates (`@yao-pkg/pkg --sea`, Go launcher stub, manual SEA+`postject`) were evaluated structurally against blockers (Node 26 pkg-fetch target gap, custom extraction/process/signing complexity with no size benefit, redundant lower-level SEA tooling) without full runnable prototypes/measurements. This evaluation-only comparison is recorded as an accepted scope deviation from SPK1's comparative-prototype measurement requirement in ADR-0003 and this report.

## 4. Pending Phase 4 exit-gate work

- [x] PR opened and hosted PR CI green: six-target native binary build/sign/verify matrix, canonical finalize/release-dry-run metadata verification, and six-target canonical clean-install with Node/npm hidden from the packaged executable/test environment and Go/gopls assumptions; two review rounds completed (fixes committed through `3db644b`).
- [x] Complete repository two-round code review and address all findings (PR #11 review threads resolved); merge remains pending user approval.
- [x] Update/finalize docs/version status for V1.1 implementation (`docs/phase-4-requirements.md`/roadmap/AGENTS status).
- [ ] Tag release workflow (`release.yml`) native build/attestation/RC-gate run, publish `v1.1.0-rc.N`, verify published assets/checksums/attestations/macOS signatures and migration/install commands, triage issues/corpus freeze, then publish final `v1.1.0` repeating the full gate and record final tag/commit/hashes/evidence in this report.
