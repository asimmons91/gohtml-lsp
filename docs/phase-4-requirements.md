# Phase 4 Requirements — V1.1 Single-Binary Distribution

- **Status:** Implemented — single-binary packaging/verification/docs complete; six-target canonical CI and RC/final release validation pending. SPK1 comparative-prototype measurements for rejected candidates are recorded as an accepted evaluation-only scope deviation in ADR-0003/report per the project-owner packaging decision (official Node 26 SEA selected).
- **Date:** 2026-12-15
- **Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 3 baseline:** [Phase 3 Requirements](phase-3-requirements.md) and [Phase 3 Report](phase-3-report.md)
- **Feature baseline:** [Phase 2 Requirements](phase-2-requirements.md) and [Phase 2 Report](phase-2-report.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Purpose

Phase 4 is the **V1.1 distribution phase**. It replaces the V1 tarball-and-Node installation path with **one self-contained executable per supported OS/arch** that embeds the stock Node 26 LTS runtime, the compiled Volar/TypeScript server and its runtime assets, the matching native Go helper, and the `packages/nvim` plugin files.

An end user downloads one executable for their platform, extracts the embedded Neovim plugin with a CLI command, and configures Neovim to run the executable directly. They do not install Node/npm, download a separate helper tarball/package, or run `npm install` for the server. End users are assumed to already have **Go 1.25–1.27** and **`gopls`** installed for regular `.go` tooling, consistent with the existing product contract.

Phase 4 changes packaging and distribution only. The internal Model B+ architecture remains locked: a Node/TypeScript Volar server owns template buffers and embedded web languages, a native Go helper owns template/Go semantics, and `gopls` remains a separate sibling for `.go` files.

**Requirement language:** **MUST** = required for the Phase 4 V1.1 release gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional.

## 2. Decisions carried into Phase 4

| Area | Phase 4 decision |
|---|---|
| Phase placement and version | Phase 4 follows the V1 (Phase 3) release and delivers **V1.1** (`v1.1.0-rc.N` candidates then `v1.1.0`). Phase 3 remains the V1 tarball-distribution baseline. |
| Distribution model | **Replace tarballs in V1.1.** V1.1 release assets are six standalone executables plus `SHA256SUMS`, SBOM, third-party notices, and release notes. Server/helper npm tarballs, the `npm install` install path, and helper tarball downloads are retired in V1.1. |
| Packaging technology | **Spike then choose a stock-Node SEA approach.** Compare `@yao-pkg/pkg --sea`, official Node 26 SEA + `postject`, and a Go launcher stub embedding stock Node 26; select one via a recorded spike/ADR before implementation. The shipping executable MUST use unmodified stock Node 26 LTS binaries (no patched Node runtime fork). |
| Embedded payload | Each executable embeds its target's stock Node 26 runtime, compiled server JS + runtime dependencies/TypeScript assets, matching native Go helper binary, and the `packages/nvim` plugin tree. |
| Go helper | The matching target helper is embedded and extracted at runtime to a user cache directory before spawning; there is no separate helper download. Discovery order remains `helper.path` > `GOHTML_HELPER_BIN` > embedded extracted helper > `PATH`. |
| Neovim plugin | Plugin files are embedded in the executable. A CLI command (`--extract-plugin <dir>`) extracts the plugin for manual `runtimepath` setup; the executable does not modify Neovim configuration automatically. |
| End-user prerequisites | The end user needs no Node/npm install and no helper package. They are assumed to have **Go 1.25–1.27** and **`gopls`** installed for regular `.go` tooling; missing/unsupported Go tooling degrades with clear health diagnostics as in V1. |
| Platform matrix | Same six targets: Linux, macOS, and Windows on x64 and arm64 using official glibc Linux / macOS / Windows Node 26 binaries. Alpine/musl is out of scope. |
| Release integrity and signing | macOS executables/embedded Mach-O payloads are ad-hoc code-signed and verified; Windows unsigned builds document SmartScreen guidance; Linux preserves executable mode. Paid Apple notarization/Windows Authenticode certificates are not a release gate. `SHA256SUMS`, GitHub OIDC build provenance attestations, CycloneDX SBOM, and notices remain required. |
| Architecture and behavior | Model B+ and all Phase 1/2 behavior/configuration decisions remain unchanged. No template execution, no gopls spawning/proxying, UTF-16 positions, and existing config/default/formatting/diagnostic semantics are preserved. |

## 3. Goals and non-goals

### 3.1 Goals

- A user on any supported OS/arch downloads one executable (plus optional integrity/SBOM metadata), extracts the embedded Neovim plugin, and gets the complete V1 feature set with no Node/npm or separate helper installation.
- Stock Node 26 runtime, server dependencies/TypeScript assets, target-specific Go helper, and Neovim plugin are embedded in each executable, with no runtime network download or external `@gohtml/*` package requirement.
- The helper extraction cache and plugin extraction command are safe, idempotent, version/hash-aware, and work from read-only install locations and across concurrent invocations.
- V1.1 release automation builds, verifies, attests, signs (where applicable), and publishes six executables replacing tarballs, with clean-install/smoke evidence on every target.
- All Phase 1–3 functional, compatibility, performance, corpus, diagnostics, and security/regression guarantees remain intact.

### 3.2 Non-goals

- A pure-Go rewrite of the Volar/TypeScript server, replacing Volar, or making the executable a single Go binary in the literal language sense; the Node runtime remains embedded.
- A single binary that runs across all OS/architectures; V1.1 ships one executable per supported target.
- Bundling the Go toolchain or `gopls`; end users keep Go 1.25–1.27 and `gopls` installed for regular Go tooling.
- Alpine/musl, BSD, 32-bit, or non-x64/arm64 targets.
- Public npm publishing, Mason registry packages, upstream nvim-lspconfig packages, auto-updating, telemetry, or automatic editing of the user's Neovim config.
- Paid Apple Developer ID notarization or Windows Authenticode certificates as a blocking gate.
- New language features, new framework adapters, or relitigating locked Phase 0–3 behavior/architecture decisions.

## 4. Entry criteria

- Phase 3 V1 release is complete with its release evidence/report baseline; Phase 4 starts from a known V1 release commit/tag and preserves its source-build/test workflow.
- The Phase 4 packaging spike has been completed and its selected approach recorded in an ADR (see `SPK1`/`DOC3`) before production packaging implementation is merged.
- Official Node 26 LTS runtime binaries for all six targets are pinned to an exact version (currently compatible with the Node 26.13.1 floor), downloaded from official Node releases, and checksum-verified in CI.
- Go 1.25–1.27 helper binaries and existing Phase 3 Go/gopls compatibility assumptions remain the test baseline; all previous tests/corpus/performance checks remain green.
- Feature freeze applies to language behavior: Phase 4 changes are packaging, runtime embedding/extraction, CLI plugin extraction, release automation, signing, SBOM/notices, CI, and documentation. Any behavior change must be a release-blocking bugfix with regression tests.

## 5. Packaging layout and release artifacts

Phase 4 adds binary packaging, asset bundling, extraction, and verification around the existing workspace:

```text
gohtml-lsp/
├── docs/
│   ├── phase-4-requirements.md
│   ├── phase-4-report.md          # created at Phase 4 exit
│   └── adr/0003-single-binary-distribution.md
├── scripts/
│   ├── pack-binary.mjs            # build six executables + release metadata
│   ├── verify-binary.ts           # artifact/clean-install/no-Node verification
│   └── ...                        # embedded asset/helper/plugin/cache/signing helpers
├── packages/
│   ├── language-server/           # CLI gains plugin extraction; runtime asset layout
│   ├── nvim/                      # embedded plugin tree
│   └── protocol/
├── gohelper/                      # six native helper binaries embedded per target
└── dist/                          # generated binaries/checksums/SBOM/notices, not committed
```

**V1.1 release asset contract (version `<version>`, e.g. `1.1.0` or `1.1.0-rc.1`):**

- `gohtml-lsp-<version>-linux-x64`
- `gohtml-lsp-<version>-linux-arm64`
- `gohtml-lsp-<version>-darwin-x64`
- `gohtml-lsp-<version>-darwin-arm64`
- `gohtml-lsp-<version>-win32-x64.exe`
- `gohtml-lsp-<version>-win32-arm64.exe`
- `SHA256SUMS` — checksums covering all six executables, the SBOM, and third-party notices.
- `gohtml-lsp-<version>.cdx.json` — CycloneDX 1.5 JSON SBOM including the embedded Node runtime, runtime npm dependencies, Go modules/helper, and plugin assets.
- `THIRD_PARTY_NOTICES.md` — MIT project license, embedded Node.js runtime license/third-party notices, runtime npm dependency texts/attributions, Go modules, escaping fork BSD attribution, and plugin notices.
- Release notes (`RELEASE_NOTES.md` generated from the template; published as the GitHub Release body, not uploaded as an asset).

**Executable payload contract:**

- Exact matching stock Node 26 runtime binary for the target.
- Compiled server entry and all runtime JS dependencies/assets required by Volar, HTML/CSS/TypeScript services, TypeScript SDK (`typescript.js`, lib `.d.ts`, localized diagnostics), and optional Prettier behavior.
- Matching target `gohtml-go-helper`/`gohtml-go-helper.exe` binary.
- Complete `packages/nvim` plugin tree (Lua plugin, health module, filetype plugin, docs/readme snippets needed by extraction).
- Version/packaging metadata sufficient for `--version`, `--extract-plugin`, helper cache keying, and notices/SBOM consistency.

No tarballs, `node_modules` dependency on the user's filesystem, external helper download, or runtime network fetch are part of the V1.1 install path.

## 6. Functional requirements

### 6.1 Packaging spike and runtime baseline

| ID | Requirement | Acceptance |
|---|---|---|
| **SPK1** | Before production implementation, complete a packaging spike comparing (a) `@yao-pkg/pkg --sea`, (b) official Node 26 SEA + `postject`, and (c) a small Go launcher stub embedding stock Node 26. The spike MUST measure binary size, cold/warm startup, helper extraction/cache behavior, plugin/asset embedding, LSP/Neovim smoke correctness, cross-target build feasibility, and macOS/Windows signing implications on the same fixture. Select one approach and record the comparison, measurements, risks, and decision in `docs/adr/0003-single-binary-distribution.md` and the Phase 4 report. The selected production runtime MUST be unmodified stock Node 26 LTS (no patched Node fork). | Spike proof produces runnable prototype(s), comparison table, recorded ADR decision, and a stated rationale that satisfies all Phase 4 requirements; no production packaging is merged before the ADR is accepted. |
| **SPK2** | All build inputs MUST be pinned and reproducible from the tagged commit: exact Node 26 LTS official binary version per target, exact pkg/SEA/postject/tool versions, npm lockfile, Go module lock (`go.sum`), and helper protocol version. Official Node archive/binaries MUST be checksum-verified during build. Executable metadata/version MUST match the release tag and app version. | CI build downloads/verifies pinned Node binaries and tool versions; rebuild from the same commit/tag yields the same version/contents; mismatched hashes/versions fail the build. |
| **SPK3** | Packaging MUST support building all six target executables in CI from clean checkouts and MUST NOT commit generated binaries. Each target executable MUST contain only its own platform/arch Node runtime and helper binary (no host contamination or universal fallback payload). | CI produces six target binaries with inspected embedded Node/helper identity; cross-target build matrix passes; generated outputs are ignored/uncommitted. |

### 6.2 Self-contained executable payload and behavior

| ID | Requirement | Acceptance |
|---|---|---|
| **EXE1** | Produce exactly the six asset-contract executables with correct names, file modes (Unix executable; Windows `.exe`), target labels, and version. Each embedded runtime MUST be the pinned stock Node 26 binary for that target, each helper MUST match that target, and each executable MUST behave as target-specific (no cross-target runtime/helper content). | Artifact inspection lists/extracts embedded payload for all six binaries, verifies names, modes, Node version/hash, helper target/hash, plugin files, and version metadata. |
| **EXE2** | Every executable MUST run with **no Node/npm installation and no helper tarball/package or external `@gohtml/*` package** on the user machine. `--version`, `--help`, `--stdio`, LSP initialize/requests, and `--extract-plugin` MUST work when `node`/`npm` are absent from `PATH`, `NODE_PATH`/`GOHTML_HELPER_BIN` are unset/empty, and the executable is moved to a clean directory. The executable MUST run from a read-only install directory and MUST NOT write next to itself. | Clean-install tests on all six targets with Node/npm removed/hidden from PATH and no helper package/tarball prove version/help/stdio/LSP/plugin extraction; verify no writes beside executable and startup from read-only directory works. |
| **EXE3** | Embedded JS/dependency/asset behavior MUST preserve all V1 features: Volar virtual documents, HTML/CSS/TypeScript services, project-aware TypeScript with/without `tsconfig.json`, config overrides, TypeScript lib `.d.ts`/localized diagnostics loading, and optional Prettier project-local degradation. No runtime file path may point to a non-existent installed `node_modules` or snapshot file that cannot be read; path resolution MUST work in packaged/SEA VFS or extracted-asset mode without changing user-facing project root/config logic. | Full Phase 1/2 LSP/service regression suite passes against the packaged executable; project-aware TS tests (no tsconfig, tsconfig override, module imports), CSS/HTML/TS completion/diagnostics, formatting opt-in/Prettier degradation, and TypeScript localized/lib loading pass. |
| **EXE4** | The packaged executable MUST preserve all Phase 1–3 required behavior and protocol contracts: template discovery, branch/flow/union semantics, escaping diagnostics, custom delimiters, references/rename/code actions/symbols/links/signature help, single diagnostic publisher, UTF-16 positions, helper protocol version, formatting defaults, and no template execution. Source development builds and the packaged runtime MUST execute the same server/helper logic. | Full source test suite plus packaged-executable LSP/Neovim smoke and corpus checks produce equivalent results to V1 baseline; no divergences/false diagnostics/crashes. |
| **EXE5** | Packaged startup, helper extraction, and runtime resource budgets MUST be measured and recorded per target. Warm starts MUST reuse cached embedded helper (no repeated extraction/execution cost beyond normal helper startup); first-start extraction overhead MUST be bounded (<1 s typical on supported targets). Phase 2/3 request/diagnostic/memory budgets MUST remain satisfied. Executable size MUST be recorded per target; target SHOULD be <=150 MB per executable, with any larger artifact documented and explicitly accepted as a release blocker/deviation. | Phase 4 report records cold/warm startup, first-extraction time, binary size, and RSS per target; latency/diagnostic/memory suites pass within existing Phase 2/3 budgets; oversized/failed budget targets block V1.1 unless documented. |

### 6.3 Embedded Go helper and cache extraction

| ID | Requirement | Acceptance |
|---|---|---|
| **HELP1** | Each executable MUST embed the matching target Go helper binary and extract it at runtime to a user-writable cache directory (platform-appropriate XDG Cache/Library/AppData path or documented equivalent) keyed by app version, target, and helper content hash. Extraction MUST be atomic (write temp + validate + rename), create user-only directories as appropriate, set executable permissions on Unix, reuse a valid cached helper on subsequent runs, and safely handle concurrent processes/corrupt/stale/wrong-version cache files. It MUST NOT execute the helper directly from the binary's VFS or require write access to the install directory. | Tests cover fresh extraction, warm-cache reuse, corrupted/truncated cache replacement, concurrent starts, stale version cleanup/replacement, permissions, read-only install dir, and cache path/hash validation; helper is spawned only from the verified extracted real file. |
| **HELP2** | Helper discovery order MUST remain `helper.path` > `GOHTML_HELPER_BIN` > embedded extracted helper > `PATH`. Explicit overrides MUST win for development/debug/fallback. Missing/failed extraction/mismatched helper/protocol failure MUST degrade HTML/CSS/TypeScript/template syntax with actionable diagnostics and health output rather than crashing/hanging; no orphan helper processes. | Discovery/precedence/degradation tests cover config path, env override, embedded default, PATH fallback, extraction failure, wrong helper/protocol, and missing helper; health/checkhealth reports selected/extracted helper path, handshake, and escaping-fork version. |
| **HELP3** | The extracted helper MUST preserve Go/packages analysis behavior and report embedded/app/protocol versions consistently. End users are assumed to have Go 1.25–1.27 available on PATH (or configured environment); missing/out-of-range Go and missing `gopls` MUST produce Phase 3 health warnings/errors while HTML/CSS/TS/template syntax continues to work. The executable MUST never download or install Go or `gopls` automatically. | Packaged tests with Go 1.25–1.27 and `gopls` installed pass helper/type/diagnostic/health checks; tests without Go or with unsupported Go show clear degradation/health messages; no runtime network/installer behavior. |
| **HELP4** | Cache management MUST avoid unbounded growth and MUST document where helpers are extracted and how to clear them/uninstall. Cache writes/replacements MUST handle Windows file locks (retry/rename-safe) and macOS execution requirements (valid ad-hoc signature/permissions for extracted helper). | Repeated upgrades/restarts leave a bounded cache keyed by version/hash; Windows/macOS CI proves helper extraction/execution on fresh and existing caches; docs cover cache/uninstall behavior. |

### 6.4 CLI and embedded Neovim plugin extraction

| ID | Requirement | Acceptance |
|---|---|---|
| **CLI1** | The executable CLI MUST preserve `--stdio`, `--config <path>`, `--version`, and `--help` behavior, reporting the V1.1 app version and documenting single-binary usage. It MUST add a plugin extraction command, `gohtml-lsp --extract-plugin <dir>`, that writes the embedded `packages/nvim` plugin tree to the specified directory without requiring Node/helper/network. Extraction MUST create the directory when missing, preserve the plugin tree, be idempotent for the same version, and fail cleanly/actionably if the target path conflicts or cannot be written. | CLI tests cover existing flags, `--version` matching release tag, help text, `--extract-plugin <dir>` fresh/existing/repeated/invalid-path behavior, and no extraneous stdout on `--stdio`. Extracted plugin tree matches embedded `packages/nvim` files byte-for-byte. |
| **PLUG1** | The embedded plugin MUST preserve Phase 1–3 Neovim behavior: filetypes for `.gotmpl`/`.gohtml`/`.tmpl`, manual `require('gohtml').setup({...})`, one `gohtml_lsp` client per buffer, commands (`:GohtmlFormat`, `:GohtmlRename`, `:GohtmlCodeAction`), `:checkhealth gohtml_lsp`, opt-in `.html`, formatting opt-in/off-by-default/no format-on-save, pull diagnostics on 0.12+ with push fallback on 0.11, and no gopls attachment/spawning. Neovim setup uses `cmd = { '/absolute/path/to/gohtml-lsp[.exe]', '--stdio' }` against the extracted plugin directory. | Headless Neovim tests on 0.11–0.13 use only the released executable + extracted plugin: verify filetypes, one client/no gopls, commands/format no-op default, formatting opt-in, `.html` opt-in, completion/navigation/diagnostics/rename/code action, and health output. |
| **CLI2** | The executable MUST work when invoked via any path/symlink/renamed file, from arbitrary project working directories, and concurrently. Logs/errors MUST identify the executable version/target and helper/cache paths without printing secrets or corrupting stdio LSP framing. | Tests invoke via absolute path/symlink/other cwd/concurrent processes; stdout for `--stdio` contains only valid LSP frames; errors/diagnostics include actionable paths/version/target. |

### 6.5 Release automation, signing, integrity, SBOM, and notices

| ID | Requirement | Acceptance |
|---|---|---|
| **REL1** | V1.1 release automation MUST build all six executable artifacts from the tagged `main` commit, enforce app/manifest/tag version lockstep (`v1.1.0-rc.N` then `v1.1.0`), retain the Phase 3 RC gate (final requires a verified passing RC prerelease), generate checksums/provenance attestations, and publish **only** the executable asset contract (no server/helper tarballs, no npm install path). Existing reusable CI/regression/corpus/performance gates MUST run on tags before publication. | Tag workflows build/publish six executables and metadata only; checksum/attestation/pre-publish/post-publish verification passes; duplicate/overwrite protections remain; final tags rerun full gate and refuse without passing RC. |
| **REL2** | The release workflow MUST support the six-target clean-install matrix using the **canonical release-built executables** (downloaded as build artifacts) with Node/npm hidden/absent, Go 1.25–1.27 and Neovim 0.11–0.13 present as required. Every target MUST pass artifact validation, plugin extraction, LSP/Neovim smoke, helper extraction/cache checks, and checksum verification before publication. | Six-target release clean-install job proves each canonical executable works in a Node-free environment; failures block publication. |
| **SIGN1** | macOS executables and any embedded/extracted Mach-O helper MUST be ad-hoc code-signed (or signed with an available identity) and pass `codesign --verify --strict`; Unix helper executables MUST retain executable mode; Windows executables are unsigned with documented SmartScreen guidance. Signing MUST NOT be a paid Apple/Windows certificate gate; docs explain platform warnings/trust verification. | macOS CI verifies signatures for main executable/helper; Linux verifies modes; release docs explain Gatekeeper/SmartScreen warnings and checksum/attestation verification. |
| **LIC1** | Notices/SBOM/audit MUST cover the embedded Node.js runtime (license plus Node's bundled third-party notices), runtime npm dependencies, Go modules/helper, escaping fork, and embedded plugin; `THIRD_PARTY_NOTICES.md` MUST include required Node/Apache/MIT/BSD texts/attributions. CycloneDX 1.5 SBOM MUST include a Node runtime component with exact version/license, all runtime npm packages, Go modules, escaping fork, and plugin/helper components; `SHA256SUMS` MUST cover all executables, SBOM, and notices. License/security checks (`check:licenses`, `check:notices`, `check:security` adapted as needed) MUST pass with no unreviewed incompatible licenses or high/critical runtime vulnerabilities. | Audit/SBOM validation tests pass; SBOM validation rejects missing/stale/mismatched Node/npm/Go/components; notices include Node.js/NOTICE/license and runtime attribution; checksum manifest covers every executable and evidence asset. |
| **SEC1** | Release workflow MUST preserve least-privilege job separation, pinned validated commit SHA checkouts, fail-closed duplicate guards, draft-upload/verified publication, and OIDC provenance attestations for all executable assets. Embedded payloads/executables MUST contain no secrets/private data and MUST be scanned for disallowed/secret-like content; Node runtime binaries must be checksum-verified against official pinned sources. Workspace-trust guidance MUST cover the embedded runtime/cache extraction and Go/gopls separation. | Workflow/security tests and secret scans pass; checksum/attestation verification covers six executables + SBOM + notices; docs publish updated workspace-trust/security guidance; no secrets/tokens in artifacts. |

### 6.6 Compatibility, testing, documentation, and migration

| ID | Requirement | Acceptance |
|---|---|---|
| **COMP1** | End-user compatibility contract: six targets (`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`); embedded runtime pinned to stock Node 26 LTS (documented exact version); Neovim 0.11–0.13; end-user Go 1.25–1.27 and `gopls` installed separately for regular Go tooling; config schema/precedence/defaults and all Phase 1–3 feature behavior unchanged. Source development still uses Node 26.13.1+/Go 1.27.4/npm as documented. | `docs/compatibility.md` and `packages/language-server/README.md` state the executable matrix, embedded Node version, Go/gopls prerequisites, Neovim support, and unsupported-platform behavior; runtime/health checks match. |
| **COMP2** | Testing MUST preserve the full Phase 1–3 source suites plus new binary gates: `pack:binary`/`test:binary` (or documented equivalents) build/verify six executables and metadata; artifact inspection verifies embedded Node/helper/plugin/deps; clean-install runs on all six targets with Node/npm absent; tests cover helper cache creation/corruption/concurrency/read-only install, plugin extraction, macOS signing, SBOM/notices/checksums, release workflow dry-run/tag/RC behavior, and documentation examples. | Required commands pass in CI on PRs/main and tag release gates; all six canonical executables pass clean-install/headless Neovim smoke; failure of any target/asset blocks release. |
| **COMP3** | Phase 4 MUST preserve all Phase 1–3 functional, LSP, property/fuzz, differential escaping, headless Neovim, compatibility, performance, corpus, and security gates with no regression. Corpus scan and `perf:measure` MUST run in CI and fail on diagnostics/false positives or budget regressions. | Full regression/corpus/performance evidence recorded in Phase 4 report; all existing tests pass against source and packaged executable; no new diagnostics/false positives/perf regression. |
| **DOC1** | Rewrite `packages/language-server/README.md` and compatibility/known-limitations docs for the single-binary V1.1 install: download one executable for OS/arch, verify checksum/attestation, Unix `chmod +x`, macOS ad-hoc/Gatekeeper and Windows SmartScreen guidance, run `--extract-plugin <dir>`, manual Neovim setup with executable `cmd`, embedded Node/helper behavior, Go 1.25–1.27 + `gopls` prerequisites assumed installed, cache/uninstall notes, and explicit retirement of tarball/npm install paths. | Clean-install docs commands execute on every target; no stale `npm install`/tarball install instructions remain as the primary path; all relative/absolute links resolve. |
| **DOC2** | Publish V1.1 migration notes and release notes: migration from V1 tarball/Node/helper install to single executable, plugin extraction/manual setup, removal of tarball assets/`npm install` flow, embedded Node version, Go/gopls prerequisite, ad-hoc signing/SmartScreen/Gatekeeper caveats, known limitations, cache paths, and explicit no public npm/Mason/nvim-lspconfig package statement. Update issue templates (OS/arch, executable version, Go/gopls versions, extraction/cache details) and release checklist for binaries/codesign/no-Node clean-install. | Docs/release notes/templates/checklist pass review and link checks; migration path is complete and consistent with shipped behavior. |
| **DOC3** | Create/update `docs/adr/0003-single-binary-distribution.md` with the packaging spike decision, and at Phase 4 exit write `docs/phase-4-report.md` recording spike measurements, selected tool/runtime versions, per-target executable sizes/startup/RSS, embedded Node/helper/plugin contents, signing/attestation/SBOM/license evidence, clean-install/CI results, corpus/performance/regression results, migration/known limitations, and any accepted deviations. Update `docs/roadmap.md`, `docs/phase-3-report.md` references, relevant docs, and `AGENTS.md` so status/commands are consistent. | ADR and report exist with evidence for every MUST requirement; roadmap/AGENTS/docs have no contradictions. |

## 7. Testing and acceptance

### 7.1 Required commands

From the production workspace root (existing commands plus Phase 4 binary commands; exact script names may be implemented as documented):

- `npm ci`, `npm run typecheck`, `npm run test:go`, `npm test`, `npm run test:neovim`, `npm run test:all`, `npm run test:pack` (source/dev coverage as retained)
- `npm run pack:binary` (full signed six-target V1.1 build + checksums/SBOM/notices/release notes; requires native macOS for Darwin signing or native CI artifact aggregation)
- `npm run pack:binary:dev` (local non-macOS development equivalent using `--allow-unsigned-darwin` + explicit dev finalization for metadata checks; never used for release publication)
- `npm run test:binary` (validate all artifacts, embedded payloads, checksums, signing, clean-install/LSP/Neovim/no-Node/helper-cache/plugin-extraction checks)
- `npm run test:release` (local binary-release dry-run: `pack:binary:dev` + binary verification; tag release gate uses the native six-target CI/release matrix including finalize/metadata dry-run)
- `npm run check:licenses`, `npm run check:notices`, `npm run check:security`
- `npm run corpus:scan`, `npm run perf:measure`

CI MUST run source/regression suites on PR/main and the six-target canonical-binary clean-install/release dry-run matrix, code-sign verification, and full tag release gate.

### 7.2 Test layers

- **Packaging spike tests:** prototypes for candidate packagers using stock Node 26; compare size, cold/warm startup, asset/helper/plugin embedding, helper extraction, LSP/Neovim smoke, cross-build, signing; record measurements/ADR.
- **Artifact/embedded-payload tests:** six executables exact names/modes/version; embedded Node version/hash per target; matching helper hash/target; plugin tree byte equality; runtime JS/dependency/TypeScript assets present; no host contamination, no secrets/disallowed content; executable size recorded.
- **Node-free clean-install tests:** run on all six OS/arch targets from a clean directory with `node`/`npm` absent from PATH, no helper tarball/package, no `@gohtml/*` package, unset helper env; verify `--version`, `--extract-plugin`, `--stdio` initialize/completion/navigation/diagnostics/format/rename/code action, and `:checkhealth gohtml_lsp`.
- **Helper extraction/cache tests:** fresh/warm/corrupt/concurrent/stale cache, read-only install directory, permissions, Windows lock retries, macOS signed helper execution, explicit `helper.path`/`GOHTML_HELPER_BIN`/PATH precedence, failure degradation/no orphan process.
- **Plugin extraction/Neovim tests:** fresh/repeated/invalid-path extraction, byte-identical plugin tree, manual runtimepath setup with executable `cmd`, Neovim 0.11–0.13, commands/format opt-in/no-op, `.html` opt-in, one-client/no-gopls, pull/push transport.
- **Signing/integrity/SBOM tests:** macOS `codesign --verify --strict`, Linux executable mode, checksum/attestation verification (signer workflow/source ref), CycloneDX SBOM content validation including Node runtime/npm/Go/plugin, notices audit.
- **Regression/corpus/performance tests:** all Phase 1–3 suites against source and packaged executable; frozen corpus scan zero diagnostics/false positives; request/diagnostic/memory budgets and startup/size records.
- **Release workflow tests:** version/tag/RC/final gate, canonical artifact build/upload/attest/publish/verify, duplicate/overwrite refusal, no tarball assets, node-free clean-install all six, final requires passing RC and reruns full gate.
- **Documentation/migration checks:** install commands execute/are verified on target matrix; links exist; no stale tarball/npm primary install claims; migration/release checklist complete.

### 7.3 Acceptance workflow

On each supported OS/arch target from a clean environment with Go 1.25–1.27 and `gopls` installed but **no Node/npm and no helper package**:

1. Download the single `gohtml-lsp-<version>-<target>` executable (and integrity metadata), verify checksum and provenance attestation, and make it executable on Unix.
2. Run `./gohtml-lsp --version` and `./gohtml-lsp --extract-plugin <dir>`; confirm version matches release and plugin files match the shipped plugin tree.
3. Configure Neovim manually with extracted plugin and `cmd = { '/abs/path/to/gohtml-lsp[.exe]', '--stdio' }`; run headless smoke covering filetypes, one client/no gopls, completion/navigation/diagnostics, formatting opt-in/no-op, commands, `.html` opt-in, pull/push diagnostics, and `:checkhealth gohtml_lsp` (embedded helper extracted/handshake, Go/gopls status).
4. Verify embedded helper cache path/hash, second-run reuse, corrupt-cache recovery, read-only install directory behavior, and concurrent start safety.
5. Run fixture/corpus/performance smoke against the executable and record startup/size/RSS/regression evidence.
6. Verify SBOM/notices/checksums/attestations (and macOS ad-hoc signature) and confirm no tarball artifacts/npm install are needed.

## 8. Phase 4 exit gate (V1.1 release)

All MUST requirements pass, and:

- ADR-0003 records the completed packaging spike and selected stock-Node-26 approach.
- GitHub Release `v1.1.0` (after passing `v1.1.0-rc.N` gate) publishes six standalone executables plus `SHA256SUMS`, CycloneDX SBOM, and third-party notices; no server/helper tarballs or npm install path remain in the release install contract.
- Every executable installs/runs on its target from a single download with no Node/npm, no helper package/tarball, and manual plugin extraction + Neovim setup; Go 1.25–1.27 and `gopls` are the only preinstalled toolchain assumptions for full Go tooling.
- Embedded helpers extract safely to cache with correct precedence/reuse/recovery/degradation; embedded plugin extraction and all V1 features work under headless Neovim; macOS signatures/attestations/checksums/SBOM/notices are verified.
- Full Phase 1–3 source regression, binary clean-install matrix, corpus/performance, and security/license checks pass with zero release-blocking bugs.
- Documentation, migration/known-limitations/release notes, release checklist, issue templates, ADR, and `docs/phase-4-report.md` are published and consistent; roadmap/AGENTS status updated.
- No public npm/Mason/nvim-lspconfig publication is claimed or required; no feature-scope creep or relitigation of locked Model B+ behavior decisions occurred.

## 9. Phase 4 artifacts

- Packaging/build/extraction/verification scripts and updated CLI (`--extract-plugin`) + embedded payload layout.
- `docs/adr/0003-single-binary-distribution.md` and `docs/phase-4-report.md` with spike/build/clean-install/signing/SBOM/performance evidence.
- Updated `.github/workflows/ci.yml` and `.github/workflows/release.yml` for six binary artifacts, node-free clean-install matrix, signing/attestation/SBOM gates, and retirement of tarball release jobs.
- Updated README/compatibility/known-limitations/release-checklist/release-notes-template/issue templates and AGENTS/roadmap links.
- Generated release assets for `v1.1.0-rc.N`/`v1.1.0` (six executables, checksums, SBOM, notices, attestations; not committed).
