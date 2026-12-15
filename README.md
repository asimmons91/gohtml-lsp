# gohtml-lsp

`gohtml-lsp` is a language server for Go `html/template` projects in Neovim and any LSP 3.17 client. It provides template action intelligence, embedded HTML/CSS/project-aware TypeScript services, and a native Go helper for template semantics and contextual-escaping diagnostics. `gopls` remains the separate language server for ordinary `.go` files.

V1.1 ships as one self-contained executable per OS/architecture. Each executable embeds the stock Node 26 LTS runtime, the compiled Volar/TypeScript server and runtime assets, the matching Go helper, and the Neovim plugin. End users do **not** install Node, npm, or a separate helper package.

> **Development note:** This project is primarily developed using AI agents and opencode.

## Features

- Go template actions: completion, hover, definition, references, rename, signature help, document symbols, folding, document links, diagnostics, and minimal config-association quick fixes.
- Template semantics: cross-file template graph, `ParseFiles`/`ParseGlob`/`ParseFS`/`embed.FS` discovery, FuncMap and built-in signatures, conservative dot-type inference, branch/flow-aware analysis, and an analysis-only contextual-escaping analyzer. Templates and user functions are never executed.
- Embedded web languages: HTML and CSS completion, hover, diagnostics, and color/symbol support, plus project-aware TypeScript/JavaScript with `tsconfig` support or synthesized defaults.
- Neovim plugin: filetype detection, one `gohtml_lsp` client per template buffer, `:GohtmlFormat`, `:GohtmlRename`, `:GohtmlCodeAction`, pull diagnostics on Neovim 0.12+ with push fallback on 0.11, and `:checkhealth gohtml_lsp`.
- Opt-in formatting: conservative built-in template formatting plus optional project-local Prettier for action-free `<style>`/`<script>` blocks. Formatting is off by default and the plugin never installs format-on-save.
- Workspace trust: standalone executables write only to the user cache, never execute templates, and never download or install runtime code.

## Install

Download one executable for your OS/architecture and verify it before running:

| OS / architecture | Release asset |
|---|---|
| Linux x64 (glibc) | `gohtml-lsp-<version>-linux-x64` |
| Linux arm64 (glibc) | `gohtml-lsp-<version>-linux-arm64` |
| macOS x64 | `gohtml-lsp-<version>-darwin-x64` |
| macOS arm64 | `gohtml-lsp-<version>-darwin-arm64` |
| Windows x64 | `gohtml-lsp-<version>-win32-x64.exe` |
| Windows arm64 | `gohtml-lsp-<version>-win32-arm64.exe` |

The release also publishes `SHA256SUMS`, a CycloneDX SBOM, and `THIRD_PARTY_NOTICES.md`. Alpine/musl, BSD, and 32-bit targets are not supported.

Linux example (replace the version and target for your platform; see the [installation guide](docs/install.md#download-and-verify) for macOS `shasum` and Windows PowerShell commands):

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
./gohtml-lsp-1.1.0-linux-x64 --extract-plugin ~/.local/share/nvim/gohtml-lsp
```

Add the extracted plugin to `runtimepath` and point the server command at the executable:

```lua
vim.opt.runtimepath:prepend(vim.fn.expand('~/.local/share/nvim/gohtml-lsp'))
require('gohtml').setup({
  cmd = { '/absolute/path/to/gohtml-lsp-1.1.0-linux-x64', '--stdio' },
})
```

Run `:checkhealth gohtml_lsp` in Neovim to verify the embedded runtime/helper handshake, Go/gopls status, and diagnostics transport.

See [Install and platform setup](docs/install.md) for Linux, macOS, Windows, and generic LSP-client instructions, checksum/attestation verification, signing caveats, helper cache paths, migration from V1, and uninstall steps.

### Prerequisites

- **Go 1.25–1.27** and **`gopls`** are expected to be installed separately for Go semantic analysis and regular `.go` editing. Missing or unsupported Go/gopls degrades with `:checkhealth gohtml_lsp` diagnostics; the executable never downloads or installs them.
- **Neovim 0.11–0.13** for the embedded plugin.
- **No Node/npm installation** is required. The executable embeds stock Node.js `26.13.1`.
- No separate helper package or tarball is required; the matching Go helper is embedded and extracted on first use to a per-user cache.

## Configure

Project settings live in `.gohtml-lsp.json` at the workspace root:

```json
{
  "templateRoots": ["templates"],
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl"],
  "delimiters": { "left": "{{", "right": "}}" },
  "format": { "enabled": false, "prettier": false, "tabWidth": 2, "useTabs": false },
  "diagnostics": { "undefined": "warning", "escaping": "warning" }
}
```

Defaults work without a config file. `.html` is never enabled automatically; it requires an explicit `templateExtensions` entry plus plugin `html = true` (or the equivalent client-side opt-in). See [Configuration](docs/configuration.md) for the full schema, precedence, adapters, `templateSets`, `dataTypes`, `tsconfig`, delimiters, formatting, diagnostics, helper options, and examples.

## Documentation

| Guide | What it covers |
|---|---|
| [Install and platform setup](docs/install.md) | Download/verify, Linux/macOS/Windows setup, Neovim and generic LSP configuration, signing, cache, migration, uninstall |
| [Configuration](docs/configuration.md) | `.gohtml-lsp.json` reference, precedence, adapters, template sets, delimiters, TypeScript, formatting, diagnostics, helper settings |
| [Using gohtml-lsp](docs/usage.md) | Feature behavior, Neovim commands/options, diagnostics transport, formatting, CLI reference, workspace trust |
| [Troubleshooting](docs/troubleshooting.md) | Health checks, helper/cache issues, Go/gopls setup, formatting no-ops, signing and configuration problems |
| [Compatibility matrix](docs/compatibility.md) | Supported OS/architectures, embedded Node runtime, Go/Neovim/gopls policy, unsupported environments |
| [Known limitations](docs/known-limitations.md) | Documented conservative behavior, scope boundaries, and V1.1 caveats |
| [Language server README](packages/language-server/README.md) | CLI/server details and source-reference summary |
| [Neovim plugin README](packages/nvim/README.md) | Setup and options for the embedded plugin |
| [Release checklist](docs/release-checklist.md) | Maintainer release-candidate and final-release gates |

The plugin also ships Vim help: after extracting the plugin, run `:helptags <extracted-plugin-dir>/doc` and open `:help gohtml-lsp`.

## License

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for embedded Node.js, npm dependency, Go module, escaping-fork, and plugin notices.
