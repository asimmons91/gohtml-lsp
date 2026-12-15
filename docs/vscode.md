# Visual Studio Code extension

The gohtml-lsp VS Code extension provides Go `html/template` language support through the bundled `gohtml-lsp` executable. It is distributed **only as GitHub Releases VSIX assets** in V1.2 — it is not published to the Microsoft Marketplace or Open VSX, and there is no Marketplace auto-update.

## Prerequisites

- **VS Code:** minimum floor `1.91.0` (`engines.vscode: ^1.91.0`); `1.148.0` is the current stable tested version. The VSIX target must match the extension host's OS/architecture. Other VS Code versions outside this policy are not release-gated.
- **Go 1.25–1.27** and **`gopls`** installed separately on the `PATH` visible to VS Code/extension host for full Go semantic analysis and ordinary `.go` file editing. The extension never downloads or installs them. Missing/unsupported Go or missing `gopls` is reported by `Gohtml: Check Setup` and degrades gracefully.
- **No Node/npm installation or separate helper package** is required. Each VSIX bundles the matching standalone `gohtml-lsp` executable, which embeds stock Node.js `26.13.1`, the server/TypeScript assets, the Go helper, and the Neovim plugin.
- A **single trusted local file folder**. Multi-root workspaces are unsupported (the extension warns and uses the first folder only); restricted/Untrusted and virtual workspaces are unsupported by the extension manifest. Web extensions, Alpine/musl, BSD, and 32-bit targets are not supported. Remote/WSL/container hosts are best-effort when the matching target VSIX is installed on the extension host.

## Install from GitHub Releases

Download the VSIX for your target plus `SHA256SUMS` from the [GitHub Releases page](https://github.com/asimmons91/gohtml-lsp/releases), verify the checksum and attestation, then install manually.

| OS / architecture | VSIX asset |
|---|---|
| Linux x64 (glibc) | `gohtml-lsp-<version>-vscode-linux-x64.vsix` |
| Linux arm64 (glibc) | `gohtml-lsp-<version>-vscode-linux-arm64.vsix` |
| macOS x64 | `gohtml-lsp-<version>-vscode-darwin-x64.vsix` |
| macOS arm64 | `gohtml-lsp-<version>-vscode-darwin-arm64.vsix` |
| Windows x64 | `gohtml-lsp-<version>-vscode-win32-x64.vsix` |
| Windows arm64 | `gohtml-lsp-<version>-vscode-win32-arm64.vsix` |

Example (Linux x64; replace version/target):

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

Alternatively use VS Code's **Extensions → … → Install from VSIX…** command. The extension ID is `asimmons91.gohtml-lsp`.

On macOS verify selected downloads with `grep -F -e '  gohtml-lsp-<version>-vscode-darwin-arm64.vsix' SHA256SUMS | shasum -a 256 -c -`, and use the matching Windows PowerShell checksum snippet from [Install and platform setup](install.md#download-and-verify). Verify checksums/attestations before installing.

### Upgrade and uninstall

- **Upgrade:** download the newer VSIX for the same target and run `code --install-extension <newer.vsix> --force` (or use **Install from VSIX…** again). There is no Marketplace auto-update.
- **Uninstall:** `code --uninstall-extension asimmons91.gohtml-lsp` or use VS Code's Extensions UI. Remove the `gohtml-lsp` cache directory too if you want to clear extracted helpers/TypeScript assets; see [uninstall notes](install.md#uninstall).
- The extension version must match the bundled executable version; mixing an older/newer VSIX with a custom `gohtmlLsp.executable` whose version/target differs fails validation with an actionable error.

### Signing and platform warnings

- **macOS:** the bundled executable is ad-hoc signed and the VSIX contains it unchanged. Gatekeeper may require right-click **Open** or `xattr -d com.apple.quarantine <file>` after verifying the download.
- **Windows:** the bundled `.exe` is unsigned and Windows SmartScreen may warn; verify `SHA256SUMS`/attestation before allowing install or execution.
- **Linux:** the embedded executable retains executable mode in the VSIX; extension activation can bootstrap a safe per-user copy if extraction loses the executable bit.
- Integrity is provided by `SHA256SUMS` and GitHub OIDC provenance attestations (not Marketplace signing) in V1.2.

## Open a project and start

1. Open a single local folder containing your Go `html/template` project (and `go.mod` / `.gohtml-lsp.json`).
2. Trust the workspace if prompted. In Restricted Mode the extension stays inactive by design.
3. Open a `.gotmpl`, `.gohtml`, or `.tmpl` file. The extension activates on language `gotmpl` and starts the bundled executable with `--stdio`.
4. Run **`Gohtml: Check Setup`** from the Command Palette if setup diagnostics are needed. Output appears in the **Go HTML Template LSP** Output Channel.

The extension contributes language ID `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl` with TextMate highlighting and language configuration, and uses the same server/helper semantics as the standalone executable.

## `.html` opt-in

`.html` is **never** enabled automatically. The extension does not contribute/attach to VS Code's built-in `html` language, avoiding duplicate built-in HTML/CSS/TS services. To use gohtml-lsp for HTML templates, opt in on both sides:

1. Add `".html"` to `templateExtensions` in `.gohtml-lsp.json`:

```json
{
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl", ".html"]
}
```

2. Map the template HTML files in workspace `.vscode/settings.json` using a path-scoped glob (recommended), for example:

```json
{
  "files.associations": {
    "**/templates/**/*.html": "gotmpl"
  }
}
```

Use `"**/*.html": "gotmpl"` only when **all** HTML files in the workspace are Go templates. Workspace associations apply to every matching HTML file and replace VS Code's built-in HTML language services for those files. Unmatched `.html` files remain ordinary `html` buffers and are not handled by this extension.

## Configuration

### Project config: `.gohtml-lsp.json`

`.gohtml-lsp.json` at the workspace root remains the canonical full configuration (template discovery, `templateSets`, `dataTypes`, delimiters, adapters, TypeScript/tsconfig, formatting, diagnostics, Go build tags, helper path/timeout). The extension contributes a JSON schema for `.gohtml-lsp.json` so VS Code provides validation, autocomplete, and documentation while editing. See [Configuration](configuration.md) for the complete field reference. Project config changes reload live through the server watcher.

### Minimal VS Code settings

Open Settings and search for `gohtmlLsp`:

| Setting | Purpose |
|---|---|
| `gohtmlLsp.executable` | Optional path to a standalone `gohtml-lsp` executable override (absolute or workspace-relative). Leave empty to use the bundled target executable. |
| `gohtmlLsp.helperPath` | Optional helper binary path; maps to `GOHTML_HELPER_BIN`. Leave empty for embedded extraction/PATH behavior. |
| `gohtmlLsp.cacheDir` | Optional helper/TypeScript asset cache root; maps to `GOHTML_CACHE_DIR`. Leave empty for the platform default cache. |
| `gohtmlLsp.configPath` | Optional project config path passed as `--config` instead of `<workspace root>/.gohtml-lsp.json`; relative paths resolve against the workspace root. |
| `gohtmlLsp.trace.server` | LSP trace output in the extension Output Channel: `off` (default), `messages`, or `verbose`. |

The extension intentionally does **not** mirror the full server config into VS Code settings. Changing any `gohtmlLsp.*` setting restarts the language client; changing `.gohtml-lsp.json` reloads project config without restarting.

### Commands

| Command | Behavior |
|---|---|
| `Gohtml: Restart Language Server` (`gohtmlLsp.restart`) | Stops and restarts the language client with current settings. |
| `Gohtml: Show Manifest` (`gohtmlLsp.showManifest`) | Runs the selected executable's `--print-manifest` and writes JSON metadata to the Output Channel. |
| `Gohtml: Check Setup` (`gohtmlLsp.checkSetup`) | Writes a setup report covering extension/server versions/target, embedded executable selection, helper extraction/path, Go version, gopls availability, project config status, multi-root warning, `.html` opt-in guidance, and trace setting. |

## Features and formatting

The extension exposes the full server feature set through standard VS Code LSP integration: template action completion, hover, signature help, definition, references, rename, minimal code actions, document symbols, folding ranges, document links, diagnostics, and formatting; embedded HTML/CSS and project-aware TypeScript/JavaScript services; and conservative diagnostics with pull diagnostics (VS Code advertises support). The extension never attaches/spawns `gopls` for template buffers and never executes templates or user functions.

Formatting remains **opt-in and off by default** in `.gohtml-lsp.json` (`"format": { "enabled": true }`). The extension does not install format-on-save; `editor.formatOnSave` only invokes formatting if you enable it and the server returns edits. Optional project-local Prettier (`"prettier": true`) remains limited to action-free `<style>`/`<script>` blocks and degrades cleanly if missing or failing. With formatting disabled, VS Code's Format Document command returns no edits.

## Workspace trust, cache, and uninstall

- The extension declares `capabilities.untrustedWorkspaces.supported: false` and `capabilities.virtualWorkspaces.supported: false`; it does not launch the server in restricted/untrusted or virtual workspaces.
- The server never executes templates, does not download/install code at runtime, and uses the embedded helper extracted to the per-user cache (`$XDG_CACHE_HOME/gohtml-lsp`, `~/Library/Caches/gohtml-lsp`, `%LOCALAPPDATA%\gohtml-lsp`, or `GOHTML_CACHE_DIR`). Helper discovery remains `helper.path` > `GOHTML_HELPER_BIN`/`helperPath` > embedded > `PATH`.
- If the extension install directory loses the executable bit, activation bootstraps a bounded, version/target/hash-keyed executable copy under extension global storage; it does not write inside the extension installation directory or beside the executable.
- Uninstall the extension with VS Code/a CLI and remove the cache directory if desired. The standalone executable/Neovim plugin can be uninstalled separately; the VSIX does not modify Neovim config.
- Only open trusted projects. Review `.gohtml-lsp.json`, `gohtmlLsp.executable`, `helperPath`, and cache overrides before use; treat Output Channel logs/diagnostics as potentially containing project source details.

## Troubleshooting

- **No extension features on a template file:** confirm the file extension is `.gotmpl`/`.gohtml`/`.tmpl`, the folder is trusted and local, open a single-root folder, and run `Gohtml: Check Setup` / inspect the **Go HTML Template LSP** Output Channel.
- **`.html` still uses built-in HTML:** confirm BOTH `.html` is in `.gohtml-lsp.json` `templateExtensions` and workspace `files.associations` uses a matching `**/...` glob (for example `**/templates/**/*.html`). Check `files.associations` in workspace settings.
- **Executable/helper errors:** run `Gohtml: Show Manifest` or `Gohtml: Check Setup`; remove a broken `gohtmlLsp.executable` override or point it at a valid matching-version executable; verify cache/helper permissions and `GOHTML_CACHE_DIR`.
- **Go/gopls warnings:** install Go 1.25–1.27 and `gopls` separately and ensure they are on the `PATH` visible to VS Code (GUI-launched editors may not inherit shell PATH). The extension never installs them.
- **gopls conflict in `.go` files:** keep `gopls` attached to `.go` files only; it must not attach to `gotmpl` template buffers.
- **Settings appear stuck:** `gohtmlLsp.*` changes restart the client after a short debounce; `.gohtml-lsp.json` reloads live. Check the Output Channel for server/config errors; config issues also appear on stderr/Output Channel.
- **Checksum/attestation/signature:** verify the VSIX matches `SHA256SUMS` and the release tag attestation. macOS uses ad-hoc signing; Windows builds are unsigned (SmartScreen guidance).

See [Troubleshooting](troubleshooting.md), [Compatibility matrix](compatibility.md), and [Known limitations](known-limitations.md) for more.
