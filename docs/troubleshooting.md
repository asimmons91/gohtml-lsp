# Troubleshooting

Start with these checks:

```bash
cd /path/to/your/project
/absolute/path/to/gohtml-lsp --version
/absolute/path/to/gohtml-lsp --print-manifest
/absolute/path/to/gohtml-lsp --print-helper-path
```

In Neovim, open a template file and run:

```vim
:checkhealth gohtml_lsp
```

Server/config messages are written to stderr. With Neovim's LSP log enabled (`vim.lsp.set_log_level('debug')`), inspect `:lua print(vim.lsp.get_log_path())`.

When reporting an issue, include OS/architecture, `gohtml-lsp --version`, `--print-manifest` output, Go/gopls/Neovim versions, cache/plugin paths, `:checkhealth gohtml_lsp` output, and a minimal reproduction. Use the repository issue templates.

## The plugin is installed but no client attaches

Check all of these:

1. `require('gohtml').setup({...})` is called after prepending the extracted plugin directory to `runtimepath`.
2. `cmd[1]` is an absolute path to the executable (recommended), or the executable is on `PATH` / set via `GOHTML_LSP_SERVER`.
3. The buffer filetype is `gotmpl` for `.gotmpl`, `.gohtml`, or `.tmpl`.
4. The workspace root contains a root marker (`go.mod`, `.gohtml-lsp.json`, or `.git`) or the client can fall back to the file directory/cwd. A `root_dir`/workspace root is needed for project config and Go discovery.
5. If you are relying on `html = true`, **both** the plugin option and the project config are required:
   - `require('gohtml').setup({ ..., html = true })`
   - `.gohtml-lsp.json` includes `".html"` in `templateExtensions`

If a new client has no capabilities expected, check the server stderr/log path. `:checkhealth gohtml_lsp` reports "Server command not found" if the executable path is wrong.

## `go` or `gopls` warnings / missing Go semantic results

The standalone executable does **not** bundle Go or `gopls` and never downloads them:

```bash
go version       # expect Go 1.25–1.27
gopls version    # expected for ordinary .go files
```

- Install Go 1.25–1.27 and `gopls` on the `PATH` visible to Neovim/the server process.
- If Go is missing or outside 1.25–1.27, Go-template semantic features (dot types, FuncMap signatures, cross-file template analysis) degrade while HTML/CSS/TypeScript and local template syntax continue to work.
- If `gopls` is missing, gohtml-lsp still works for template buffers; ordinary `.go` editing is degraded until `gopls` is installed.
- Keep `gopls` attached to `.go` files only; gohtml-lsp never spawns or proxies gopls.

For projects with module dependencies, make sure the project builds/loads with the configured Go toolchain and module cache available. If background indexing is still running, cold requests may return partial/indexing results first; retry shortly after the index ready/completion log appears.

## gopls attaches to template buffers or duplicates diagnostics

Configure gopls to attach only to Go files:

```lua
vim.lsp.config('gopls', { filetypes = { 'go' } })
```

Do **not** clear `templateExtensions` in `.gohtml-lsp.json` to work around this. `:checkhealth gohtml_lsp` warns when it detects gopls attached to a template buffer or gopls configured with `gotmpl`/`template` filetypes.

## Helper extraction or cache errors

Symptoms: `:checkhealth gohtml_lsp` reports embedded helper extraction failure; `--print-helper-path` exits non-zero; Go-template features are missing while HTML/CSS/TS still work.

Check:

1. Run `gohtml-lsp --print-helper-path`. It extracts/reuses the embedded helper and prints the cache path.
2. Confirm the cache location is writable:
   - Linux: `$XDG_CACHE_HOME/gohtml-lsp` or `~/.cache/gohtml-lsp`
   - macOS: `~/Library/Caches/gohtml-lsp`
   - Windows: `%LOCALAPPDATA%\gohtml-lsp`
3. Set `GOHTML_CACHE_DIR` to a writable directory if the default cache root is not usable.
4. Remove the cache directory (or just the affected version/target/hash entry) and retry. Corrupt/truncated cache files are automatically detected and replaced on the next extraction.
5. Check whether an explicit override is configured:
   - `helper.path` in `.gohtml-lsp.json`
   - `GOHTML_HELPER_BIN` environment variable
   - `helper_path` in Neovim plugin setup
   - `gohtml-go-helper` on `PATH` as a last fallback

An explicit override wins over the embedded helper. If it points to a missing, non-executable, or wrong-version/protocol helper, the embedded helper will not be used. Unset the override or point it at a valid helper.

Other notes:

- A read-only install directory is fine; the executable never writes next to itself. Only the user cache must be writable.
- Concurrent starts are safe: extraction uses a lock, temporary file validation, and atomic rename; stale cache cleanup is lock-aware and only touches version-shaped gohtml-lsp cache entries.
- On macOS, an extracted helper is ad-hoc signed/executable; if a local build or custom helper is blocked, verify its signature/permissions. On Windows, transient file locks are retried; antivirus or another process holding the cache file can still delay replacement, so retry or remove the cache entry.
- Failure of the helper degrades gracefully: HTML/CSS/TypeScript and local template parse diagnostics remain available. Check stderr for the exact extraction error.

## Semantic completion, types, or template navigation is partial

gohtml-lsp is intentionally conservative. Check whether the limitation is expected or fixable by config:

- **Dynamic template paths/FuncMaps:** arbitrary runtime expressions remain partial. Use `templateSets`/`dataTypes` (and `adapters.<name>.*`) to provide static associations.
- **Framework projects:** Hugo/Gin/Echo/Fiber adapters cover common static patterns. If a custom renderer/loader or convention-only case is reported partial:
  - add `adapters.<name>.templateRoots`, Hugo `layoutDirs`/`partialDirs`, or a `dataType`;
  - add explicit `templateSets` for files not associated with a Go call site;
  - check `typescript`/Go package loading errors in stderr.
- **Field/member not offered:** dot types are conservative for interfaces (methods only), unions (safe common members only), maps/dynamic values (unknown), generics/aliases that cannot resolve, and unknown root data. Missing Go semantic information may also mean the helper or Go toolchain is unavailable.
- **Cross-script TypeScript symbols:** separate `<script>` blocks are separate virtual documents (per-script isolation). A symbol declared in one block is not visible in another.
- **Project-wide TypeScript:** file/folder refactors and cross-file rename outside the template are out of scope; use your editor's project-wide TypeScript tooling for those.
- **Build tags:** if templates live in files selected by build tags, set `go.buildTags` in `.gohtml-lsp.json`.
- **Large module/indexing:** first indexing may take longer on cold module caches. Requests stay non-blocking; retry after the index ready message/log line.

## Wrong delimiter errors or custom delimiters not recognized

- Validate `.gohtml-lsp.json` delimiters: `left` and `right` must be two distinct, non-empty strings without whitespace. Invalid values are reported as config issues and ignored.
- Use `delimiters` for the project default and `templateSets[].delimiters` for per-set overrides.
- Constant Go `.Delims(...)` calls are discovered statically, but explicit config wins when you need an override for dynamic delimiter setup.
- The formatter, diagnostics, navigation, rename, and source maps all honor configured/per-set delimiters. Reopen or trigger an edit after changing config; config is watched and reloaded automatically.
- `:checkhealth gohtml_lsp` also validates project delimiter/adapter config.

## TypeScript errors, missing imports, or wrong DOM/lib behavior

- gohtml-lsp uses the project's `tsconfig.json` when present; otherwise it synthesizes `ES2022` + `ESNext` + `Bundler` + DOM + `allowJs`/`checkJs` defaults.
- The embedded TypeScript SDK is fixed in the executable (`:checkhealth gohtml_lsp` shows availability/version). There is no user Node/npm requirement and no runtime SDK download.
- To point at a different tsconfig or add compiler overrides, set `tsconfig` in `.gohtml-lsp.json` to a string path or inline object. See [Configuration](configuration.md#typescript--javascript).
- Unresolved imports/module aliases generally need matching `tsconfig` `paths`/`baseUrl` or installed project dependencies. Remember per-script isolation and out-of-scope project-wide TypeScript refactors.
- Embedded HTML/CSS/TS diagnostics map to template host ranges; diagnostics in template-action placeholders/branches are suppressed conservatively to avoid false positives.

## Formatting does nothing

Formatting is off by default by design:

1. Set `"format": { "enabled": true }` in `.gohtml-lsp.json` (or client settings/initialization options).
2. Run `:GohtmlFormat` or your client's format request. The plugin does not install format-on-save.
3. If the document is unchanged, it may already be formatted, or the conservative formatter found a parse error/unsafe edit and returned no edit.
4. For Prettier on action-free CSS/JS blocks, enable `"format": { "enabled": true, "prettier": true }` **and** install `prettier` in the project (it is resolved from the project root, not bundled). Missing/failing Prettier logs a message and leaves the block unchanged.
5. Prettier intentionally skips any `<script>`/`<style>` block containing template actions to preserve them byte-for-byte. The built-in formatter preserves raw `<pre>`/`<textarea>`/`<script>`/`<style>` bodies, while Prettier formats action-free script/style blocks only.
6. Formatting capability is advertised even when disabled, returning no edits; this is expected and allows config reload to enable formatting without restarting the server.

Check stderr for `[gohtml-lsp] format.prettier is enabled but Prettier is not available...` or formatting failure messages.

## Config seems ignored or invalid

- Confirm the file is named `.gohtml-lsp.json` at the workspace root, or pass `--config PATH` (relative paths resolve against the workspace root).
- Precedence is CLI configuration > `initializationOptions` > project file > `workspace/configuration` (`gohtmlLsp`) > defaults. In the current CLI, `--config` only selects the project-file path, so `initializationOptions` still overrides values in that file. A higher layer may be overriding your file; check Neovim `init_options`/`settings` and any custom client initialization options.
- Check stderr for `[gohtml-lsp] config error/warning: ...`. Invalid JSON falls back to defaults; invalid fields are ignored with messages; unknown fields warn.
- Config changes are watched and reloaded; some client-side features (`.html` attachment opt-in) also require the client plugin option `html = true` and may need a buffer reopen/re-attach after changing config.
- For custom delimiters/adapters, `:checkhealth gohtml_lsp` reports basic validity errors.

## Checksum, attestation, signing, or launch failures

- Re-download the exact target asset and `SHA256SUMS`; verify with the platform commands in [Install and platform setup](install.md#download-and-verify). `sha256sum -c SHA256SUMS --ignore-missing` works when only selected assets were downloaded.
- `gh attestation verify <asset> --repo asimmons91/gohtml-lsp --signer-workflow asimmons91/gohtml-lsp/.github/workflows/release.yml --source-ref refs/tags/<tag>` requires the GitHub CLI and network access. Verify the tag matches the release you downloaded.
- **macOS:** ad-hoc signed builds may trigger Gatekeeper. Verify the checksum/attestation first, then right-click **Open** or `xattr -d com.apple.quarantine <path>`. If `codesign`/execution fails, re-download the matching `darwin-x64`/`darwin-arm64` asset.
- **Windows:** unsigned executables may trigger SmartScreen. Verify checksum/attestation before allowing execution. Use the matching `win32-x64.exe`/`win32-arm64.exe` asset. If PowerShell blocks a downloaded executable, inspect the file/zone or use `Unblock-File` only after verification.
- **Linux:** ensure the executable bit is set (`chmod +x`). Alpine/musl, BSD, and 32-bit systems are unsupported and the glibc Linux executable will not run there.
- Running the wrong architecture gives an OS "cannot execute binary"/format error; choose the matching target from the compatibility matrix.

## Cache cleanup, upgrades, and uninstall

- Cache roots: `$XDG_CACHE_HOME/gohtml-lsp`/`~/.cache/gohtml-lsp` (Linux), `~/Library/Caches/gohtml-lsp` (macOS), `%LOCALAPPDATA%\gohtml-lsp` (Windows), or `GOHTML_CACHE_DIR`.
- Extracted helpers are keyed by app version/target/helper hash and reused until replaced. Stale version/target/hash and TypeScript cache entries older than 24 hours are pruned automatically, with locks respected and unrelated directories left alone.
- To reset, remove the gohtml-lsp cache directory. To uninstall, also remove the executable and the extracted plugin directory. No separate npm package/helper install needs removal.

## Visual Studio Code extension

- **No client/features in VS Code:** confirm the installed extension is `asimmons91.gohtml-lsp` (**Extensions** view or `code --list-extensions --show-versions`), the VSIX target matches the extension host OS/architecture, the folder is a trusted local single-root folder, and the file uses `.gotmpl`/`.gohtml`/`.tmpl`. Run `Gohtml: Check Setup` and inspect the **Go HTML Template LSP** Output Channel.
- **`.html` files still use built-in HTML:** opt in on both sides — add `".html"` to `.gohtml-lsp.json` `templateExtensions` and add a workspace `.vscode/settings.json` `files.associations` entry such as `"**/templates/**/*.html": "gotmpl"` (patterns need the `**/` glob prefix; use `"**/*.html": "gotmpl"` only when all workspace HTML files are templates). The extension never attaches to language `html`; mapped files replace built-in HTML services.
- **Executable/version/target errors:** `Gohtml: Show Manifest` reports the selected executable metadata. The extension requires a matching-version/target packaged executable; remove a stale `gohtmlLsp.executable` override or point it at a valid target executable. `Gohtml: Check Setup` reports helper extraction/path and cache issues; verify `GOHTML_CACHE_DIR`/`gohtmlLsp.cacheDir` permissions.
- **Go/gopls unavailable in VS Code:** install Go 1.25–1.27 and `gopls` separately and ensure they are on the `PATH` visible to VS Code (GUI launches may not inherit shell PATH). `Gohtml: Check Setup` reports availability; the extension never installs them.
- **Settings changes:** `gohtmlLsp.*` settings restart the language client after a short debounce; `.gohtml-lsp.json` reloads live through the server watcher. The extension does not read full server config from VS Code settings; use `.gohtml-lsp.json` and its JSON schema.
- **No Marketplace/auto-update:** V1.2 VSIXs are installed only from GitHub Releases (`code --install-extension <vsix>` or **Install from VSIX…**); upgrade with a newer VSIX and uninstall with `code --uninstall-extension asimmons91.gohtml-lsp`. Marketplace/Open VSX is not a troubleshooting path.
- **Remote/WSL/container:** install the matching target VSIX on the remote extension host; web/virtual workspaces, multi-root workspaces, Alpine/musl, BSD, and 32-bit targets are unsupported. Multi-root uses only the first workspace folder with a warning.
- **Untitled buffers:** only `file:` documents are supported; save untitled template content to a file in the workspace before editing.
- **Checksums/signing:** verify VSIX `SHA256SUMS` and `gh attestation verify` before installing; macOS builds are ad-hoc signed (Gatekeeper/quarantine guidance), Windows builds unsigned (SmartScreen guidance).

## Where to get help

- Review [Known limitations](known-limitations.md) and [Compatibility matrix](compatibility.md) for supported platforms/toolchains and conservative behavior.
- Open an issue using the repository's bug report template with the diagnostics listed at the top of this page. Redact secrets and private source before posting logs or config.
