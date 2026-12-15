# gohtml-lsp {{VERSION}}

## Summary

V1.2 release of gohtml-lsp `{{VERSION}}` for Go `html/template` editing in Neovim and Visual Studio Code. The release includes the existing six standalone executables (one per OS/arch, embedding the stock Node 26 runtime, compiled Volar/TypeScript server and runtime assets, matching native Go helper, and the `packages/nvim` plugin) plus six platform-specific VS Code extension VSIX assets (`gohtml-lsp-{{VERSION}}-vscode-<target>.vsix`) that bundle the matching canonical executable. End users no longer install Node/npm or download separate server/helper tarballs.

## Changes and fixes

{{CHANGES}}

## Breaking changes and migration

- V1 tarball/`npm install` installation is retired in V1.1+. Download one standalone executable or the matching VS Code VSIX for your OS/arch instead of installing `@gohtml/*` tarballs with npm.
- **No Node/npm install is required by end users.** Executables and VSIXs embed stock Node 26 LTS (`{{NODE_VERSION}}`); source development still uses Node 26.13.1+/npm.
- End users are assumed to have **Go 1.25–1.27** and **`gopls`** installed for regular `.go` file tooling. Missing/unsupported Go or gopls degrades with health/setup diagnostics, not an automatic install.
- `packages/nvim` is embedded in the executable; run `./gohtml-lsp --extract-plugin <dir>` (or `gohtml-lsp.exe --extract-plugin <dir>`) and add that directory to Neovim's `runtimepath` with manual `require('gohtml').setup({...})` / `cmd = { '/abs/path/to/gohtml-lsp[.exe]', '--stdio' }` setup. Extraction also writes the project `LICENSE` alongside the plugin tree.
- **VS Code extension is distributed from GitHub Releases only in V1.2.** It is not published to the Microsoft Marketplace or Open VSX and has no Marketplace auto-update. Install the platform-specific VSIX manually with `code --install-extension <vsix>` or VS Code's **Install from VSIX…** UI; upgrade by installing a newer VSIX and uninstall with `code --uninstall-extension asimmons91.gohtml-lsp`.
- The VS Code extension contributes language `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl`, a TextMate grammar/language configuration, `.gohtml-lsp.json` JSON schema validation, minimal `gohtmlLsp.*` settings, and setup/manifest/restart commands. `.html` remains opt-in via workspace `files.associations` mapping HTML files to `gotmpl` plus `.html` in `.gohtml-lsp.json` `templateExtensions`; the extension does not attach to VS Code's built-in `html` language by default.
- The `.gohtml-lsp.json` config schema, precedence, `.html` opt-in, opt-in formatting, diagnostics defaults, and all V1 feature behavior are unchanged. Public npm, Mason registry, and upstream nvim-lspconfig packages remain deferred.
- The embedded helper is extracted to a user cache keyed by app version/target/helper hash: `$XDG_CACHE_HOME/gohtml-lsp/...` (default `~/.cache/gohtml-lsp/...`) on Linux, `~/Library/Caches/gohtml-lsp/...` on macOS, and `%LOCALAPPDATA%\gohtml-lsp\...` on Windows; embedded TypeScript SDK assets are extracted under the same cache root. `helper.path`/`GOHTML_HELPER_BIN` overrides and `GOHTML_CACHE_DIR` are supported.
- **Cache and uninstall:** to clear cached helpers/TypeScript assets or uninstall, remove the executable or VS Code extension, the extracted plugin directory, and the `gohtml-lsp` cache directory (`~/.cache/gohtml-lsp`, `~/Library/Caches/gohtml-lsp`, or `%LOCALAPPDATA%\gohtml-lsp`; or the `GOHTML_CACHE_DIR` override). Stale version/target/hash and TypeScript cache entries older than 24 hours are pruned automatically on upgrade.

## Installation

### Neovim or generic LSP client (standalone executable)

Download the single executable matching your OS/arch from the release assets below plus `SHA256SUMS`. The example below uses `linux-x64`; replace `linux-x64` with your target asset from the compatibility matrix.

```bash
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-lsp-{{VERSION}}-linux-x64
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-lsp-{{VERSION}}-linux-x64 --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
chmod +x gohtml-lsp-{{VERSION}}-linux-x64
./gohtml-lsp-{{VERSION}}-linux-x64 --extract-plugin ~/.local/share/nvim/gohtml-lsp
```

### Visual Studio Code (GitHub Releases VSIX)

Download the VSIX matching your OS/arch and verify it with `SHA256SUMS`/the provenance attestation before installing:

| OS / architecture | VSIX asset |
|---|---|
| Linux x64 | `gohtml-lsp-{{VERSION}}-vscode-linux-x64.vsix` |
| Linux arm64 | `gohtml-lsp-{{VERSION}}-vscode-linux-arm64.vsix` |
| macOS x64 | `gohtml-lsp-{{VERSION}}-vscode-darwin-x64.vsix` |
| macOS arm64 | `gohtml-lsp-{{VERSION}}-vscode-darwin-arm64.vsix` |
| Windows x64 | `gohtml-lsp-{{VERSION}}-vscode-win32-x64.vsix` |
| Windows arm64 | `gohtml-lsp-{{VERSION}}-vscode-win32-arm64.vsix` |

```bash
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/gohtml-lsp-{{VERSION}}-vscode-linux-x64.vsix
curl -LO https://github.com/{{REPOSITORY}}/releases/download/{{TAG}}/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-lsp-{{VERSION}}-vscode-linux-x64.vsix --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
code --install-extension gohtml-lsp-{{VERSION}}-vscode-linux-x64.vsix
```

On macOS, verify selected downloads with (use your matching macOS asset name):
```bash
grep -F -e '  gohtml-lsp-{{VERSION}}-darwin-arm64' SHA256SUMS | shasum -a 256 -c -
```
On Windows PowerShell, verify with (replace the asset name with your matching target, for example `-win32-arm64.exe`):
```powershell
$asset = 'gohtml-lsp-{{VERSION}}-win32-x64.exe'
$matches = @(Get-Content SHA256SUMS | Where-Object { $_.EndsWith("  $asset") })
if ($matches.Count -ne 1) { throw "expected one SHA256SUMS entry for $asset, found $($matches.Count)" }
foreach ($line in $matches) {
  $hash, $name = $line -split '\s+', 2
  if ((Get-FileHash $name -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { throw "checksum mismatch: $name" }
}
```
Verify checksums and attestations before running/installing artifacts. macOS builds are ad-hoc signed; Gatekeeper may require right-click Open or removing the quarantine attribute. Windows builds are unsigned and may show SmartScreen warnings.

Configure Neovim manually with the extracted plugin and executable command:

```lua
vim.opt.runtimepath:prepend('/path/to/extracted/gohtml-lsp')
require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-{{VERSION}}-linux-x64', '--stdio' },
})
```

Run `:checkhealth gohtml_lsp` in Neovim, or `Gohtml: Check Setup` in VS Code, to verify the embedded helper extraction/handshake, Go/gopls status, and diagnostics transport. See the [installation guide](https://github.com/{{REPOSITORY}}/blob/{{TAG}}/docs/install.md), [VS Code guide](https://github.com/{{REPOSITORY}}/blob/{{TAG}}/docs/vscode.md), [configuration reference](https://github.com/{{REPOSITORY}}/blob/{{TAG}}/docs/configuration.md), [usage guide](https://github.com/{{REPOSITORY}}/blob/{{TAG}}/docs/usage.md), and [troubleshooting guide](https://github.com/{{REPOSITORY}}/blob/{{TAG}}/docs/troubleshooting.md).

### Release assets

{{ASSETS}}

## Compatibility

- Executable/VSIX targets: Linux, macOS, Windows on x64 and arm64 (`linux-x64`, `linux-arm64`, `darwin-x64`, `darwin-arm64`, `win32-x64`, `win32-arm64`).
- Embedded runtime: stock Node.js `{{NODE_VERSION}}` (no user Node/npm install); no Alpine/musl target.
- Neovim: 0.11–0.13 (pull diagnostics on 0.12+, push fallback on 0.11).
- VS Code: minimum floor `1.91.0` (`engines.vscode: ^1.91.0`), current stable tested `1.148.0`; GitHub-Releases VSIX only (no Marketplace/Open VSX/auto-update), single-root workspace, remote/WSL/container best-effort, no web/virtual/multi-root.
- Go tooling: Go 1.25–1.27 and `gopls` must already be installed separately for Go analysis and `.go` editing.

## Known limitations

{{KNOWN_LIMITATIONS}}

## Integrity and provenance

Verify downloaded assets against `SHA256SUMS` (use `--ignore-missing` when only selected assets were downloaded):

```bash
sha256sum -c SHA256SUMS --ignore-missing
```

Where GitHub artifact attestations are available, verify the executable or VSIX with:

```bash
gh attestation verify gohtml-lsp-{{VERSION}}-linux-x64 --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
gh attestation verify gohtml-lsp-{{VERSION}}-vscode-linux-x64.vsix --repo {{REPOSITORY}} --signer-workflow {{REPOSITORY}}/.github/workflows/release.yml --source-ref refs/tags/{{TAG}}
```

## License, SBOM, and notices

- Project license: MIT (the root `LICENSE` is embedded in each executable and VSIX, extracted with the plugin, and reproduced in `THIRD_PARTY_NOTICES.md`).
- SBOM: `{{SBOM}}` (CycloneDX 1.5 JSON) including the embedded Node.js runtime component, runtime npm dependencies (server and VS Code extension client dependencies), Go modules/helper, escaping fork, plugin, and VS Code extension components.
- Third-party notices: `THIRD_PARTY_NOTICES.md` including the MIT project license, Node.js runtime license/notices, runtime npm dependency texts/attributions, extension dependency notices, Go modules, escaping fork BSD attribution, and plugin notices.
- Release artifacts include the Go `html/template` escaping analyzer fork under its BSD-3-Clause license and notice; the analyzer is analysis-only and never executes templates or user functions.
