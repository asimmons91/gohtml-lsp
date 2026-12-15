# Phase 3 Requirements — V1 Release Hardening

- **Status:** Implemented — release-hardening tooling/docs complete; RC/final release validation pending
- **Date:** 2026-12-15
- **Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 2 baseline:** [Phase 2 Requirements](phase-2-requirements.md) and [Phase 2 Report](phase-2-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Purpose

Phase 3 turns the Phase 2 V1 feature-complete baseline into a clean, supportable **V1 (`1.0.0`)** release. It finalizes release distribution, publishes the compatibility matrix and installation documentation, completes the internal license/security audit and SBOM, runs release candidates against a frozen corpus, and validates clean installs from release artifacts on every supported platform and toolchain combination.

Phase 3 is release hardening only. It does not add feature scope or relitigate Phase 1/2 architecture decisions. Public npm registry publishing, a Mason registry package, and an upstream nvim-lspconfig contribution are explicitly deferred beyond V1; V1 is distributed from GitHub Releases with manual Neovim setup and the existing `go install` fallback.

**Requirement language:** **MUST** = required for the Phase 3 V1 release exit gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional.

## 2. Decisions carried into Phase 3

| Area | Phase 3 decision |
|---|---|
| Distribution | **GitHub Releases only for V1.** Release assets are installable npm-format tarballs attached to GitHub Releases. No public npm publish, no Mason registry package, and no upstream nvim-lspconfig entry in Phase 3. |
| Package naming | Keep `@gohtml/language-server` with CLI `gohtml-lsp`, and `@gohtml/helper-<platform>-<arch>` for the six helper packages. Do not rename or unscoped the packages for V1. |
| Versioning and release candidates | Tag-driven SemVer: one or more `v1.0.0-rc.N` GitHub prereleases, then final `v1.0.0`. Package versions, optional dependency versions, CLI output, asset names, and tags MUST stay in lockstep. |
| Release integrity | Publish a SHA-256 checksum manifest for every release asset and GitHub build provenance attestations for assets built by the release workflow. There is no npm registry provenance because there is no npm publish. |
| Neovim setup | **Docs-only for V1.** Document manual `packages/nvim` runtimepath setup with `require('gohtml').setup(...)`, plus manual `vim.lsp` configuration and `:checkhealth gohtml_lsp`. Do not claim official Mason or nvim-lspconfig support. |
| Compatibility policy | Linux, macOS, and Windows on x64 and arm64; Node 26 LTS (`>=26.13.1 <27`); Go 1.25–1.27; Neovim 0.11–0.13 with pull diagnostics on 0.12+ and push fallback on 0.11. |
| Licensing and security | Internal license/NOTICE audit and SBOM publication are required for V1; no external legal-review gate. Fix audit findings or record accepted risks in the Phase 3 report. |
| Release gate | Publish release candidates, freeze the corpus for RC validation, validate clean installs on every supported platform/arch, and release `1.0.0` only with no release-blocking bugs. Gate-driven; no fixed release date. |
| Architecture | Model B+ and all Phase 1/2 behavior decisions remain locked: Node/TypeScript Volar server, native Go helper, gopls sibling for `.go` only, UTF-16 positions, and no template execution. |

## 3. Goals and non-goals

### 3.1 Goals

- A user on any supported OS/arch can download the server and matching helper tarballs from a GitHub Release, verify their integrity, install them, and run the full V1 feature set from Neovim without relying on public `@gohtml/*` npm packages.
- Release artifacts are built from a tagged commit in CI, have consistent versions and metadata, include checksums, provenance attestations, SBOM, and license notices, and are verified before release.
- Installation, compatibility, migration, known-limitations, and support documentation matches the shipped behavior and explicitly describes the GitHub-Releases-only, manual-Neovim, and `go install` fallback paths.
- At least one release candidate passes the full frozen-corpus, compatibility, clean-install, and support gate before `1.0.0` is published.
- Internal license/security findings are resolved or documented, and no unmitigated high/critical runtime vulnerability or release artifact integrity gap remains.

### 3.2 Non-goals

- Public npm registry publishing, npm trusted-publishing/provenance, a Mason registry package, or an upstream nvim-lspconfig contribution for V1.
- New language features, new framework adapters, new protocol capabilities, or changes to locked architecture/behavior decisions from Phases 0–2.
- External legal certification, external penetration testing, or a paid third-party security audit.
- Automatic updater, telemetry, crash reporting, or remote support services.
- Platforms/architectures outside the six Phase 2 helper targets, or support claims outside the compatibility policy in Section 2.
- Executing Go templates, project functions, or user code in analyzers, tests, packaging, or release checks.

## 4. Entry criteria

- Phase 2 is merged on `main`, CI is green, and the Phase 2 report is the V1 feature-complete regression baseline.
- The workspace remains on the production layout with generated protocol types, six platform helper packages, the Neovim plugin, pinned corpus checkouts, and existing test/packaging scripts.
- Feature freeze is in effect: Phase 3 changes are limited to release tooling, packaging, documentation, compatibility coverage, bug fixes for release blockers, and release evidence. Any behavior change MUST include regression tests and be recorded in the Phase 3 report.
- Phase 1/2 defaults remain unchanged: formatting is opt-in/off by default, `.html` requires explicit project and plugin opt-in, pull diagnostics are capability-gated with push fallback, and `gopls` stays on `.go` files only.
- Release/distribution decisions in Section 2 are authoritative. Changing one requires updating this document, [roadmap.md](roadmap.md), and affected Phase 2/3 docs together.

## 5. Release layout and artifacts

Phase 3 adds release automation, verification, and documentation around the existing workspace:

```text
gohtml-lsp/
├── .github/
│   ├── workflows/ci.yml
│   ├── workflows/release.yml
│   └── ISSUE_TEMPLATE/            # bug report/support templates
├── packages/
│   ├── protocol/
│   ├── language-server/           # @gohtml/language-server / gohtml-lsp
│   ├── nvim/                      # manual runtimepath plugin
│   └── platform-*/                # six @gohtml/helper-<label> packages
├── gohelper/                      # native helper + isolated escaping fork
├── scripts/                       # CI, release packing, verification, SBOM/notices
├── docs/
│   ├── phase-3-requirements.md
│   ├── phase-3-report.md          # created at Phase 3 exit
│   ├── compatibility.md           # published support matrix
│   └── release-checklist.md       # tag/RC/final verification checklist
├── THIRD_PARTY_NOTICES.md         # runtime dependency/fork notices inventory
└── dist/                          # generated release artifacts, not committed
```

**Release asset contract (for version `<version>`, without leading `v`):**

- `gohtml-language-server-<version>.tgz` — platform-neutral compiled server package for `@gohtml/language-server` with CLI `gohtml-lsp`; MUST NOT bundle a host-specific helper binary.
- `gohtml-helper-linux-x64-<version>.tgz`, `gohtml-helper-linux-arm64-<version>.tgz`, `gohtml-helper-darwin-x64-<version>.tgz`, `gohtml-helper-darwin-arm64-<version>.tgz`, `gohtml-helper-win32-x64-<version>.tgz`, `gohtml-helper-win32-arm64-<version>.tgz` — matching `@gohtml/helper-<label>` packages containing the native helper executable for each target.
- `SHA256SUMS` — checksums covering every release tarball and attached release evidence file (SBOM/notices).
- `<sbom-file>.json` — SPDX or CycloneDX JSON SBOM for the release (Section 6.5).
- `THIRD_PARTY_NOTICES.md` (repository file and attached release copy or equivalent referenced asset) — runtime dependency/fork license notices.

Release assets MUST be generated by the release workflow from the tagged commit, not manually. The local `npm run pack:preview` path remains a developer preview for the host platform and MUST NOT be presented as the release install path.

## 6. Functional requirements

### 6.1 Release workflow, artifacts, and integrity

| ID | Requirement | Acceptance |
|---|---|---|
| **REL1** | A tag-driven GitHub Actions release workflow MUST build from a clean checkout of the tagged commit on `main`, run `npm ci`, build the server and protocol, cross-build all six Go helper targets, and pack the seven tarballs in the Section 5 asset contract. | Workflow/dry-run test produces all seven tarballs with expected names from a release tag; a mismatched or non-`main` tag fails before packaging/publishing. |
| **REL2** | The server tarball MUST be platform-neutral: compiled server JS, package metadata, README, and required license/notice files only, with no platform helper binary. Each helper tarball MUST contain the native executable at the package's `bin/` path, preserve executable mode on Unix, and carry the correct `name`, `version`, `os`, and `cpu` metadata for its target. | Artifact inspection test verifies file allowlists, absence of helper binaries in the server tarball, executable bits, and all six helper manifests. |
| **REL3** | Release-tag version `X.Y.Z[-rc.N]` MUST match the version of the server, all six helper packages, root/protocol packaging metadata where applicable, `optionalDependencies` entries, CLI `--version` (`gohtml-lsp X.Y.Z[-rc.N]`), asset filenames, and release notes. Any mismatch MUST fail the release workflow before publishing. | Version-consistency unit/workflow test succeeds for matching version and fails for a deliberately mismatched manifest/tag. |
| **REL4** | The release workflow MUST generate `SHA256SUMS` after all artifacts are built, generate GitHub build provenance attestations for every release asset using GitHub Actions OIDC, mark `v1.0.0-rc.N` tags as GitHub prereleases, and publish `v1.0.0` only after the RC gate. Publishing MUST use only release-workflow permissions and MUST NOT invoke `npm publish` or require a long-lived npm token. | Release workflow contains no npm publish step; a tagged RC produces a prerelease with checksums and verifiable attestations; final release is non-prerelease and carries the same integrity evidence. |
| **REL5** | A release packaging/verification command path (`npm run pack:release` and `npm run test:release`, or equivalent documented scripts) MUST build and validate the seven tarballs, checksums, SBOM/notices, version metadata, package contents, and local-tarball install without requiring any `@gohtml/*` package from the npm registry. It MUST run in CI on pull requests/main as a release dry-run and in the tag workflow before publication. | Commands pass in CI; tests reject a tampered/missing asset, bad checksum, missing helper target, wrong package metadata, or a bundled helper in the server tarball. |
| **REL6** | Release artifacts MUST exclude development/test files, corpus checkouts, source maps for non-shipped sources, secrets, and other non-runtime content; repository/build scripts MUST use explicit package `files` allowlists. | Artifact inspection test checks packed file lists and scans for disallowed paths/secret-like content. |

### 6.2 Installation, Neovim setup, and degradation

| ID | Requirement | Acceptance |
|---|---|---|
| **INS1** | Installation documentation MUST document the GitHub-Releases-only install path for Linux, macOS, and Windows on x64/arm64: download the server tarball and matching helper tarball for the target, verify `SHA256SUMS` (and attestations where supported), install both local tarballs with npm, and expose/run `gohtml-lsp` or the installed server script. Docs MUST state that public npm, Mason registry packages, and upstream nvim-lspconfig support are not provided for V1, and MUST NOT contain unpublished npm/Mason install commands presented as working. | Documentation commands match the asset contract and are executed in the clean-install matrix; doc check rejects claims of public npm/Mason/lspconfig availability. |
| **INS2** | Neovim documentation MUST provide manual setup via the repository `packages/nvim` runtimepath/plugin and `require('gohtml').setup({...})`, including how to set `cmd` to the installed server, configure `helper_path`/`GOHTML_HELPER_BIN` when needed, keep `.html` opt-in, run `:checkhealth gohtml_lsp`, and keep gopls off template filetypes while retaining it for `.go` files. The plugin MUST preserve one client per buffer, capability-gated pull/push diagnostics, opt-in formatting, and no format-on-save. | Headless Neovim tests on supported versions cover manual setup, commands, health, `cmd` path, one-client/no-gopls, and opt-in `.html`/formatting; docs match tested setup. |
| **INS3** | Documentation MUST keep the `go install` fallback: install `gohtml-go-helper` from a release source archive or repository checkout with `go -C gohelper install ./cmd/gohtml-go-helper`, and select it with `helper.path` or `GOHTML_HELPER_BIN`. Helper discovery order MUST remain `helper.path` > `GOHTML_HELPER_BIN` > packaged platform helper > `PATH`; missing, mismatched, or unsupported-platform helper MUST leave HTML/CSS/TypeScript/template syntax working and surface actionable diagnostics/health warnings. | Discovery/degradation tests and clean-install tests cover packaged helper, explicit `go install` fallback, missing helper, and an unsupported-platform install without failing server startup. |
| **INS4** | `:checkhealth gohtml_lsp` MUST report supported-environment checks against the Section 2 policy: Neovim version (`0.11+`), Node version (`26.13.1+` in the 26.x line), Go toolchain presence/version (`1.25+`, warning when outside the pinned `1.25–1.27` range), gopls presence as a separate warning, installed server command, packaged/configured helper path and handshake/escaping-fork version, and applicable config/project checks. Unsupported versions MUST produce actionable warning/error text rather than silent degradation. | Health tests simulate supported/minimum/unsupported Node, Go, Neovim, missing gopls/helper, helper version/handshake failure, and rendered health output. |
| **INS5** | Installation/migration notes MUST explain how to move from the Phase 1/2 local `npm run pack:preview` tarball workflow to GitHub Release tarballs, including the version change from `0.1.0` to `1.0.0`, removed assumptions about a public `@gohtml/*` registry package, manual Neovim setup, and preserved config schema/precedence and feature defaults. | Docs review/acceptance confirms migration steps; no contradicted install or config claims remain in READMEs or roadmap. |

### 6.3 Compatibility and regression gates

| ID | Requirement | Acceptance |
|---|---|---|
| **COMP1** | The V1 compatibility matrix MUST be published and enforced exactly: OS/arch `linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`; Node 26 LTS `>=26.13.1 <27`; Go 1.25–1.27 (with escaping-fork behavior pinned to Go 1.25–1.27); Neovim 0.11–0.13 with pull diagnostics on 0.12+ and push fallback on 0.11; gopls installed separately for `.go` files. | `docs/compatibility.md` matches CI matrices, package `engines`/metadata, and health checks; release report records tested versions/dates. |
| **COMP2** | CI MUST run the full regression suite on Linux, macOS, and Windows with pinned Node 26.13.1, Go 1.27.4, and Neovim 0.13.0; MUST run Go compatibility on 1.25.x, 1.26.x, and 1.27.x; MUST run Neovim compatibility on 0.11.x, 0.12.x, and 0.13.x (pull/push transport parity included); and MUST test the minimum and latest available Node 26.x LTS on at least Linux. Platform builds may run on Linux but MUST cross-build and metadata-verify all six helper targets. | CI workflow contains the stated matrices and all jobs pass on main and release tags. |
| **COMP3** | Phase 3 MUST preserve all Phase 1/2 functional, fuzz/property, differential escaping, LSP conformance, headless Neovim, performance, and corpus gates. No regression of the Phase 2 latency/memory budgets, zero-false-positive frozen-corpus diagnostics, or locked architecture/routing rules is allowed. | Existing suites and `npm run perf:measure` pass; frozen-corpus scan records no new diagnostics/false positives; release report compares against Phase 2 baseline. |
| **COMP4** | The release workflow MUST run clean-install validation from scratch on every supported OS/arch target using the release tarballs: install Node 26.x/Go 1.27.x/Neovim 0.13.x in a clean environment, verify checksums/attestations, install server + matching helper tarballs without published `@gohtml/*` packages, run `gohtml-lsp --version`, start the server, verify semantic completion/navigation/diagnostics through a headless Neovim smoke test, and verify `:checkhealth`. Supported toolchain minor boundaries (Go 1.25–1.27, Neovim 0.11–0.13, Node min/latest 26.x) MUST be covered by CI compatibility jobs; where a hosted runner is unavailable for an OS/arch target, the documented manual clean-install evidence MUST be recorded in `docs/phase-3-report.md`. | Clean-install CI jobs and/or recorded platform evidence pass for all six targets; failures block release. |

### 6.4 Release candidates, corpus freeze, and release blockers

| ID | Requirement | Acceptance |
|---|---|---|
| **RC1** | Version tags MUST follow SemVer with optional `-rc.N`: `v1.0.0-rc.N` for prerelease candidates and `v1.0.0` for final V1. Published tags/releases are immutable; the workflow MUST refuse to overwrite an existing tag/release asset and MUST require a new RC tag after any code/artifact change. | Workflow tests reject version/tag mismatch, duplicate tag publication, and overwriting an existing release asset. |
| **RC2** | At least one `v1.0.0-rc.N` MUST pass the full release gate before `v1.0.0`: complete CI on all supported OS/toolchain matrices, release artifact/checksum/attestation validation, clean-install matrix, frozen-corpus scan, performance measurement, headless Neovim compatibility smoke, license/SBOM checks, and the release checklist. Final `v1.0.0` MUST repeat the full RC gate on the final tagged commit (including frozen-corpus and performance gates) and record the evidence; a release is blocked if no passing `v1.0.0-rc.N` prerelease exists. | `docs/phase-3-report.md` records RC tag/commit/asset checksums and gate results; final tag workflow enforces an existing RC prerelease and reruns the full gate. |
| **RC3** | For each RC, the corpus manifest and checkouts MUST be frozen at the recorded pinned revisions for release validation (`npm run corpus:scan`); no corpus mutation/addition is allowed without a new RC gate. Issues reported against the RC MUST be triaged before `1.0.0`. | Phase 3 report records frozen corpus manifest/results and triage summary; `corpus/results.json` is reproduced from the frozen checkouts. |
| **RC4** | Release-blocking bugs are: crashes/hangs/data loss, unsafe source-map/edit corruption, template/user-code execution or security vulnerability, release artifact checksum/attestation failure, clean-install failure on a supported target, or a regression violating any Phase 1/2 MUST requirement (including false diagnostics on the frozen corpus). Non-blocking known limitations MUST be documented in release notes; zero release-blocking bugs may remain open at final release. | Release checklist/issue triage records zero open release blockers; release notes list known limitations and compatibility caveats. |

### 6.5 Licensing, security, and SBOM

| ID | Requirement | Acceptance |
|---|---|---|
| **LIC1** | Complete an internal license audit of shipped runtime npm dependencies, Go modules, the isolated Go-stdlib-derived escaping fork, and any shipped web data/assets. Produce `THIRD_PARTY_NOTICES.md` with package/source names, versions, licenses, and required attribution; preserve `gohelper/internal/escape/LICENSE` and `NOTICE` in the repository and release notices. The project remains MIT-licensed and MUST NOT ship GPL/AGPL/SSPL-incompatible runtime code; any non-permissive data/license issue MUST be resolved or documented as an accepted release blocker/limitation. | Audit checklist and automated license inventory check pass; notices cover all shipped runtime dependencies and fork attribution; no unreviewed incompatible license in release artifacts. |
| **LIC2** | Generate a machine-readable SBOM in SPDX 2.3 or CycloneDX 1.5+ JSON covering all shipped runtime npm packages (transitive) and Go module dependencies with versions and licenses; generate it from the lockfile/module metadata in CI, validate its schema/content against the release artifacts, and attach it to the GitHub Release (listed in `SHA256SUMS`). | SBOM validation test passes; SBOM attached to each RC/final release includes expected server/helper/runtime dependency inventory and no stale entries. |
| **SEC1** | Internal security review MUST verify and document: no template/project/user-code execution in analyzers/tests/release checks; untrusted-workspace guidance (no project-local binaries by default, pinned TypeScript/Volar/tsserver); release artifacts contain no secrets or private data; lockfile/go.sum integrity checked in CI; no unmitigated high/critical runtime dependency vulnerability (run `npm audit --omit=dev` or equivalent and record any accepted risk). | Phase 3 report records review findings and remediation/risk acceptance; CI/check scripts pass; documentation publishes workspace-trust guidance. |
| **SEC2** | Release workflow MUST use least-privilege permissions, build from the tagged `main` commit with `npm ci`, use GitHub OIDC for provenance attestations, avoid long-lived publish tokens, and publish release assets atomically. Installation docs MUST explain checksum and attestation verification (when available) before install. | Workflow permission audit passes; release verification instructions are tested in clean-install docs; no secret/token is required for local install or verification. |

### 6.6 Documentation, release notes, and support

| ID | Requirement | Acceptance |
|---|---|---|
| **DOC1** | Publish/update the V1 documentation set: package/server README with GitHub-Releases-only installation, CLI usage, manual Neovim setup, `go install` fallback, gopls coexistence, configuration summary, and runtime requirements; `docs/compatibility.md` with the exact matrix and unsupported-environment behavior; migration notes from `0.1.0` local tarball preview; known limitations from Phase 2 plus any Phase 3 findings; explicit statement that npm/Mason/nvim-lspconfig packages are not published for V1. | Documentation review and install-command execution on the clean-install matrix pass; no stale/unpublished install instructions remain. |
| **DOC2** | Each RC and final GitHub Release MUST include release notes with: version/tag, summary of changes and bug fixes (including release-blocking fixes), breaking changes/migration notes, install commands/artifact links, compatibility matrix summary, known limitations, checksums/attestation verification instructions, and links to SBOM/notices. Release notes MUST reflect the final state of the PR/release. | Release notes fixture/checklist validation passes; final release notes accurately describe the shipped artifact set and known limitations. |
| **DOC3** | Add issue/support templates and a release checklist: a bug report template collecting OS/arch, Node/Go/Neovim/gopls versions, install method, minimal template/config, and logs/diagnostics; a feature request template; template chooser/contact links; and `docs/release-checklist.md` covering pre-tag checks, version bump, RC publication, corpus freeze/scan, artifact verification, clean-install matrix, license/SBOM checks, final `1.0.0` publication, and post-release verification. | Templates exist/render on GitHub; checklist covers all Section 7/8 gates and is completed for each RC/final release. |
| **DOC4** | At Phase 3 exit, write `docs/phase-3-report.md` recording: decisions/version/tags, release artifact names/checksums/attestations, CI and compatibility matrix evidence, clean-install results for all supported targets, frozen-corpus results, license/SBOM/security review findings, RC soak/triage summary, known limitations, and any accepted blockers/deviations. Update `docs/roadmap.md`, relevant docs/ADRs, and `AGENTS.md` so current state and commands match reality. | Report exists with evidence for every MUST requirement; roadmap/AGENTS/docs links and status are consistent and no contradictions remain. |

## 7. Testing and acceptance

### 7.1 Required commands

From the production workspace root (existing commands plus Phase 3 release commands; exact script names may be implemented as documented, with `pack:release`/`test:release` required outcomes):

- `npm ci`
- `npm run typecheck`
- `npm run test:go`
- `npm test`
- `npm run test:neovim`
- `npm run test:all`
- `npm run test:pack`
- `npm run pack:release` (build seven release tarballs, checksums, SBOM/notices for the current version)
- `npm run test:release` (validate release artifacts, metadata, checksums, allowlists, and local install)
- `npm run corpus:scan`
- `npm run perf:measure`
- `node scripts/build-platform-packages.mjs --all`
- `node scripts/verify-platform-builds.mjs`

CI MUST run the Phase 3 release dry-run checks on pull requests and `main`, and the full release gate on RC/final tags.

### 7.2 Test layers

- **Artifact/version tests:** tag/manifest/CLI/asset version consistency; seven-tarball structure; platform-neutral server tarball; helper executable/metadata checks for all six targets; `SHA256SUMS` verification; SBOM schema/content validation; license/notice presence; disallowed-file/secret scan.
- **Clean-install tests:** from a clean environment and release assets only on each supported OS/arch target, verify checksums/attestations, install server + matching helper tarball without published `@gohtml/*` packages, run CLI `--version`, start the server, and complete semantic completion/navigation/diagnostics/health smoke tests.
- **Fallback/degradation tests:** `go install` helper fallback; `helper.path`/`GOHTML_HELPER_BIN` precedence; missing/wrong-version helper or unsupported platform leaves HTML/CSS/TS/template syntax working with clear health diagnostics.
- **Compatibility tests:** Linux/macOS/Windows with pinned Node/Go/Neovim; Go 1.25/1.26/1.27; Neovim 0.11/0.12/0.13 pull/push diagnostics; Node 26 minimum/latest LTS.
- **Regression tests:** all Phase 1/2 unit, LSP, acceptance, fuzz/property, differential escaping, headless Neovim, performance, and corpus suites continue to pass with no Phase 2 budget or zero-false-positive regression.
- **Release-workflow tests:** mismatch/duplicate/non-main tags fail; RC tags publish prereleases; final tags require passing RC gate; assets are built from the tagged commit; checksums/attestations are generated; no npm publish step exists.
- **Documentation/support checks:** documented install commands work in clean-install matrix; directory links and referenced assets exist; issue templates render; release checklist is complete for each candidate.

### 7.3 Acceptance workflow

On each supported platform/arch combination from a clean environment using candidate release assets:

1. Download `gohtml-language-server-<version>.tgz`, the matching `gohtml-helper-<label>-<version>.tgz`, and integrity evidence.
2. Verify every asset against `SHA256SUMS` and verify provenance attestations where supported.
3. Install the server and matching helper tarballs with npm, configure Neovim manually with `require('gohtml').setup(...)`, and confirm `gohtml-lsp --version` matches the release.
4. Run a headless Neovim smoke test against the acceptance fixture/corpus covering completion, navigation, diagnostics, formatting opt-in, commands, one client/no gopls, and `:checkhealth gohtml_lsp`.
5. Repeat with the packaged helper absent and the `go install` helper fallback configured; verify degraded behavior is clear and core features still work.
6. Run the frozen-corpus scan and record diagnostics/performance against the Phase 2 baseline.
7. Verify license/SBOM/notices, release notes, known limitations, and artifact integrity; record results in `docs/phase-3-report.md`.

## 8. Phase 3 exit gate (V1 release)

All MUST requirements pass, and:

- GitHub Release `v1.0.0` is published from `main` with the server tarball, all six helper tarballs, `SHA256SUMS`, SBOM, notices, and build provenance attestations; no public npm/Mason/nvim-lspconfig publication is claimed or required.
- At least one `v1.0.0-rc.N` passed the full gate with a frozen corpus; final `v1.0.0` artifacts match the validated RC or repeat the full gate, and zero release-blocking bugs remain open.
- Clean install from scratch works on every supported OS/arch target and supported toolchain boundary in the compatibility matrix; install, migration, `go install` fallback, health, and gopls coexistence docs are verified.
- Full Phase 1/2 regression, fuzz/differential, Neovim, performance, and frozen-corpus checks pass with no latent release blockers.
- Internal license audit and SBOM are complete; notices and escaping-fork attribution are published; no unmitigated high/critical runtime vulnerability remains, and workspace-trust/security guidance is documented.
- Release notes, known limitations, compatibility matrix, migration notes, issue/support templates, release checklist, and `docs/phase-3-report.md` are published and accurate; roadmap/AGENTS/doc links are updated.
- No feature-scope creep or relitigation of locked Phase 0–2 decisions occurred without explicit documented approval.

## 9. Phase 3 artifacts

- Release workflow (`.github/workflows/release.yml`) and updated CI with release dry-run, compatibility, artifact, and clean-install checks.
- Release packaging/verification/SBOM scripts producing the seven-tarball asset contract, checksums, attestations, and release evidence.
- `docs/phase-3-report.md` with complete RC/final release evidence, decisions, deviations, and known limitations.
- `docs/compatibility.md`, `docs/release-checklist.md`, updated `packages/language-server/README.md`, `THIRD_PARTY_NOTICES.md`, and issue/support templates.
- GitHub Release assets for `v1.0.0-rc.N` and `v1.0.0`: server tarball, six helper tarballs, `SHA256SUMS`, SBOM, notices, and provenance attestations (generated, not committed).
- Updated `docs/roadmap.md`, `docs/phase-2-report.md`, and `AGENTS.md` so current state, commands, and Phase 3 links remain consistent.
