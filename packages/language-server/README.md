# @gohtml/language-server (Phase 2 / V1 feature complete)

One editor-facing language server for Go `html/template` buffers: Go template actions, embedded HTML, CSS, and project-aware TypeScript/JavaScript, with a native Go semantic helper.

## Quick start (local tarball)

From the repository root:

```bash
npm ci
npm run pack:preview
# installs the server tarball; the matching optional platform helper tarball is also produced in dist/
npm install --no-save ./dist/gohtml-language-server-0.1.0.tgz
```

`npm run pack:preview` produces the compiled Node server plus the host platform helper package
(`@gohtml/helper-<platform>-<arch>`). Published packages declare all six Linux/macOS/Windows
amd64/arm64 helper packages as optional dependencies, so npm selects the matching native binary at
install time. Unsupported platforms install the server and degrade clearly; the Go helper can also
be installed with `go install ./gohelper/cmd/gohtml-go-helper` and selected with
`GOHTML_HELPER_BIN` or `helper.path`.

CLI:

```bash
gohtml-lsp --stdio [--config path/to/.gohtml-lsp.json]
gohtml-lsp --version
```

## Neovim

Add the repository's `packages/nvim` directory to `runtimepath` and call:

```lua
require('gohtml').setup({
  cmd = { 'gohtml-lsp', '--stdio' }, -- or absolute path to dist/cli.js with node
  -- helper_path = '/path/to/gohtml-go-helper',
  -- html = true, -- requires the project config to include .html
})
```

The plugin sets up filetypes for `.gotmpl`, `.gohtml`, and `.tmpl`, attaches one `gohtml_lsp` client
per buffer, provides `:GohtmlFormat`, `:GohtmlRename`, and `:GohtmlCodeAction`, and exposes
`:checkhealth gohtml_lsp`. gopls must remain on `.go` files only. Clients advertising pull diagnostics
(for example Neovim 0.12+) use `textDocument/diagnostic`; older clients receive push diagnostics
and never both.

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

- Node LTS (pinned by the repository's `mise.toml` for development; engines `>=26.13.1`)
- Go toolchain 1.25+ (for `go/packages`). The contextual escaping fork is pinned to Go 1.25-1.27 behavior.
- TypeScript `<7` is installed with this package for Volar
- gopls is installed separately for Go files
