# Configuration

`gohtml-lsp` is configured per workspace with an optional `.gohtml-lsp.json` file at the workspace root. Defaults work without a config file; missing `.gohtml-lsp.json` is not an error. In VS Code, the extension contributes a JSON schema for this file (`contributes.jsonValidation`) with validation, autocomplete, and field documentation; see [Visual Studio Code extension](vscode.md).

## Where configuration is read

Layers are merged in this precedence order (highest wins):

1. CLI configuration
2. LSP `initializationOptions`
3. Project file (`.gohtml-lsp.json`, or the path passed with `--config`)
4. LSP `workspace/configuration` (section `gohtmlLsp`)
5. Built-in defaults

Notes:

- In the current CLI, the only CLI configuration action is `--config` / `-c`, which selects the project config file path rather than setting individual values. Values from `initializationOptions` therefore still override values in the file selected by `--config`.
- `--config PATH` may be absolute or relative to the workspace root; it replaces the default `<root>/.gohtml-lsp.json` path.
- For `initializationOptions`, the server accepts either `{ "gohtml": { ... } }` or a bare config object.
- If your client supports `workspace/configuration`, the server requests section `gohtmlLsp` for the workspace URI.
- Changes to the active config file are watched and reloaded; invalid JSON or invalid fields log warnings/errors to stderr and fall back to valid/default values. Unknown fields warn and are ignored.

## Full example

```json
{
  "templateRoots": ["templates", "views"],
  "templateExtensions": [".gotmpl", ".gohtml", ".tmpl"],
  "exclude": ["**/node_modules/**", "**/vendor/**", "**/.git/**", "**/.corpus/**"],
  "templateSets": [
    {
      "files": ["templates/emails/*.gotmpl"],
      "dataType": "EmailData",
      "delimiters": { "left": "[[", "right": "]]" }
    }
  ],
  "dataTypes": {
    "templates/pages/*.gotmpl": "PageData"
  },
  "tsconfig": {
    "compilerOptions": {
      "paths": {
        "@web/*": ["web/*"]
      }
    }
  },
  "delimiters": { "left": "{{", "right": "}}" },
  "adapters": {
    "gin": { "templateRoots": ["templates"] },
    "hugo": { "dataType": "PageData" }
  },
  "format": {
    "enabled": false,
    "prettier": false,
    "tabWidth": 2,
    "useTabs": false
  },
  "diagnostics": {
    "undefined": "warning",
    "escaping": "warning"
  },
  "go": {
    "buildTags": []
  },
  "helper": {
    "timeoutMs": 10000
  }
}
```

## Reference

### Template discovery and files

| Field | Type | Default | Description |
|---|---|---|---|
| `templateRoots` | `string[]` | `["."]` | Directories, relative to the workspace root (or absolute), scanned for template files, watched for changes, and used for configured/discovered template sets. |
| `templateExtensions` | `string[]` | `[".gotmpl", ".gohtml", ".tmpl"]` | Extensions treated as gohtml-lsp template files. Leading dots are normalized. Include `".html"` only when you explicitly want HTML templates handled; `.html` is never enabled by default. |
| `exclude` | `string[]` | `["**/node_modules/**", "**/vendor/**", "**/.git/**", "**/.corpus/**"]` | Glob patterns to skip during template discovery/indexing. Patterns match workspace-relative paths (not basenames) and support `*`, `**`, and `?`; use `**/name` to match at any depth. |

Template discovery is primarily static: the Go helper inspects Go call sites (`ParseFiles`, `ParseGlob`, `ParseFS`, `embed.FS`, `Execute`, `ExecuteTemplate`, template chains/wrappers, and configured framework adapters) to associate template sets, FuncMaps, and data types. Files with no discovered call site still get conservative single-file support. Dynamic runtime expressions remain partial and suppress completeness-dependent diagnostics.

#### `.html` opt-in

`.html` requires **both** sides to opt in:

1. Add `".html"` to `templateExtensions` in `.gohtml-lsp.json`.
2. Neovim: set `html = true` in `require('gohtml').setup({...})`. Generic LSP clients: enable the equivalent filetype/language mapping.
3. VS Code: map matching HTML files to language `gotmpl` in workspace `.vscode/settings.json` `files.associations`, for example `"**/templates/**/*.html": "gotmpl"` (use `"**/*.html": "gotmpl"` only when all workspace HTML files are templates). The extension never attaches to VS Code's built-in `html` language; mapping files to `gotmpl` replaces built-in HTML language services for matching files. See [Visual Studio Code extension](vscode.md#html-opt-in).

### Template sets and data types

| Field | Type | Default | Description |
|---|---|---|---|
| `templateSets` | `object[]` | `[]` | Explicit template-set overrides and the escape hatch for dynamic/framework patterns. |
| `templateSets[].files` | `string[]` | required | File paths or glob patterns relative to the workspace root (or absolute). Non-file matches are ignored. |
| `templateSets[].dataType` | `string` | unset | Optional Go root data type for the set, for example `PageData`, `*PageData`, `[]Item`, or `pkg.PageData`. |
| `templateSets[].delimiters` | `{ left, right }` | global delimiters | Optional per-set delimiter override. |
| `dataTypes` | `Record<string, string>` | `{}` | Maps file paths/globs to Go root data-type hints. `dataTypes` attaches type hints to matching discovered files (or creates conservative partial sets for unmatched files) and does not by itself mark a set complete. |

Explicit `templateSets` take precedence over inferred associations. A set's `dataType` must name a type that `go/packages` can resolve in the loaded project packages. When a type cannot be resolved, gohtml-lsp keeps results conservative rather than guessing.

Minimal explicit set example:

```json
{
  "templateRoots": ["templates"],
  "templateSets": [
    { "files": ["templates/login.gotmpl", "templates/flashes.gotmpl"], "dataType": "LoginData" }
  ],
  "dataTypes": {
    "templates/cards/*.gotmpl": "CardData"
  }
}
```

### Delimiters

| Field | Type | Default | Description |
|---|---|---|---|
| `delimiters` | `{ left, right }` | `{ "left": "{{", "right": "}}" }` | Template action delimiters used by parsing, source maps, diagnostics, navigation, rename, and formatting. |

- `left` and `right` must be distinct, non-empty strings without whitespace. Invalid pairs produce a config diagnostic and do not crash the server.
- Per-set `templateSets[].delimiters` overrides the global pair for matching files.
- Constant Go `.Delims(...)` calls are discovered statically across template chains and also inform the helper's parser; config delimiters remain the explicit override.
- Changing delimiters in config reloads cleanly; opening/editing the template refreshes results.

Custom delimiter example:

```json
{
  "delimiters": { "left": "[[", "right": "]]" },
  "templateSets": [
    {
      "files": ["templates/bracket/*.gotmpl"],
      "delimiters": { "left": "<%", "right": "%>" }
    }
  ]
}
```

### Framework adapters

`adapters` accepts the keys `hugo`, `gin`, `echo`, and `fiber`. Each adapter is conservative: it detects common static renderers/loaders/conventions and marks uncertain results partial rather than guessing.

| Adapter field | Type | Description |
|---|---|---|
| `disabled` | `boolean` | Disable this adapter's inference. |
| `templateRoots` | `string[]` | Additional template roots for this adapter. |
| `layoutDirs` | `string[]` | Hugo layout directories to inspect (Hugo convention is `layouts`). |
| `partialDirs` | `string[]` | Hugo partial directories to inspect (Hugo convention is `partials`). |
| `dataType` | `string` | Go root data type for adapter-rendered templates. For Hugo, typed root data requires this hint. |

Adapter detection covers framework conventions such as Hugo layouts/partials and `hugo.toml`, Gin `LoadHTMLGlob`/`LoadHTMLFiles`/render calls, and Echo/Fiber render calls. Convention-only or ambiguous discovery remains partial and suppresses completeness-dependent diagnostics; use `templateSets`, `dataTypes`, and adapter fields as explicit overrides.

Example:

```json
{
  "adapters": {
    "hugo": {
      "templateRoots": ["layouts"],
      "layoutDirs": ["layouts"],
      "partialDirs": ["layouts/partials"],
      "dataType": "PageData"
    },
    "gin": {
      "templateRoots": ["templates"]
    },
    "echo": {
      "disabled": true
    }
  }
}
```

### TypeScript / JavaScript

| Field | Type | Default | Description |
|---|---|---|---|
| `tsconfig` | `string` or `object` | unset | Optional TypeScript config override. A string is a path (absolute or relative to the workspace root) to a JSON file; an object provides inline settings. Either is merged over the synthesized defaults. |

Project-aware TypeScript behavior:

- If the workspace has a `tsconfig.json` and no `tsconfig` override is set, gohtml-lsp uses the project's `tsconfig.json`.
- If no `tsconfig.json` exists, or when `tsconfig` is configured, gohtml-lsp serves a virtual tsconfig built from defaults: `target: ES2022`, `module: ESNext`, `moduleResolution: Bundler`, `strict`, `allowJs`, `checkJs`, `noEmit`, `skipLibCheck`, `lib: ["ES2022", "DOM"]`, including `**/*.ts`, `**/*.tsx`, `**/*.js`, `**/*.jsx`, and configured template extensions; excluding `node_modules`, `vendor`, `.git`, and `.corpus`.
- Each `<script>` block is a separate virtual TypeScript document (per-script isolation); configuration applies to the template's project context.
- Module imports, `paths`, DOM types, and template `on*` handlers use the project config. Project-wide TS refactors and cross-file rename outside the template are out of scope.

### Formatting

Formatting is opt-in and off by default. The plugin never installs format-on-save.

| Field | Type | Default | Description |
|---|---|---|---|
| `format.enabled` | `boolean` | `false` | Enables formatting requests. When `false`, formatting returns no edits (the capability remains advertised so enabling it can take effect without restarting the server). |
| `format.prettier` | `boolean` | `false` | Also run project-local Prettier on action-free `<style>` and `<script>` blocks after the conservative template formatter. |
| `format.tabWidth` | `integer` (1–16) | `2` | Indent width passed to the template formatter and Prettier. |
| `format.useTabs` | `boolean` | `false` | Use tabs instead of spaces when formatting. |

Prettier is loaded from the project's own dependencies (`prettier` resolved from the project root). If it is not installed or fails, gohtml-lsp logs the issue and leaves the affected content unchanged. The built-in formatter preserves raw `<script>`, `<style>`, `<pre>`, and `<textarea>` bodies; Prettier then formats action-free `<style>` and `<script>` blocks and skips any block containing template actions. Parse errors result in no formatting edit, and action bytes are preserved byte-for-byte.

Enable formatting example:

```json
{
  "format": {
    "enabled": true,
    "prettier": true,
    "tabWidth": 2,
    "useTabs": false
  }
}
```

### Diagnostics

| Field | Type | Default | Description |
|---|---|---|---|
| `diagnostics.undefined` | `"warning"` \| `"error"` \| `"off"` | `"warning"` | Severity for undefined template/function diagnostics when the relevant set/FuncMap is known to be complete. |
| `diagnostics.escaping` | `"warning"` \| `"error"` \| `"off"` | `"warning"` | Severity for contextual-escaping diagnostics from the isolated Go `html/template` analyzer fork. |

Diagnostics are intentionally conservative: dynamic sets/FuncMaps/adapters suppress completeness-dependent undefined checks, ambiguous escaping contexts are reported where safe, and clean corpus projects produce zero false positives. Invalid values log config issues and fall back to defaults.

### Go analysis and helper

| Field | Type | Default | Description |
|---|---|---|---|
| `go.buildTags` | `string[]` | `[]` | Build tags passed to `go/packages` as `-tags=<comma-separated>` while loading project Go packages. |
| `helper.path` | `string` | unset | Explicit Go helper binary path (absolute or relative to the workspace root). Highest-priority helper override. |
| `helper.timeoutMs` | `number` | `10000` | Per-request helper timeout in milliseconds. |

Helper discovery order is `helper.path` > `GOHTML_HELPER_BIN` (also set by the Neovim plugin's `helper_path`) > embedded extracted helper in packaged executables > `gohtml-go-helper` on `PATH`. End users of the standalone executable normally leave `helper.path` unset.

`GOHTML_CACHE_DIR` relocates the cache root for extracted helpers and TypeScript assets; see [Install and platform setup](install.md#first-run-helper-cache-and-runtime-diagnostics).

### Cache and environment variables

| Variable | Used by | Purpose |
|---|---|---|
| `GOHTML_HELPER_BIN` | Server and Neovim plugin | Path to a helper binary override (after `helper.path`, before embedded/PATH). |
| `GOHTML_CACHE_DIR` | Packaged server | Relocate the cache root for extracted helper/TypeScript assets. |
| `GOHTML_LSP_SERVER` | Neovim plugin | Default server executable when `cmd` is not set; plugin appends `--stdio`. |
| `XDG_CACHE_HOME` | Linux packaged server | Base cache directory when `GOHTML_CACHE_DIR` is unset. |
| `LOCALAPPDATA` | Windows packaged server | Base cache directory when `GOHTML_CACHE_DIR` is unset. |

## Config diagnostics

Configuration issues are written to stderr prefixed with `[gohtml-lsp] config` (and surfaced by `:checkhealth gohtml_lsp` for key fields such as delimiters/adapters). Invalid values are ignored with defaults preserved; invalid JSON falls back to defaults. Use `--help` or Neovim `:checkhealth gohtml_lsp` when diagnosing a config that does not seem to take effect.

## Related docs

- [Install and platform setup](install.md)
- [Using gohtml-lsp](usage.md)
- [Troubleshooting](troubleshooting.md)
