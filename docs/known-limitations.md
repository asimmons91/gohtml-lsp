## Known limitations

### Template and Go semantics

- **Framework adapters are conservative:** Gin/Echo/Fiber render calls and Gin `LoadHTMLGlob`/`LoadHTMLFiles` loaders are detected statically; convention-only discovery (`templates/`/`views/`) is marked partial and suppressible, and custom renderers or unsupported helpers remain partial. Hugo layout/partial sets are discovered from `layouts`/`themes`/`hugo.toml`; typed root data requires `adapters.hugo.dataType`, and ambiguous multiple themes remain partial with a reason. Config overrides remain the escape hatch.
- **Dynamic discovery is bounded:** static evaluation covers constants, concatenation, `fmt.Sprintf`/`Sprint`, `strings.Join`, `path`/`filepath.Join`, `strconv.Itoa`, package/local constant assignments, config-free string maps, helper/factory return paths, and wrapper execution calls. Arbitrary runtime expressions remain explicitly partial and suppress completeness diagnostics.
- **Escaping diagnostics are conservative:** the isolated Go 1.25–1.27 analyzer fork never executes templates or user functions; parser-failed templates skip escaping analysis; missing-template escaping errors are deduplicated against undefined-template diagnostics; ambiguous or positionless errors use conservative source locations.
- **Go dot fields are read-only:** hover/definition work, but rename is limited to template names, lexical variables, and FuncMap functions. File-root or duplicate template names refuse ambiguous rename; FuncMap rename never edits Go declarations.
- **Code actions are minimal:** the config-association quick fix rewrites `.gohtml-lsp.json` for template-set/data-type/root fixes; it does not perform arbitrary refactors or edit Go files.

### Embedded web languages and formatting

- **Project-aware TypeScript is per template:** module imports and `tsconfig` resolution work within the template's project, but project-wide TypeScript refactors and cross-file rename are out of scope and refused/filtered by the server.
- **Formatting is opt-in:** the conservative formatter and optional Prettier are off by default; Prettier applies only to action-free CSS/JS blocks and honors custom delimiters for action detection. Formatting capability remains statically advertised with a no-op when disabled.
- **Diagnostics transport:** pull-capable clients (Neovim 0.12+) use pull diagnostics; older clients use push fallback. The server never publishes both transports to one client.

### V1.2 single-binary distribution and environment

- **GitHub Releases artifacts only:** V1.2 publishes standalone executables and VS Code VSIXs from GitHub Releases; the V1 server/helper tarballs and `npm install` path remain retired. Public npm, Microsoft Marketplace/Open VSX, Mason registry packages, and upstream nvim-lspconfig entries are not provided in V1.2.
- **End-user prerequisites:** Go 1.25–1.27 and `gopls` must already be installed for Go analysis and regular `.go` editing. They are not bundled and are never installed automatically.
- **Embedded Node runtime:** each executable embeds stock Node.js `26.13.1`; the executable size is dominated by the stock Node runtime. Linux/macOS targets exceed the 150 MB SHOULD target (Linux x64 ~163.2 MB/155.6 MiB, Linux arm64 ~162.7 MB/155.2 MiB, macOS x64 ~162.2 MB/154.6 MiB, macOS arm64 ~157.9 MB/150.6 MiB — accepted/documented deviation); Windows builds are ~112.8 MB/107.6 MiB (x64) and ~100.6 MB/95.9 MiB (arm64). No Alpine/musl target is provided.
- **Signing caveats:** macOS executables/embedded helpers are ad-hoc signed (Gatekeeper may require right-click Open or removing quarantine); Windows executables are unsigned and may show SmartScreen warnings. Verify `SHA256SUMS` and GitHub attestations before running.
- **Plugin extraction is manual:** `--extract-plugin <dir>` writes the embedded `packages/nvim` tree; users add the runtimepath entry and `require('gohtml').setup({...})` / `cmd = { '/abs/path/to/gohtml-lsp', '--stdio' }` manually. The executable does not edit Neovim config.
- **Helper cache:** the embedded helper is extracted to a per-user cache keyed by app version/target/hash; `GOHTML_CACHE_DIR`, `helper.path`, and `GOHTML_HELPER_BIN` overrides remain available. Missing/failed extraction degrades semantic features with clear health/diagnostics behavior.


### V1.2 VS Code extension and workspace scope

- **GitHub-Releases VSIX only:** the extension (`asimmons91.gohtml-lsp`) is not on the Microsoft Marketplace or Open VSX and has no Marketplace auto-update; install/upgrade/uninstall manually from VSIX files (`code --install-extension`, **Install from VSIX…**, `code --uninstall-extension`).
- **One VSIX per target:** VSIXs are target-specific (`gohtml-lsp-<version>-vscode-<target>.vsix`) and bundle the matching canonical executable; the target must match the extension host OS/architecture. There is no universal/platform-neutral VSIX or runtime download fallback.
- **VS Code version policy:** minimum floor `1.91.0` (`engines.vscode: ^1.91.0`), with current stable `1.148.0` tested; other versions are outside the release-gated matrix. Web extensions and virtual workspaces are unsupported; remote/WSL/container hosts are best-effort when the matching target VSIX is installed on the extension host.
- **Single-root workspaces only:** multi-root workspaces are unsupported; the extension warns and uses only the first workspace folder without starting servers for additional folders. Untrusted/restricted workspaces do not execute the server (`capabilities.untrustedWorkspaces.supported: false`). Untitled/non-`file:` documents are unsupported; save template content in a file workspace.
- **`.html` opt-in via workspace association:** the extension never attaches to VS Code's built-in `html` language. `.html` requires both `.html` in `.gohtml-lsp.json` `templateExtensions` and a workspace `files.associations` mapping such as `**/templates/**/*.html` -> `gotmpl` (or `**/*.html` when all workspace HTML files are templates). Matching HTML files lose built-in HTML language services and use `gotmpl` instead.
- **Minimal VS Code settings:** only `gohtmlLsp.executable`, `helperPath`, `cacheDir`, `configPath`, and `trace.server` are contributed; `.gohtml-lsp.json` remains the full canonical project config (with JSON schema validation/autocomplete). `gohtmlLsp.*` settings changes restart the language client; project config changes reload live. Extension-only settings are filtered from `workspace/configuration`, and no server config defaults are injected via `initializationOptions`.
- **No Go/gopls bundling:** Go 1.25–1.27 and `gopls` must already be on the `PATH` visible to VS Code/extension host; missing/unsupported Go or missing gopls produces setup warnings/errors and graceful degradation, never automatic installation. GUI-launched VS Code may not inherit shell `PATH`.
- **Formatting:** opt-in/off by default through `.gohtml-lsp.json`; extension does not install format-on-save, Prettier remains project-local/action-free-block-only, and disabled formatting returns no edits.
- **Evidence/remote scope:** remote/WSL/container support is documented best-effort and not a release-gating six-target matrix claim; local six-target clean-install/VS Code smoke is release-gated. Alpine/musl, BSD, and 32-bit targets remain unsupported.
