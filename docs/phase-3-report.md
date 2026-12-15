# Phase 3 Report — V1 Release Hardening

- **Status:** Implementation complete — RC/final release validation pending
- **Date:** 2026-12-15
- **Requirements:** [Phase 3 Requirements](phase-3-requirements.md)
- **Roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 2 baseline:** [Phase 2 Requirements](phase-2-requirements.md) and [Phase 2 Report](phase-2-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Summary

Phase 3 release-hardening tooling and documentation are implemented on top of the V1 feature-complete baseline. Final release-candidate/final tag validation is still pending because it requires the tagged GitHub Actions release workflow and reviewed RC/final releases.

Implemented:

- **Version/distribution model:** all package/lockfile manifests bumped to `1.0.0` with lockstep `version:set` support for `X.Y.Z[-rc.N]`; CLI `--version` now reports the package version; distribution contract is GitHub Releases only (platform-neutral server tarball + six helper tarballs + `SHA256SUMS` + CycloneDX 1.5 SBOM + third-party notices + release notes). No public npm publish, Mason registry package, or upstream nvim-lspconfig entry is claimed or required for V1.
- **Release automation:** `pack:release`/`pack-release.mjs` builds all seven release tarballs from a clean workspace, enforces manifest/version lockstep, verifies notices, generates the CycloneDX 1.5 SBOM and release notes, and writes SHA-256 checksums. `test:release`/`verify-release.ts` validates checksums, SBOM, license inventory, package contents/metadata, local-tarball clean install, CLI version, LSP completion/hover/definition/diagnostics smoke, and a headless Neovim clean-install smoke (packaged helper selection, completion, navigation, zero diagnostics, `:checkhealth`).
- **Release workflow:** `.github/workflows/release.yml` validates `vX.Y.Z[-rc.N]` tags against `main` ancestry and all manifests, rejects duplicate releases, calls the reusable CI gate, builds/verifies assets, generates GitHub OIDC build provenance attestations for all release assets, publishes RC tags as prereleases and final tags as releases, and verifies published asset names/prerelease state.
- **CI/gates:** reusable CI covers Linux/macOS/Windows full suites, Node 26 minimum/latest, Go 1.25–1.27, Neovim 0.11–0.13, platform builds, license/notices checks, and a six-target clean-install/release dry-run matrix (`ubuntu-latest`, `ubuntu-24.04-arm`, `macos-15-intel`, `macos-latest`, `windows-latest`, `windows-11-arm`).
- **Neovim/health:** `:checkhealth gohtml_lsp` now validates Node (`>=26.13.1` in 26.x), Go (1.25–1.27), Neovim (0.11–0.13), and uses the packaged optional helper for its handshake when no explicit helper is configured; phase1 Neovim tests cover minimum/unsupported version checks.
- **Licensing/security:** added MIT `LICENSE` files (repository and packages), generated `THIRD_PARTY_NOTICES.md` with full runtime license texts/attributions (7 project packages, 26 npm packages, 3 Go modules, escaping fork), CycloneDX 1.5 SBOM generation/validation, license allowlist checks, and workspace-trust/security guidance in docs. Escaping-fork `LICENSE`/`NOTICE` preserved and included in notices.
- **Documentation/support:** added `docs/compatibility.md`, `docs/release-checklist.md`, `docs/known-limitations.md`, `docs/release-notes-template.md`, issue/bug/feature templates, and rewrote `packages/language-server/README.md` for GitHub Releases-only install, manual Neovim setup, `go install` helper fallback, gopls coexistence, and compatibility/known-limitations links.

## 2. Implementation map

| Area | Location |
|---|---|
| Release library, version/tag validation, checksum manifest | `scripts/release-lib.mjs`, `scripts/release-lib.d.mts` |
| Version stamping | `scripts/set-version.mjs` |
| Release packing / artifact verification | `scripts/pack-release.mjs`, `scripts/verify-release.ts`, `scripts/verify-release-tag.mjs` |
| SBOM / license audit / notices / release notes | `scripts/generate-sbom.mjs`, `scripts/release-inventory.mjs`, `scripts/check-licenses.mjs`, `scripts/generate-notices.mjs`, `scripts/generate-release-notes.mjs` |
| CI / release workflows | `.github/workflows/ci.yml`, `.github/workflows/release.yml` |
| Version/CLI | `package.json`, `package-lock.json`, `packages/*/package.json`, `packages/language-server/src/cli.ts` |
| Neovim health + real release smoke | `packages/nvim/lua/gohtml_lsp/health.lua`, `packages/language-server/test/neovim/phase1_spec.lua`, `packages/language-server/test/neovim/release_smoke.lua` |
| Release unit tests | `packages/language-server/test/release.test.ts` |
| Notices / license files | `LICENSE`, `THIRD_PARTY_NOTICES.md`, `packages/*/LICENSE`, `gohelper/internal/escape/{LICENSE,NOTICE}` |
| Release docs / support templates | `docs/compatibility.md`, `docs/release-checklist.md`, `docs/known-limitations.md`, `docs/release-notes-template.md`, `.github/ISSUE_TEMPLATE/`, `packages/language-server/README.md` |

## 3. Decisions recorded during implementation

- **SBOM format:** CycloneDX 1.5 JSON (`gohtml-lsp-<version>.cdx.json`) generated by the repository release scripts and attached to releases.
- **Version state:** workspace/package manifests and CLI are bumped to `1.0.0`; RC tags use the documented `version:set` flow to stamp `1.0.0-rc.N` before tagging and final tags use `1.0.0`.
- **Release publishing:** tag push runs the full reusable gate and automatically publishes after gates/attestation pass; RC tags are GitHub prereleases and final tags are releases. Duplicate releases/tags are rejected.
- **Release integrity:** `SHA256SUMS` covers all tarballs, SBOM, and notices; GitHub Actions OIDC build provenance attestations cover all attached release assets; no npm registry publish/provenance is used for V1.
- **Neovim distribution:** manual setup docs only; no Mason registry or upstream nvim-lspconfig publication for V1.

## 4. Verification evidence

### 4.1 Automated checks run locally

From the workspace root on Linux x64 (Node 26.13.1, Go 1.27.4, Neovim 0.13.0, 2026-12-15):

| Command | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run test:go` | Pass (all Go packages) |
| `npm test` | Pass — 65 tests including release unit/tamper/metadata tests |
| `npm run test:neovim` | Pass — headless Neovim suite with health version/packaged-helper checks |
| `npm run test:all` | Pass |
| `npm run test:pack` | Pass — local preview pack verify (`gohtml-lsp 1.0.0`, optional helper + semantic completion) |
| `npm run test:release` | Pass — 9 checksummed assets, license inventory 7 project / 26 npm / 3 Go modules / 1 escaping fork, 37-component CycloneDX SBOM, platform-neutral server tarball (4 files), clean local LSP smoke, and headless Neovim release smoke (`encoding=utf-16`, `diagnostics=0`, `navigation=true`, `completion=true`, `health=true`, `server_version=gohtml-lsp 1.0.0`) |
| `npm run check:licenses` | Pass — `Apache-2.0=1, BSD-3-Clause=4, ISC=1, MIT=31` across shipped inventory |
| `npm run check:notices` | Pass — `THIRD_PARTY_NOTICES.md` up to date |
| `npm run corpus:scan` | Pass — pinned corpus counts match Phase 2 (`gophish` 15 files/97 actions/19 dot; `golang-example` 2/19/8; `website-template` 17/232/64; `oauth2-proxy` 2/56/25); no corpus diagnostics/false positives |
| `npm run perf:measure` | Pass — typical-TypeScript 247.7 MB RSS / 692 ms ready; large-TypeScript 253.1 MB / 639 ms ready (within Phase 2 budgets) |

### 4.2 Requirement coverage

| Requirement area | Implementation evidence | Remaining gate evidence |
|---|---|---|
| REL1–REL6 release artifacts/integrity | Pack/verify scripts, release workflow, checksums, SBOM/notices validation, package metadata/allowlist tests, attest steps | Tagged workflow attestation/asset verification at RC/final |
| INS1–INS5 install/Neovim/degradation | README/compatibility/manual setup docs, health version/packaged-helper checks, release clean-install + Neovim smoke locally | Six-target hosted clean-install matrix on PR/tag CI |
| COMP1–COMP4 compatibility/regression | Updated CI matrices (Node min/latest, Go 1.25–1.27, Neovim 0.11–0.13, six clean-install runners), existing Phase 1/2 regression/perf suites | GitHub-hosted matrix green on PR/main and RC/final tags |
| RC1–RC4 release candidates/corpus freeze | Tag/version validation, RC prerelease workflow logic, release checklist, frozen-corpus scan procedure | Publish `v1.0.0-rc.N`, freeze corpus, triage issues, verify final artifacts match passing RC or rerun gate |
| LIC1–LIC2 / SEC1–SEC2 license/SBOM/security | MIT LICENSE files, full notices, CycloneDX 1.5 SBOM generation/validation, license allowlist check, security/workspace-trust docs, least-privilege release workflow with OIDC attestations | Final release asset/SBOM/attestation verification |
| DOC1–DOC4 documentation/support/report | Updated README, compatibility matrix, known limitations, release notes template/generator, release checklist, issue templates, this report, roadmap/AGENTS links | Final `v1.0.0` release notes/asset checksums and final report state after release |

## 5. Pending Phase 3 exit gate

- [ ] Complete PR review workflow (two rounds) and merge to `main`; confirm all GitHub-hosted CI jobs (including six-target clean-install matrix and compatibility jobs) are green.
- [ ] Stamp and publish `v1.0.0-rc.N` via `npm run version:set -- 1.0.0-rc.N` + `npm run generate:notices`, merge/tag on `main`, and confirm tag workflow publishes a prerelease with checksums/attestations/SBOM/notices/release notes.
- [ ] Verify published RC assets/checksums/attestations, run clean-install/docs verification and frozen-corpus scan, and triage RC issues with zero release-blocking bugs.
- [ ] Stamp final `1.0.0`, merge/tag `v1.0.0`, verify final release assets (matching the passing RC bytes/checksums or a repeated full gate), and update this report with final tag/commit/checksums, CI/clean-install evidence, corpus results, and release notes links.
- [ ] Update `docs/roadmap.md` and `AGENTS.md` status to Phase 3 complete/V1 released after the final tag passes.

## 6. Known limitations and deviations

Known limitations are published in [docs/known-limitations.md](known-limitations.md). No Phase 3 requirement deviations are currently accepted; any RC/final findings or accepted risks must be recorded here before release.
