# Phase 5 Requirements — V1.2 VS Code Extension (GitHub Releases)

- **Status:** Implemented — VS Code extension, six-target VSIX packaging/verification, tests, release automation, ADR-0004, and docs complete; PR #15 merged with hosted CI green; release validation (`v1.2.0-rc.N`/`v1.2.0`) pending.
- **Date:** 2026-12-16
- **Parent roadmap:** [High-Level Roadmap to V1](roadmap.md)
- **Phase 4 baseline:** [Phase 4 Requirements](phase-4-requirements.md), [Phase 4 Report](phase-4-report.md), and [ADR-0003](adr/0003-single-binary-distribution.md)
- **Compatibility baseline:** [Compatibility Matrix](compatibility.md) and [Known Limitations](known-limitations.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), and [ADR-002](adr/0002-inline-js-contract.md)

## 1. Purpose

Phase 5 is the **V1.2 VS Code extension phase**. It adds a first-party Visual Studio Code extension for `gohtml-lsp` while keeping the locked Model B+ architecture, the Phase 1–4 language behavior, and the existing standalone-executable/Neovim distribution unchanged.

The extension is distributed **only through GitHub Releases** in this phase — no Microsoft Marketplace submission, no Open VSX publication, and no Marketplace auto-update. Each supported OS/architecture gets a platform-specific `.vsix` that bundles the matching canonical `gohtml-lsp` standalone executable, so VS Code users get the same self-contained server behavior with no external Node/npm installation, no helper download, and no runtime network fetch for the server.

The extension targets the existing single-root server model and provides the standard VS Code LSP experience for Go `html/template` files: language registration for `gotmpl`, a TextMate grammar and language configuration, `vscode-languageclient` over `--stdio`, minimal VS Code settings, JSON-schema editing support for `.gohtml-lsp.json`, commands for restart/setup diagnostics, and end-user documentation. `.html` files remain explicitly opt-in through a workspace `files.associations` entry plus project configuration.

**Requirement language:** **MUST** = required for the Phase 5 V1.2 release gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional.

## 2. Decisions carried into Phase 5

| Area | Phase 5 decision |
|---|---|
| Phase placement and version | Phase 5 follows the Phase 4 V1.1 release baseline and delivers **V1.2** (`v1.2.0-rc.N` candidates then `v1.2.0`). The VS Code extension version stays in lockstep with the app/server/tag version. |
| VS Code distribution model | **GitHub Releases only.** Publish six platform-specific `.vsix` files, one per supported target, each bundling the matching canonical standalone executable. Do not submit to the Microsoft Marketplace or Open VSX in this phase and do not add Marketplace/Open VSX publishing credentials or auto-update flows. |
| VSIX payload | Each target VSIX contains the extension bundle, language/grammar files, JSON schema, license/notices, and the exact canonical target executable. No other target executable, no host-contamination payload, and no external runtime `node_modules` requirement. |
| Editor language model | The extension contributes language ID `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl`. `.html` is never contributed as a gohtml-lsp language by default; users opt in with a workspace-scoped `files.associations` mapping (a path-scoped glob such as `**/templates/**/*.html` is recommended, or `**/*.html` when every workspace HTML file is a template) **and** `.html` in `.gohtml-lsp.json` `templateExtensions`. |
| Configuration split | `.gohtml-lsp.json` remains the full canonical project configuration. VS Code settings are intentionally minimal (executable/helper/cache/config-path overrides and diagnostics/logging) and MUST NOT mirror or override the full project config. Ship a JSON schema for `.gohtml-lsp.json` via `contributes.jsonValidation`. |
| VS Code compatibility policy | Declare `engines.vscode: ^1.91.0` (the `vscode-languageclient` 12.0.0 / `@types/vscode` 1.91.0 floor) and test **1.91.0 minimum and current stable `1.148.0`** in CI. Record the exact supported versions in compatibility docs and test configuration. |
| Workspace and remote scope | Support **single-root** workspaces, matching the server's locked model. Multi-root workspace support is out of scope for Phase 5. Local desktop plus remote/WSL/container extension hosts are supported best-effort when the matching target VSIX is installed on the extension host and the executable runs there; web/virtual workspaces, Alpine/musl, BSD, and 32-bit targets remain unsupported and documented. |
| Settings reload | Changes to VS Code extension settings restart the language client. `.gohtml-lsp.json` changes continue to reload live through the server's file watcher. A server-side `workspace/didChangeConfiguration` handler is not required in Phase 5. |
| Runtime/prerequisite contract | The extension uses the bundled executable (with an optional explicit executable override) and inherits the user's Go/gopls prerequisites: Go 1.25–1.27 and `gopls` installed separately for regular `.go` tooling. The extension never downloads/installs Node, npm, Go, `gopls`, or helper packages and never spawns/proxies `gopls` for template buffers. |
| Architecture and behavior | Model B+, Phase 1–4 feature behavior, config precedence/defaults, UTF-16 positions, diagnostics transport, no-template-execution, helper extraction/cache, and gopls coexistence remain unchanged. |

## 3. Goals and non-goals

### 3.1 Goals

- Provide an installable VS Code extension from GitHub Releases for every supported OS/arch, with a single VSIX download per target and no user-installed Node/npm or helper package.
- Preserve the complete V1/V1.1 template, embedded HTML/CSS/TypeScript, diagnostics, formatting, rename, code-action, and configuration behavior through standard VS Code LSP integration.
- Make installation, setup verification, `.gohtml-lsp.json` editing, `.html` opt-in, and troubleshooting clear for VS Code users without requiring Marketplace publication.
- Keep the extension and its release artifacts reproducible, version-locked, checksummed, attested, license-audited, and covered by the same integrity/SBOM/notices gate as the standalone executables.
- Preserve all existing Phase 1–4 source, Go helper, LSP, headless Neovim, binary, corpus, performance, license, and security gates.

### 3.2 Non-goals

- Microsoft Marketplace or Open VSX submission, Marketplace signing/publisher verification, Marketplace auto-update, or pricing/publishing metadata.
- A web extension, virtual-workspace support, untrusted-workspace server execution, or a VS Code Server/remote-specific binary model beyond the normal matching target VSIX on the extension host.
- Multi-root workspace support, new language features, new framework adapters, or relitigating locked Model B+ behavior/architecture decisions.
- Bundling or automatically installing Go, `gopls`, Node, npm, or helper packages; runtime network downloads/installers; or redirecting template-buffer Go tooling through `gopls`.
- Attaching the extension to the built-in `html` language by default, overriding built-in HTML language services, or shipping a platform-neutral or universal multi-target VSIX in this phase.
- Editing project source/config files automatically or installing format-on-save behind the user's back.

## 4. Entry criteria

- Phase 4/V1.1 release baseline is available with canonical six-target standalone executables, embedded Node/helper/plugin payloads, `--stdio`/`--config`/`--version`/`--print-manifest`/`--print-helper-path` CLI behavior, and all Phase 1–4 source/Go/LSP/Neovim/binary/corpus/performance/security gates passing.
- The Phase 5 packaging decision is recorded in `docs/adr/0004-vscode-extension-distribution.md` before production extension packaging is merged: per-target VSIX bundling the canonical executable, GitHub Releases only, `gotmpl` language model with workspace-association `.html` opt-in, minimal settings plus `.gohtml-lsp.json` JSON schema, single-root/remote best-effort scope, and restart-on-settings-change behavior.
- `@vscode/vsce`, `@vscode/test-electron` (or an equivalent pinned VS Code CLI/test harness), `vscode-languageclient`, esbuild, and all extension dev/runtime dependencies are pinned in the npm lockfile; the minimum and current stable VS Code versions tested by CI are recorded in compatibility docs.
- The extension publisher/extension ID and any project-owned extension metadata are fixed and documented. The proposed default is `asimmons91.gohtml-lsp`.
- Feature freeze applies to language behavior: Phase 5 changes are the VS Code client, grammar/language metadata, JSON schema, VSIX packaging/release assets, tests, and documentation. Any server change must be a release-blocking bugfix with regression tests.

## 5. Packaging layout and release artifacts

Phase 5 adds the VS Code extension package, schema, grammar, packaging, and verification around the existing workspace:

```text
gohtml-lsp/
├── docs/
│   ├── phase-5-requirements.md
│   ├── phase-5-report.md               # created at Phase 5 exit
│   ├── vscode.md                       # VS Code install/use guide
│   └── adr/0004-vscode-extension-distribution.md
├── packages/
│   └── vscode/                         # VS Code extension package
│       ├── package.json
│       ├── src/                        # extension client, commands, bootstrap
│       ├── syntaxes/                   # TextMate grammar(s)
│       ├── language-configuration.json
│       ├── schemas/gohtml-lsp.schema.json
│       ├── README.md
│       └── out/                        # bundled extension JS (generated, not committed)
├── scripts/
│   ├── pack-vscode.mjs                 # stage/package six target VSIXs from canonical executables
│   ├── verify-vscode.ts                # VSIX/content/install/integration verification
│   └── ...                             # shared release/SBOM/notices/secret-scan helpers
└── dist/                               # generated executables/VSIXs/checksums/metadata, not committed
```

**V1.2 release asset contract (version `<version>`, e.g. `1.2.0` or `1.2.0-rc.1`):**

- Existing six standalone executables:
  - `gohtml-lsp-<version>-linux-x64`
  - `gohtml-lsp-<version>-linux-arm64`
  - `gohtml-lsp-<version>-darwin-x64`
  - `gohtml-lsp-<version>-darwin-arm64`
  - `gohtml-lsp-<version>-win32-x64.exe`
  - `gohtml-lsp-<version>-win32-arm64.exe`
- New six target-specific VS Code extension packages:
  - `gohtml-lsp-<version>-vscode-linux-x64.vsix`
  - `gohtml-lsp-<version>-vscode-linux-arm64.vsix`
  - `gohtml-lsp-<version>-vscode-darwin-x64.vsix`
  - `gohtml-lsp-<version>-vscode-darwin-arm64.vsix`
  - `gohtml-lsp-<version>-vscode-win32-x64.vsix`
  - `gohtml-lsp-<version>-vscode-win32-arm64.vsix`
- `SHA256SUMS` — checksums covering all six executables, all six VSIXs, the SBOM, and third-party notices.
- `gohtml-lsp-<version>.cdx.json` — CycloneDX 1.5 JSON SBOM including the embedded Node runtime, server/runtime npm dependencies, extension package and bundled extension runtime dependencies, Go modules/helper, escaping fork, and plugin components.
- `THIRD_PARTY_NOTICES.md` — MIT project license, embedded Node.js runtime license/notices, server runtime npm dependency texts, extension runtime dependency texts, Go modules, escaping fork BSD attribution, and plugin notices.
- Release notes (`RELEASE_NOTES.md` generated from the template; published as the GitHub Release body, not uploaded as an asset), including manual VSIX installation instructions and the explicit no-Marketplace statement.

**VSIX payload contract (per target):**

- `package.json` extension manifest with matching extension/server version, fixed publisher/ID, `engines.vscode`, `extensionKind: ["workspace"]`, trust/virtual-workspace capability declarations, and contributions.
- Bundled extension JS entrypoint (esbuild output) containing the VS Code client and bundled runtime dependencies; `vscode` remains host-provided/external.
- Language contribution for `gotmpl` (`.gotmpl`, `.gohtml`, `.tmpl`), TextMate grammar(s), and language configuration.
- JSON schema for `.gohtml-lsp.json` wired through `contributes.jsonValidation`.
- Extension README, root project `LICENSE`, `THIRD_PARTY_NOTICES.md` (or required license/notice files), and version/target metadata.
- Exactly one matching canonical standalone target executable under the extension resource layout (for example `resources/bin/<target>/gohtml-lsp[.exe]`), byte-for-byte identical to the canonical release-built executable for the same tag/target, with no other target/architecture executable.
- No committed generated VSIXs, no external `node_modules` install required at runtime, no `@gohtml/*` package dependency, and no runtime network fetch for the server or extension.

## 6. Functional requirements

### 6.1 Extension package, language support, and VS Code commands

| ID | Requirement | Acceptance |
|---|---|---|
| **P5-EXT1** | Add a `packages/vscode` extension workspace package built from the tagged commit with pinned dependencies and a stable documented extension ID/publisher (proposed `asimmons91.gohtml-lsp`). The extension manifest MUST declare version lockstep with the app/server/tag version, `engines.vscode` matching the supported compatibility policy, a bundled extension entrypoint, `extensionKind: ["workspace"]`, and conservative workspace-trust/virtual-workspace capabilities that prevent server execution in untrusted or virtual workspaces. | Manifest/version tests pass; installing and activating the VSIX works on supported VS Code versions; restricted/untrusted and virtual workspaces do not launch the server/Go tooling; extension ID/publisher and repository/license metadata are documented and validated. |
| **P5-EXT2** | Contribute language ID `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl`, with a TextMate grammar suitable for Go template actions plus embedded HTML/CSS/JavaScript highlighting and a language configuration (comments/brackets/auto-closing). The extension MUST NOT contribute or claim the built-in `html` language by default. Ship a JSON schema for `.gohtml-lsp.json` via `contributes.jsonValidation` that covers every supported top-level config field, nested adapter/template-set/delimiter/format/diagnostics/go/helper/tsconfig options, defaults where applicable, enums, and types. | Language/filetype tests confirm default extensions map to `gotmpl` and `.html` does not map automatically; grammar/language-config files are included in the VSIX and load cleanly; schema validation tests cover valid/invalid examples for every config field and reject unknown/invalid shapes; schema stays synchronized with the server config contract. |
| **P5-EXT3** | Expose only the minimal VS Code settings needed for extension integration: executable override, helper path override (`GOHTML_HELPER_BIN`), cache directory override (`GOHTML_CACHE_DIR`), project config path override (`--config`), and diagnostics/logging/trace controls. MUST NOT mirror the full `.gohtml-lsp.json` schema in VS Code settings. Provide commands to restart the language client and show/check setup diagnostics (server version/target/manifest, embedded helper extraction/selection, Go/gopls availability, relevant config paths), with server stderr and command output in a dedicated Output Channel. | Settings/commands tests cover overrides, restart behavior, output-channel logging, setup diagnostics with embedded/custom executable and missing Go/gopls/helper conditions; no full-config duplication exists; `.html` is not exposed as a separate language-attachment setting. |
| **P5-EXT4** | Extension settings changes MUST restart the language client (or otherwise apply the new executable/helper/cache/config-path values only through a clean client restart). `.gohtml-lsp.json` changes MUST continue to reload live through the server's config watcher without requiring an editor restart. Extension settings MUST NOT be passed as server config defaults through `initializationOptions`, and the extension MUST filter extension-only settings out of any `workspace/configuration` response so the project file remains the canonical server config layer. | Tests change each extension setting and observe clean server restart/expected process/env/args; tests edit `.gohtml-lsp.json` and observe live reload without restart; tests verify no spurious server config warnings from extension-only keys and no initializationOptions override of project config. |

### 6.2 VS Code LSP client, runtime behavior, and feature parity

| ID | Requirement | Acceptance |
|---|---|---|
| **P5-CLIENT1** | The extension MUST act as a standard LSP 3.17 client over stdio using `vscode-languageclient` (bundled into the extension). It MUST launch the bundled target executable matching the extension host's OS/architecture (`linux/darwin/win32` x `x64/arm64`) or an explicit valid `gohtmlLsp.executable` override with `--stdio` and the workspace root as the server root/cwd. It MUST pass `--config` only when configured and map helper/cache overrides to the server environment. It MUST NOT require external Node/npm, download/install code at runtime, spawn/proxy `gopls`, or execute templates/user code. | Integration tests launch the server from the VSIX with no external Node/npm in the server environment; verify bundled executable selection, explicit override, `--config`, helper/cache env mapping, workspace cwd/root, stderr output capture, and no network/install side effects. Wrong-platform/missing/non-executable/custom-invalid executable cases fail with actionable messages and no orphan processes. |
| **P5-CLIENT2** | The extension MUST attach to `file:` template documents via the `gotmpl` language selector and preserve all Phase 1–4 editor behavior: completion, hover, signature help, definition, references, rename (with existing read-only Go-field/FuncMap/TS refusal rules), code actions, document symbols, folding ranges, document links, formatting, and pull diagnostics (with server capability negotiation). It MUST NOT attach or spawn `gopls` for template buffers, MUST NOT install format-on-save, and MUST keep formatting opt-in/off by default through `.gohtml-lsp.json`. | VS Code integration tests cover each capability on a fixture project; verify pull diagnostics/no duplicates, UTF-16 mappings, source-map-safe rename/code actions, formatting no-op by default and enabled opt-in, and no gopls attachment/spawn. Untitled and non-`file:` documents are documented as unsupported in `docs/vscode.md`/known limitations and ignored without crashing. |
| **P5-CLIENT3** | `.html` opt-in MUST require both project configuration (`templateExtensions` contains `".html"`) and a workspace-scoped `files.associations` mapping (for example `{"files.associations": {"**/templates/**/*.html": "gotmpl"}}`; a workspace may narrow the glob to its template directory or map `**/*.html` if all workspace HTML files are templates). The extension MUST NOT register `.html` as `gotmpl` globally or attach to language `html` by default, so built-in VS Code HTML services do not conflict or duplicate diagnostics/features. Documentation and setup diagnostics MUST explain the two-step opt-in and warn that workspace associations apply to every matching HTML file, removing built-in HTML services for those files. | Tests verify default `.html` files do not attach; adding both `.html` config and workspace `files.associations` activates the extension features; only one opt-in does not; both a path-scoped glob and the documented example work; built-in HTML services are not targeted by the extension for unmapped files. Docs/troubleshooting examples match the verified workflow and include the mixed-HTML warning. |
| **P5-CLIENT4** | Support single-root workspaces matching the server: initialize/launch with the single workspace folder root. Multi-root workspaces are unsupported in Phase 5: when more than one workspace folder is open, the extension MUST show a clear unsupported-multi-root warning and MUST operate only on the first workspace folder (documented behavior), without starting or attaching servers for additional folders. The extension MUST declare workspace-host execution and document remote/WSL/container best-effort behavior (matching target VSIX/executable on the extension host) and unsupported web/virtual workspaces, Alpine/musl, BSD, and 32-bit targets. | Tests cover single-folder initialization, multi-root warning plus first-folder-only operation with no extra server launch/attachment, target/platform validation on the workspace extension host, and trust/remote/web capability manifest declarations. Remote/WSL/container setup steps are documented; no local-only path assumption is required for launch when the matching target is available on the extension host. |
| **P5-CLIENT5** | The extension MUST verify the selected executable's identity/version/target before use where possible (`--print-manifest`/CLI checks), validate explicit overrides, surface embedded executable permissions/bootstrap failures, degrade cleanly when the helper extraction or Go toolchain is unavailable (embedded HTML/CSS/TS and local template syntax remain usable), and terminate child server/helper processes on deactivate/restart without orphans. Setup diagnostics MUST report Go 1.25–1.27 and `gopls` prerequisites without automatically installing them. | Tests cover manifest/target mismatch, permission/bootstrap recovery, helper extraction failure degradation, missing/unsupported Go and missing gopls reporting, restart/deactivate process cleanup (no orphans), and actionable error messages/logs. No automatic download/install/network behavior exists. |

### 6.3 VSIX packaging, executable bootstrap, and platform behavior

| ID | Requirement | Acceptance |
|---|---|---|
| **P5-PKG1** | Produce exactly the six VSIX assets in the asset contract with target-specific metadata and names. Each VSIX MUST contain exactly its own platform/arch canonical executable byte-for-byte identical to the release-built executable for the same tag/target (no rebuild/host contamination or other target binary) alongside the bundled extension JS, manifest, language/grammar/schema files, license/notices, and extension README. Build inputs (`@vscode/vsce`, test harness, `vscode-languageclient`, esbuild, npm lockfile) MUST be pinned and reproducible from the tagged commit; generated VSIXs MUST NOT be committed. | Six-target artifact inspection verifies exact filenames, VSIX target platform metadata, extension manifest/version, bundled JS, grammar/schema/license/notices, executable hash equality with canonical target executables, absence of host-contamination/other-target payloads, no secrets, and no runtime external dependency outside the bundled extension/executable. Rebuild checks yield matching version/contents. |
| **P5-PKG2** | Handle VSIX extraction/mode differences safely on Unix and Windows: the extension MUST make the bundled executable runnable even when the VSIX install path loses/does not preserve the executable bit, without writing beside the executable or requiring write access to a read-only extension directory. Prefer direct execution when permissions are valid; otherwise bootstrap an atomic, version/target/hash-keyed executable copy into extension global storage (or an equally safe user-writable location), preserve/verify executable permissions and macOS ad-hoc signature expectations, and bound/clean stale bootstrapped copies. | Tests cover preserved mode, missing executable bit fallback, read-only extension install directory, atomic/concurrent activation/bootstrap, corrupt/truncated bootstrapped copy replacement, stale bootstrap cleanup, Unix permissions, Windows `.exe` execution, and macOS signature/execution checks. No files are written inside the extension install directory or beside the executable. |
| **P5-PKG3** | VSIX packaging and activation MUST preserve platform signing/security expectations: macOS binaries remain ad-hoc signed (or signed with an available identity) and pass strict verification after packaging/extraction/bootstrap; Windows `.exe` remains unsigned with documented SmartScreen guidance; Linux preserves executable mode or uses the safe bootstrap. VSIXs are published from GitHub Releases only without Marketplace signing claims; integrity is provided by `SHA256SUMS` and GitHub OIDC provenance attestations, and docs tell users to verify both before installing. | macOS tests verify signatures on the embedded/executed executable after extraction/bootstrap; Linux tests verify execution/mode paths; Windows tests verify execution and docs cover SmartScreen; release metadata verifies checksum/attestation coverage for VSIXs; no Marketplace publish/signing job or credentials exist. |
| **P5-PKG4** | VSIX/extension dependencies MUST be license/notice/SBOM/security audited: bundled runtime dependencies such as `vscode-languageclient` and transitive packages are included in `check:licenses`, `check:notices`, SBOM generation/validation, `check:security`, `THIRD_PARTY_NOTICES.md`, and the CycloneDX SBOM with the extension and existing embedded runtime/server/Go/plugin components. Secret scanning MUST cover extension source/output, VSIX archives, and embedded executables; no secrets/private data or disallowed runtime code may be packaged. | License/notice/SBOM validation tests include extension components/dependencies and reject missing/stale/mismatched components; license/security checks pass with no unreviewed incompatible licenses or high/critical runtime vulnerabilities; secret scans pass on extension bundle/VSIX/extracted payloads; notices include required extension dependency texts/attributions and project license. |

### 6.4 Release automation, versioning, and CI gates

| ID | Requirement | Acceptance |
|---|---|---|
| **P5-REL1** | Extend release automation to build/stage all six VSIXs from the tagged commit using the canonical release-built target executables from the same tag/target, enforce version lockstep across root/package/lockfile/extension manifests and CLI/extension versions, support `v1.2.0-rc.N` candidates then `v1.2.0` final, retain the Phase 3/4 RC gate (final requires a verified passing RC prerelease), publish draft/verify all expected uploadable assets (six executables + six VSIXs + `SHA256SUMS` + SBOM + notices) while validating/generating release notes as the GitHub Release body (not an uploaded asset), generate OIDC provenance attestations covering executable and VSIX assets, and refuse duplicate/overwritten releases. Tag/release publication MUST require native-signed Darwin executables/VSIXs and reject unsigned development artifacts. No server/helper tarball, npm install, Marketplace, or Open VSX publication may be added. | Tag workflow/dry-run tests validate six VSIX assets + six executables + metadata, checksum/attestation coverage, version/tag/RC/final lockstep, duplicate/overwrite guards, release-body notes with asset links (and no release-notes asset), and rejection of unsigned Darwin development artifacts; release workflow publishes only the contract assets with no Marketplace/Open VSX/tarball jobs; final tags refuse without passing RC. |
| **P5-REL2** | Extend CI and release clean-install gates to build/verify all six VSIXs and run canonical VSIX clean-install/VS Code smoke on all six supported targets before publication. The smoke MUST install from the canonical VSIX (via VS Code CLI/UI-equivalent), use the bundled executable with external Node/npm absent from the server environment while Go 1.25–1.27 and `gopls` are available, and verify extension activation, language contribution, LSP features, commands/setup diagnostics, `.html` opt-in, formatting opt-in/no-op, helper cache/degradation, and process cleanup. Failures on any target/asset block release. | CI has extension unit/integration/packaging jobs on pull requests/main and a six-target canonical VSIX clean-install/release-dry-run gate; each target passes install/activation/LSP/smoke/helper/checksum checks; any failed target or missing/mismatched VSIX blocks publication. |
| **P5-REL3** | Extend verification tooling and tests with pinned build/test harness versions: VSIX artifact/content inspection, canonical executable byte-identity checks, extension manifest/grammar/schema/commands/license checks, VS Code integration tests at the declared minimum floor and current stable versions, and update `test:release`/release-dry-run metadata tests to cover VSIXs. Preserve all existing Phase 1–4 commands/tests and add documented commands such as `pack:vscode`, `pack:vscode:dev`, `test:vscode`, and `verify:vsix` (exact script names may be implemented as documented); keep the local development dry-run explicitly non-publishable and verify release gates reject unsigned development artifacts. | Required commands pass locally/CI; integration tests cover minimum and current stable VS Code; VSIX content/install tests fail on wrong target, version mismatch, missing grammar/schema/license, host contamination, executable hash mismatch, or unsigned development artifacts in release paths; existing source/Go/Neovim/binary/corpus/performance/security suites remain green. |
| **P5-REL4** | Version bump tooling (`version:set`), manifest assertions, release inventory/assets lists, release notes template/generator, release notes validation, SBOM/notices generators/validators, issue/PR documentation checks, and release checklist MUST be updated for the V1.2 asset contract and extension version lockstep. | `version:set -- 1.2.0-rc.N`/`1.2.0` updates root/package/lockfile/extension manifests consistently; validation tests reject version/tag/asset/SBOM/notice/release-note mismatches; release checklist covers VSIX build/verify/clean-install and no-Marketplace rules. |

### 6.5 Compatibility, documentation, and exit artifacts

| ID | Requirement | Acceptance |
|---|---|---|
| **P5-COMP1** | Document and enforce the V1.2 compatibility contract: six executable/VSIX targets (`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`); embedded Node `26.13.1`; Go 1.25–1.27 + `gopls` installed separately; Neovim 0.11–0.13 unchanged; VS Code `engines.vscode` minimum floor + current stable version policy tested in CI; single-root workspace; remote/WSL/container best-effort behavior; unsupported web/virtual/Alpine/musl/BSD/32-bit/multi-root behavior; no Marketplace/Open VSX publication or auto-update. | `docs/compatibility.md`, `docs/vscode.md`, `docs/known-limitations.md`, and extension README state the exact tested VS Code versions/targets/prerequisites and unsupported behavior; runtime/extension checks match the docs; no stale Marketplace/auto-install claims exist. |
| **P5-DOC1** | Publish end-user VS Code documentation (`docs/vscode.md` or equivalent plus root README/install/config/usage/troubleshooting updates): per-target VSIX download/verify/install/upgrade/uninstall with `code --install-extension` and VS Code UI, explicit GitHub-Releases-only/no-Marketplace/no-Open-VSX/no-auto-update statement, Go/gopls PATH prerequisites, `.gohtml-lsp.json` + JSON schema usage, minimal settings and commands/setup diagnostics, `.html` workspace `files.associations` + config opt-in including path-scoped glob guidance and a warning for mixed-template/HTML workspaces, formatting opt-in/no format-on-save, remote/WSL/container best-effort and web/Alpine/multi-root limitations, macOS Gatekeeper/Windows SmartScreen caveats, cache/helper troubleshooting, and links to compatibility/known limitations. Update release notes template, release checklist, and bug-report template with an editor/install-method selector (including GitHub Release VSIX), editor-specific version fields (Neovim version; VS Code version + extension/VSIX target/version) that are optional/conditional so VS Code reporters are not forced to enter a Neovim version, and diagnostics/config prompts covering both editors while preserving existing Neovim fields. | Docs links and examples validate; install/verify/upgrade/uninstall commands execute/are represented for each target; extension release notes include VSIX asset links and manual install steps; issue template supports both Neovim and VS Code reporters without requiring irrelevant editor fields; docs review confirms no Marketplace publication claim or stale tarball/npm install path. |
| **P5-DOC2** | Record the Phase 5 packaging/distribution decision in `docs/adr/0004-vscode-extension-distribution.md` before implementation is merged, and at Phase 5 exit create `docs/phase-5-report.md` recording extension/VSIX build evidence, six-target VSIX sizes/contents, canonical executable hash identity, VS Code minimum/current version test results, clean-install/smoke results, signing/attestation/SBOM/license evidence, corpus/performance/regression results, deviations, and any accepted scope limits. Update `docs/roadmap.md`, `AGENTS.md`, and relevant docs/status so Phase 5 has no contradictions. | ADR exists with decisions/rationale; Phase 5 report has evidence for every MUST requirement and exit-gate item; roadmap/AGENTS/docs status and commands are consistent; no unsupported claim or unresolved contradiction remains. |
| **P5-COMP2** | Preserve all Phase 1–4 functional, LSP, property/fuzz, differential escaping, headless Neovim, binary, corpus, performance, compatibility, license, and security gates. The extension MUST run the same server/helper logic as source and standalone executables; no new diagnostics/false positives/perf regressions, no gopls-on-template changes, no template execution, and no regression in helper extraction/cache/override precedence or Neovim behavior. | Full existing source/binary/Neovim/extension suites pass; frozen corpus scan remains at zero diagnostics/false positives; perf/RSS/startup budgets remain satisfied; packaged extension behavior matches source/executable LSP fixtures; no release-blocking regressions. |

## 7. Testing and acceptance

### 7.1 Required commands

From the production workspace root (existing commands plus Phase 5 extension commands; exact script names may be implemented as documented):

- Existing Phase 4 commands remain: `npm ci`, `npm run typecheck`, `npm run test:go`, `npm test`, `npm run test:neovim`, `npm run test:all`, `npm run test:pack`, `npm run pack:binary`, `npm run pack:binary:dev`, `npm run test:binary`, `npm run test:release`, `npm run check:licenses`, `npm run check:notices`, `npm run check:security`, `npm run corpus:scan`, `npm run perf:measure`.
- New/updated extension commands (documented equivalents acceptable):
  - `npm run build:vscode` (or integrated into `npm run build`) — type-check/bundle the extension, grammar/schema assets, and extension package.
  - `npm run pack:vscode` — stage/package all six target VSIXs from canonical target executables for the native six-target release matrix.
  - `npm run pack:vscode:dev` (documented equivalent) — local non-macOS/development dry-run for VSIX packaging/verification using the development-only unsigned-Darwin path where applicable; MUST be explicitly non-publishable and rejected by release gates.
  - `npm run test:vscode` / `npm run verify:vsix` — validate VSIX contents/metadata, executable identity, manifest/version/target, grammar/schema/license/secrets, and run VS Code extension tests at supported versions.
  - `npm run test:release` — include VSIX build/verification/metadata checks in the local development release dry run (using the dev/unsigned path where applicable); native tag release uses the signed six-target release matrix.

CI MUST run extension unit/integration/package tests on PR/main, keep all existing Phase 1–4 gates, and run the six-target canonical VSIX clean-install/release-dry-run gate with the declared VS Code minimum floor and current stable policy.

### 7.2 Test layers

- **Extension unit tests:** target/platform mapping, bundled/override executable resolution, manifest/version verification, `--stdio`/`--config`/env mapping, extension settings filtering/restart behavior, setup diagnostics commands, `.html` opt-in filtering, JSON schema/grammar validation, workspace trust/capability behavior.
- **VSIX artifact/content tests:** six exact names and target metadata; extension manifest/version/publisher/engines/contributions; bundled JS with no external runtime `node_modules` requirement; grammar/language-config/JSON schema/README/license/notices present; exact canonical executable hash/byte equality and target identity; no cross-target binaries/host contamination/secrets; file modes/bootstrap metadata; package size recorded.
- **VS Code integration tests:** using pinned VS Code test harness/CLI at the minimum floor and current stable versions; install from generated/canonical VSIX, activate on fixture project, verify language registration, LSP completion/hover/signature/definition/references/rename/code actions/symbols/folding/links/formatting, pull diagnostics without duplicates, UTF-16 mappings, formatting off-by-default/opt-in, Prettier degradation, `.html` two-step opt-in, commands/restart/deactivate no orphans, missing Go/gopls/helper degradation, custom `gohtmlLsp.executable`, helper/cache/read-only install behavior.
- **Six-target clean-install tests:** run canonical target VSIXs on all six supported targets with external Node/npm absent from the extension/server environment while Go 1.25–1.27 and `gopls` are available; verify install/activation/features/helper cache/no writes beside executable/no orphan processes/checksum/attestation; remote/WSL/container is best-effort documentation/diagnostics, not a release-gating claim.
- **Signing/integrity/license/SBOM tests:** macOS `codesign --verify --strict` after extraction/bootstrap; Linux modes; Windows `.exe` execution; VSIX checksum/attestation verification including signer workflow/source ref; CycloneDX SBOM includes extension + bundled runtime deps + existing components; notices/license audit include extension dependencies; secret scan extension source/bundle/VSIX/payloads.
- **Release workflow tests:** V1.2 tag/RC/final validation, version lockstep across extension/root manifests, build/upload/finalize/attest/draft-publish/post-publish verification, duplicate/overwrite refusal, no Marketplace/Open VSX publishing, no tarballs/npm install path, release-dry-run metadata/asset validation.
- **Regression/corpus/performance tests:** all Phase 1–4 source/LSP/Go/Neovim/binary/corpus/perf suites; frozen corpus scan zero diagnostics/false positives; perf/memory/startup budgets; packaged extension equivalence to source/executable fixtures; documentation link/command validation.

### 7.3 Acceptance workflow

On each supported OS/arch target from a clean environment with Go 1.25–1.27 and `gopls` installed but **no Node/npm and no helper package**, using the tested VS Code version:

1. Download `gohtml-lsp-<version>-vscode-<target>.vsix` and `SHA256SUMS`, verify the checksum and GitHub provenance attestation, and install manually with `code --install-extension <vsix>` or VS Code's **Install from VSIX…** UI (no Marketplace/Open VSX).
2. Activate `asimmons91.gohtml-lsp` in a fixture project; run the setup-diagnostics command and confirm extension/server version, target, embedded executable/helper selection, Go/gopls status, and output-channel logging.
3. Open `.gotmpl`, `.gohtml`, and `.tmpl` fixtures: verify `gotmpl` language/highlighting, completion/hover/definition/references/signature help, diagnostics via pull transport with no duplicates, rename/code actions (and read-only refusal rules), symbols/folding/links, formatting no-op by default and opt-in behavior, and no gopls attachment/spawn.
4. Verify default `.html` has no gohtml-lsp attachment; add a workspace-scoped `files.associations` mapping (prefer a path-scoped glob such as `**/templates/**/*.html` -> `gotmpl`, or `**/*.html` when all workspace HTML files are templates) plus `.html` in `.gohtml-lsp.json` `templateExtensions` and verify all template features work without built-in HTML duplicate features.
5. Change extension settings and verify client restart; edit `.gohtml-lsp.json` and verify live reload; verify helper cache path/hash/reuse/corrupt-cache recovery/read-only extension directory behavior and concurrent activation/start safety; verify missing/invalid executable, missing/out-of-range Go, and missing helper degrade with actionable output and no orphan processes.
6. Run fixture/corpus/performance smoke where applicable and record VSIX sizes/contents, activation/startup notes, clean-install/signing/checksum/attestation/SBOM/notices evidence; verify `code --uninstall-extension` and manual upgrade via newer VSIX, and confirm no Marketplace/auto-update/Node/npm dependency is required.
7. Verify macOS ad-hoc signatures inside the extracted/bootstrapped executable and Windows/Linux launch behavior; ensure no writes beside the executable/extension directory beyond the safe user-writable bootstrap/cache locations.

## 8. Phase 5 exit gate (V1.2 release)

All MUST requirements pass, and:

- `docs/adr/0004-vscode-extension-distribution.md` records the Phase 5 packaging/distribution decisions and rationale.
- GitHub Release `v1.2.0` (after passing `v1.2.0-rc.N` gate) publishes six standalone executables, six target-specific VSIXs, `SHA256SUMS` covering all executable/VSIX/evidence assets, CycloneDX SBOM, third-party notices, and release notes; no Marketplace/Open VSX publication, server/helper tarballs, npm install path, or runtime download requirement is introduced.
- Every supported target installs the matching VSIX from a single release download and runs the extension + bundled canonical executable with no external Node/npm or helper package; Go 1.25–1.27 and `gopls` remain the only separately installed toolchain prerequisites for full Go tooling.
- Language contribution, grammar, schema, minimal settings, commands/health diagnostics, `.html` workspace-association opt-in, formatting opt-in, LSP feature parity, trust/remote/web limitations, single-root behavior, helper cache/precedence/degradation, code signing, checksums/attestations/SBOM/notices, and no-gopls-on-template behavior are verified with zero release-blocking bugs.
- Full Phase 1–4 source/Go/LSP/Neovim/binary/corpus/performance/security/license gates plus Phase 5 extension unit/integration/VSIX/six-target clean-install gates pass; docs/migration/compatibility/known-limitations/release checklist/issue templates/ADR/Phase 5 report are published and consistent; roadmap/AGENTS status updated.
- No feature-scope creep or relitigation of locked Model B+ behavior/architecture decisions occurred.

## 9. Phase 5 artifacts

- `packages/vscode/` extension source, manifest, grammar/language configuration, `.gohtml-lsp.json` JSON schema, extension README, and bundled-output build.
- `scripts/pack-vscode.mjs`, VSIX/extension verification tooling, and updated release/SBOM/notices/license/secret-scan/version tooling.
- Updated `.github/workflows/ci.yml` and `.github/workflows/release.yml` for six VSIX assets, VS Code minimum/current/version integration tests, canonical VSIX clean-install matrix, attestations/checksums, and GitHub-Releases-only publication.
- `docs/adr/0004-vscode-extension-distribution.md`, `docs/phase-5-report.md`, `docs/vscode.md`, and updates to README/install/configuration/usage/troubleshooting/compatibility/known-limitations/release-checklist/release-notes-template/issue templates/AGENTS/roadmap.
- Generated V1.2 release assets for `v1.2.0-rc.N`/`v1.2.0` (six executables, six VSIXs, checksums, SBOM, notices, attestations; not committed).

## 10. Resolved implementation decisions

- **Extension publisher/ID:** confirmed `asimmons91.gohtml-lsp` (publisher `asimmons91`, extension name `gohtml-lsp`, display name “Go HTML Template LSP”).
- **VS Code minimum floor and pinned test versions:** `engines.vscode: ^1.91.0` (`vscode-languageclient` 12.0.0 / `@types/vscode` 1.91.0 floor) and current stable test pin `1.148.0`, recorded in `docs/compatibility.md` and CI/release workflows.
- **VSIX asset naming:** confirmed `gohtml-lsp-<version>-vscode-<target>.vsix`.
- **Additional implementation choices:** permissive `BlueOak-1.0.0` (minimatch/`@isaacs/nonrecursive-glob-match`) was added to the reviewed license allowlist with bundled license texts/notices; integration smoke can use Chromium headless ozone on Linux CI (`GOHTML_VSCODE_HEADLESS=1`) in addition to 1.91.0/1.148.0 matrix testing.
