# Install and platform setup

This guide covers installing the V1.2 standalone `gohtml-lsp` executable, verifying it, extracting the embedded Neovim plugin, installing the GitHub-Releases VS Code VSIX, and connecting an editor. It assumes you already have **Go 1.25–1.27** and **`gopls`** installed separately for regular `.go` tooling. Node/npm and a separate helper package are not needed.

## Supported platforms

| OS / architecture | Executable asset | VS Code VSIX asset |
|---|---|---|
| Linux x64 (glibc) | `gohtml-lsp-<version>-linux-x64` | `gohtml-lsp-<version>-vscode-linux-x64.vsix` |
| Linux arm64 (glibc) | `gohtml-lsp-<version>-linux-arm64` | `gohtml-lsp-<version>-vscode-linux-arm64.vsix` |
| macOS x64 | `gohtml-lsp-<version>-darwin-x64` | `gohtml-lsp-<version>-vscode-darwin-x64.vsix` |
| macOS arm64 | `gohtml-lsp-<version>-darwin-arm64` | `gohtml-lsp-<version>-vscode-darwin-arm64.vsix` |
| Windows x64 | `gohtml-lsp-<version>-win32-x64.exe` | `gohtml-lsp-<version>-vscode-win32-x64.vsix` |
| Windows arm64 | `gohtml-lsp-<version>-win32-arm64.exe` | `gohtml-lsp-<version>-vscode-win32-arm64.vsix` |

Alpine/musl, BSD, and 32-bit targets are not supported in V1.2. Each executable embeds the stock Node.js `26.13.1` runtime, the server bundle/dependencies/TypeScript assets, the matching target Go helper, and the Neovim plugin tree; each VSIX bundles the matching canonical executable.

V1.2 is distributed from GitHub Releases only. Public npm packages, Mason registry packages, and upstream nvim-lspconfig configs are not published. V1 tarballs and the `npm install` installation path are retired. The VS Code extension is not published to the Microsoft Marketplace or Open VSX in V1.2 and has no Marketplace auto-update.

## Prerequisites

- **Go 1.25–1.27** on `PATH` (or available to the environment that launches Neovim). The Go helper uses the Go toolchain for `go/packages` analysis.
- **`gopls`** on `PATH` for editing ordinary `.go` files. `gohtml-lsp` never spawns or proxies `gopls`.
- **Neovim 0.11–0.13** if using the embedded Neovim plugin. Neovim 0.12+ uses pull diagnostics; 0.11 uses push diagnostics.
- **VS Code 1.91.0 minimum** (`^1.91.0`), with `1.148.0` current stable tested, if using the GitHub-Releases VSIX extension. The VSIX target must match the extension host OS/architecture; Marketplace/Open VSX is not used.
- **No Node/npm installation** is required by end users. The embedded Node runtime and TypeScript SDK are inside the executable.
- **No separate helper download** is required. The matching Go helper is embedded and extracted on first use to a per-user cache.

Missing or unsupported Go/gopls degrades with `:checkhealth gohtml_lsp` (Neovim) or `Gohtml: Check Setup` (VS Code) warnings or errors while HTML/CSS/TypeScript and local template syntax continue to work.

## Download and verify

Download the executable matching your OS/architecture plus `SHA256SUMS` from the repository's [GitHub Releases page](https://github.com/asimmons91/gohtml-lsp/releases). Also available in each release are the CycloneDX SBOM (`gohtml-lsp-<version>.cdx.json`) and `THIRD_PARTY_NOTICES.md`.

Verify checksums and the GitHub build provenance attestation before running the executable. The examples below use version `1.2.0`; replace it with the release version you are installing and substitute your target asset name.

### Linux

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/gohtml-lsp-1.2.0-linux-x64
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-lsp-1.2.0-linux-x64 \
  --repo asimmons91/gohtml-lsp \
  --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml \
  --source-ref refs/tags/v1.2.0
chmod +x gohtml-lsp-1.2.0-linux-x64
./gohtml-lsp-1.2.0-linux-x64 --version
```

### macOS

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/gohtml-lsp-1.2.0-darwin-arm64
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/SHA256SUMS
grep -F -e '  gohtml-lsp-1.2.0-darwin-arm64' SHA256SUMS | shasum -a 256 -c -
gh attestation verify gohtml-lsp-1.2.0-darwin-arm64 \
  --repo asimmons91/gohtml-lsp \
  --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml \
  --source-ref refs/tags/v1.2.0
chmod +x gohtml-lsp-1.2.0-darwin-arm64
./gohtml-lsp-1.2.0-darwin-arm64 --version
```

macOS builds are ad-hoc code-signed, not notarized with a paid Apple certificate. Gatekeeper may require right-click **Open** or removing the quarantine attribute after you verify the download:

```bash
xattr -d com.apple.quarantine gohtml-lsp-1.2.0-darwin-arm64
```

### Windows (PowerShell)

```powershell
$version = '1.2.0'
$asset = "gohtml-lsp-$version-win32-x64.exe"
Invoke-WebRequest -Uri "https://github.com/asimmons91/gohtml-lsp/releases/download/v$version/$asset" -OutFile $asset
Invoke-WebRequest -Uri "https://github.com/asimmons91/gohtml-lsp/releases/download/v$version/SHA256SUMS" -OutFile SHA256SUMS

$checksumLines = @(Get-Content SHA256SUMS | Where-Object { $_.EndsWith("  $asset") })
if ($checksumLines.Count -ne 1) { throw "expected one SHA256SUMS entry for $asset, found $($checksumLines.Count)" }
foreach ($line in $checksumLines) {
  $hash, $name = $line -split '\s+', 2
  if ((Get-FileHash $name -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { throw "checksum mismatch: $name" }
}

gh attestation verify $asset --repo asimmons91/gohtml-lsp `
  --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml `
  --source-ref "refs/tags/v$version"

& ".\$asset" --version
```

Windows builds are unsigned, so SmartScreen may warn when you run them. Verify `SHA256SUMS` and the attestation before allowing execution.

## Visual Studio Code extension (GitHub Releases VSIX)

Download the VSIX matching your extension host's OS/architecture (`gohtml-lsp-<version>-vscode-<target>.vsix`) plus `SHA256SUMS`, verify the checksum and GitHub provenance attestation, and install it manually:

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/gohtml-lsp-1.2.0-vscode-linux-x64.vsix
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.2.0/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-lsp-1.2.0-vscode-linux-x64.vsix \
  --repo asimmons91/gohtml-lsp \
  --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml \
  --source-ref refs/tags/v1.2.0
code --install-extension gohtml-lsp-1.2.0-vscode-linux-x64.vsix
```

Alternatively use VS Code's **Extensions → … → Install from VSIX…**. The extension ID is `asimmons91.gohtml-lsp`; upgrade by installing a newer VSIX with `--force`/the UI, and uninstall with `code --uninstall-extension asimmons91.gohtml-lsp`. There is no Marketplace/Open VSX release or auto-update in V1.2. Open a single trusted local folder (multi-root uses the first folder only; restricted/virtual workspaces are unsupported), keep Go 1.25–1.27 + `gopls` on PATH for full Go tooling, and run `Gohtml: Check Setup` from the Command Palette if needed. `.html` opt-in requires `.html` in `.gohtml-lsp.json` `templateExtensions` plus a workspace-scoped `files.associations` mapping (for example `"**/templates/**/*.html": "gotmpl"`). See the [VS Code guide](vscode.md) for settings, schema, `.html` details, remote/WSL/container best-effort notes, signing, troubleshooting, and target selection.

## Extract the Neovim plugin

The Neovim plugin is embedded in the executable. Extract it to a directory you control; `--extract-plugin` does not require Node, the Go helper, or network access, and it never edits your Neovim config.

Linux/macOS (use the executable filename for your downloaded target):

```bash
./gohtml-lsp-<version>-<target> --extract-plugin ~/.local/share/nvim/gohtml-lsp
```

Windows PowerShell (replace the asset name with your target):

```powershell
& ".\gohtml-lsp-1.2.0-win32-x64.exe" --extract-plugin "$env:LOCALAPPDATA\nvim\gohtml-lsp"
```

The command creates the directory, copies the plugin files plus the project `LICENSE`, and is idempotent for the same version. If differing files already exist, it fails with an actionable error; pass `--force` to overwrite them:

```bash
./gohtml-lsp-<version>-<target> --extract-plugin ~/.local/share/nvim/gohtml-lsp --force
```

To use the extracted Vim help, generate help tags once and then open `:help gohtml-lsp`:

```vim
:helptags ~/.local/share/nvim/gohtml-lsp/doc
:help gohtml-lsp
```

If your Neovim uses a different data directory, find it with `nvim --headless -c "lua print(vim.fn.stdpath('data'))" -c q` and extract under that directory.

## Configure Neovim

Add the extracted plugin to `runtimepath` and configure `require('gohtml').setup()` with the absolute path to your executable. Place this in your Neovim config (for example `~/.config/nvim/init.lua`):

```lua
vim.opt.runtimepath:prepend(vim.fn.expand('~/.local/share/nvim/gohtml-lsp'))

require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-1.2.0-linux-x64', '--stdio' },
  -- helper_path = '/path/to/gohtml-go-helper', -- optional explicit helper override
  -- html = true, -- opt in to .html buffers; also add ".html" to templateExtensions
})
```

On Windows, use a path with forward slashes or escaped backslashes inside Lua:

```lua
vim.opt.runtimepath:prepend(vim.fn.stdpath('data') .. '/gohtml-lsp')

require('gohtml').setup({
  cmd = { 'C:/Tools/gohtml-lsp-1.2.0-win32-x64.exe', '--stdio' },
})
```

The plugin sets up filetypes for `.gotmpl`, `.gohtml`, and `.tmpl`, attaches one `gohtml_lsp` client per matching buffer, and adds `:GohtmlFormat`, `:GohtmlRename`, and `:GohtmlCodeAction`. It never installs format-on-save, and formatting remains off until enabled in `.gohtml-lsp.json`.

Keep `gopls` on ordinary `.go` buffers only:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

Do not remove template extensions from gohtml-lsp's config to avoid gopls conflicts; exclude template filetypes from gopls instead.

Run `:checkhealth gohtml_lsp` after opening a template file. It reports the embedded runtime, helper extraction/handshake, Go/gopls status, config validity, gopls-on-template conflicts, and the active diagnostics transport.

Plugin options, commands, formatting opt-in, and `.html` opt-in are described in [Using gohtml-lsp](usage.md).

## Generic LSP client setup

Any LSP 3.17 client can launch the executable over stdio:

- **Command:** `/absolute/path/to/gohtml-lsp --stdio` (optionally `--config /path/to/.gohtml-lsp.json`).
- **Workspace root:** the project root containing `go.mod` and/or `.gohtml-lsp.json`.
- **Language ID:** use `gotmpl` for `.gotmpl`, `.gohtml`, `.tmpl`, and opt-in `.html` buffers. The server advertises UTF-16 position encoding.
- **Initialization options:** pass config as `initializationOptions: { gohtml: { ... } }` or a bare config object. See [Configuration](configuration.md).
- **Workspace configuration:** if the client supports `workspace/configuration`, the server requests section `gohtmlLsp`.
- **Template files:** register only the extensions you want (`templateExtensions`, default `.gotmpl`, `.gohtml`, `.tmpl`). Register `.html` only after adding it to config and opting the client in.
- **gopls:** keep `gopls` attached only to `.go` buffers, not template buffers.

`--stdio` reserves stdout for LSP framing; diagnostics and startup/config messages are written to stderr.

## First run, helper cache, and runtime diagnostics

On first use in a packaged executable, the embedded Go helper is extracted atomically to a user cache keyed by app version, target, and helper SHA-256. Embedded TypeScript SDK assets are extracted under the same cache root for packaged runs.

| Platform | Default cache root |
|---|---|
| Linux | `$XDG_CACHE_HOME/gohtml-lsp` (default `~/.cache/gohtml-lsp`) |
| macOS | `~/Library/Caches/gohtml-lsp` |
| Windows | `%LOCALAPPDATA%\gohtml-lsp` |

Set `GOHTML_CACHE_DIR` to relocate the cache root. Useful diagnostics:

```bash
# Print the version reported by the executable
./gohtml-lsp-1.2.0-linux-x64 --version

# Extract/reuse the embedded helper and print its cache path
./gohtml-lsp-1.2.0-linux-x64 --print-helper-path

# Print embedded app/runtime/helper metadata as JSON
./gohtml-lsp-1.2.0-linux-x64 --print-manifest
```

The helper is extracted once per version/target/hash and reused on later runs. Corrupt or truncated cache files are replaced; stale version/target/hash and TypeScript cache entries older than 24 hours are pruned. Only version-shaped entries that belong to gohtml-lsp are touched, even when `GOHTML_CACHE_DIR` points at a shared directory. Read-only install directories work because nothing is written next to the executable.

Helper discovery order is:

1. `helper.path` in `.gohtml-lsp.json`
2. `GOHTML_HELPER_BIN` environment variable (or Neovim plugin `helper_path`)
3. Embedded extracted helper (packaged executable)
4. `gohtml-go-helper` on `PATH`

If helper extraction fails or an override is missing/invalid, semantic Go-template features degrade with diagnostics/health messages while HTML, CSS, TypeScript, and local template syntax continue to work. See [Troubleshooting](troubleshooting.md).

## Migrating from V1 tarballs or the 0.1 preview

V1 and earlier previews used GitHub Release server/helper tarballs plus `npm install` or `npm run pack:preview`. V1.2 retires that install path:

1. Download the single executable for your OS/architecture and verify its checksum and attestation.
2. Make it executable on Unix (`chmod +x`).
3. Run `--extract-plugin <dir>` and add that directory to Neovim's `runtimepath`.
4. Change `require('gohtml').setup()` `cmd` to `{ '/absolute/path/to/gohtml-lsp[.exe]', '--stdio' }`.
5. Remove old V1 tarball/server installations if you no longer use them.

The `.gohtml-lsp.json` schema, precedence, `.html` opt-in, opt-in formatting, diagnostics defaults, and V1 feature behavior are unchanged. No separate `gohtml-go-helper` installation is needed; the embedded helper replaces the V1 helper package/tarball and `PATH` fallback remains available if you explicitly want a local build.

## Uninstall

Remove:

1. The downloaded executable.
2. The extracted plugin directory you created.
3. The `gohtml-lsp` cache directory (`~/.cache/gohtml-lsp`, `~/Library/Caches/gohtml-lsp`, `%LOCALAPPDATA%\gohtml-lsp`, or your `GOHTML_CACHE_DIR` override).

Removing the cache directory removes extracted helpers and cached TypeScript assets. Stale cache entries are also pruned automatically over time, but manual removal is safe at any time.

## Related docs

- [Visual Studio Code extension](vscode.md)
- [Configuration reference](configuration.md)
- [Using gohtml-lsp](usage.md)
- [Troubleshooting](troubleshooting.md)
- [Compatibility matrix](compatibility.md)
- [Known limitations](known-limitations.md)
