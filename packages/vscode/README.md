# Go HTML Template LSP (`asimmons91.gohtml-lsp`)

VS Code extension for `gohtml-lsp` — completion, hover, navigation, diagnostics, rename, code actions, and opt-in formatting for Go `html/template` files with embedded HTML, CSS, and project-aware TypeScript/JavaScript.

Each release VSIX bundles the matching standalone `gohtml-lsp` executable for its OS/architecture. No Node/npm installation and no separate helper package are required; Go 1.25–1.27 and `gopls` are still installed separately for regular `.go` tooling.

## Install from GitHub Releases

Download `gohtml-lsp-<version>-vscode-<target>.vsix` plus `SHA256SUMS` from the repository's GitHub Releases page, verify the checksum/attestation, and install manually:

```bash
code --install-extension gohtml-lsp-1.2.0-vscode-linux-x64.vsix
```

Or use VS Code's **Extensions → … → Install from VSIX…** command. This extension is **not** published to the Microsoft Marketplace or Open VSX yet; there is no Marketplace auto-update. Upgrade by installing a newer VSIX, and uninstall with `code --uninstall-extension asimmons91.gohtml-lsp`.

The VSIX target must match the extension host's OS/architecture (including remote/WSL/container extension hosts). Web/virtual workspaces, Alpine/musl, BSD, 32-bit targets, and multi-root workspaces are unsupported. Open a single trusted local folder containing your Go template project.

## Features

- Language ID `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl`, with TextMate highlighting and language configuration.
- LSP client over stdio launching the bundled `gohtml-lsp` executable, with server output and setup diagnostics in the **Go HTML Template LSP** Output Channel.
- Full server feature set: template action completion/hover/signature help/definition/references/rename, code actions, document symbols, folding, document links, diagnostics via pull transport, embedded HTML/CSS/TS services, project-aware TypeScript, and opt-in formatting (off by default; no format-on-save installed by the extension).
- `gohtml-lsp` JSON schema validation/autocompletion for `.gohtml-lsp.json`.
- Commands: `Gohtml: Restart Language Server`, `Gohtml: Show Manifest`, `Gohtml: Check Setup`.

## Settings

| Setting | Description |
|---|---|
| `gohtmlLsp.executable` | Optional absolute (or workspace-relative) path to a standalone `gohtml-lsp` executable override. |
| `gohtmlLsp.helperPath` | Optional helper binary path; sets `GOHTML_HELPER_BIN`. |
| `gohtmlLsp.cacheDir` | Optional cache directory; sets `GOHTML_CACHE_DIR`. |
| `gohtmlLsp.configPath` | Optional project config path passed as `--config` (relative paths resolve against the workspace root). |
| `gohtmlLsp.trace.server` | LSP trace level: `off`, `messages`, or `verbose`. |

Project configuration remains in `.gohtml-lsp.json` at the workspace root; the extension does not mirror the full server config schema in VS Code settings. Changing `gohtmlLsp.*` settings restarts the language client, while `.gohtml-lsp.json` changes reload live.

## `.html` opt-in

`.html` is not enabled by default and the extension never attaches to VS Code's built-in `html` language. To use gohtml-lsp on HTML templates, configure both project config (`"templateExtensions": [".html"]`) and a workspace-scoped `files.associations` mapping such as `"templates/**/*.html": "gotmpl"` (or `"*.html"` when all workspace HTML files are templates). Workspace associations apply to every matching HTML file and replace built-in HTML language services for those files.

## Full documentation

See [docs/vscode.md](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/vscode.md), [installation](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/install.md), [configuration](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/configuration.md), [usage](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/usage.md), and [troubleshooting](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/troubleshooting.md).
