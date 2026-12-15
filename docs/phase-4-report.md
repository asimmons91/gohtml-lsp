# Phase 4 Report — V1.1 Single-Binary Distribution

- **Status:** Implementation complete — six-target canonical CI/clean-install and RC/final release validation pending
- **Date:** 2026-12-15
- **Requirements:** [Phase 4 Requirements](phase-4-requirements.md)
- **ADR:** [ADR-0003 Single-Binary Distribution Packaging](adr/0003-single-binary-distribution.md)
- **Roadmap:** [High-Level Roadmap to V1.1](roadmap.md)
- **Phase 3 baseline:** [Phase 3 Requirements](phase-3-requirements.md) and [Phase 3 Report](phase-3-report.md)

## 1. Summary

Phase 4 implements the V1.1 single-binary distribution path on top of the V1 feature-complete server/helper baseline:

- Added a stock-Node-26 SEA packaging pipeline using Node 26.13.1's built-in `--build-sea` (`mainFormat: module`, `useVfs`, compressed `vfsArchive`) in `scripts/pack-binary.mjs`. Each executable embeds stock Node 26.13.1, the compiled server bundle + runtime dependencies/TypeScript assets, the target Go helper, `packages/nvim`, notices/license files, and an embedded asset manifest.
- Added official Node runtime acquisition/checksum verification: `scripts/node-runtime-checksums.json` pins official Node 26.13.1 archive SHA-256 values from Node's `SHASUMS256.txt`; `scripts/node-runtime.mjs` downloads/verifies/extracts per-target Node binaries.
- Added embedded helper extraction/cache (`packages/language-server/src/runtime.ts`, `paths.ts`): reads the target helper from SEA VFS, verifies its SHA-256, atomically extracts to a version/target/helper-hash-keyed user cache with permissions/corruption/concurrency/Windows-lock handling, prunes stale version caches, and preserves `helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH` semantics with graceful degradation.
- Added embedded Neovim plugin extraction: `gohtml-lsp --extract-plugin <dir>` (idempotent same-version extraction, fails on differing files with actionable `--force` guidance), plus `--print-helper-path` and `--print-manifest` diagnostics; CLI `--version`/help preserve `--stdio`/`--config`.
- Updated Neovim health: detects packaged executable manifests, reports embedded Node/TypeScript runtime and embedded helper extraction path/handshake, keeps Go/gopls prerequisite warnings/errors, and preserves source/tarball health behavior.
- Updated release automation and docs for the V1.1 asset contract: six executables (`gohtml-lsp-<version>-<target>[.exe]`) replacing V1 tarballs, `SHA256SUMS`, CycloneDX SBOM including Node runtime/npm/Go/escaping fork/plugin, notices including Node.js license/third-party texts, and binary release notes.
- Added `scripts/verify-binary.ts` and `test:binary` covering manifest/version/help/plugin extraction/idempotence/conflicts, helper cache/corruption/concurrency/read-only install/no-Node environment, LSP template/CSS/TypeScript smoke, headless Neovim smoke with extracted plugin and packaged executable, helper-extraction-failure degradation, macOS signature checks, and complete release metadata/checksum/SBOM/notices/release-notes validation.
- Updated CI/release workflows: native six-runner binary build matrix, canonical artifact finalize job, canonical-binary six-target clean-install matrix with Node/npm absent and Go/Neovim present, macOS ad-hoc signing/verification, provenance attestations, draft atomic publication, and post-publish checksum/attestation/asset verification; V1 tarball release path retired.
- Project license is MIT at the root `LICENSE` (duplicate package-level LICENSE copies removed to keep a single project license file); pinned Node.js license text is at `licenses/node/LICENSE` for embedded-runtime notice/SBOM compliance. MIT is compatible with this project's dependencies (MIT/ISC/Apache-2.0/BSD-3-Clause; embedded Node.js MIT + notices; Go escaping fork BSD-3-Clause).

## 2. Implementation map

| Area | Location |
|---|---|
| SEA packaging/finalization | `scripts/pack-binary.mjs`, `scripts/node-runtime.mjs`, `scripts/node-runtime-checksums.json` |
| Binary verification | `scripts/verify-binary.ts`, `packages/language-server/test/neovim/release_smoke.lua` |
| Embedded runtime/cache/plugin extraction | `packages/language-server/src/runtime.ts`, `packages/language-server/src/paths.ts`, `packages/language-server/src/cli.ts`, `packages/language-server/src/config/index.ts` |
| Neovim health for packaged executable | `packages/nvim/lua/gohtml_lsp/health.lua` |
| Release metadata/licensing | `scripts/release-inventory.mjs`, `scripts/generate-notices.mjs`, `scripts/generate-sbom.mjs`, `scripts/generate-release-notes.mjs`, `LICENSE`, `licenses/node/LICENSE` |
| Workflows | `.github/workflows/ci.yml`, `.github/workflows/release.yml` |
| Docs | `packages/language-server/README.md`, `docs/compatibility.md`, `docs/known-limitations.md`, `docs/release-checklist.md`, `docs/release-notes-template.md`, `docs/adr/0003-single-binary-distribution.md`, `.github/ISSUE_TEMPLATE/` |

## 3. Spike and local verification evidence

- **Packaging spike:** ADR-0003 records the comparison and selection of official Node 26 SEA (`--build-sea` with ESM/VFS/archive); `@yao-pkg/pkg --sea` was rejected due extra packager dependency/Node 26 pkg-fetch target gap; Go launcher stub rejected due custom extraction/process complexity with no size benefit. Node 26.13.1 built-in SEA prototype ran a real server bundle and Neovim smoke from VFS.
- **Local six-target build:** `node --no-warnings scripts/pack-binary.mjs --all` built all six standalone executables from pinned official Node 26.13.1 archives and finalized release metadata:
  - `linux-x64`: `163,175,552` bytes (~155.6 MiB; embedded Node binary `150,348,872` bytes, `sha256 d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9`);
  - `linux-arm64`: `162,675,760` bytes;
  - `darwin-x64`: `160,776,964` bytes; `darwin-arm64`: `157,572,260` bytes (local Linux cross-build skipped ad-hoc codesign; native macOS CI signs/verifies);
  - `win32-x64.exe`: `112,773,448` bytes; `win32-arm64.exe`: `100,566,856` bytes.
  - Linux x64 manifest: target `linux-x64`, Node `26.13.1`, helper sha256 `53bb789a...`, TypeScript `6.0.3`. Startup timings local: `--version` ~265–276 ms; `--print-helper-path` ~305–328 ms.
- **Local target verification:** `npm run verify:binary -- --target linux-x64` passed with complete metadata:
  - `--version`/`--help`/`--print-manifest`/`--extract-plugin` fresh+idempotent+conflict+`--force`/`--print-helper-path`;
  - manifest/version/embedded Node/helper/TypeScript metadata checks;
  - plugin byte-equality against `packages/nvim`;
  - helper cache path/hash, reuse, corruption recovery, 4-way concurrent extraction, read-only install directory, no files written beside executable;
  - no-Node/no-npm sanitized PATH (failing `node`/`npm` shims), no helper package/tarball/env;
  - LSP template completion/hover/definition/diagnostics + CSS/TypeScript service completion;
  - headless Neovim smoke with extracted plugin and `cmd = { binary, '--stdio' }`: one client/no gopls, UTF-16, diagnostics 0, navigation/completion, commands, formatting no-op default, `.html` opt-in, `:checkhealth` embedded helper handshake;
  - helper-extraction-failure degradation: CSS/TypeScript completion and local `template/parse` diagnostics still work with clear error.
- **Local metadata generation/validation:** `node --no-warnings scripts/pack-binary.mjs --finalize-only` + `verify:binary --metadata-only` validated 8 checksummed assets (six executables + SBOM + notices), license inventory (8 project/plugin components, 26 npm, 3 Go modules, Node 26.13.1, escaping fork), 39-component CycloneDX SBOM, notices with Node.js license text, and binary release notes. Native macOS signing/clean-install and full hosted six-target CI evidence are pending the PR CI/release matrix.
- **Source/unit tests:** `npm run test:all` (67 TS tests including Phase 4 plugin extraction/release contract/workflow checks + headless Neovim), `npm run test:pack` (source preview), `check:licenses`, `check:notices`, `check:security` pass locally.

### Documented deviation

- **Executable size (SHOULD <=150 MB):** Linux x64 is ~163.2 MB decimal / 155.6 MiB. The unmodified stock Node 26.13.1 Linux binary alone is `150,348,872` bytes (~150.3 MB decimal), so the SHOULD target cannot be met without replacing/repacking stock Node. Accepted as a documented deviation under `EXE5`; all MUST requirements and stock-Node/checksum constraints take precedence. Windows x64 prototype is ~112.8 MB.

## 4. Pending Phase 4 exit-gate work

- [ ] Push PR and complete hosted CI: six-target native binary build/sign/verify matrix, canonical finalize/checksum/SBOM/attestation gates, and six-target canonical clean-install with Node/npm hidden and Go/gopls assumptions.
- [ ] Complete repository two-round code review and merge.
- [ ] Update/finalize docs/version status for V1.1 release (`docs/phase-4-requirements.md`/roadmap/AGENTS status).
- [ ] Publish `v1.1.0-rc.N`, verify published assets/checksums/attestations/macOS signatures and migration/install commands, triage issues/corpus freeze, then publish final `v1.1.0` repeating the full gate and record final tag/commit/hashes/evidence in this report.
