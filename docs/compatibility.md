# Compatibility Matrix — V1.1 Single-Binary Distribution

This is the supported V1.1 compatibility policy for gohtml-lsp. Environments outside this matrix may still work, but are not release-gated and may produce health warnings or clear degradation.

## Operating systems and architectures

V1.1 ships one self-contained executable per target below. Each executable embeds the matching stock Node 26 runtime and native Go helper; no Node/npm install or helper tarball/package is required.

| OS / arch | Target label | Executable asset |
|---|---|---|
| Linux x64 (glibc) | `linux-x64` | `gohtml-lsp-<version>-linux-x64` |
| Linux arm64 (glibc) | `linux-arm64` | `gohtml-lsp-<version>-linux-arm64` |
| macOS x64 | `darwin-x64` | `gohtml-lsp-<version>-darwin-x64` |
| macOS arm64 | `darwin-arm64` | `gohtml-lsp-<version>-darwin-arm64` |
| Windows x64 | `win32-x64` | `gohtml-lsp-<version>-win32-x64.exe` |
| Windows arm64 | `win32-arm64` | `gohtml-lsp-<version>-win32-arm64.exe` |

Alpine/musl, BSD, and 32-bit targets are not supported in V1.1.

## Toolchains

| Component | Supported V1.1 policy | Notes |
|---|---|---|
| Embedded Node.js runtime | Stock Node.js `26.13.1` | Embedded in every executable; end users do not install Node/npm. Node source builds remain Node 26 LTS `>=26.13.1 <27`. |
| Go | Go 1.25–1.27, **installed separately by the user** | Required for `go/packages` analysis; the escaping analyzer is pinned to Go 1.25–1.27 behavior. The executable never downloads Go. |
| Neovim | 0.11–0.13 | Pull diagnostics on 0.12+; push fallback on 0.11. CI covers 0.11.x, 0.12.x, and 0.13.x. |
| gopls | Installed and managed separately by the user for `.go` files | Not spawned or proxied by gohtml-lsp; keep gopls off template filetypes (`gotmpl`/`template`). |

## Distribution support and signing

- V1.1 is distributed from **GitHub Releases only** as six standalone executables plus `SHA256SUMS`, CycloneDX SBOM, and third-party notices. V1 server/helper tarballs and the `npm install` path are retired in V1.1; public npm publishing, Mason registry packages, and upstream nvim-lspconfig configs remain deferred.
- The Neovim plugin is embedded in the executable; run `gohtml-lsp --extract-plugin <dir>` and configure Neovim manually as documented in [`docs/install.md`](install.md) and [`packages/nvim/README.md`](../packages/nvim/README.md).
- macOS executables/embedded Mach-O helpers are ad-hoc signed; Gatekeeper may require right-click Open or removing the quarantine attribute. Windows executables are unsigned and may show SmartScreen warnings. Verify checksums/attestations before running.
- The embedded Go helper is extracted to a per-user cache keyed by app version/target/helper hash; overrides remain `helper.path` > `GOHTML_HELPER_BIN` > embedded helper > `PATH`.

## Outside the matrix

- Missing/unsupported Go or `gopls` degrades with `:checkhealth gohtml_lsp` warnings/errors while HTML/CSS/TypeScript/template syntax continues to work.
- Unsupported OS/arch targets cannot run the released standalone executable; source builds remain available from a checkout with Go/Node toolchains.
- New Node, Go, or Neovim minor lines require compatibility re-validation (and escaping-fork differential tests for new Go versions) before they are claimed as supported.
