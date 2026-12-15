# Release Checklist — V1.1 and V1.2 (Phase 5)

This checklist is gate-driven; there is no fixed release date or soak duration. Complete every applicable item for each `v1.1.0-rc.N` candidate and the final `v1.1.0` release, and record evidence in `docs/phase-4-report.md`.

## Pre-tag / pre-RC

- [ ] `main` CI is green, including source suites, Go 1.25–1.27, Neovim 0.11–0.13, Node min/latest, corpus/perf, and the six-target single-binary build/clean-install dry-run matrix.
- [ ] ADR-0003 records the selected stock-Node-26 SEA approach, runnable official-SEA prototype evidence, candidate comparison table, and the accepted evaluation-only SPK1 scope deviation for rejected candidates (project-owner packaging decision); `scripts/node-runtime-checksums.json` pins official Node 26.13.1 archive and binary checksums.
- [ ] Confirm release version/tag: `v1.1.0-rc.N` for a candidate or `v1.1.0` for final; the tag version MUST match every workspace/package manifest and `package-lock.json`.
- [ ] Set version with `npm run version:set -- <version>` and regenerate notices (`npm run generate:notices`); commit the version/notices update.
- [ ] Run `npm run check:licenses`, `npm run check:notices`, `npm run check:security`, `npm run test:all`, `npm run test:pack` (source/dev), and `npm run perf:measure`; record results/performance numbers.
- [ ] Build and verify canonical binaries on all six native targets (`node --no-warnings scripts/pack-binary.mjs --target <label>` + `npm run test:binary -- --target <label>`), then `npm run pack:binary:finalize` and `npm run test:binary -- --metadata-only`; on non-macOS development hosts use `npm run pack:binary:dev`/`npm run test:release` as an unsigned local dry-run only. Confirm pinned Node archive/binary checksums, SHA256SUMS, SBOM (Node runtime/npm/Go/plugin components), notices (project MIT license, Node runtime, runtime npm third-party notices, Go `PATENTS`), and release notes.
- [ ] Verify macOS ad-hoc signatures (`codesign --verify --strict` on executable and extracted helper), Unix executable modes, and no-Node/no-npm clean-install behavior with Go 1.25–1.27 + `gopls` present, including packaged regression suites and binary verification measurements (cold/warm startup, first helper extraction, RSS, size) recorded per target.
- [ ] Open/merge the version-bump PR through the repository review workflow; confirm `main` is green after merge.
- [ ] Confirm the tag does not already exist and no GitHub Release/draft exists for it (workflow rejects duplicate/overwritten releases).

## Release candidate tag and gate

- [ ] Push the tag from a commit on `main`: `git tag v1.1.0-rc.N <main-sha> && git push origin v1.1.0-rc.N`.
- [ ] Confirm the tag workflow validated the tag against `main` ancestry/manifests, ran the full reusable CI gate (source/corpus/performance), built six native artifacts, finalized checksums/SBOM/notices/release notes, verified canonical binaries on all six targets with Node/npm hidden from the packaged executable/test environment while Go/gopls are available, and attested every release asset.
- [ ] Confirm the GitHub Release is marked **prerelease**, contains only six executables + `SHA256SUMS` + SBOM + notices, and no server/helper tarballs or npm install path.
- [ ] Download published assets into a clean directory and verify:
  - [ ] `sha256sum -c SHA256SUMS` (or SHA-256 equivalent) passes.
  - [ ] `gh attestation verify <asset> --repo <owner>/<repo> --signer-workflow <owner>/<repo>/.github/workflows/release.yml --source-ref refs/tags/<tag>` succeeds for release assets.
  - [ ] All six exact executable names, `SHA256SUMS`, `gohtml-lsp-<version>.cdx.json`, and `THIRD_PARTY_NOTICES.md` are present/versioned.
  - [ ] SBOM parses as CycloneDX 1.5 JSON and includes embedded Node.js 26.13.1, server npm dependencies, Go modules, escaping fork, helper, and plugin components.
  - [ ] Release notes include summary/changes, migration/breaking notes (tarball retirement, plugin extraction, Go/gopls prerequisite, embedded helper cache paths and cache/uninstall guidance), install commands/asset links, compatibility matrix summary, known limitations, checksum/attestation instructions, signing caveats, and SBOM/notices links.
- [ ] Run `npm run corpus:scan` against frozen corpus revisions and record results against Phase 2 baseline (no new diagnostics/false positives).
- [ ] Run packaged-executable LSP/Neovim smoke on each target with no Node/npm on PATH, no helper tarball/package, and plugin/helper extraction/cache checks.

## RC soak and corpus freeze

- [ ] Freeze corpus manifest/pinned checkouts for the candidate; do not mutate corpus projects without a new RC gate.
- [ ] Triage all issues against the RC. Zero release-blocking bugs may remain before final release. Release-blocking categories: crashes/hangs/data loss; unsafe source-map/edit corruption, template/user-code execution, or security vulnerability; missing/corrupt executable, checksum/attestation/signature failure, or release-workflow overwrite; Node/-helper/plugin extraction failure; clean-install failure on supported target; Phase 1–3 MUST regression/false diagnostics on frozen corpus.
- [ ] Document non-blocking known limitations (including embedded Node size, ad-hoc signing/SmartScreen/Gatekeeper caveats) in `docs/known-limitations.md` and release notes.
- [ ] Record RC tag/commit, executable hashes/sizes, clean-install/CI/signing/attestation/SBOM/license results, corpus/performance results, and triage outcome in `docs/phase-4-report.md`.

## Final `v1.1.0` release

- [ ] Set final version `1.1.0`, regenerate notices, run required checks, merge version-bump PR, and confirm `main` is green.
- [ ] Push `v1.1.0` from final `main`; the tag workflow MUST rerun the full gate, require an existing verified passing `v1.1.0-rc.N` prerelease, and publish a non-prerelease GitHub Release with the same six-executable asset contract/attestations.
- [ ] Verify published final assets/checksums/attestations/signatures/SBOM/notices/migration notes/known limitations reflect final state; re-run documented single-executable install commands on supported targets.
- [ ] Update `docs/phase-4-report.md`, `docs/roadmap.md`, and `AGENTS.md`; confirm zero open release-blocking bugs and every Phase 4 MUST requirement has evidence.


## V1.2 / Phase 5 VS Code extension additions

Complete these in addition to the existing V1.1 gates for each `v1.2.0-rc.N` and final `v1.2.0`:

- [ ] `docs/adr/0004-vscode-extension-distribution.md` records the Phase 5 decisions (six per-target bundled VSIXs, GitHub Releases only, `gotmpl` language, workspace-association `.html` opt-in, minimal settings + `.json` schema, VS Code `^1.91.0` floor/current stable `1.148.0`, single-root/remote best-effort, restart on settings changes).
- [ ] Set version `1.2.0-rc.N`/`1.2.0` with `npm run version:set -- <version>` (updates `packages/vscode/package.json` and lockfile), regenerate notices, and verify `check:licenses`/`check:notices`/`check:security` include extension components and `vscode-languageclient`/transitive deps (including BlueOak-1.0.0 notices).
- [ ] Run `npm run build`, `npm run test:all`, `npm run test:vscode`, `npm run test:pack`, and `npm run perf:measure`; confirm extension unit tests, schema/grammar validation, workflow/release tests, and existing Phase 1–4 suites pass.
- [ ] Build canonical native executables on all six targets and package matching VSIXs (`node --no-warnings scripts/pack-vscode.mjs --target <label>`); verify `npm run verify:vsix -- --target <label>` and canonical executable byte equality/hash, target metadata, extension manifest/contributions, license/notices/schema/grammar, secret scanning, Unix executable mode/bootstrap, and macOS signature checks (`codesign --verify --strict`) before release.
- [ ] On non-macOS development hosts use `npm run pack:vscode:dev` / `npm run test:release` (development-only unsigned-Darwin path) for metadata dry-runs only; confirm release finalization rejects `unsignedDarwin=true` artifacts and release workflow never passes `--allow-unsigned-darwin`.
- [ ] Run VS Code integration tests (`npm run test:vscode:integration -- --vscode-version 1.91.0` and `1.148.0` with matching canonical VSIXs, using `xvfb-run -a` on Linux CI) verifying CLI install/reinstall/uninstall, activation, language contribution, completion/hover/definition/symbols, parse diagnostics, formatting no-op default and opt-in via live `.gohtml-lsp.json` reload, `.html` workspace-association opt-in, commands/setup report, settings restart, helper cache, and no external Node/npm in the server environment.
- [ ] Run six-target canonical VSIX clean-install/VS Code smoke before publication with Go 1.25–1.27/gopls present; verify checksums/attestations cover all six executables + six VSIXs + SBOM + notices and no Marketplace/Open VSX/tarball/npm-install jobs or assets exist.
- [ ] Confirm release notes include VS Code VSIX asset links/manual install commands/no-Marketplace statement/VS Code compatibility and `.html` opt-in guidance; verify `docs/vscode.md`, README/install/configuration/usage/troubleshooting/compatibility/known-limitations/issue templates, `AGENTS.md`, `docs/roadmap.md`, and `docs/phase-5-report.md` are consistent and links resolve.
