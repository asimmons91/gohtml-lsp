# gohtml-lsp Neovim plugin

This directory is the Neovim plugin embedded in each `gohtml-lsp` V1.1 standalone executable. Extract it with:

```bash
./gohtml-lsp-<version>-<target> --extract-plugin ~/.local/share/nvim/gohtml-lsp
```

On Windows PowerShell:

```powershell
& ".\gohtml-lsp-<version>-win32-x64.exe" --extract-plugin "$env:LOCALAPPDATA\nvim\gohtml-lsp"
```

Then add the extracted directory to `runtimepath` and configure the server command with the absolute path to the executable:

```lua
vim.opt.runtimepath:prepend(vim.fn.stdpath('data') .. '/gohtml-lsp')

require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-<version>-<target>', '--stdio' },
  -- helper_path = '/path/to/gohtml-go-helper', -- optional override
  -- html = true, -- requires ".html" in project templateExtensions
})
```

On Windows, use the extracted executable path with `.exe` (for example `C:/Tools/gohtml-lsp-1.1.0-win32-x64.exe`); `vim.fn.stdpath('data') .. '/gohtml-lsp'` resolves to the per-user Neovim data directory used by the Windows extraction command above.

The plugin requires Neovim 0.11–0.13. It registers filetypes for `.gotmpl`, `.gohtml`, and `.tmpl` as `gotmpl`, attaches one `gohtml_lsp` client per template buffer, and provides:

- `:GohtmlFormat` — format the current template (no-op until `format.enabled` is true in `.gohtml-lsp.json`)
- `:GohtmlRename [newName]` — rename the symbol under the cursor
- `:GohtmlCodeAction` — show quick-fix code actions
- `:checkhealth gohtml_lsp` — report server, embedded runtime/helper, Go/gopls, config, conflict, and diagnostics-transport status

It does not install format-on-save, attach or spawn `gopls`, or modify your Neovim config. Keep `gopls` on ordinary `.go` files only:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

## Options

| Option | Default | Description |
|---|---|---|
| `cmd` | `$GOHTML_LSP_SERVER` or `gohtml-lsp` with `--stdio` | Server command list. Use the absolute path to the standalone executable for V1.1. |
| `helper_path` | unset | Sets `GOHTML_HELPER_BIN` for the server process. |
| `html` | `false` | Attach to `.html` buffers. Also requires `".html"` in `.gohtml-lsp.json` `templateExtensions`. |
| `root_markers` | `{ 'go.mod', '.gohtml-lsp.json', '.git' }` | Workspace-root detection markers. |
| `capabilities` | client defaults | Optional LSP client capabilities. |
| `init_options` | `{}` | Passed as LSP `initializationOptions` (config object or `{ gohtml = { ... } }`). |
| `settings` | `{}` | Workspace settings for the `gohtmlLsp` configuration section. |

## Vim help

After extraction, generate help tags once:

```vim
:helptags ~/.local/share/nvim/gohtml-lsp/doc
:help gohtml-lsp
```

See the repository's [installation guide](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/install.md), [configuration reference](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/configuration.md), [usage guide](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/usage.md), and [troubleshooting guide](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/troubleshooting.md) for complete documentation.
