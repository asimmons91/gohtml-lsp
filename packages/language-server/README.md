# @gohtml/language-server (Phase 1 Developer Preview)

One editor-facing language server for Go `html/template` buffers: Go template actions, embedded HTML, CSS, and project-aware TypeScript/JavaScript, with a native Go semantic helper.

This is a **local developer preview**. It is not published to npm and is not V1.

## Quick start (local tarball)

From the repository root:

```bash
npm ci
npm run pack:preview
# install the generated tarball into a project or editor tool directory:
npm install --no-save ./dist/gohtml-language-server-0.1.0.tgz
```

The tarball includes the compiled Node server and the helper binary for the build host's `platform-arch`. A helper built with `go install` can also be used via `GOHTML_HELPER_BIN` or `helper.path` in `.gohtml-lsp.json`.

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

The plugin sets up filetypes for `.gotmpl`, `.gohtml`, and `.tmpl`, attaches one `gohtml_lsp` client per buffer, provides `:GohtmlFormat`, and exposes `:checkhealth gohtml_lsp`. gopls must remain on `.go` files only.

## Configuration

Project settings live in `.gohtml-lsp.json` at the workspace root. Precedence: CLI > `initializationOptions` > project file > `workspace/configuration` > defaults.

```json
{
  "templateRoots": ["templates"],
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl"],
  "format": { "enabled": false, "prettier": false, "tabWidth": 2, "useTabs": false },
  "diagnostics": { "undefined": "warning" }
}
```

`.html` is never enabled by default; add it explicitly to `templateExtensions` and opt in from the editor plugin. See `docs/phase-1-requirements.md` for the full schema.

## Runtime environment

- Node LTS (pinned by the repository's `mise.toml` for development; engines `>=26.13.1`)
- Go toolchain (for `go/packages`; helper module Go 1.25+)
- TypeScript `<7` is installed with this package for Volar
- gopls is installed separately for Go files
