# @gohtml/language-server (V1)

One editor-facing language server for Go `html/template` buffers: Go template actions, embedded HTML, CSS, and project-aware TypeScript/JavaScript, with a native Go semantic helper.

## Install (GitHub Releases only)

V1 is distributed from **GitHub Releases only**. Public npm packages, Mason registry packages, and an upstream nvim-lspconfig entry are **not published** for V1; configure Neovim manually as shown below.

Download the server tarball, the helper tarball matching your OS/arch, and `SHA256SUMS` from the repository's GitHub Releases page:

| OS / arch | Helper asset |
|---|---|
| Linux x64 | `gohtml-helper-linux-x64-<version>.tgz` |
| Linux arm64 | `gohtml-helper-linux-arm64-<version>.tgz` |
| macOS x64 | `gohtml-helper-darwin-x64-<version>.tgz` |
| macOS arm64 | `gohtml-helper-darwin-arm64-<version>.tgz` |
| Windows x64 | `gohtml-helper-win32-x64-<version>.tgz` |
| Windows arm64 | `gohtml-helper-win32-arm64-<version>.tgz` |

Example (Linux x64, version `1.0.0`):

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/gohtml-language-server-1.0.0.tgz
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/gohtml-helper-linux-x64-1.0.0.tgz
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
npm install --no-save ./gohtml-language-server-1.0.0.tgz ./gohtml-helper-linux-x64-1.0.0.tgz
```

Verify downloaded assets against `SHA256SUMS`; where GitHub artifact attestations are available, also run:

```bash
gh attestation verify gohtml-language-server-1.0.0.tgz --repo asimmons91/gohtml-lsp
```

The server tarball is platform-neutral and does not bundle a platform helper; the matching helper tarball installs as `@gohtml/helper-<platform>-<arch>` alongside it. The CLI is available at `./node_modules/@gohtml/language-server/dist/cli.js` (or the `gohtml-lsp` bin when installed in a bin directory):

```bash
node ./node_modules/@gohtml/language-server/dist/cli.js --version
node ./node_modules/@gohtml/language-server/dist/cli.js --stdio [--config path/to/.gohtml-lsp.json]
```

### Helper fallback (`go install`)

If a platform helper tarball is unavailable or you prefer a local build, install the helper from the release source archive or repository checkout:

```bash
go install ./gohelper/cmd/gohtml-go-helper
```

Then select it with `helper.path` in `.gohtml-lsp.json` or `GOHTML_HELPER_BIN` in the environment. Helper discovery order is `helper.path` > `GOHTML_HELPER_BIN` > packaged platform helper > `PATH`. Missing or mismatched helpers degrade clearly while HTML/CSS/TypeScript/template syntax still work.

## Neovim (manual setup for V1)

Mason registry packages and an nvim-lspconfig entry are deferred; add the repository's `packages/nvim` directory to `runtimepath` and configure manually:

```lua
vim.opt.runtimepath:prepend('/path/to/gohtml-lsp/packages/nvim')

require('gohtml').setup({
  cmd = { 'node', '/path/to/node_modules/@gohtml/language-server/dist/cli.js', '--stdio' },
  -- helper_path = '/path/to/gohtml-go-helper', -- optional; packaged helper is found automatically
  -- html = true, -- requires the project config to include .html
})
```

The plugin sets up filetypes for `.gotmpl`, `.gohtml`, and `.tmpl`, attaches one `gohtml_lsp` client per buffer, provides `:GohtmlFormat`, `:GohtmlRename`, and `:GohtmlCodeAction`, and exposes `:checkhealth gohtml_lsp`. Formatting is opt-in and format-on-save is never installed by the plugin. Clients advertising pull diagnostics (for example Neovim 0.12+) use `textDocument/diagnostic`; older clients receive push diagnostics and never both.

Keep `gopls` on `.go` files only. Exclude `gotmpl`/`template` from gopls (for example `vim.lsp.config('gopls', { filetypes = { 'go' } })` or `templateExtensions = []`) so it does not duplicate or conflict with template diagnostics. `:checkhealth gohtml_lsp` warns about gopls-on-template conflicts, missing toolchain pieces, helper selection, and diagnostics transport state.

## Configuration

Project settings live in `.gohtml-lsp.json` at the workspace root. Precedence: CLI > `initializationOptions` > project file > `workspace/configuration` > defaults.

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

`.html` is never enabled by default; add it explicitly to `templateExtensions` and opt in from the editor plugin. Custom delimiters can be set globally or per `templateSets` entry, and constant `.Delims(...)` calls are discovered automatically. Framework adapters detect Hugo, Gin, Echo, and Fiber conventions; `adapters.<name>.templateRoots`, `dataType`, and `disabled` provide conservative overrides. See `docs/phase-2-requirements.md` for the full schema and `docs/phase-2-report.md` for acceptance evidence.

## Runtime environment

- Node 26 LTS (`>=26.13.1 <27`)
- Go 1.25–1.27 (for `go/packages`). The contextual escaping fork is pinned to Go 1.25–1.27 behavior.
- TypeScript `<7` is installed with this package for Volar
- Neovim 0.11–0.13 (pull diagnostics on 0.12+; push fallback on 0.11)
- `gopls` is installed separately for Go files and is never spawned or proxied by this server

See [`docs/compatibility.md`](../../docs/compatibility.md) for the exact compatibility matrix, [`docs/known-limitations.md`](../../docs/known-limitations.md) for known limitations, and [`docs/release-checklist.md`](../../docs/release-checklist.md) for release verification.
