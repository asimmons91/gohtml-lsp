# Release Checklist — V1

This checklist is gate-driven; there is no fixed release date or soak duration. Complete every applicable item for each `v1.0.0-rc.N` candidate and the final `v1.0.0` release, and record evidence in `docs/phase-3-report.md`.

## Pre-tag / pre-RC

- [ ] `main` CI is green, including the full test suite on Linux/macOS/Windows, Go 1.25–1.27, Neovim 0.11–0.13, Node 26 minimum/latest, platform builds, release dry-run, and clean-install matrix.
- [ ] Confirm the release version and tag: `v1.0.0-rc.N` for a candidate or `v1.0.0` for final. The tag version MUST match every workspace/package manifest and `package-lock.json`.
- [ ] Set the version with `npm run version:set -- <version>` and regenerate third-party notices (`npm run generate:notices`); commit the version/notices update.
- [ ] Run `npm run check:licenses`, `npm run check:notices`, `npm run check:security`, `npm run test:all`, `npm run test:release`, and `npm run perf:measure`; record results and performance numbers.
- [ ] Run the clean-install fallback/degradation checks: matching helper installed, `go -C gohelper install ./cmd/gohtml-go-helper` + `GOHTML_HELPER_BIN`, and packaged-helper-absent/unsupported-platform degradation (HTML/CSS/TS/template syntax still works and health reports clear warnings).
- [ ] Open/merge the version-bump PR through the repository review workflow; confirm `main` is green after merge.
- [ ] Confirm the tag does not already exist and no GitHub Release exists for it (the workflow rejects duplicate/overwritten releases).

## Release candidate tag and gate

- [ ] Push the tag from a commit on `main`: `git tag v1.0.0-rc.N <main-sha> && git push origin v1.0.0-rc.N`.
- [ ] Confirm the tag workflow validated the tag against `main` ancestry and manifests, ran the full reusable CI gate (including corpus scan and performance measurement), packed the seven tarballs, validated checksums/SBOM/notices/release notes, and ran clean installs + packaged-helper/fallback/degradation coverage + headless Neovim smoke on all six OS/arch targets.
- [ ] Confirm attestations were generated for every release asset and the GitHub Release is marked **prerelease**.
- [ ] Confirm the publishing job downloaded the published release assets and verified their checksums and attestations.
- [ ] Download the published assets into a clean directory and verify:
  - [ ] `sha256sum -c SHA256SUMS` (or SHA-256 equivalent) passes.
  - [ ] `gh attestation verify <asset> --repo <owner>/<repo> --signer-workflow <owner>/<repo>/.github/workflows/release.yml --source-ref refs/tags/<tag>` succeeds for release assets.
  - [ ] All seven tarballs, `SHA256SUMS`, `gohtml-lsp-<version>.cdx.json`, and `THIRD_PARTY_NOTICES.md` are present and named for the tag version.
  - [ ] SBOM parses as CycloneDX 1.5 JSON and includes the server, six helper packages, npm runtime dependencies, Go modules, and escaping-fork attribution.
  - [ ] Release notes include summary/changes, migration/breaking notes, install commands/asset links, compatibility matrix summary, known limitations, checksum/attestation instructions, and SBOM/notices links.
- [ ] Run `npm run corpus:scan` against the frozen corpus revisions and record results against the Phase 2 baseline (no new diagnostics/false positives).

## RC soak and corpus freeze

- [ ] Freeze the corpus manifest and pinned checkouts at the recorded revisions for the candidate; do not add or mutate corpus projects without a new RC gate.
- [ ] Triage all issues reported against the RC. Zero release-blocking bugs may remain open before final release. Release-blocking categories:
  - crashes, hangs, or data loss;
  - unsafe source-map/edit corruption, template/user-code execution, or security vulnerability;
  - missing/corrupt release artifact, checksum/attestation failure, or release-workflow overwrite;
  - clean-install failure on a supported OS/arch/toolchain;
  - regression of any Phase 1/2 MUST requirement, including false diagnostics on the frozen corpus.
- [ ] Document non-blocking known limitations in `docs/known-limitations.md` and release notes.
- [ ] Record RC tag/commit, asset checksums, clean-install/CI results, corpus results, license/SBOM results, and triage outcome in `docs/phase-3-report.md`.

## Final `v1.0.0` release

- [ ] Set the final version `1.0.0`, regenerate notices, run required checks, merge the version-bump PR, and confirm `main` is green.
- [ ] Push `v1.0.0` from the final `main` commit. The tag workflow MUST rerun the full gate and publish a non-prerelease GitHub Release with the same asset contract and attestations.
- [ ] The final `v1.0.0` tag repeated the full RC gate on the final tagged commit (including frozen-corpus and performance gates), and the evidence is recorded for the final release. The final tag workflow MUST refuse to publish if no passing `v1.0.0-rc.N` prerelease exists.
- [ ] Verify the published final assets, checksums, attestations, SBOM, notices, compatibility matrix, migration notes, and release notes reflect the final state.
- [ ] Re-run the documented clean-install commands from the release page on supported platforms (CI evidence plus any manual verification recorded in the report).
- [ ] Update `docs/phase-3-report.md`, `docs/roadmap.md`, and `AGENTS.md`; confirm no open release-blocking bugs and all Phase 3 MUST requirements have evidence.
