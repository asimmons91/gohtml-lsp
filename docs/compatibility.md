# Compatibility Matrix — V1

This is the supported V1 compatibility policy for gohtml-lsp. Environments outside this matrix may still work, but are not release-gated and may produce health warnings or clear degradation.

## Operating systems and architectures

The native Go helper is released for all six targets below; the server tarball is platform-neutral and requires the matching helper tarball unless the `go install` fallback or an explicit `helper.path`/`GOHTML_HELPER_BIN` is used.

| OS / arch | Target label | Helper package |
|---|---|---|
| Linux x64 | `linux-x64` | `@gohtml/helper-linux-x64` |
| Linux arm64 | `linux-arm64` | `@gohtml/helper-linux-arm64` |
| macOS x64 | `darwin-x64` | `@gohtml/helper-darwin-x64` |
| macOS arm64 | `darwin-arm64` | `@gohtml/helper-darwin-arm64` |
| Windows x64 | `win32-x64` | `@gohtml/helper-win32-x64` |
| Windows arm64 | `win32-arm64` | `@gohtml/helper-win32-arm64` |

## Toolchains

| Component | Supported V1 policy | Notes |
|---|---|---|
| Node.js | Node 26 LTS, `>=26.13.1 <27` | `engines` enforces the floor; CI tests the minimum `26.13.1` and latest available 26.x LTS. |
| Go | 1.25–1.27 | Required for `go/packages` analysis and the helper; the escaping analyzer is pinned to Go 1.25–1.27 behavior and CI runs Go 1.25.x, 1.26.x, and 1.27.x. |
| Neovim | 0.11–0.13 | Pull diagnostics on 0.12+; push fallback on 0.11. CI covers 0.11.x, 0.12.x, and 0.13.x. |
| gopls | Installed and managed separately for `.go` files | Not spawned or proxied by gohtml-lsp; keep gopls off template filetypes (`gotmpl`/`template`). |

## Distribution support

- V1 is distributed from **GitHub Releases only** as the server tarball, six platform helper tarballs, `SHA256SUMS`, SBOM, and third-party notices. Public npm publishing and npm registry provenance are not provided for V1.
- Mason registry packages and an upstream nvim-lspconfig configuration are not provided for V1; Neovim setup is manual as documented in [`packages/language-server/README.md`](../packages/language-server/README.md).
- `go -C gohelper install ./cmd/gohtml-go-helper` from the release source archive or repository checkout is the documented helper fallback: select the binary with `helper.path` or `GOHTML_HELPER_BIN`.

## Outside the matrix

- `:checkhealth gohtml_lsp` reports errors for Node below `26.13.1`, Go below `1.25`, and Neovim below `0.11`, and warnings for newer untested Node/Go/Neovim lines.
- Unsupported OS/arch installs can still use the server with a manually built helper or degrade with HTML/CSS/TypeScript/template syntax available; install/startup must not fail because a platform helper tarball is unavailable.
- New Node, Go, or Neovim minor lines require compatibility re-validation (and escaping-fork differential tests for new Go versions) before they are claimed as supported.
