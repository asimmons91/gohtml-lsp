# ADR-0003: Single-Binary Distribution Packaging

- **Status:** Accepted
- **Date:** 2026-12-15
- **Context:** [Phase 4 Requirements](../phase-4-requirements.md), [Phase 4 Report](../phase-4-report.md)
- **Related:** [ADR-001](0001-runtime-contract.md), [ADR-002](0002-inline-js-contract.md)

## Context

Phase 4 (V1.1) replaces the V1 GitHub Releases server/helper tarballs and `npm install` flow with one downloadable standalone executable per supported OS/arch. Each executable must run without a user-installed Node/npm runtime, embed the compiled Node/TypeScript Volar server and its runtime assets, embed the matching Go helper binary, and embed the `packages/nvim` plugin tree. End users are assumed to have Go 1.25–1.27 and `gopls` preinstalled for regular Go tooling.

`SPK1` required a spike comparing `@yao-pkg/pkg --sea`, official Node 26 SEA + `postject`, and a Go launcher stub using unmodified stock Node 26 LTS. The selected approach must be reproducible, cross-target-buildable in native CI, support ESM + dynamic runtime assets (Volar/TypeScript/TypeScript `.d.ts` libs), support helper/plugin extraction, and preserve macOS ad-hoc signing and SBOM/license requirements.

## Spike findings

### Official Node 26 SEA (`node --build-sea`)

Node 26.13.1 ships a built-in `--build-sea` command (no separate `postject` dependency) with `mainFormat: "module"`, `useVfs: true`, `vfsArchive`, and asset support. A local Linux x64 prototype using the real compiled server bundle, stock Node 26.13.1, a compressed VFS archive of runtime `node_modules` + `packages/nvim` + the target helper + metadata, and the Node 26 SEA config:

- Built a runnable executable embedding the stock Node runtime and a VFS archive served transparently through `node:fs`/ESM imports.
- Passed real server LSP smoke (template completion/hover/definition/diagnostics, CSS completion, project-aware TypeScript completion via embedded `typescript`/`.d.ts` assets) and headless Neovim smoke (one client/no gopls, commands, formatting no-op default, `.html` opt-in, `:checkhealth` embedded helper handshake).
- Verified embedded helper extraction/cache/recovery/concurrency, plugin extraction/conflict/`--force`, read-only install dir, no-Node PATH, and helper-extraction-failure degradation.
- Local Linux x64 measurements: executable `163,175,552` bytes (~155.6 MiB / 163.2 MB); embedded stock Node binary `150,348,872` bytes (`sha256 d931c649850ffa7155b8ceffb400dc916ef325866e509cc52ae36e33e8fbb9a9`); `--version` ~265–276 ms; `--print-helper-path` ~305–328 ms warm/cold on the local machine. The Windows x64 prototype built ~112.8 MB.
- Stock Node 26.13.1 official archives are pinned/checksum-verified via `scripts/node-runtime-checksums.json` and `scripts/node-runtime.mjs`.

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

- Build each of the six target executables on its native GitHub runner (Linux/macOS/Windows x64/arm64).
- Fetch the exact official Node `26.13.1` release archive per target and verify its pinned SHA-256 from `scripts/node-runtime-checksums.json` (derived from Node's official `SHASUMS256.txt`) before using it as the SEA `executable`.
- Bundle the server JS (existing esbuild output) with `mainFormat: "module"` and `useVfs: true` + a compressed `vfsArchive` zip containing runtime `node_modules` dependencies (including TypeScript/TypeScript lib assets), `packages/nvim` under `plugin/`, the target helper under `helper/`, `asset-manifest.json`, `package.json`, `LICENSE`, and `THIRD_PARTY_NOTICES.md`.
- At runtime, read the embedded manifest/helper/plugin from the VFS root (`import.meta.url` dirname), extract the matching helper atomically to a version/target/helper-hash-keyed user cache, and expose plugin extraction via `gohtml-lsp --extract-plugin <dir>` (`--force` to overwrite differing files).
- Keep existing helper override precedence (`helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH`) and graceful degradation if extraction fails.
- macOS targets ad-hoc sign the helper Mach-O before embedding and the final executable after SEA build; verify with `codesign --verify --strict` in CI. Windows binaries remain unsigned with documented SmartScreen guidance.

## Consequences

- V1.1 ships six standalone executables plus `SHA256SUMS`, CycloneDX SBOM, and notices; V1 server/helper tarballs are retired from the release install path.
- End users need no Node/npm/helper download; they still need Go 1.25–1.27 + `gopls` preinstalled for full Go tooling.
- The Linux x64 executable (~155.6 MiB) exceeds the Phase 4 `SHOULD <=150 MB` size target because the stock Node 26.13.1 binary alone is ~150 MB decimal; this is documented as an accepted size deviation in the Phase 4 report rather than patching/replacing stock Node. Windows x64 is ~112.8 MB.
- Node 26 SEA/VFS is a newer official API (`useVfs` stability early development); pinning Node 26.13.1 and full six-target clean-install/regression gates reduce risk. If a future Node release breaks VFS/SEA, the pinned runtime remains reproducible.
- Builds are native per target, so macOS signing works on macOS runners and Node binary/helper targets match natively; all six binaries remain reproducible from the tagged commit via pinned tool/Node archives.
