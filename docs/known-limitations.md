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

### V1 distribution and environment

- **GitHub Releases only:** V1 does not publish packages to the public npm registry and does not provide official Mason registry or upstream nvim-lspconfig packages. Install the server and matching helper tarballs from GitHub Releases and configure Neovim manually as documented in `packages/language-server/README.md`.
- **Runtime requirements:** Node 26 LTS (`>=26.13.1 <27`), Go 1.25–1.27, and Neovim 0.11–0.13 are supported. `gopls` is installed and managed separately for ordinary `.go` files; the template server never spawns or proxies it.
- **Platform packages:** six native helper targets are published (Linux/macOS/Windows on x64/arm64). Unsupported platforms can still install the server and use the `go -C gohelper install ./cmd/gohtml-go-helper` fallback with `GOHTML_HELPER_BIN`/`helper.path`, or degrade with HTML/CSS/TypeScript/template syntax still available.
