# Compatibility Matrix — V1.2 Single-Binary Distribution and VS Code Extension

This is the supported V1.2 compatibility policy for gohtml-lsp. Environments outside this matrix may still work, but are not release-gated and may produce health/setup warnings or clear degradation.

## Operating systems and architectures

V1.2 ships one self-contained executable per target below and one platform-specific VS Code extension VSIX per target. Each executable embeds the matching stock Node 26 runtime and native Go helper; each VSIX bundles the matching canonical executable. No Node/npm install or helper tarball/package is required.

| OS / arch | Target label | Executable asset | VS Code VSIX asset |
|---|---|---|---|
| Linux x64 (glibc) | `linux-x64` | `gohtml-lsp-<version>-linux-x64` | `gohtml-lsp-<version>-vscode-linux-x64.vsix` |
| Linux arm64 (glibc) | `linux-arm64` | `gohtml-lsp-<version>-linux-arm64` | `gohtml-lsp-<version>-vscode-linux-arm64.vsix` |
| macOS x64 | `darwin-x64` | `gohtml-lsp-<version>-darwin-x64` | `gohtml-lsp-<version>-vscode-darwin-x64.vsix` |
| macOS arm64 | `darwin-arm64` | `gohtml-lsp-<version>-darwin-arm64` | `gohtml-lsp-<version>-vscode-darwin-arm64.vsix` |
| Windows x64 | `win32-x64` | `gohtml-lsp-<version>-win32-x64.exe` | `gohtml-lsp-<version>-vscode-win32-x64.vsix` |
| Windows arm64 | `win32-arm64` | `gohtml-lsp-<version>-win32-arm64.exe` | `gohtml-lsp-<version>-vscode-win32-arm64.vsix` |

Alpine/musl, BSD, and 32-bit targets are not supported in V1.2.

## Toolchains

| Component | Supported V1.2 policy | Notes |
|---|---|---|
| Embedded Node.js runtime | Stock Node.js `26.13.1` | Embedded in every executable and bundled inside each VSIX; end users do not install Node/npm. Node source builds remain Node 26 LTS `>=26.13.1 <27`. |
| Go | Go 1.25–1.27, **installed separately by the user** | Required for `go/packages` analysis; the escaping analyzer is pinned to Go 1.25–1.27 behavior. Artifacts never download Go. |
| Neovim | 0.11–0.13 | Pull diagnostics on 0.12+; push fallback on 0.11. CI covers 0.11.x, 0.12.x, and 0.13.x. |
| Visual Studio Code | Minimum floor `1.91.0` (`engines.vscode: ^1.91.0`); current stable tested `1.148.0` | GitHub-Releases VSIX only (no Marketplace/Open VSX/auto-update). Single-root trusted local file workspace; remote/WSL/container best-effort with matching target VSIX on extension host; web/virtual/multi-root workspace support is out of scope. |
| gopls | Installed and managed separately by the user for `.go` files | Not spawned or proxied by gohtml-lsp; keep gopls off template filetypes (`gotmpl`/`template`). |

## Distribution support and signing

- V1.2 is distributed from **GitHub Releases only** as six standalone executables, six VS Code VSIXs, `SHA256SUMS`, CycloneDX SBOM, and third-party notices. V1 server/helper tarballs and the `npm install` path are retired; public npm publishing, Marketplace/Open VSX publication, Mason registry packages, and upstream nvim-lspconfig configs remain deferred.
- The Neovim plugin is embedded in the executable; run `gohtml-lsp --extract-plugin <dir>` and configure Neovim manually as documented in [`docs/install.md`](install.md) and [`packages/nvim/README.md`](../packages/nvim/README.md).
- The VS Code extension (`asimmons91.gohtml-lsp`) is installed manually from a target VSIX (`code --install-extension <vsix>` or **Install from VSIX…**), has no Marketplace auto-update, and declares `extensionKind: ["workspace"]` with untrusted/virtual workspace support disabled. See [`docs/vscode.md`](vscode.md).
- macOS executables/embedded Mach-O helpers are ad-hoc signed; Gatekeeper may require right-click Open or removing the quarantine attribute. Windows executables are unsigned and may show SmartScreen warnings. VSIX bytes include the signed/unsigned executable unchanged. Verify `SHA256SUMS` and GitHub attestations before running/installing.
- The embedded Go helper is extracted to a per-user cache keyed by app version/target/helper hash; overrides remain `helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH`. The VS Code extension uses the same cache and can bootstrap a per-user executable copy if VSIX extraction loses the Unix executable bit.

## Outside the matrix

- Missing/unsupported Go or `gopls` degrades with `:checkhealth gohtml_lsp` (Neovim) or `Gohtml: Check Setup` (VS Code) warnings/errors while HTML/CSS/TypeScript/template syntax continues to work.
- Unsupported OS/arch targets cannot run the released standalone executable or matching VSIX; source builds remain available from a checkout with Go/Node toolchains.
- VS Code web extensions, virtual workspaces, multi-root workspaces (fresh extension warns and uses only the first folder), untitled/non-`file:` template documents, Alpine/musl, BSD, and 32-bit targets are unsupported.
- New Node, Go, Neovim, or VS Code minor lines require compatibility re-validation (and escaping-fork differential tests for new Go versions) before they are claimed as supported.
