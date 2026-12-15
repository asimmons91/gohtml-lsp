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

Example (Linux x64, version `1.0.0`; substitute `linux-x64` with your target row):

```bash
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/gohtml-language-server-1.0.0.tgz
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/gohtml-helper-linux-x64-1.0.0.tgz
curl -LO https://github.com/asimmons91/gohtml-lsp/releases/download/v1.0.0/SHA256SUMS
sha256sum -c SHA256SUMS --ignore-missing
gh attestation verify gohtml-language-server-1.0.0.tgz --repo asimmons91/gohtml-lsp --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml --source-ref refs/tags/v1.0.0
gh attestation verify gohtml-helper-linux-x64-1.0.0.tgz --repo asimmons91/gohtml-lsp --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml --source-ref refs/tags/v1.0.0
npm install --no-save ./gohtml-language-server-1.0.0.tgz ./gohtml-helper-linux-x64-1.0.0.tgz
```

On macOS, verify selected downloads with:
```bash
grep -F -e '  gohtml-language-server-1.0.0.tgz' -e '  gohtml-helper-linux-x64-1.0.0.tgz' SHA256SUMS | shasum -a 256 -c -
```
On Windows PowerShell, verify selected downloads with:
```powershell
$wanted = @('gohtml-language-server-1.0.0.tgz', 'gohtml-helper-linux-x64-1.0.0.tgz')
Get-Content SHA256SUMS | Where-Object { $line = $_; $wanted | Where-Object { $line.EndsWith("  $_") } } | ForEach-Object {
  $hash, $name = $_ -split '\s+', 2
  if ((Get-FileHash $name -Algorithm SHA256).Hash.ToLower() -ne $hash.ToLower()) { throw "checksum mismatch: $name" }
}
```
Verify checksums and attestations before running `npm install`.

The server tarball is platform-neutral and does not bundle a platform helper; the matching helper tarball installs as `@gohtml/helper-<platform>-<arch>` alongside it. The CLI is available at `./node_modules/@gohtml/language-server/dist/cli.js` (or the `gohtml-lsp` bin when installed in a bin directory):

```bash
node ./node_modules/@gohtml/language-server/dist/cli.js --version
node ./node_modules/@gohtml/language-server/dist/cli.js --stdio [--config path/to/.gohtml-lsp.json]
```

### Helper fallback (`go install`)

If a platform helper tarball is unavailable or you prefer a local build, install the helper from the release source archive or repository checkout:

```bash
go -C gohelper install ./cmd/gohtml-go-helper
```

Then select it with `helper.path` in `.gohtml-lsp.json` or `GOHTML_HELPER_BIN` in the environment. Helper discovery order is `helper.path` > `GOHTML_HELPER_BIN` > packaged platform helper > `PATH`. Missing or mismatched helpers degrade clearly while HTML/CSS/TypeScript/template syntax still work.

### Migrating from the 0.1.0 local preview

Phase 1/2 local development used `npm run pack:preview` and installed a single host-specific `dist/gohtml-language-server-0.1.0.tgz` tarball. V1 replaces that path with the GitHub Release server tarball plus the matching helper tarball at version `1.0.0` (or the tagged `1.0.0-rc.N`); `pack:preview` remains a repository-development helper and is not the release install path. Download both `1.0.0` tarballs, update scripts that assumed a public `@gohtml/*` npm package, and configure Neovim manually as below. The `.gohtml-lsp.json` schema/precedence, `.html` opt-in, opt-in formatting, and diagnostics defaults are unchanged.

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

Keep `gopls` on `.go` files only. Configure gopls filetypes without template filetypes, for example:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

`:checkhealth gohtml_lsp` reports gopls-on-template conflicts, toolchain compatibility, helper selection/handshake, and diagnostics transport state. Do not set gohtml-lsp's `.gohtml-lsp.json` `templateExtensions` to `[]` to exclude gopls — that disables gohtml-lsp's own template handling; exclude `gotmpl`/`template` from gopls instead.

## Workspace trust and security

- gohtml-lsp never executes Go templates, project functions, or user code in analyzers, diagnostics, formatting, or tests.
- Project-local binaries are not executed by default; Prettier is loaded from the server's installed dependency when explicitly enabled, and `gopls` is user-installed and managed separately. The Go toolchain is used for `go/packages` type loading.
- Volar and TypeScript versions are pinned by the package (`typescript <7`); keep `gopls` on `.go` files only.
- Only open projects you trust. Review `.gohtml-lsp.json` and editor `cmd`/`helper.path` overrides before running the server in an untrusted workspace, and treat server logs/diagnostics as potentially containing project source details.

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

`.html` is never enabled by default; add it explicitly to `templateExtensions` and opt in from the editor plugin. Custom delimiters can be set globally or per `templateSets` entry, and constant `.Delims(...)` calls are discovered automatically. Framework adapters detect Hugo, Gin, Echo, and Fiber conventions; `adapters.<name>.templateRoots`, `dataType`, and `disabled` provide conservative overrides. See [`docs/phase-2-requirements.md`](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/phase-2-requirements.md) for the full schema and [`docs/phase-2-report.md`](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/phase-2-report.md) for acceptance evidence.

## Runtime environment

- Node 26 LTS (`>=26.13.1 <27`)
- Go 1.25–1.27 (for `go/packages`). The contextual escaping fork is pinned to Go 1.25–1.27 behavior.
- TypeScript `<7` is installed with this package for Volar
- Neovim 0.11–0.13 (pull diagnostics on 0.12+; push fallback on 0.11)
- `gopls` is installed separately for Go files and is never spawned or proxied by this server

See the [compatibility matrix](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/compatibility.md), [known limitations](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/known-limitations.md), and [release checklist](https://github.com/asimmons91/gohtml-lsp/blob/main/docs/release-checklist.md) on GitHub.
