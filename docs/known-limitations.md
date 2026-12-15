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

### V1.1 single-binary distribution and environment

- **GitHub Releases single executable only:** V1.1 retires the V1 server/helper tarballs and `npm install` path. Public npm, Mason registry packages, and upstream nvim-lspconfig entries are not provided.
- **End-user prerequisites:** Go 1.25–1.27 and `gopls` must already be installed for Go analysis and regular `.go` editing. They are not bundled and are never installed automatically.
- **Embedded Node runtime:** each executable embeds stock Node.js `26.13.1`; the executable size is dominated by the stock Node runtime. Linux/macOS targets exceed the 150 MB SHOULD target (Linux x64 ~163.2 MB/155.6 MiB, Linux arm64 ~162.7 MB/155.2 MiB, macOS x64 ~162.2 MB/154.6 MiB, macOS arm64 ~157.9 MB/150.6 MiB — accepted/documented deviation); Windows builds are ~112.8 MB/107.6 MiB (x64) and ~100.6 MB/95.9 MiB (arm64). No Alpine/musl target is provided.
- **Signing caveats:** macOS executables/embedded helpers are ad-hoc signed (Gatekeeper may require right-click Open or removing quarantine); Windows executables are unsigned and may show SmartScreen warnings. Verify `SHA256SUMS` and GitHub attestations before running.
- **Plugin extraction is manual:** `--extract-plugin <dir>` writes the embedded `packages/nvim` tree; users add the runtimepath entry and `require('gohtml').setup({...})` / `cmd = { '/abs/path/to/gohtml-lsp', '--stdio' }` manually. The executable does not edit Neovim config.
- **Helper cache:** the embedded helper is extracted to a per-user cache keyed by app version/target/hash; `GOHTML_CACHE_DIR`, `helper.path`, and `GOHTML_HELPER_BIN` overrides remain available. Missing/failed extraction degrades semantic features with clear health/diagnostics behavior.
