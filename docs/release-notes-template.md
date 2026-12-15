# gohtml-lsp {{VERSION}}

## Summary

V1 release-hardening release of gohtml-lsp `{{VERSION}}` for Go `html/template` editing in Neovim: Node/TypeScript Volar editor server, native Go semantic helper, and gopls as a sibling for ordinary Go files. This release is distributed from GitHub Releases only and includes the server tarball, six platform helper tarballs, checksums, build provenance attestations, SBOM, and third-party notices.

## Changes and fixes

{{CHANGES}}

## Breaking changes and migration

- V1 is installed from GitHub Releases tarballs rather than public npm packages; update scripts/docs that assumed a published `@gohtml/*` npm package.
- Mason registry packages and an upstream nvim-lspconfig entry are not provided for V1; use the manual Neovim setup in `packages/language-server/README.md`.
- The package version is `{{VERSION}}` (up from `0.1.0` local preview packages); the `.gohtml-lsp.json` config schema, precedence, `.html` opt-in, opt-in formatting, and diagnostics defaults are unchanged.
- Keep `gopls` on `.go` files only and exclude template filetypes from gopls as documented.

## Installation

Download the server tarball and the helper tarball matching your platform/architecture from the release assets below, plus `SHA256SUMS`.

```bash
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-language-server-{{VERSION}}.tgz
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-helper-<platform>-<arch>-{{VERSION}}.tgz
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
npm install --no-save ./gohtml-language-server-{{VERSION}}.tgz ./gohtml-helper-<platform>-<arch>-{{VERSION}}.tgz
```

Then configure Neovim manually using `packages/nvim` and `require('gohtml').setup({...})`; see `packages/language-server/README.md` for the full Neovim, `go install` fallback, and `:checkhealth gohtml_lsp` instructions.

### Release assets

{{ASSETS}}

## Compatibility

- OS/arch: Linux, macOS, Windows on x64 and arm64 (`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`).
- Node: 26 LTS (`>=26.13.1 <27`).
- Go: 1.25–1.27 (escaping analyzer pinned to Go 1.25–1.27 behavior).
- Neovim: 0.11–0.13 (pull diagnostics on 0.12+, push fallback on 0.11); `gopls` installed separately for `.go` files.

## Known limitations

{{KNOWN_LIMITATIONS}}

## Integrity and provenance

Verify every release asset against `SHA256SUMS`:

```bash
sha256sum -c SHA256SUMS
```

Where GitHub artifact attestations are available, verify a downloaded asset with:

```bash
gh attestation verify <asset-file> --repo {{REPOSITORY}}
```

## License, SBOM, and notices

- Project license: MIT (`LICENSE`).
- SBOM: `{{SBOM}}` (CycloneDX 1.5 JSON).
- Third-party notices: `THIRD_PARTY_NOTICES.md`.
- Release artifacts include the Go `html/template` escaping analyzer fork under its BSD-3-Clause license and notice; the analyzer is analysis-only and never executes templates or user functions.
