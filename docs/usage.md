# Using gohtml-lsp

Once installed and attached, gohtml-lsp owns template buffers while `gopls` remains on ordinary `.go` files. This guide describes what the server provides, the embedded Neovim plugin behavior, the CLI, formatting, and workspace-trust expectations.

## Editing model

- **One client per template buffer.** Go html/template files have filetype/language ID `gotmpl` (`.gotmpl`, `.gohtml`, `.tmpl`; `.html` only with explicit opt-in). `gopls` must not attach to those buffers.
- **Two semantic backends behind one LSP.**
  - Go template actions and template semantics are handled by the embedded native Go helper (`go/packages` + `go/types` + an analysis-only escaping fork).
  - Everything outside actions (embedded HTML, CSS, `<script>`/`on*` JavaScript/TypeScript) is handled by embedded Volar services.
- **UTF-16 positions end to end.** All LSP ranges and edits use UTF-16 positions, including emoji/CJK/CRLF documents.
- **No template execution.** Analyzers, diagnostics, formatting, rename, and tests never execute Go templates, project functions, or user code. Project-local helper/prettier binaries are only used when explicitly configured/enabled.
- **Scoped background indexing with fast degrade.** Go package loading happens in the background; cold requests return quickly (possibly with a partial/indexing status) and semantic results arrive when the project index is ready. No LSP request blocks on `go/packages.Load`.

## Template intelligence

### Discovery and template sets

The helper discovers template call sites statically from Go code:

- `ParseFiles`, `ParseGlob`, `ParseFS`, `embed.FS`
- template chains (`template.New`, `Must`, `Funcs`, `Clone`, `Delims`, `Option`)
- `Execute`, `ExecuteTemplate`, render calls, constant concatenation/join/format wrappers, and common helper/factory wrappers
- framework adapters for Hugo, Gin, Echo, and Fiber

Discovered sets connect templates across files, resolve `{{template}}`/`{{block}}` call edges, collect FuncMaps, and infer root data types from execution sites. Dynamic/runtime expressions remain explicitly partial and suppress completeness-dependent diagnostics instead of guessing.

If your project uses dynamic discovery or a custom renderer, configure `templateSets`, `dataTypes`, `adapters`, or `delimiters` in `.gohtml-lsp.json` (see [Configuration](configuration.md)). Single-file templates outside a Go module still work using file-directory fallback for embedded HTML/CSS/TypeScript and local syntax; Go semantic features remain conservative without a project package.

### Completion and hover

- **Template actions:** completion for templates, template-set/context symbols, lexical variables (`$x`), fields/methods on inferred dot types, FuncMap functions, and built-in template functions. Results are conservative: interfaces expose method sets, unions expose only safe common members, unknown/dynamic types do not fabricate fields.
- **Hover:** template definitions, variables, dot fields/methods, FuncMap functions, and built-ins show details. Hover/definition for dot fields work even though Go dot fields are read-only for rename.
- **Embedded languages:** HTML tag/attribute/value completion and hover, CSS property/value/selector completion and hover, and project-aware TypeScript/JavaScript completion, hover, and signature help.

### Navigation, references, rename, symbols, links

- **Definition:** cross-file template definitions, FuncMap function declarations, lexical variables, Go dot types/fields/methods, and embedded HTML/CSS/TypeScript definitions within the template scope.
- **References:** template names, variables, and FuncMap/built-in functions across template files; project TypeScript/JavaScript files outside the template are filtered from template reference results.
- **Signature help:** template actions (FuncMap and built-ins) and supported TypeScript/JavaScript calls.
- **Rename (safe edits only):**
  - Rename template names, lexical variables, and FuncMap function usages in templates.
  - Go dot fields are read-only: hover/definition work, but rename refuses them.
  - FuncMap rename edits template usages only and never modifies Go `FuncMap` declarations or other Go files.
  - File-root template names or duplicate template names refuse ambiguous rename.
  - Cross-file TypeScript/JavaScript rename outside the template is refused/filtered; each `<script>` block is isolated.
  - Edits are validated to stay inside action content, preserve delimiters/placeholders, and never cross action boundaries.
- **Document symbols, folding, document links:** provided for template structures and, where supported, embedded services.
- **Code actions:** minimal quick fixes, especially associating an unmatched template file with a `templateSets` entry in `.gohtml-lsp.json`. Code actions do not perform arbitrary refactors or edit Go source.

### Diagnostics

Diagnostics are deduplicated and published by one transport per client:

- **Parse diagnostics** (`template/parse`) for malformed template actions.
- **Undefined checks** (`template/undefined`, `template/undefined-function`) only when the relevant template set/FuncMap is known to be complete; configurable via `diagnostics.undefined`.
- **Contextual escaping** (`template/context/...`) from the analysis-only Go `html/template` fork pinned to Go 1.25–1.27 behavior; configurable via `diagnostics.escaping`. Parser-failed templates skip escaping analysis; ambiguous/positionless errors use conservative locations.
- **Config diagnostics** (for example `gohtml/config/delimiters`) for invalid config values.
- **Embedded HTML/CSS/TypeScript diagnostics** from Volar services, mapped through source maps with placeholder/branch suppression so template syntax does not create false positives.

Clients advertising pull diagnostics (`textDocument.diagnostic`/`workspace.diagnostics`, including Neovim 0.12+) receive pull diagnostics and no duplicate push publications. Older clients (Neovim 0.11) receive push diagnostics. The server never uses both transports for one client and refreshes results when indexing/config changes complete.

## Visual Studio Code extension

The GitHub-Releases-only VS Code extension (`asimmons91.gohtml-lsp`) is a thin `vscode-languageclient` front end over the same standalone executable; see [Visual Studio Code extension](vscode.md) for install/upgrade/uninstall and complete settings/commands. Key behavior matches Neovim:

- Activates on language `gotmpl` for `.gotmpl`/`.gohtml`/`.tmpl`; provides completion/hover/signature help/definition/references/rename/code actions/symbols/folding/links/diagnostics/formatting through VS Code's standard LSP providers. It does not spawn/attach `gopls` to template buffers and does not install format-on-save.
- Minimal `gohtmlLsp.*` settings cover executable/helper/cache/config-path overrides and LSP trace; `.gohtml-lsp.json` remains the full canonical project config with JSON schema validation. Settings changes restart the client; project config reloads live.
- Commands: `Gohtml: Restart Language Server`, `Gohtml: Show Manifest`, and `Gohtml: Check Setup` (setup report in the **Go HTML Template LSP** Output Channel covering version/target, helper, Go/gopls, config, multi-root warning, and `.html` opt-in guidance).
- `.html` opt-in requires both `.html` in `templateExtensions` and workspace-scoped `files.associations` mapping to `gotmpl` (for example `"**/templates/**/*.html": "gotmpl"`); the extension never attaches to VS Code's built-in `html` language. Matching files lose built-in HTML language services; unmatched HTML files stay ordinary `html`.
- Workspace scope: single-root only (multi-root warns and uses the first folder only); restricted/untrusted and virtual workspaces are unsupported; remote/WSL/container hosts are best-effort when the matching target VSIX is installed there. Web/virtual/Alpine/musl/BSD/32-bit targets are unsupported. Open a trusted local folder.

## Formatting

Formatting is **opt-in and off by default**. `documentFormattingProvider` is advertised but returns no edits while `format.enabled` is false, so enabling formatting in config can take effect without restarting. Neither the Neovim plugin nor the VS Code extension installs format-on-save; VS Code's user `editor.formatOnSave` setting only triggers requests when you enable it and the server returns edits.

- Enable `format.enabled: true` in `.gohtml-lsp.json` (see [Configuration](configuration.md#formatting)).
- The built-in formatter is conservative: line-based indentation that preserves template action bytes, raw blocks (`<script>`, `<style>`, `<pre>`, `<textarea>`), CRLF, and custom delimiters. Parse errors produce no edit; unsafe edits are refused.
- Optional `format.prettier: true` loads the project's own `prettier` package and formats only action-free `<style>`/`<script>` blocks. Missing Prettier or a Prettier failure logs a message and leaves content unchanged.
- Use `:GohtmlFormat` in Neovim or your client's format request. The plugin never installs format-on-save.

## Neovim plugin

Extract the plugin from the executable (`gohtml-lsp --extract-plugin <dir>`), prepend it to `runtimepath`, and call `require('gohtml').setup()`. Complete platform commands are in [Install and platform setup](install.md#configure-neovim).

Minimal setup:

```lua
vim.opt.runtimepath:prepend(vim.fn.expand('~/.local/share/nvim/gohtml-lsp'))

require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-1.2.0-linux-x64', '--stdio' },
})
```

### Plugin options

| Option | Default | Description |
|---|---|---|
| `cmd` | unset | Server command list. When unset, uses `$GOHTML_LSP_SERVER` with `--stdio` if set, otherwise `{ 'gohtml-lsp', '--stdio' }`. Pass `{ '/abs/path/to/gohtml-lsp[.exe]', '--stdio' }` for the standalone executable. |
| `helper_path` | unset | Sets `GOHTML_HELPER_BIN` for the server process, overriding the embedded/PATH helper. |
| `html` | `false` | Opt in to attaching to `.html` buffers. Also requires `.html` in `.gohtml-lsp.json` `templateExtensions`; both are required. |
| `root_markers` | `{ 'go.mod', '.gohtml-lsp.json', '.git' }` | Root detection markers used to find the workspace root. Falls back to the file's directory or current working directory. |
| `capabilities` | client defaults | Optional LSP client capabilities override. |
| `init_options` | `{}` | Passed as LSP `initializationOptions` (a bare gohtml-lsp config object or `{ gohtml = { ... } }`). |
| `settings` | `{}` | Workspace settings for the `gohtmlLsp` section when `workspace/configuration` is used. |

The plugin:

- Registers filetypes `gotmpl` for `.gotmpl`, `.gohtml`, and `.tmpl`.
- Attaches one `gohtml_lsp` client per matching buffer, using `language_id` `gotmpl`.
- Refuses to attach `.html` unless both `html = true` and the project config includes `".html"` in `templateExtensions`.
- Attaches already-loaded buffers when `setup()` runs.
- Does **not** attach or spawn `gopls`, install format-on-save, or edit your Neovim configuration.

Keep `gopls` on `.go` buffers only:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

Do not clear gohtml-lsp's `templateExtensions` to work around gopls; exclude template filetypes from gopls instead.

### Commands and health

| Command | Action |
|---|---|
| `:GohtmlFormat` | Request formatting from the `gohtml_lsp` client only. Returns no edits unless `format.enabled` is true. |
| `:GohtmlRename [newName]` | Request LSP rename at the cursor for a template name, variable, or FuncMap function. |
| `:GohtmlCodeAction` | Show quick-fix code actions (for example, config association). |
| `:checkhealth gohtml_lsp` | Run the plugin health check. |

`checkhealth` reports:

- Neovim version compatibility (0.11–0.13)
- Server command availability, and embedded runtime/version/target for packaged executables
- Embedded/external Node runtime, Go toolchain, and `gopls` presence
- Helper selection (`helper.path` > `helper_path`/`GOHTML_HELPER_BIN` > embedded > `PATH`), extraction, and initialize handshake plus escaping-fork version
- Embedded TypeScript SDK availability
- Project config validity (including delimiter/adapter checks), `tsconfig.json` presence
- gopls-on-template conflicts and current diagnostics transport (`pull`/`push`)

### Vim help

The extracted plugin includes `doc/gohtml-lsp.txt`. Generate tags once and open `:help gohtml-lsp`:

```vim
:helptags ~/.local/share/nvim/gohtml-lsp/doc
:help gohtml-lsp
```

## Generic LSP client usage

The server speaks LSP 3.17 over stdio. Launch it with `gohtml-lsp --stdio` (optionally `--config PATH`), advertise UTF-16 positions, and associate template filetypes with language ID `gotmpl`.

- `initializationOptions` accepts `{ "gohtml": { ... } }` or a bare config object.
- `workspace/configuration` requests section `gohtmlLsp`.
- Request capabilities include completion, hover, signature help, definition, references, prepare/rename, document symbols, folding ranges, document links, code actions, diagnostics (pull if advertised, otherwise push), and formatting.
- Keep `gopls` off template buffers and let it remain the language server for `.go` files.
- `--stdio` stdout contains only LSP frames; logs/config warnings go to stderr.

## CLI reference

```text
gohtml-lsp [--stdio] [--config PATH]

Options:
  --stdio                    Communicate over stdin/stdout (default; used by editors)
  --config, -c PATH          Read project settings from PATH instead of <root>/.gohtml-lsp.json
  --extract-plugin DIR       Extract the embedded Neovim plugin tree and LICENSE to DIR
  --force                    Overwrite differing files when extracting the plugin
  --print-helper-path        Extract/print the embedded Go helper binary path
  --print-manifest           Print embedded runtime/helper manifest JSON
  --version, -v              Print the server version
  --help, -h                 Show this help

Environment:
  GOHTML_HELPER_BIN          Path to the native gohtml-go-helper binary override
  GOHTML_CACHE_DIR           Override the embedded helper extraction cache root
```

Flag details:

- `--stdio` is the editor transport. Unknown editor-plumbing flags are ignored by the stdio transport; use `--help` for supported flags.
- `--config PATH` replaces the project config file path; relative paths resolve against the workspace root.
- `--extract-plugin DIR` creates `DIR`, writes the embedded plugin tree (including `LICENSE` and plugin docs), and is idempotent for the same version. Differing existing files cause a non-zero exit with a conflict error; `--force` overwrites differing files. It needs no Node/helper/network and does not modify Neovim config.
- `--print-helper-path` in a packaged executable extracts/reuses the embedded helper, verifies it, and prints its cache path. On failure it exits non-zero with an error on stderr.
- `--print-manifest` prints embedded app/runtime/helper metadata JSON (for example version, target, embedded Node version/hash, helper hash/name, TypeScript version) or a minimal source-mode manifest.
- `--version` prints the app version; `--help` prints the CLI usage above.

## Workspace trust and security

- gohtml-lsp never executes Go templates, project functions, or user code in analyzers, diagnostics, formatting, or tests.
- The standalone executable contains an embedded stock Node 26 runtime and extracts only its embedded helper and TypeScript assets to the version/hash-keyed cache. It does not download or install code at runtime.
- The Go toolchain is used for `go/packages` type loading; `gopls` is user-installed and managed separately.
- Project-local binaries are not executed by default. Optional Prettier is resolved from the project only when `format.prettier` is explicitly enabled.
- Only open projects you trust. Review `.gohtml-lsp.json`, `helper.path`, and cache overrides before running in an untrusted workspace; treat server logs and diagnostics as potentially containing project source details.

## Related docs

- [Install and platform setup](install.md)
- [Visual Studio Code extension](vscode.md)
- [Configuration](configuration.md)
- [Troubleshooting](troubleshooting.md)
- [Known limitations](known-limitations.md)
- [Compatibility matrix](compatibility.md)
