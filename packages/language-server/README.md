# gohtml-lsp (V1.1 single-binary distribution)

One self-contained editor executable for Go `html/template` buffers: Go template actions, embedded HTML, CSS, and project-aware TypeScript/JavaScript, with a native Go semantic helper. Each V1.1 executable embeds the stock Node 26 runtime, the compiled Volar/TypeScript server and runtime assets, the matching Go helper, and the Neovim plugin.

New to gohtml-lsp? Start with the repository [README](../../README.md) and the [installation guide](../../docs/install.md), [configuration reference](../../docs/configuration.md), [usage guide](../../docs/usage.md), and [troubleshooting guide](../../docs/troubleshooting.md). This package README is the server/CLI summary; the repository guides cover platform setup and end-user workflows in detail.

## Install (GitHub Releases single executable)

V1.1 replaces the V1 server/helper tarball and `npm install` flow. Public npm packages, Mason registry packages, and an upstream nvim-lspconfig entry are **not published**; configure Neovim manually as shown below.

Download **one executable** for your OS/arch plus `SHA256SUMS` from the repository's GitHub Releases page:

| OS / arch | Executable asset |
|---|---|
| Linux x64 | `gohtml-lsp-<version>-linux-x64` |
| Linux arm64 | `gohtml-lsp-<version>-linux-arm64` |
| macOS x64 | `gohtml-lsp-<version>-darwin-x64` |
| macOS arm64 | `gohtml-lsp-<version>-darwin-arm64` |
| Windows x64 | `gohtml-lsp-<version>-win32-x64.exe` |
| Windows arm64 | `gohtml-lsp-<version>-win32-arm64.exe` |

Example (Linux x64, version `1.1.0`; substitute the matching asset name for your target):

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.1.0/gohtml-lsp-1.1.0-linux-x64
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.1.0/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-lsp-1.1.0-linux-x64 \
  --repo asimmons91/gohtml-lsp \
  --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml \
  --source-ref refs/tags/v1.1.0
chmod +x gohtml-lsp-1.1.0-linux-x64
./gohtml-lsp-1.1.0-linux-x64 --version
```

On macOS, verify selected downloads with `grep -F -e '  gohtml-lsp-1.1.0-darwin-arm64' SHA256SUMS | shasum -a 256 -c -` (use your matching target filename). On Windows PowerShell, verify with (replace `$asset` with your matching target, for example `-win32-arm64.exe`):

```powershell
$asset = 'gohtml-lsp-1.1.0-win32-x64.exe'
$matches = @(Get-Content SHA256SUMS | Where-Object { $_.EndsWith("  $asset") })
if ($matches.Count -ne 1) { throw "expected one SHA256SUMS entry for $asset, found $($matches.Count)" }
foreach ($line in $matches) {
  $hash, $name = $line -split '\s+', 2
  if ((Get-FileHash $name -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { throw "checksum mismatch: $name" }
}
```

Verify checksums and attestations before running the executable.

**Runtime prerequisites:**
- **No Node/npm installation is required.** The executable embeds stock Node 26 LTS (`26.13.1`) and server dependencies/TypeScript assets.
- **No separate helper download is required.** The matching Go helper is embedded and extracted on first use to the per-user cache.
- **Go 1.25–1.27 and `gopls` are expected to be preinstalled** for regular `.go` file tooling and full Go semantic analysis. Missing/out-of-range Go or `gopls` degrades with `:checkhealth` guidance; the executable never downloads or installs them.

### Platform signing notes

- **macOS:** V1.1 executables are ad-hoc signed. Gatekeeper may require right-click Open or `xattr -d com.apple.quarantine <path>` after download. No paid Apple notarization certificate is required for V1.1.
- **Windows:** V1.1 executables are unsigned; Windows SmartScreen may warn. Verify `SHA256SUMS` and the GitHub attestation before allowing execution.
- **Linux:** ensure the downloaded executable has the executable bit (`chmod +x`).

## Neovim setup (manual, plugin embedded)

Extract the embedded plugin tree from the executable you downloaded, then add it to `runtimepath`:

```bash
./gohtml-lsp-1.1.0-linux-x64 --extract-plugin ~/.local/share/nvim/gohtml-lsp
```

`--extract-plugin` creates the directory, writes the plugin tree, is idempotent for the same version, and fails with an actionable error if differing files already exist. Pass `--force` to overwrite differing files. It does not require Node, the helper, or network access, and it does not edit Neovim config automatically.

```lua
vim.opt.runtimepath:prepend(vim.fn.expand('~/.local/share/nvim/gohtml-lsp'))

require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-1.1.0-linux-x64', '--stdio' },
  -- helper_path = '/path/to/gohtml-go-helper', -- optional override; embedded helper is extracted automatically
  -- html = true, -- requires the project config to include .html
})
```

The plugin sets up filetypes for `.gotmpl`, `.gohtml`, and `.tmpl`, attaches one `gohtml_lsp` client per buffer, provides `:GohtmlFormat`, `:GohtmlRename`, and `:GohtmlCodeAction`, and exposes `:checkhealth gohtml_lsp`. Formatting is opt-in and format-on-save is never installed by the plugin. Clients advertising pull diagnostics (for example Neovim 0.12+) use `textDocument/diagnostic`; older clients receive push diagnostics and never both.

Keep `gopls` on `.go` files only:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

`:checkhealth gohtml_lsp` reports the embedded Node/TypeScript runtime, embedded helper extraction path/handshake, Go/gopls status, gopls-on-template conflicts, and diagnostics transport state. Do not clear gohtml-lsp's `.gohtml-lsp.json` `templateExtensions` to exclude gopls; exclude `gotmpl`/`template` from gopls instead.

## CLI reference

```bash
gohtml-lsp [--stdio] [--config PATH]
gohtml-lsp --version
gohtml-lsp --help
gohtml-lsp --extract-plugin DIR [--force]
gohtml-lsp --print-helper-path
gohtml-lsp --print-manifest
```

- `--stdio` / `--config` are used by editors.
- `--extract-plugin DIR` extracts the embedded Neovim plugin files (including plugin docs) plus the project `LICENSE`.
- `--print-helper-path` extracts/reuses the embedded Go helper and prints its cache path.
- `--print-manifest` prints embedded app/runtime/helper metadata JSON.
- `--version` reports the V1.1 app version.

See the [usage guide](../../docs/usage.md) for the full CLI and plugin command reference.

### Helper cache and overrides

The embedded helper is extracted atomically to a user-writable cache keyed by app version/target/helper SHA-256: `$XDG_CACHE_HOME/gohtml-lsp/...` on Linux (or `~/.cache`), `~/Library/Caches/gohtml-lsp/...` on macOS, `%LOCALAPPDATA%\gohtml-lsp\...` on Windows. Embedded TypeScript SDK assets are similarly extracted under `<cache root>/typescript/` for packaged runs. Cache entries are reused on subsequent runs and replaced if corrupted or upgraded; stale version/target/hash and TypeScript cache entries older than 24 hours are pruned automatically (never unrelated directories under `GOHTML_CACHE_DIR`). Set `GOHTML_CACHE_DIR` to relocate the cache root, or set `helper.path` in `.gohtml-lsp.json` / `GOHTML_HELPER_BIN` to override the helper. Helper discovery order is `helper.path` > `GOHTML_HELPER_BIN` > embedded extracted helper > `PATH`.

To clear cached helpers/uninstall, remove the `gohtml-lsp` cache directory and the executable (and any extracted plugin directory you created).

### Migrating from V1 tarball / 0.1.0 preview installs

V1 (Phase 3) used GitHub Release server/helper tarballs and `npm install --no-save ...`; the Phase 1/2 local preview used `npm run pack:preview` and a single `dist/gohtml-language-server-0.1.0.tgz` tarball. V1.1 retires that install path: download one executable for your OS/arch, verify it, extract the embedded plugin with `--extract-plugin`, and point Neovim `cmd` at the executable. `pack:preview` remains a repository source-development helper only, not a release install path. The `.gohtml-lsp.json` schema/precedence, `.html` opt-in, opt-in formatting, and diagnostics defaults are unchanged.

## Workspace trust and security

- gohtml-lsp never executes Go templates, project functions, or user code in analyzers, diagnostics, formatting, or tests.
- The standalone executable contains an embedded stock Node 26 runtime and extracts only its embedded Go helper to the version/hash-keyed cache; it does not download or install code at runtime.
- Project-local binaries are not executed by default; optional Prettier is resolved from the user's project only when explicitly enabled, and `gopls` is user-installed and managed separately. The Go toolchain is used for `go/packages` type loading.
- Volar/TypeScript versions are pinned inside each executable; keep `gopls` on `.go` files only.
- Only open projects you trust. Review `.gohtml-lsp.json` and `helper.path`/cache overrides before running in an untrusted workspace, and treat server logs/diagnostics as potentially containing project source details.

## Configuration

Project settings live in `.gohtml-lsp.json` at the workspace root. Precedence: CLI > `initializationOptions` > project file > `workspace/configuration` > defaults. The current CLI's only configuration action is `--config`/`-c`, which selects the project config file path, so `initializationOptions` still overrides values from that file.

```json
{
  "templateRoots": ["templates"],
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl"],
  "delimiters": { "left": "{{", "right": "}}" },
  "adapters": {
    "gin": { "templateRoots": ["templates"] }
  },
  "format": { "enabled": false, "prettier": false, "tabWidth": 2, "useTabs": false },
  "diagnostics": { "undefined": "warning", "escaping": "warning" }
}
```

`.html` is never enabled by default; add it explicitly to `templateExtensions` and opt in from the editor plugin. Custom delimiters can be set globally or per `templateSets` entry, and constant `.Delims(...)` calls are discovered automatically. Framework adapters detect Hugo, Gin, Echo, and Fiber conventions; `adapters.<name>.templateRoots`, `dataType`, and `disabled` provide conservative overrides. See [Configuration](../../docs/configuration.md) for the full end-user schema and examples; acceptance evidence is in the [Phase 2 report](../../docs/phase-2-report.md).

## Runtime environment and compatibility

- End-user executable targets: Linux, macOS, Windows on x64/arm64 (no Alpine/musl target).
- Embedded Node.js runtime: stock Node.js `26.13.1` (end users do not need Node/npm installed).
- Go: Go 1.25–1.27 and `gopls` installed separately by the user for Go analysis and `.go` editing.
- Neovim: 0.11–0.13 (pull diagnostics on 0.12+, push fallback on 0.11).
- Source development: Node 26.13.1+/npm and Go 1.27.4 as pinned in `mise.toml`.

See the [compatibility matrix](../../docs/compatibility.md), [known limitations](../../docs/known-limitations.md), [installation guide](../../docs/install.md), [usage guide](../../docs/usage.md), [troubleshooting guide](../../docs/troubleshooting.md), [release checklist](../../docs/release-checklist.md), [Phase 4 requirements](../../docs/phase-4-requirements.md), and [Phase 4 report](../../docs/phase-4-report.md).
