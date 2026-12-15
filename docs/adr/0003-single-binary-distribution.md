# ADR-0003: Single-Binary Distribution Packaging

- **Status:** Accepted
- **Date:** 2026-12-15
- **Context:** [Phase 4 Requirements](../phase-4-requirements.md), [Phase 4 Report](../phase-4-report.md)
- **Related:** [ADR-001](0001-runtime-contract.md), [ADR-002](0002-inline-js-contract.md)

## Context

Phase 4 (V1.1) replaces the V1 GitHub Releases server/helper tarballs and `npm install` flow with one downloadable standalone executable per supported OS/arch. Each executable must run without a user-installed Node/npm runtime, embed the compiled Node/TypeScript Volar server and its runtime assets, embed the matching Go helper binary, and embed the `packages/nvim` plugin tree. End users are assumed to have Go 1.25–1.27 and `gopls` preinstalled for regular Go tooling.

`SPK1` required a spike comparing `@yao-pkg/pkg --sea`, official Node 26 SEA + `postject`, and a Go launcher stub using unmodified stock Node 26 LTS. The selected approach must be reproducible, cross-target-buildable in native CI, support ESM + dynamic runtime assets (Volar/TypeScript/TypeScript `.d.ts` libs), support helper/plugin extraction, and preserve macOS ad-hoc signing and SBOM/license requirements.

## Spike findings

### Candidate comparison

The spike compared the candidates against the Phase 1 fixture/server/plugin/helper payload and stock Node 26.13.1 baseline. A full runnable prototype was built for the selected official Node 26 SEA path; the rejected candidates were evaluated against their structural blockers before a comparable full build was warranted (recorded explicitly below so the decisions are auditable).

**Accepted SPK1 scope deviation (project-owner decision):** the packaging technology was explicitly decided as official Node 26 SEA. Official SEA has runnable prototype measurements and regression/Neovim evidence; rejected candidates were evaluated structurally and not built into runnable measured prototypes (blockers documented in the table). This evaluation-only comparison is recorded as an accepted scope deviation from SPK1's requirement to measure all candidates on the same fixture.

| Candidate | Prototype / measurement status | Binary size (Linux x64) | Cold/warm startup | Helper extraction/cache | Plugin/assets embedding | LSP/Neovim smoke | Cross-target build feasibility | Signing implications | Decision |
|---|---|---|---|---|---|---|---|---|---|
| Official Node 26 SEA (`node --build-sea`, ESM + VFS) | Runnable real-payload prototype built on stock Node 26.13.1 | 163,191,936 bytes (~155.6 MiB; stock Node binary 150,348,872 bytes) | `--version` ~258–275 ms; `--print-helper-path` ~303–330 ms (warm/cold) | Embedded helper extracted atomically to version/target/hash cache; verified reuse/corruption/stale-cache/lock-safe pruning/concurrency/read-only/renamed/symlink/degradation | Compressed VFS archive served through `node:fs`/ESM: plugin, helper, runtime npm/TypeScript `.d.ts`, notices/license | Passed real LSP template/CSS/TypeScript + packaged regression suites + headless Neovim smoke with no Node on PATH | Native build on all six runners; Node archive and binary pinned/checksum-verified per target | Ad-hoc sign helper Mach-O before embedding and final executable after build; non-macOS defaults to fail-closed (explicit `--allow-unsigned-darwin` dev override skips finalization); Windows unsigned/SmartScreen docs | **Selected** |
| `@yao-pkg/pkg --sea` | Evaluated; not built to a runnable Node 26 prototype | Expected ≈ stock Node + payload (SEA wrapper) | Not measured (no Node 26 target in current `pkg-fetch` assets) | Wrapper-provided VFS/assets; extra toolchain behavior to validate | Dependency walking/VFS wrappers; requires custom Node 26 binary work | Not measured | Would need custom Node 26 base/runtime downgrade, violating pinned stock Node 26.13.1 baseline | Extra packaging/signing layer and packager dependency | **Rejected**: redundant packager layer and Node 26 target gap; built-in `--build-sea` already provides needed ESM/VFS/assets |
| Go launcher stub embedding stock Node 26 | Design evaluated; not built | Lower bound ≈ stock Node (~150 MB) + compressed payload, no size advantage | Not measured | Would implement custom extraction/cache/stdio/signal forwarding | Would implement custom archive extraction/temp execution/publication | Not measured | Feasible but bespoke cross-platform extraction/process/signing surface | Custom per-platform signing/temp-execution/cleanup behavior | **Rejected**: bespoke mini-pkg complexity/security surface with no size benefit |
| Manual `node --experimental-sea-config` + `postject` | Lower-level form of selected approach; not needed | Same as official SEA | Same as official SEA | Same as official SEA | Same as official SEA | Same as official SEA | Same as official SEA | Same, plus `postject` dependency | **Rejected**: Node 26 `--build-sea` performs blob generation/injection internally, avoiding an extra dependency |

### Official Node 26 SEA (`node --build-sea`)

Node 26.13.1 ships a built-in `--build-sea` command (no separate `postject` dependency) with `mainFormat: "module"`, `useVfs: true`, `vfsArchive`, and asset support. A local Linux x64 prototype using the real compiled server bundle, stock Node 26.13.1, a compressed VFS archive of runtime `node_modules` + `packages/nvim` + the target helper + metadata, and the Node 26 SEA config:

- Built a runnable executable embedding the stock Node runtime and a VFS archive served transparently through `node:fs`/ESM imports.
- Passed real server LSP smoke (template completion/hover/definition/diagnostics, CSS completion, project-aware TypeScript completion via embedded `typescript`/`.d.ts` assets) and headless Neovim smoke (one client/no gopls, commands, formatting no-op default, `.html` opt-in, `:checkhealth` embedded helper handshake).
- Verified embedded helper extraction/cache/recovery/concurrency, plugin extraction/conflict/`--force`, read-only install dir, no-Node PATH, and helper-extraction-failure degradation.
- Local Linux x64 measurements: executable `163,191,936` bytes (~155.6 MiB / 163.2 MB); embedded stock Node binary `150,348,872` bytes (`sha256 d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9`); `--version` ~258–275 ms; `--print-helper-path` ~303–330 ms warm/cold on the local machine. The Windows x64 prototype built ~112.8 MB.
- Stock Node 26.13.1 official archives are pinned/checksum-verified via `scripts/node-runtime-checksums.json` and `scripts/node-runtime.mjs`.
- The official SEA prototype is the runnable spike proof; rejected candidates were stopped at evaluation because each failed a structural requirement or duplicated the official SEA capability without an advantage (as shown in the comparison table).

### `@yao-pkg/pkg --sea`

`@yao-pkg/pkg` SEA mode is a valid enhanced-SEA wrapper around stock Node with dependency walking/VFS/assets, but:

- It adds a large packager dependency/toolchain layer on top of Node's official SEA API.
- Current `pkg-fetch` release assets list Node 22/24 targets, not Node 26; targeting the repository's pinned Node 26.13.1 baseline would require custom node-binary work or a runtime downgrade.
- Node 26's built-in `--build-sea` already provides the ESM/VFS/archive feature set this project needs. Not selected.

### Go launcher stub

A small Go launcher embedding compressed stock Node + server + helper + plugin and extracting/executing them would use stock Node and work cross-platform, but adds custom archive extraction, temporary execution, signal/stdio forwarding, cache/cleanup, per-platform signing, and security surface — effectively a bespoke mini-pkg with no size advantage over official SEA (it still embeds the ~150 MB stock Node binary). Not selected for V1.1.

### Manual `node --experimental-sea-config` + `postject`

This is the lower-level form of the same stock-Node SEA approach. Node 26.13.1's `--build-sea` performs blob generation + injection internally, so V1.1 uses `--build-sea` directly and avoids an extra `postject` dependency.

## Decision

Use **official Node 26 SEA via the built-in `node --build-sea` command** with unmodified stock Node.js `26.13.1` binaries:

- Build each of the six target executables on its native GitHub runner (Linux/macOS/Windows x64/arm64); local non-macOS `--all` builds require the explicit development-only `--allow-unsigned-darwin` flag and skip finalization.
- Fetch the exact official Node `26.13.1` release archive per target and verify its pinned SHA-256 from `scripts/node-runtime-checksums.json` (derived from Node's official `SHASUMS256.txt`), plus the pinned extracted Node binary SHA-256 per target, before using it as the SEA `executable`; assert the host `node` process building the SEA blob is 26.13.1.
- Bundle the server JS (existing esbuild output) with `mainFormat: "module"` and `useVfs: true` + a compressed `vfsArchive` zip containing runtime `node_modules` dependencies (including TypeScript/TypeScript lib assets), `packages/nvim` under `plugin/`, the target helper under `helper/`, `asset-manifest.json`, `package.json`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
- At runtime, read the embedded manifest/helper/plugin from the VFS root (`import.meta.url` dirname), extract the matching helper atomically to a version/target/helper-hash-keyed user cache, and expose plugin extraction via `gohtml-lsp --extract-plugin <dir>` (`--force` to overwrite differing files).
- Keep existing helper override precedence (`helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH`) and graceful degradation if extraction fails.
- macOS targets ad-hoc sign the helper Mach-O before embedding and the final executable after SEA build; verify with `codesign --verify --strict` in CI. Windows binaries remain unsigned with documented SmartScreen guidance.

## Consequences

- V1.1 ships six standalone executables plus `SHA256SUMS`, CycloneDX SBOM, and notices; V1 server/helper tarballs are retired from the release install path.
- End users need no Node/npm/helper download; they still need Go 1.25–1.27 + `gopls` preinstalled for full Go tooling.
- Four Linux/macOS executables exceed the Phase 4 `SHOULD <=150 MB` size target because stock Node 26.13.1 binaries alone are ~150–151 MB decimal: Linux x64 ~163.2 MB / 155.6 MiB, Linux arm64 ~162.7 MB / 155.2 MiB, macOS x64 ~162.2 MB / 154.6 MiB, macOS arm64 ~157.9 MB / 150.6 MiB. Windows builds are ~112.8 MB / 107.6 MiB (x64) and ~100.6 MB / 95.9 MiB (arm64). This is documented and accepted per target in the Phase 4 report/known limitations rather than patching/replacing stock Node.
- Node 26 SEA/VFS is a newer official API (`useVfs` stability early development); pinning Node 26.13.1 and full six-target clean-install/regression gates reduce risk. If a future Node release breaks VFS/SEA, the pinned runtime remains reproducible.
- Builds are native per target, so macOS signing works on macOS runners and Node binary/helper targets match natively; all six binaries remain reproducible from the tagged commit via pinned tool/Node archives.
