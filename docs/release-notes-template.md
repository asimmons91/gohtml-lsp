# gohtml-lsp {{VERSION}}

## Summary

V1 release-hardening release of gohtml-lsp `{{VERSION}}` for Go `html/template` editing in Neovim: Node/TypeScript Volar editor server, native Go semantic helper, and gopls as a sibling for ordinary Go files. This release is distributed from GitHub Releases only and includes the server tarball, six platform helper tarballs, checksums, build provenance attestations, SBOM, and third-party notices.

## Changes and fixes

{{CHANGES}}

## Breaking changes and migration

- Phase 1/2 local preview installs used `npm run pack:preview` and a single host-specific `dist/gohtml-language-server-0.1.0.tgz` tarball. V1 is installed from GitHub Releases as the platform-neutral server tarball plus the matching helper tarball at version `{{VERSION}}`; `pack:preview` remains a repository-development helper only.
- Update scripts/docs that assumed a public `@gohtml/*` npm package; V1 has no public npm publication for those packages.
- Mason registry packages and an upstream nvim-lspconfig entry are not provided for V1; use the manual Neovim setup in `packages/language-server/README.md`.
- The `.gohtml-lsp.json` config schema, precedence, `.html` opt-in, opt-in formatting, and diagnostics defaults from Phase 1/2 are unchanged.
- Keep `gopls` on `.go` files only and exclude template filetypes from gopls as documented.

## Installation

Download the server tarball and the helper tarball matching your platform/architecture from the release assets below, plus `SHA256SUMS`. The example below uses `linux-x64`; replace `linux-x64` with your target asset from the table in `docs/compatibility.md`.

```bash
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-language-server-{{VERSION}}.tgz
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-helper-linux-x64-{{VERSION}}.tgz
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-language-server-{{VERSION}}.tgz --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
gh attestation verify gohtml-helper-linux-x64-{{VERSION}}.tgz --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
npm install --no-save ./gohtml-language-server-{{VERSION}}.tgz ./gohtml-helper-linux-x64-{{VERSION}}.tgz
```

On macOS, verify selected downloads with:
```bash
grep -F -e '  gohtml-language-server-{{VERSION}}.tgz' -e '  gohtml-helper-linux-x64-{{VERSION}}.tgz' SHA256SUMS | shasum -a 256 -c -
```
On Windows PowerShell, verify selected downloads with:
```powershell
$wanted = @('gohtml-language-server-{{VERSION}}.tgz', 'gohtml-helper-linux-x64-{{VERSION}}.tgz')
Get-Content SHA256SUMS | Where-Object { $line = $_; $wanted | Where-Object { $line.EndsWith("  $_") } } | ForEach-Object {
  $hash, $name = $_ -split '\s+', 2
  if ((Get-FileHash $name -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { throw "checksum mismatch: $name" }
}
```
Verify checksums and attestations before running `npm install`.

Then configure Neovim manually using `packages/nvim` and `require('gohtml').setup({...})`; see `packages/language-server/README.md` for the full Neovim, `go -C gohelper install ./cmd/gohtml-go-helper` fallback, and `:checkhealth gohtml_lsp` instructions.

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

Verify downloaded assets against `SHA256SUMS` (use `--ignore-missing` when only selected assets were downloaded):

```bash
sha256sum -c SHA256SUMS --ignore-missing
```

Where GitHub artifact attestations are available, verify each downloaded tarball with:

```bash
gh attestation verify gohtml-language-server-{{VERSION}}.tgz --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
gh attestation verify gohtml-helper-linux-x64-{{VERSION}}.tgz --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
```

## License, SBOM, and notices

- Project license: MIT (`LICENSE`).
- SBOM: `{{SBOM}}` (CycloneDX 1.5 JSON).
- Third-party notices: `THIRD_PARTY_NOTICES.md`.
- Release artifacts include the Go `html/template` escaping analyzer fork under its BSD-3-Clause license and notice; the analyzer is analysis-only and never executes templates or user functions.
