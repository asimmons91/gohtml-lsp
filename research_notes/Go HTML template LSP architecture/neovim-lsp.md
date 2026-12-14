# Go HTML Template LSP: LSP/Neovim Constraints and Architecture

*Research snapshot (accessed 2026-12-14): LSP 3.18.0 (released 2026-06-04); Neovim 0.13.0 (released 2026-12-09; 0.12.0 released 2026-03-29; 0.11.0 released 2025-03-26); current `vscode-languageclient` source; current Helix source/docs; GNU Eglot 1.20/1.21 (Nov 2026); current gopls docs; Mason registry snapshot December 2026. "Current" means the versions/sources linked below, not training-data assumptions.*

## 1. LSP specification: one document, multiple languages, positions, and sync

### Takeaway

LSP 3.18 has **no embedded-language abstraction**. A text document has exactly one `languageId`, and document selectors match language/scheme/glob, not regions. Any Go-template + HTML + CSS + JS support must therefore be implemented *inside* one server as a region-aware parser/router. Position encoding is negotiated per connection (UTF-16 is mandatory and the default; UTF-8/UTF-32 are opt-in), and incremental `didChange` ranges use that negotiated encoding.

### Cited Findings

**The document model has one language per text document.**
- `TextDocumentItem` contains `uri`, one `languageId`, `version`, and `text`; the spec says the language identifier lets a server handling more than one language avoid re-interpreting the file extension, and recommends IDs such as `go`, `html`, `css`, and `javascript` — there is no `gotmpl` in the recommended table — [LSP 3.18 `TextDocumentItem`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentItem).
- If the language ID of a document changes, the client must send `textDocument/didClose` followed by `textDocument/didOpen` with the new ID; open/close must be balanced and a document cannot be open twice — [LSP 3.18 `DidOpenTextDocumentNotification`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_didOpen).
- There is no field in `TextDocumentItem`, `DidOpenTextDocumentParams`, or `ServerCapabilities` for embedded regions or per-region language IDs. The only standardized multi-language document container is the notebook model (`NotebookDocumentSync` / `NotebookCellTextDocumentFilter`), which models cells, not regions inside a text document — [LSP 3.18 notebooks](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#notebookDocument_synchronization).
- A Neovim maintainer states the protocol position directly: LSP is "project-centric" and "language injection is simply not a thing" in the protocol — [Neovim issue #26783, comment by clason](https://github.com/neovim/neovim/issues/26783).
- Microsoft's own VS Code embedded-language guide describes two *client-side* workarounds, not protocol features: embedding language services in one server, or "request forwarding" using VS Code middleware and virtual documents — [VS Code: Embedded Programming Languages](https://code.visualstudio.com/api/language-extensions/embedded-languages).
- An LSP issue requesting cross-server communication notes that embedded-language services and request forwarding "are not LSP client agnostic (require the use of vscode APIs)" — [language-server-protocol issue #2062](https://github.com/microsoft/language-server-protocol/issues/2062).

**Document selectors are client-side attachment filters, not server-declared region filters.**
- A `DocumentFilter` matches `language`, `scheme`, and/or a glob `pattern`; a `DocumentSelector` is an array of these filters — [LSP 3.18 `DocumentFilter`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#documentFilter).
- Static `ServerCapabilities` has no `documentSelector` field. A selector appears only in dynamic registration (`Registration.documentSelector` / `TextDocumentRegistrationOptions`), i.e. after the server is already connected — [LSP 3.18 `Registration`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#client_registerCapability).
- Consequently, which documents reach the server is decided by each editor's own configuration: VS Code extension `documentSelector`, Helix `language-servers`, Neovim `filetypes`, Eglot major-mode mapping. The server cannot portably declare "attach to `.tmpl` files" in `initialize`.

**Position encoding is negotiated, and UTF-16 is mandatory.**
- Before 3.17, `Position.character` was always UTF-16 code units. Since 3.17 the client advertises `general.positionEncodings` in decreasing preference; the server picks one and reports it in `initialize` result `capabilities.positionEncoding`. UTF-16 is the only mandatory encoding; if the client omits the capability, only UTF-16 is valid; if the server omits the result field, UTF-16 is assumed — [LSP 3.18 `Position`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#position) and [`PositionEncodingKind`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#positionEncodingKind).
- Positions are line-end agnostic; a position may not denote the point between `\r` and `\n`, and `character` counts code units in the negotiated encoding, not display columns or Unicode code points — [LSP 3.18 `Position`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#position).
- UTF-8 means byte offsets; UTF-16 means 16-bit code units (so an astral character such as an emoji counts as two); UTF-32 means Unicode code points — [LSP 3.17/3.18 `PositionEncodingKind`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#positionEncodingKind).
- Real client preferences differ sharply: Neovim advertises `utf-8`, `utf-16`, `utf-32` in that order — [Neovim v0.13.0 `protocol.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L360-L364); Helix advertises `utf-8`, `utf-32`, `utf-16` — [Helix `client.rs`](https://github.com/helix-editor/helix/blob/master/helix-lsp/src/client.rs#L772-L778); Eglot advertises `utf-32`, `utf-8`, `utf-16` — [Eglot `eglot.el`](https://github.com/joaotavora/eglot/blob/master/eglot.el#L1120); VS Code's language client hardcodes `positionEncodings = ['utf-16']` — [vscode-languageserver-node `client.ts`](https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/client.ts#L2180).

**Incremental synchronization uses the same encoding.**
- `TextDocumentSyncKind` is `None` (0), `Full` (1), or `Incremental` (2); incremental means full content on open and only changes afterwards — [LSP 3.18 `TextDocumentSyncKind`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocumentSyncKind).
- `didChange.contentChanges` are applied in the order received, and document versions increase after each change, including undo/redo; a change with only `text` is a full-document replacement — [LSP 3.18 `DidChangeTextDocumentNotification`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#textDocument_didChange).
- Neovim computes incremental diffs by default (`allow_incremental_sync = true`), groups change tracking per position encoding, and debounces `didChange` by 150 ms by default — [Neovim `lsp.txt`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) and [`_changetracking.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/_changetracking.lua).

**LSP 3.18 new features do not solve embedded languages.**
- 3.18 (2026-06-04) added inline completion, dynamic text document content (`workspace/textDocumentContent`), folding-range refresh, multi-range formatting, snippets in workspace/text edits, relative document-filter patterns, code-action kind documentation, `activeParameter: null`, command tooltips, workspace-edit metadata, and `completionList.applyKind` — [LSP 3.18 change log](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#version_3_18_0).
- `workspace/textDocumentContent` lets the server request a text document's content from the client (including documents not open) and refresh it; it is not a way to declare that a document contains several languages. None of the 3.18 additions defines embedded regions or per-region language IDs — [LSP 3.18 `workspace/textDocumentContent`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_textDocumentContent).

### Inferences

- The server should keep its **canonical document model in byte offsets** (Go strings/`[]byte`), because HTML/CSS/JS/template parsers naturally produce byte spans. Convert only at the LSP boundary, per client, using the negotiated encoding. UTF-16 conversion must use `unicode/utf16`-style code-unit accounting, not `utf8.RuneCountInString`.
- The server must implement both **UTF-16 and UTF-8** conversions in practice: UTF-16 is required by the spec and is the only encoding VS Code offers; Neovim/Helix/Eglot will usually select UTF-8 if offered. For Neovim this means byte offsets on the wire if you pick `utf-8`; for VS Code it means UTF-16 code units even though the server's parser works in bytes. UTF-32 can be added cheaply if the internal model is rune-based, but is not required for the first client.
- Because one document has one `languageId`, the server must treat `languageId` as a hint about the *document kind* (`gotmpl`, `html`, etc.), never as a per-region fact. A `gotmpl` document containing HTML/CSS/JS still arrives as one `gotmpl` document.
- If the server supports full-document sync as a fallback, it can avoid a class of incremental-edit bugs and simplify virtual-document forwarding. If it advertises incremental sync (recommended for Neovim), it must apply multiple `contentChanges` in order and track versions; a random-edit property test should compare incremental state to a full reparse.
- Embedded-language support is necessarily **server-internal**. The client cannot be asked to split a buffer, and `DocumentSelector` cannot select a region. This is the central architectural constraint.

### Gaps

- There is no official LSP conformance suite or test vectors for embedded languages. "No embedded-language mechanism" is based on the absence of such fields in the 3.18 document model plus the explicit Neovim/VS Code/LSP-issue statements above; it is not a single normative sentence.
- Adoption of 3.18-only features (multi-range formatting, `workspace/textDocumentContent`, inline completion) varies by client and was not exhaustively verified for every editor.
- No standard LSP language ID exists for Go `html/template`; `gotmpl`/`tmpl` are gopls conventions, not spec IDs.

## 2. Neovim LSP client behavior: multiple clients, merging, and configuration

### Takeaway

Neovim can attach multiple LSP clients to one buffer, but the merge model is uneven: completion, hover, references, and code actions are merged across clients; diagnostics, semantic tokens, and inlay hints are kept per client; **formatting runs every matching client sequentially**, and rename tries clients until one succeeds. A single client-facing server avoids most of this ambiguity. On 0.11+ use `vim.lsp.config` + `vim.lsp.enable` (or `vim.lsp.start` for lower-level/testing); on 0.12/0.13 the client gained pull diagnostics, workspace diagnostics, code lens, inline completion, ranges formatting, and automatic attach/detach on filetype changes.

### Cited Findings

**Multiple clients are supported, with distinct names/roots.**
- `vim.lsp.start()` creates a client or reuses one matching `name` and `root_dir`; the default `reuse_client` predicate reuses a client when name and root directory match — [Neovim `lsp.txt`](https://neovim.io/doc/user/lsp/#vim.lsp.start%28%29) and [`ClientConfig.reuse_client`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig).
- `vim.lsp.config()` / `vim.lsp.enable()` were added in 0.11; `enable()` activates a config when `filetype` matches and a root is resolved (unless `workspace_required=false`) — [Neovim 0.11 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.11.txt) and [`lsp-config`](https://neovim.io/doc/user/lsp/#lsp-config).
- Config resolution merges, in increasing priority: `vim.lsp.config('*')`, all `lsp/<name>.lua` on `runtimepath`, all `after/lsp/<name>.lua`, then configs defined elsewhere; merge uses `vim.tbl_deep_extend` with "force" semantics — [Neovim `lsp-config-merge`](https://neovim.io/doc/user/lsp/#lsp-config-merge).
- Neovim 0.12's `vim.lsp.enable()` "start/stops clients as necessary and detaches non-applicable LSP clients"; 0.13 changed `client.attached_buffers[buf]` from boolean to the `languageId` string and made string-array `cmd` default its working directory to `root_dir` — [Neovim 0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt) and [0.12 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.12.txt).

**Diagnostics are per-client, not merged or de-duplicated.**
- `vim.lsp.diagnostic.get_namespace(client_id, is_pull, pull_id)` returns a namespace named `nvim.lsp.<client>.<id>[.<pullid>]`; push and pull diagnostics get separate namespaces — [Neovim `diagnostic.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231).
- A 2026 Neovim issue reports that a server doing both push and pull diagnostics surfaces duplicates because the two channels are combined rather than deduplicated; the issue is open as of 2026-07-16 — [Neovim issue #40774](https://github.com/neovim/neovim/issues/40774).
- Diagnostics from different clients therefore both display; there is no built-in cross-client severity/priority merge. Neovim exposes each client's namespace so users can configure `vim.diagnostic.config` per namespace — [Neovim `lsp-diagnostic`](https://neovim.io/doc/user/lsp/#lsp-diagnostic).

**Completion is merged across all enabled clients.**
- `vim.lsp.completion.enable()` enables completion from a client; `vim.lsp.completion.get()` requests all enabled clients by default, and the `cmp` option is a "Comparator for sorting merged completion items from all servers" — [Neovim `lsp-completion`](https://neovim.io/doc/user/lsp/#lsp-completion).
- Items carry the originating `client_id` in user data so `completionItem/resolve` and side effects (snippets, additional text edits, commands) go back to the right client — [Neovim `completion.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/completion.lua).
- `vim.lsp.omnifunc()` queries every client advertising completion, including clients disabled via `enable(false)`; to suppress a client you must clear `client.server_capabilities.completionProvider` — [Neovim `lsp-completion` note](https://neovim.io/doc/user/lsp/#lsp-completion).

**Code actions are merged across all clients and resolved by the originating client.**
- `vim.lsp.buf.code_action()` calls `lsp.buf_request_all()` for every client supporting `textDocument/codeAction`, then merges the results; the optional `filter` receives the client ID — [Neovim `buf.lua` `on_code_action_results`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L1219-L1329).
- If an action lacks either an `edit` or a `command` (i.e. not both are present) and the originating client supports `codeAction/resolve`, Neovim sends `codeAction/resolve` to that client; otherwise it applies the action's edit/command directly — same source, lines 1306-1329.
- This means duplicated or conflicting actions from multiple servers are presented together; the server name is shown when multiple clients provide actions (0.11 change) — [Neovim 0.11 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.11.txt).

**Formatting runs all matching clients sequentially.**
- `vim.lsp.buf.format()` selects clients supporting the chosen method, then in the synchronous path loops `for _, client in pairs(clients)`, sends a formatting request, and immediately applies the returned edits before moving to the next client. The default synchronous timeout is 1000 ms **per client**; on timeout it cancels and continues to the next client. Async mode also chains clients sequentially after each response — [Neovim `buf.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L703-L758) and [`vim.lsp.buf.format` docs](https://neovim.io/doc/user/lsp/#vim.lsp.buf.format%28%29).
- There is no documented priority order for clients in this loop; `filter`, `name`, and `id` are the supported ways to restrict formatting to one server.
- Neovim 0.13's `vim.lsp.formatexpr()` gained a fallback to `textDocument/formatting` when formatting the whole buffer and the server lacks `rangeFormatting`, but `vim.lsp.buf.format()` itself chooses the method based on whether a range was supplied — [Neovim 0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt).
- `textDocument/rangesFormatting` (multi-range) is supported in 0.11+ when the client passes a list of ranges; the server must advertise the corresponding support — [Neovim 0.11 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.11.txt).

**Rename is effectively first-successful-client, not merged.**
- `vim.lsp.buf.rename()` iterates clients; for a client supporting `textDocument/prepareRename` it validates the range/placeholder and falls back to the next client on error or nil; a client without `prepareRename` is used directly with `textDocument/rename` — [Neovim `buf.lua` rename](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L785-L900).
- There is no cross-client conflict resolution for rename edits; the chosen client's workspace edit is applied.

**Semantic tokens and inlay hints are per-client.**
- Semantic tokens use one namespace per client (`nvim.lsp.semantic_tokens:<client_id>`), with per-client full/delta/range state; tokens from multiple clients can overlap — [Neovim `semantic_tokens.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/semantic_tokens.lua#L238-L270).
- Inlay hints keep `client_state` keyed by client and `vim.lsp.inlay_hint.get()` iterates all client states, so hints from all clients are returned/displayed — [Neovim `inlay_hint.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/inlay_hint.lua#L282-L330).

**Language ID is just the filetype unless overridden.**
- `get_language_id(bufnr, filetype)` defaults to returning the exact filetype; it is configurable per client — [Neovim `client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L322-L327) and [`ClientConfig.get_language_id`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig).
- The `languageId` is sent in `textDocument/didOpen`; `client.attached_buffers[buf]` stores it in 0.13 — [Neovim `client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L1194) and [0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt).

**Roots, workspace folders, and multi-root behavior.**
- `root_markers` are searched upward; list order is priority, nested lists mean equal priority. `root_dir` overrides markers and may be a function that decides per buffer. `workspace_folders` defaults from `root_dir`; `rootUri`/`rootPath` are derived from the first folder. `workspace_required=true` disables single-file mode — [Neovim `lsp-root_markers`](https://neovim.io/doc/user/lsp/#lsp-root_markers) and [`ClientConfig`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig).
- Default client reuse is name + root directory; a custom `reuse_client` can share one client across multiple roots, in which case `workspace_folders` accumulates — [Neovim `vim.lsp.start`](https://neovim.io/doc/user/lsp/#vim.lsp.start%28%29).
- Neovim implements `workspace/didChangeWorkspaceFolders` by notifying the client when folders are added/removed — [Neovim `client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L1550-L1581).

**Configuration: `init_options` vs `settings`, and Neovim's handler.**
- `init_options` is sent as `initializationOptions` in `initialize`; `settings` is the map returned for `workspace/configuration` and is also sent once as `workspace/didChangeConfiguration` after initialize if non-empty — [Neovim `ClientConfig`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) and [`client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L588-L622).
- Neovim's `workspace/configuration` handler looks up dotted sections in `client.settings`; a missing section yields `vim.NIL`, an empty section returns the whole settings table, and an item without `section` returns all settings — [Neovim `handlers.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/handlers.lua#L207-L249).
- There is no documented automatic re-send when a user mutates `client.settings`; the server should not rely on live `workspace/didChangeConfiguration` pushes from Neovim. Prefer a project file or an explicit restart for config changes.

**Dynamic registration and default capabilities.**
- Neovim advertises `workspace.configuration = true`, `workspace.workspaceFolders = true`, `workspace.applyEdit = true`, `workspace.workspaceEdit.documentChanges = true` with rename/create/delete and change annotations, `workspace.diagnostics.refreshSupport = true`, and `textDocument.diagnostic.dynamicRegistration = true` — [Neovim v0.13 `protocol.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua).
- It does **not** advertise dynamic registration for text synchronization, semantic tokens, completion, code lens, selection range, or linked editing by default. Completion dynamic registration is opt-in (0.13), and the `completion.dynamicRegistration` capability must be set explicitly to use it — [Neovim 0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt).
- `workspace/didChangeWatchedFiles.dynamicRegistration` is advertised only on macOS and Windows (`sysname == 'Darwin' or 'Windows_NT'`); on Linux it is disabled — [Neovim v0.13 `protocol.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L631-L636) and [Neovim `lsp.txt`](https://neovim.io/doc/user/lsp/).
- Neovim supports dynamic `client/registerCapability` for `textDocument/diagnostic`; 0.13 added dynamic completion registration as an opt-in — [Neovim 0.12 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.12.txt) and [0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt).

**Incremental sync, debounce, and change tracking.**
- Neovim's default `debounce_text_changes` is 150 ms; `allow_incremental_sync` defaults to true; change tracking groups clients by sync kind and position encoding and computes one diff per group — [Neovim `ClientConfig`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) and [`_changetracking.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/_changetracking.lua).
- If `allow_incremental_sync=false`, Neovim downgrades an Incremental server to Full sync — same `_changetracking.lua`.

**Workspace edits are applied to buffers, not directly to disk.**
- Neovim's `workspace/applyEdit` handler calls `vim.lsp.util.apply_workspace_edit`, which resolves each URI with `vim.uri.to_buf` (`bufadd`) and applies text edits to the buffer; it does not call `:write`. Closed files are loaded as listed, modified buffers; they remain unsaved until the user writes them — [Neovim `handlers.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/handlers.lua#L188-L205), [`util.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/util.lua#L588-L628), and [`uri.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/uri.lua#L584-L586).
- Version checks: `apply_text_document_edit` skips an edit if the buffer's tracked version is newer than the edit's `version` (except after the first edit in a list) and prints "Buffer newer than edits" — [Neovim `util.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/util.lua#L396-L426).

### Inferences

- An all-in-one server with one client is the only way to get **deterministic formatting and diagnostics** in Neovim without asking users to write `filter` predicates. Multiple clients will run formatters back-to-back (possibly in an undocumented order), display duplicate diagnostics, and merge potentially conflicting code actions.
- If the product must coexist with gopls or an HTML server, document a **formatting owner**: `vim.lsp.buf.format({ name = 'gohtml' })` or a `filter` that excludes the others. Do not rely on the user to discover this after saving a mangled file.
- `get_language_id` is the correct Neovim integration point for sending `gotmpl` while keeping `filetype=template` for HTML syntax/highlighting.
- The server should treat Neovim's `settings` as a one-shot startup config and read a project file for durable per-project settings; otherwise edits to `settings` will not reach the server.
- Because Linux Neovim does not provide LSP file watching, the server must watch the filesystem itself for template discovery/config changes.

### Gaps

- The order of clients returned by `vim.lsp.get_clients()` and iterated by `vim.lsp.buf.format()` is not documented as a stable priority; source loops use `pairs`, so no priority contract should be assumed.
- Neovim's push/pull diagnostic deduplication behavior is the subject of an open issue (#40774); exact behavior may change.
- The "workspace edits do not write to disk" conclusion comes from source inspection, not a documented API guarantee; it should be verified against the minimum Neovim version you support.

## 3. Delegating to child language servers: visibility, virtual documents, and what breaks

### Takeaway

A parent server can spawn gopls/HTML/CSS/JS children and remain **completely invisible to the editor** — the editor sees one LSP client — but the parent must then act as a full LSP client *and* proxy: initialize children, translate capabilities, route requests, map positions/URIs, merge diagnostics, translate workspace edits/commands/progress, and manage child lifecycle. Volar proves the virtual-code/source-map approach; otter proves hidden-buffer virtualization in Neovim; rassumfrassum proves a single-server multiplexer is viable but requires per-server message massaging. For Go `html/template`, gopls has native template support (`gotmpl`), so Go expressions do **not** need virtualization; HTML/CSS/JS regions do.

### Cited Findings

**Volar's virtual-code model.**
- A `VirtualCode` represents a file (or embedded code) with `id`, `languageId`, `snapshot`, `mappings`, `embeddedCodes`, and optional `linkedCodeMappings`; a language plugin creates/updates the root code and nested embedded codes — [Volar `types.ts`](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts) and [Volar language reference](https://volarjs.dev/reference/languages).
- Volar's `SourceMap` maps bidirectionally with `toSourceRange`, `toGeneratedRange`, `toSourceLocation`, and `toGeneratedLocation`; these return generators because a generated range can map to multiple source ranges (and vice versa) — [@volar/source-map](https://github.com/volarjs/volar.js/tree/master/packages/source-map) and [Volar source-map docs](https://volarjs.dev/core-concepts/embedded-languages/).
- `CodeInformation` attached to mappings controls which features are enabled in which regions (verification, completion, hover, etc.); this is how Volar avoids offering completions in generated "in-between" code — [Volar `types.ts` `CodeInformation`](https://github.com/volarjs/volar.js/blob/master/packages/language-core/lib/types.ts).
- Volar's core model is language services (functions corresponding to LSP requests) running inside a single Volar server; one server can expose multiple embedded languages. Some framework setups (e.g. Vue language server v3) additionally broker a separate TypeScript server through a custom `tsserver/request` protocol — the exact kind of extra plumbing rass documents — so "one client-facing server" does not always mean "no child processes" — [Volar services](https://volarjs.dev/reference/services), [Volar: a New Beginning](https://blog.vuejs.org/posts/volar-a-new-beginning), and [rass README](https://github.com/joaotavora/rassumfrassum).
- Volar Labs exists specifically to debug virtual files and source maps, including "those pesky times your mappings are off by one" — [Volar Labs](https://volarjs.dev/core-concepts/volar-labs).

**VS Code's embedded-language patterns and their limits.**
- The "language services" pattern parses the document into regions and handles a request with a virtual document in the region's language, replacing all other regions with whitespace; replacing non-region content with whitespace "saves ourselves from having to manually offset the positions" — [VS Code embedded languages guide](https://code.visualstudio.com/api/language-extensions/embedded-languages).
- The "request forwarding" pattern uses client middleware, `workspace.registerTextDocumentContentProvider`, a synthetic URI such as `embedded-content://css/<FILE>.css`, and `vscode.executeCompletionItemProvider` to ask another extension's provider; it is inherently VS Code-specific — same guide.
- The guide's stated difficulties: cross-region features (formatting, renaming) need special handling; stateful language services (TypeScript) are hard to embed because project state is hard to share; encoding/escaping can differ between host and embedded language (e.g. `</` in embedded JS must be escaped) — same guide.
- Request forwarding "does not work with diagnostics errors" because the VS Code API does not support diagnostic providers that can pull; cross-language features (CSS completion for a class defined in HTML) are hard — same guide.
- Microsoft's recommendation is to embed language services, because that gives full control and the server is reusable in any LSP-compliant editor; request forwarding is for simple, stateless cases — same guide.

**otter.nvim's hidden-buffer approach.**
- Otter creates hidden "otter buffers" per embedded language, populated with the code and blank lines for other lines to keep line numbers aligned; it attaches ordinary LSP clients to those buffers — [otter.nvim README](https://github.com/jmbuhr/otter.nvim).
- The current otter-ls is a "language server-client combo" that transparently routes normal `vim.lsp.buf.*` requests to the right otter buffer; older versions required `otter.ask_*` functions — same README.
- Stated limitations: otter-ls runs only in single-file mode; child servers do not know they are fed by otter and otter does not hear about changes made directly in child-server files (e.g. rename in a real Python file does not update the notebook); diagnostics are handled via an autocommand rather than LSP requests; formatting is "tricky" and the README recommends conform.nvim's injected formatter — same README.
- Otter's line-preserving trick keeps line numbers but not columns; code blocks are extracted at column 0, so inline constructs (Go template actions, indented HTML attributes) do not map column-for-column.

**rassumfrassum: a single-server LSP multiplexer.**
- `rass` behaves like one stdio LSP server while spawning multiple child LSP servers; clients think they are talking to a single server — [rassumfrassum README](https://github.com/joaotavora/rassumfrassum).
- Eglot's manual documents `rass` as the supported way to use multiple servers in one buffer, including Vue multi-language files; Eglot itself still communicates with one server process per buffer — [Eglot multi-server support](https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html).
- rass needs "complex" presets with message hooks for JS servers: the Vue preset "brokers the `tsserver/request` protocol extension... something Vue v3 needs and which only VSCode-like clients do natively"; servers "weren't designed to startup without copious amounts of handholding given to them by specific clients (usually VSCode)" — [rass README](https://github.com/joaotavora/rassumfrassum).
- rass supports per-server configuration via a special `initializationOptions.rass` key and filters each `workspace/configuration` response by server name; it also documents stale diagnostic rejection, progress tracking, and an experimental streaming-diagnostics extension because multiple diagnostic sources can otherwise "stomp" on each other — [rass README](https://github.com/joaotavora/rassumfrassum).

**gopls already understands Go template actions.**
- gopls recognizes template files by extension, configured by `templateExtensions`; the default is `[]` (template support disabled) because Go templates have no canonical extension — [gopls: Support for template files](https://go.dev/gopls/features/templates) and [`templateExtensions` setting](https://go.dev/gopls/settings).
- gopls recognizes both `"tmpl"` and `"gotmpl"` language IDs for template files; clients may need to map their language mode (e.g. VS Code `files.associations`) — same template docs.
- Template support works inside the default `{{` delimiters only; gopls does not know custom delimiters — same docs.
- Supported: template parse-error diagnostics (missing functions do not produce errors), syntax highlighting, definitions, references, completions. Definitions/references do not understand scoping (all templates are one global scope). The template page lists hover, semantic tokens, symbol search, and document highlight as TODO; it also says template semantic tokens are disabled by default and must be enabled, while the settings page lists `semanticTokens` default `true` — a documentation conflict worth probing at runtime. A gopls integration test does exercise hover for a template definition, so hover may be partial rather than absent — [gopls template docs](https://go.dev/gopls/features/templates), [`semanticTokens` setting](https://go.dev/gopls/settings), and [gopls template integration test](https://github.com/golang/tools/blob/master/gopls/internal/test/integration/template/template_test.go).
- gopls expects a Go workspace; template features are strongest inside a module with `go.mod`/`go.work`.

### Inferences

- **The cleanest Go-expression strategy is to feed gopls the original template document as a `gotmpl` document**, with `templateExtensions` configured to include the file extension. gopls ignores the HTML/CSS/JS text outside `{{ ... }}` and returns ranges in the original document, so no source map is needed for Go diagnostics/completions/definitions. The parent only has to filter/route results by region and merge them with other providers.
- HTML/CSS/JS can use **offset-preserving virtual documents**: keep the real document length *in the child's negotiated encoding* (for UTF-8, replace a byte with a space; for UTF-16, replace a code unit with a space), replace non-region characters with spaces, and send a synthetic language ID/URI to the child. Because positions are unchanged, child diagnostic/completion ranges can be used directly; this is the VS Code guide's whitespace trick. It fails when a child formatter edits the blanked regions or when blanking changes parse structure (e.g. actions inside tag names/attributes), so the parent must own formatting and tolerate/ suppress structural false positives.
- A full Volar-style source map is the general solution but is heavier: it needs bidirectional mappings, multi-range mappings, feature filters, edit splitting, and special handling for generated text. It is justified only if you generate code that differs substantially from the source (e.g. transpiling Go templates to Go, like the `go-template-transpiler-extension` approach), not for simple region blanking.
- Virtual documents break **cross-file** features: a child sees a synthetic URI/path, so imports, project references, and workspace edits point at the virtual file. gopls avoids this if fed the real URI; HTML/CSS/JS children usually only need local context, so this is acceptable for them. Hidden buffers (otter) avoid synthetic URIs by using real filenames with temporary contents, but they are client-side and Neovim-specific.
- Child lifecycle/config is a product feature, not an implementation detail: pin versions, pass child-specific `initializationOptions`, answer child `workspace/configuration` yourself, namespace progress/log messages, cancel child requests, and restart crashed children without dropping the editor session.
- Negotiate position encoding **separately with every child**. A child may choose a different encoding from the editor (for example, gopls/TS servers may not offer UTF-8); check each child's `initialize` result and convert child ranges to the parent's internal byte offsets before merging or republishing.

**What breaks, concretely.**

| Area | Offset-preserving virtual doc / hidden buffer | Full source map (Volar-style) |
|---|---|---|
| Completion/hover | Works if cursor is in a mapped region and the child tolerates blanked context; route by parent region model. | Works generally; map cursor source→virtual, response virtual→source. |
| Diagnostics ranges | Usually 1:1 if lengths/encoding units are preserved; template control flow can cause HTML structural false positives. | Map each diagnostic; drop diagnostics on unmapped generated text; may need to merge/split ranges. |
| Formatting | Child may reformat spaces that represent template actions or blanked regions; edits can corrupt the template. Parent should format, or use child range formatting only inside a region and clamp/filter edits. | Map edits back; a generated range may map to multiple source ranges, requiring edit splitting and overlap resolution. |
| Rename/workspace edit | Child edits virtual URI; parent must rewrite URIs/ranges and merge with real-file edits; child may also edit real files. | Same, plus mapping locations in `WorkspaceEdit` and `Location` results. |
| Undo | Client applies mapped edits individually; undo grouping is client-dependent; multiple child passes create multiple undo entries. | Same; source-map edits may be split into more text edits, making undo granularity worse. |
| Debounce/cancellation | Parent and child both debounce; stale child responses can arrive after a newer document version; need generation/version checks and `$/cancelRequest`. | Same, plus mapping work on stale responses. |
| Cross-file/navigation | Child sees synthetic path/scheme; imports and definitions may fail; locations must be mapped back. | Child still needs a virtual file system or real paths for cross-file resolution. |
| Workspace edits from child | Child may send `workspace/applyEdit` for virtual URIs; parent must intercept, map, merge, and ask the real client to apply. | Same. |
| Progress/logs/commands | Child `$/progress` tokens, `window/showMessage`, and `workspace/executeCommand` IDs can collide; parent must namespace/translate. | Same. |

### Gaps

- No standardized source-map format or edit-mapping algorithm exists for LSP; Volar's implementation is the best reference but is TypeScript/JS-specific.
- gopls template support is documented as limited (global scope, default delimiters, TODO hover/semantic/symbols); its behavior when fed a template whose HTML contains actions inside tags/attributes was not experimentally verified here.
- There are no public benchmarks for the fidelity/performance of offset-preserving virtual documents vs full source maps for Go templates.
- Otter's README documents limitations but not quantitative failure rates; its single-file mode is a known architectural constraint.

## 4. Neovim integration details: filetypes, treesitter, formatting, diagnostics, edits, testing

### Takeaway

Neovim's generic `.tmpl` detection is the biggest UX trap: `.tmpl` maps to filetype `template`, not `gotmpl`; `.gotmpl`/`.gohtml` have no built-in detection. `template` syntax loads HTML syntax, but LSP `languageId` defaults to the filetype, so a server would receive `template` unless `get_language_id` maps it. Tree-sitter injections provide highlighting/folding, not LSP semantics; the server must parse regions itself. Formatting, diagnostics namespaces, `workspace/applyEdit`, and file watching all have Neovim-specific behavior that should shape the server contract.

### Cited Findings

**Filetype detection.**
- Neovim's filetype table maps `tmpl = 'template'`; there is no built-in `gotmpl` or `gohtml` entry — [Neovim v0.13.0 `filetype.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/filetype.lua#L1343).
- The `template` syntax file is generic: it loads `syntax/html.vim`, so `.tmpl` gets HTML-ish highlighting, not Go-template-aware highlighting — [Neovim `syntax/template.vim`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/syntax/template.vim).
- Neovim supports custom detection with `vim.filetype.add({ pattern = ..., filename = ..., extension = ... })`; the LSP config docs explicitly recommend it for matching files by name/pattern/content before attaching — [Neovim `filetypes` docs](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) and [`vim.filetype.add`](https://neovim.io/doc/user/lua.html#vim.filetype.add()).
- `get_language_id` defaults to the exact filetype; set it to return `gotmpl` for `template`/`gohtml` buffers if the server/gopls child expects that ID — [Neovim `client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L322-L327).
- Practical ecosystem pattern: a 2025 Neovim guide for Go templates maps Hugo `templates/`/`layouts/` `.html` files to `gotmpl` via `vim.filetype.add` patterns, installs the `gotmpl` tree-sitter parser, adds an HTML injection query, and enables both gopls and the HTML language server for `gotmpl` — [Guide for using Go templates in Neovim](https://wzykubek.xyz/en/blog/guide-for-using-go-templates-in-neovim).

**Tree-sitter injections vs LSP.**
- nvim-treesitter has a `gotmpl` parser (tree-sitter-go-template) and a separate `templ` parser for a-h/templ; these are different languages — [nvim-treesitter `parsers.lua`](https://github.com/nvim-treesitter/nvim-treesitter/blob/master/lua/nvim-treesitter/parsers.lua#L896-L902).
- Neovim supports language injections in tree-sitter queries (`@injection.content`, `@injection.language`), used for highlighting/folding/indent; injections are a tree-sitter client feature, not an LSP feature — [Neovim `treesitter-language-injections`](https://neovim.io/doc/user/treesitter.html#treesitter-language-injections).
- The Neovim LSP embedding issue explicitly distinguishes tree-sitter injection support from LSP: LSP has no language-injection mechanism, and the maintainers say it is not an LSP feature — [Neovim issue #26783](https://github.com/neovim/neovim/issues/26783).

**Formatting.**
- `vim.lsp.buf.format()` loops all matching clients sequentially and applies each response before the next request (see §2); the default synchronous timeout is 1 s per client — [Neovim `buf.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L748-L758).
- Current VS Code HTML/CSS/JSON language servers advertise both `documentFormattingProvider` and `documentRangeFormattingProvider` when initialized with `provideFormatter: true`; the older 2021 report that they lacked `documentFormatting` was closed as completed — [VS Code `htmlServer.ts`](https://github.com/microsoft/vscode/blob/main/extensions/html-language-features/server/src/htmlServer.ts#L200-L207), [`cssServer.ts`](https://github.com/microsoft/vscode/blob/main/extensions/css-language-features/server/src/cssServer.ts#L130-L137), and [issue #122994](https://github.com/microsoft/vscode/issues/122994). They still format only their own language region, not Go template actions, so a parent-owned formatter remains necessary.
- Neovim 0.13's `vim.lsp.formatexpr()` now falls back to `textDocument/formatting` if the whole buffer is formatted and the server lacks `rangeFormatting`; `vim.lsp.buf.format()` chooses `formatting` vs `rangeFormatting` based on whether a range was supplied, so a range-only server is not automatically used for full-buffer `buf.format()` — [Neovim 0.13 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.13.txt) and [`buf.lua` method selection](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L649-L657).
- Neovim 0.11+ supports `textDocument/rangesFormatting` when a list of ranges is passed; the server must advertise support and handle multiple ranges — [Neovim 0.11 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.11.txt).

**Diagnostics.**
- Neovim uses one namespace per client and separate namespaces for push vs pull; see §2 and [Neovim `diagnostic.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231).
- Neovim 0.12 added pull diagnostics (`textDocument/diagnostic`), `workspace/diagnostic`, `workspace/diagnostic/refresh`, and related-document support; it sends the previous result ID — [Neovim 0.12 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.12.txt).
- Push + pull for the same client/buffer can duplicate diagnostics (open issue #40774); a server should choose one transport per client or gate push when it advertises pull — [Neovim issue #40774](https://github.com/neovim/neovim/issues/40774).

**Code actions and `workspace/applyEdit`.**
- Neovim queries all clients for code actions, merges results, and resolves only with the originating client; see §2 and [Neovim `buf.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L1219-L1329).
- `workspace/applyEdit` applies edits to buffers via `apply_workspace_edit`; closed files are loaded as listed, modified buffers and are not written to disk by the handler — [Neovim `handlers.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/handlers.lua#L188-L205) and [`util.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/util.lua#L588-L628).
- `workspace/applyEdit` returns `{ applied = status, failureReason = ... }`; Neovim does not prompt the user before applying a server-initiated edit — same handler.

**File watchers.**
- Neovim advertises `workspace/didChangeWatchedFiles.dynamicRegistration` only on macOS/Windows; on Linux it is disabled, and the docs note poor performance in large workspaces and suggest disabling file-watching — [Neovim v0.13 `protocol.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L631-L636) and [Neovim `lsp.txt`](https://neovim.io/doc/user/lsp/).
- Helix added `didChangeWatchedFiles` support in 23.10; VS Code language clients support it; Eglot support varies — [Helix 23.10 changelog](https://github.com/helix-editor/helix/blob/master/CHANGELOG.md).
- A server that needs template discovery/index invalidation cannot rely on the client watcher across all editors; it should use its own filesystem watcher (or polling fallback) and optionally consume client watcher events when available.

**Headless testing.**
- `nvim --headless` runs without a UI; `nvim -l script.lua` runs a Lua script in Nvim's embedded Lua, exposes arguments via `arg`, and sends `print()` to stderr — [Neovim `starting.txt`](https://neovim.io/doc/user/starting.html#-l) and [`--headless`](https://neovim.io/doc/user/starting.html#--headless).
- Neovim's own LSP functional tests start a fake LSP server with `vim.lsp.start({ cmd = { vim.v.progpath, '-l', fake_lsp_code, ... } })`, use `workspace_folders`, and assert `vim.lsp.get_clients()` behavior; this is a ready-made pattern for server integration tests — [Neovim `test/functional/plugin/lsp_spec.lua`](https://github.com/neovim/neovim/blob/master/test/functional/plugin/lsp_spec.lua).
- A `vim.lsp.start` test can open a fixture, set `filetype`, wait for `LspAttach`/`get_clients`, then assert `vim.diagnostic.get`, `vim.lsp.completion.get()`/`complete_info()`, and formatting requests — [Neovim `vim.lsp.start`](https://neovim.io/doc/user/lsp/#vim.lsp.start%28%29) and [`vim.lsp.completion`](https://neovim.io/doc/user/lsp/#lsp-completion).

### Inferences

- Ship two Neovim recipes: (a) a custom `gotmpl`/`gohtml` filetype via `vim.filetype.add` for `.tmpl`, `.gotmpl`, `.gohtml`, and Hugo `templates/`/`layouts/` `.html`; (b) optional attachment to `html` only when the user opts in, because attaching to all HTML would produce Go-template diagnostics on ordinary HTML. Use `get_language_id` to send `gotmpl` even when the buffer filetype is `template`.
- Do not make tree-sitter injections a dependency of the server. They are a client-side highlighting feature; the server must have its own template/HTML/CSS/JS region parser. Keeping them independent lets users choose nvim-treesitter without affecting LSP correctness.
- Advertise `documentFormattingProvider` and implement full-document template formatting in the parent. Do not expose the child HTML/CSS/JS formatters as whole-document formatters; at most use their range formatting internally and clamp edits to a region. This also avoids the Neovim sequential-format problem.
- Use a single diagnostic source/namespace in the all-in-one server and preserve child origin in `source` (e.g. `gopls`, `html`, `css`, `js`) and/or `data`. Do not publish both push and pull to the same Neovim client until #40774 is resolved.
- Treat `workspace/applyEdit` as a last resort for cross-file changes; prefer returning a `WorkspaceEdit` from `textDocument/rename`/code action so the client owns undo/confirmation. When you do send `workspace/applyEdit`, expect Neovim to leave closed files as modified unsaved buffers.

### Gaps

- Neovim has no built-in Go-template filetype; users must add detection. There is no standard filetype/extension convention across Hugo, Go `html/template`, and other ecosystems.
- Neovim's `workspace/applyEdit` disk semantics are source-inferred; test against the exact minimum Neovim version.
- Headless Neovim test harnesses (plenary/busted vs `-l`) differ; no single official integration-test framework exists.

## 5. Editor-agnostic constraints: VS Code, Helix, and Emacs/Eglot

### Takeaway

The hard portability constraint is **Eglot: one LSP server per buffer**. Neovim, Helix, and VS Code can attach multiple servers, but their merge/formatting rules differ enough that a multi-server product will behave differently in every editor. VS Code also accepts only UTF-16 positions. An all-in-one client-facing server is therefore the most portable design; optional internal child servers should be hidden behind it.

### Cited Findings

| Concern | Neovim 0.13 | VS Code (`vscode-languageclient`) | Helix (current) | GNU Eglot 1.20/1.21 |
|---|---|---|---|---|
| Position encodings advertised | `utf-8`, `utf-16`, `utf-32` — [source](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/protocol.lua#L360-L364) | `utf-16` only — [source](https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/client.ts#L2180) | `utf-8`, `utf-32`, `utf-16` — [source](https://github.com/helix-editor/helix/blob/master/helix-lsp/src/client.rs#L772-L778) | `utf-32`, `utf-8`, `utf-16` — [source](https://github.com/joaotavora/eglot/blob/master/eglot.el#L1120) |
| Multiple servers per buffer | Yes — [docs](https://neovim.io/doc/user/lsp/) | Yes, multiple extensions/providers can run; formatting/selection rules apply — [VS Code issue #48227](https://github.com/microsoft/vscode/issues/48227) | Yes, `language-servers` array — [docs](https://docs.helix-editor.com/languages.html) | **No**, one server per buffer; use an external multiplexer (`rass`) — [Eglot manual](https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html) |
| Formatting from multiple servers | All matching clients sequentially — [source](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L748-L758) | One formatter provider selected by score/default — [VS Code API](https://code.visualstudio.com/api/references/vscode-api#DocumentFormattingEditProvider) | First server supporting `format` in `language-servers` order — [docs](https://docs.helix-editor.com/languages.html) | One server |
| Diagnostics merge | Per-client namespaces; all displayed; no dedup — [source](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231) | Collections aggregated; push and pull are separate collections — [bug report](https://github.com/owenlamont/ryl/issues/323) | `diagnostics` is in the merged-feature set — [docs](https://docs.helix-editor.com/languages.html) | One server |
| Config mechanism | `init_options` + `settings` — [docs](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) | `initializationOptions` + workspace settings — [VS Code embedded guide](https://code.visualstudio.com/api/language-extensions/embedded-languages) | `config` = initializationOptions; also `workspace/configuration` — [docs](https://docs.helix-editor.com/languages.html) | `:initializationOptions` + `eglot-workspace-configuration` — [Eglot docs](https://www.gnu.org/software/emacs/manual/html_node/eglot/Advanced-server-configuration.html) |
| Document/language association | `filetypes` + `get_language_id` — [docs](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) | `documentSelector` language/scheme/pattern — [VS Code docs](https://code.visualstudio.com/api/references/document-selector) | `language-id` + `file-types` — [docs](https://docs.helix-editor.com/languages.html) | Major-mode → server program — [Eglot docs](https://www.gnu.org/software/emacs/manual/html_node/eglot/Setting-Up-LSP-Servers.html) |
| Workspace trust gate | No LSP trust gate documented; configured `cmd` starts on filetype/root — [docs](https://neovim.io/doc/user/lsp/#lsp-activate) | Workspace Trust / Restricted Mode — [docs](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust) | No equivalent in LSP docs (not verified) | No equivalent in Eglot docs (not verified) |

**VS Code specifics.**
- VS Code's language client advertises only UTF-16 positions; a server that unconditionally returns `positionEncoding: "utf-8"` is rejected by `vscode-languageclient` with "Unsupported position encoding" — current source hardcodes `['utf-16']` ([source](https://github.com/microsoft/vscode-languageserver-node/blob/main/client/src/common/client.ts#L2180)); a 2026 bug report documents the exact failure and confirms the client has no opt-in — [Loment issue #1171](https://github.com/Loment-Lang/Loment/issues/1171).
- VS Code's embedded-language guide recommends embedding language services in one server for editor-agnostic reuse; request forwarding is VS Code-specific and cannot forward diagnostics — [VS Code guide](https://code.visualstudio.com/api/language-extensions/embedded-languages).
- VS Code's formatting API picks one provider when multiple are registered ("providers are sorted by their score and the best-matching provider is used"); it does not merge formatter outputs — [VS Code API](https://code.visualstudio.com/api/references/vscode-api#DocumentFormattingEditProvider) and [VS Code issue #33477](https://github.com/microsoft/vscode/issues/33477).
- VS Code aggregates diagnostics from all registered collections; push and pull clients use separate collections and are not de-duplicated, so a server that pushes and pulls can double-report — [ryl issue #323 (2026)](https://github.com/owenlamont/ryl/issues/323).
- VS Code Workspace Trust can disable extensions/features that execute workspace code; extensions declare `untrustedWorkspaces` support and Restricted Mode blocks automatic code execution — [Workspace Trust Extension Guide](https://code.visualstudio.com/api/extension-guides/workspace-trust) and [Workspace Trust docs](https://code.visualstudio.com/docs/editing/workspaces/workspace-trust).

**Helix specifics.**
- Helix configures multiple servers per language with `language-servers`; definition order affects code-action order. Features are prioritized in array order, but `diagnostics`, `code-action`, `completion`, `document-symbols`, and `workspace-symbols` are "working for all language servers at the same time and are merged together" — [Helix languages docs](https://docs.helix-editor.com/languages.html).
- `only-features`/`except-features` let users assign formatting to one server; `config` is passed as `initializationOptions`; `language-id` overrides the LSP language ID — [Helix languages docs](https://docs.helix-editor.com/languages.html).
- Helix supports `workspace/configuration` and `workspace/didChangeConfiguration` since 2022 — [Helix CHANGELOG (workspace configuration)](https://github.com/helix-editor/helix/blob/master/CHANGELOG.md).
- Helix negotiates UTF-8/UTF-32/UTF-16 positions, preferring UTF-8 — [Helix `client.rs`](https://github.com/helix-editor/helix/blob/master/helix-lsp/src/client.rs#L772-L778).

**Eglot specifics.**
- Eglot's manual has a dedicated "Multi-server support" chapter stating that multiple servers per buffer "are not directly supported by Eglot's architecture"; the supported approach is an external LSP multiplexer such as `rass`, which presents multiple servers as one — [Eglot multi-server support](https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html).
- Eglot advertises `["utf-32" "utf-8" "utf-16"]` — [Eglot source](https://github.com/joaotavora/eglot/blob/master/eglot.el#L1120).
- Eglot passes `:initializationOptions` via `eglot-server-programs`, and project settings via `eglot-workspace-configuration` (often `.dir-locals.el`) — [Eglot advanced configuration](https://www.gnu.org/software/emacs/manual/html_node/eglot/Advanced-server-configuration.html) and [project-specific configuration](https://www.gnu.org/software/emacs/manual/html_node/eglot/Project_002dspecific-configuration.html).
- Eglot 1.20/1.21 added LSP server multiplexer support and pull diagnostics (Nov 2026) — [EGLOT-NEWS](https://github.com/emacs-mirror/emacs/blob/master/etc/EGLOT-NEWS).

### Inferences

- **Support UTF-16 unconditionally, and choose UTF-8 only when the client offers it.** This is non-negotiable for VS Code and satisfies Neovim/Helix/Eglot. A UTF-8-only server is not editor-agnostic.
- **Do not require multiple clients for core functionality.** Eglot users would need `rass`, which is another process, another config layer, and another failure mode; the product's value proposition collapses if "just works" requires a multiplexer.
- **Use static capabilities for core features.** Neovim does not advertise dynamic registration for sync/semantic tokens/completion by default; Helix/Eglot/VS Code support dynamic registration to varying degrees. Dynamic registration is appropriate for optional watchers/diagnostics, not for the core feature set.
- **Provide per-editor association recipes** for `.tmpl`/`.gotmpl`/`.gohtml`/Hugo `.html`: VS Code `files.associations`/language contribution, Helix `[[language]]` + `language-id`, Neovim `vim.filetype.add` + `filetypes`/`get_language_id`, Eglot `eglot-server-programs` + major-mode. The server cannot declare a static document selector.

**Portable vs negotiate/avoid.**

- **Safe/portable:** `textDocument/completion`, `hover`, `signatureHelp`, `definition`, `references`, `documentSymbol`, `codeAction` (with full `edit`/`command`), `formatting`, `rangeFormatting`, push diagnostics, `workspace/applyEdit`, `workspace/workspaceFolders`, `workspace/configuration`, `textDocument/didChange` (full or incremental), plain `TextEdit`, `MarkupContent` (markdown + plaintext).
- **Negotiate:** pull diagnostics (`textDocument/diagnostic`, `workspace/diagnostic`), semantic tokens, inlay hints, `codeAction/resolve`, `completionItem/resolve`, snippets, `textDocument/rangesFormatting`, `inlineCompletion`, `workspace/didChangeWatchedFiles`, dynamic registration, workspace symbol resolve, document links/colors/folding/selection/linked editing.
- **Avoid as core dependencies:** `workspace/textDocumentContent` (3.18, uneven adoption), notebook sync, custom `$/` methods, `window/showDocument`, file operations (`willRenameFiles` etc.), semantic tokens as the only highlighting mechanism, and editor-specific commands.

### Gaps

- Helix's support for pull diagnostics and `codeAction/resolve` was not confirmed at source level; the docs describe merged diagnostics but not every optional capability.
- VS Code's adoption of 3.18 `rangesFormatting`/inline completion varies by version and extension; the server must capability-gate.
- Eglot behavior differs between the GNU ELPA version and the version bundled with Emacs; verify against the minimum Emacs you support.
- Workspace trust behavior in Helix/Eglot/Neovim was not exhaustively verified; treat "no gate" as an operational assumption to test.

## 6. Configuration and UX: init options, workspace configuration, project files, multi-root, commands, logging

### Takeaway

Use **`initializationOptions` for process-wide/server startup settings**, **`workspace/configuration` for editor/user overrides**, and a **project config file for project semantics** (template roots, extensions, child-server choices). The project file is the only mechanism that behaves the same in Neovim, VS Code, Helix, and Eglot, and it is naturally per workspace folder. The server should read/watch it itself. Keep commands/logging optional and degrade capability-by-capability when children are missing.

### Cited Findings

**LSP configuration mechanisms.**
- `initializationOptions` is an arbitrary `LSPAny` field in `InitializeParams`, sent once during `initialize` — [LSP 3.18 `InitializeParams`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#initialize).
- `workspace/configuration` is a server→client request with `items: [{ scopeUri?, section? }]`; the client returns an array of values; the spec describes it as the pull model that replaces push configuration, and suggests registering for an empty configuration-change event to clear caches — [LSP 3.18 `workspace/configuration`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_configuration).
- `workspace/didChangeConfiguration` carries arbitrary `settings`; its dynamic registration capability exists since 3.6 — [LSP 3.18 `DidChangeConfiguration`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_didChangeConfiguration).
- Neovim maps `settings` to `workspace/configuration` responses by dotted section lookup and sends `workspace/didChangeConfiguration` once after initialize if settings are non-empty; missing sections return `vim.NIL` — [Neovim `handlers.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/handlers.lua#L207-L249) and [`client.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/client.lua#L588-L622).
- Helix's `config` table is passed as `initializationOptions`, and Helix also supports `workspace/configuration`/`didChangeConfiguration` — [Helix languages docs](https://docs.helix-editor.com/languages.html) and [Helix CHANGELOG](https://github.com/helix-editor/helix/blob/master/CHANGELOG.md).
- Eglot supports `:initializationOptions` in `eglot-server-programs` and `eglot-workspace-configuration` (directory-local, often `.dir-locals.el`) — [Eglot advanced configuration](https://www.gnu.org/software/emacs/manual/html_node/eglot/Advanced-server-configuration.html) and [project-specific configuration](https://www.gnu.org/software/emacs/manual/html_node/eglot/Project_002dspecific-configuration.html).
- VS Code passes `initializationOptions` from the extension and exposes workspace settings through the usual configuration APIs; the language client also supports `workspace/configuration` — [VS Code embedded guide](https://code.visualstudio.com/api/language-extensions/embedded-languages) and [language client docs](https://code.visualstudio.com/api/language-extensions/language-server-extension-guide).

**Multi-root/workspace folders.**
- LSP supports multiple workspace folders per server via `workspaceFolders` and `workspace/didChangeWorkspaceFolders`; `rootUri` is derived from the first folder for backwards compatibility — [LSP 3.18 workspace folders](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_workspaceFolders).
- Neovim starts one client per config/root by default (reuse only when name+root match); a custom `reuse_client` can share across roots, and `workspace_folders` accumulates — [Neovim `ClientConfig`](https://neovim.io/doc/user/lsp/#vim.lsp.ClientConfig) and [`vim.lsp.start`](https://neovim.io/doc/user/lsp/#vim.lsp.start%28%29).
- Helix supports `workspace-lsp-roots` for monorepos/multiple LSP roots — [Helix editor docs](https://docs.helix-editor.com/editor.html#editorlsp-section).
- Eglot uses Emacs project roots and `project-external-roots` for workspace folders — [Eglot and Buffers](https://www.gnu.org/software/emacs/manual/html_node/eglot/Eglot-and-Buffers.html).
- VS Code supports multi-root workspaces; a language client can either receive all folders in one `workspaceFolders` array or start per-folder clients depending on extension design — [VS Code multi-root docs](https://code.visualstudio.com/docs/editor/multi-root-workspaces).

**Project-specific settings and child servers.**
- gopls's `templateExtensions` is a server setting (default empty) that must be set for the template extensions you support; it is normally delivered via workspace configuration/settings, not a project file gopls reads itself — [gopls settings](https://go.dev/gopls/settings).
- gopls recognizes both `tmpl` and `gotmpl` language IDs and recommends client-side file association when the client's language mode differs — [gopls template docs](https://go.dev/gopls/features/templates).
- Child servers have their own configuration domains (gopls settings, HTML/CSS/JS server settings, tsserver `tsserver.path`), so the parent must maintain a per-child config map and answer each child's `workspace/configuration` separately. rass documents exactly this need with its per-server `rass` config key — [rass README](https://github.com/joaotavora/rassumfrassum).

**Commands, logging, tracing.**
- `workspace/executeCommand` lets the server expose commands; the server advertises `executeCommandProvider`, and the client must support `workspace/executeCommand`. Users invoke commands through editor UI/code actions. Neovim executes commands attached to code actions automatically and exposes `vim.lsp.buf.execute_command()` for manual use — [LSP 3.18 `workspace/executeCommand`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_executeCommand).
- Neovim 0.12 added the `:lsp` command for interactive client management and `:checkhealth vim.lsp`; `vim.lsp.log` controls client logging — [Neovim 0.12 news](https://github.com/neovim/neovim/blob/master/runtime/doc/news-0.12.txt) and [Neovim `vim.lsp.log`](https://neovim.io/doc/user/lsp/#vim.lsp.log).
- LSP tracing uses `$/setTrace` (off/messages/verbose) and `$/logTrace`; `window/logMessage` and `window/showMessage` are the standard user-visible channels — [LSP 3.18 `$/setTrace`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#setTrace) and [`window/showMessage`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#window_showMessage).

### Inferences

- Recommended precedence: **CLI flags > initializationOptions > project config file > workspace/configuration > defaults**, with the project file scoped to the workspace folder. Log the resolved config at startup (redacting secrets) and expose it via a read-only command for debugging.
- A project file (e.g. `gohtml-lsp.toml`/`.json`) should define: template extensions/globs, include/exclude roots, Go module/Hugo discovery, gopls path/args and `templateExtensions`, HTML/CSS/JS enablement, formatting options, diagnostic debounce, and child-server paths. It should be watched by the server, not the client.
- Multi-root: resolve settings per workspace folder URI. If Neovim starts one client per root, this is automatic; if one client receives multiple folders, the server must key caches/config by folder and handle `workspace/didChangeWorkspaceFolders`.
- Commands should be conveniences (`gohtml-lsp.reindex`, `gohtml-lsp.restartChildren`, `gohtml-lsp.showLogs`), not requirements for completion/diagnostics/formatting. Core flows should work through standard LSP methods and code actions.
- Graceful degradation matrix: missing gopls → Go-expression features off, HTML/CSS/JS still on, one warning with install hint; missing Node → optional CSS/JS children off, in-process HTML/CSS still on; child crash → restart with backoff, keep parent alive; parse failure → fall back to HTML/text mode + one diagnostic; oversized document → disable semantic features above a configurable threshold.
- Logging should include child stderr with prefixes (`[gopls]`, `[html]`, `[css]`, `[js]`), request IDs, document versions, and negotiated encodings. Do not log full document text by default.

### Gaps

- There is no standard project-config schema for language servers; every server invents one. A JSON schema plus `$schema` support is advisable but not standardized.
- Client support for `workspace/didChangeConfiguration` re-push varies; the server cannot assume live config updates without a project-file watcher or restart.
- Multi-root client behavior differs (one client per root vs one client with many folders); test both.

## 7. Distribution, operations, performance, and security

### Takeaway

A **single Go binary** is the best default distribution: fast startup, low memory, no Node runtime, Mason/`go install` friendly. It can implement HTML/CSS/template parsing in-process and optionally delegate Go expressions to a gopls child. Node-based child servers (HTML/CSS/JS/TS) add fidelity but also Node runtime dependency, slower startup, and potentially 1 GB+ memory per TypeScript session. Pin child versions, start them lazily, supervise/restart them, and treat the workspace as untrusted by default.

### Cited Findings

**Distribution and Mason.**
- Mason's package schema supports `source.id` such as `pkg:golang/golang.org/x/tools/gopls@v0.11.0` or `pkg:npm/typescript-language-server@3.3.1`, with `bin` mappings and optional `share`/`opt`; the schema shown has no dependency field — [Mason registry CONTRIBUTING](https://github.com/mason-org/mason-registry/blob/main/CONTRIBUTING.md).
- Mason's gopls package is a Go source package with a `gopls` executable; at the time of writing the registry lists gopls v0.24.0 — [Mason gopls package](https://github.com/mason-org/mason-registry/blob/main/packages/gopls/package.yaml) and [Mason package list](https://mason-registry.dev/registry/list).
- A Go server can be installed with `go install`; gopls itself is installed the same way and requires a Go toolchain supporting Go 1.21+ to build — [gopls installation](https://go.dev/gopls).
- Mason packages do not model "this server needs gopls/Node"; if the all-in-one server delegates to children, its install docs/installer must handle those separately or bundle pure-Go implementations.

**Startup latency and completion budgets.**
- gopls's `completionBudget` is a soft latency goal with default `100ms`; it dynamically reduces search scope as the budget is consumed — [gopls settings `completionBudget`](https://go.dev/gopls/settings).
- gopls's telemetry design says the default completion budget is 100 ms and "we typically think of anything faster than 200ms as OK"; 500 ms, 1 s, and 5 s are treated as slowness landmarks — [golang/go issue #63129](https://github.com/golang/go/issues/63129).
- A gopls issue reports ~489 ms completion latency in a very large package (CockroachDB `pkg/sql`), dominated by type-checking — [golang/go issue #69631](https://github.com/golang/go/issues/69631).
- A November 2026 gopls benchmark reports warm initial workspace load on Kubernetes reduced to 173 ms with 129.5 MB live heap, while cold load remained 7.94 s; smaller repos warm-load in ~77-173 ms — [golang/go issue #83453](https://github.com/golang/go/issues/83453).
- gopls's `diagnosticsDelay` default is 1 s after the most recent file modification for deep diagnostics; simple parse/type-check diagnostics run immediately, and opening an unmodified file caps the delay at 30 ms — [gopls settings `diagnosticsDelay`](https://go.dev/gopls/settings).

**Node/TypeScript cost.**
- An independent October 2026 benchmark measured `typescript-language-server` (TS 5.9) at ~996 MB and 3.2 s to first diagnostics with one file open, versus TypeScript 7's native `tsc --lsp` at ~414 MB and 0.4 s — [One TypeScript server per agent session](https://byroni.us/blog/one-typescript-server-per-agent-session).
- A 2026 bug report measured 2-4 GB working set per `tsserver` on a large monorepo, with multiple instances pushing a 31 GB machine into paging — [typescript-lsp issue #102642](https://github.com/anthropics/claude-code/issues/102642); an older report documents 1-2 GB in Neovim — [typescript-language-server issue #472](https://github.com/typescript-language-server/typescript-language-server/issues/472).
- An independent benchmark of the same MCP server in three languages measured Node/TypeScript cold start at 410 ms and 92 MB idle, versus Go at 28 ms and 14 MB — [TypeScript vs Go vs Rust for LLM tooling](https://blogs.lamplitlabs.com/posts/typescript-vs-go-vs-rust-for-llm-tooling). This is indicative, not a language-server benchmark.
- Node startup alone is ~66-71 ms; loading the TypeScript API adds ~268 ms in one measurement — [tsrx content-mapper benchmarks](https://github.com/tsrx-org/tsrx/blob/main/packages/content-mapper/BENCHMARKS.md).

**Crash isolation and lifecycle.**
- LSP servers are separate processes communicating over JSON-RPC; `initialize` includes `processId` so a server can detect client death, and the lifecycle defines `shutdown`/`exit` — [LSP 3.18 lifecycle](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#lifeCycleMessages).
- A parent server that spawns children can isolate child crashes, but the parent itself is a single point of failure for the editor session; in-process parser panics must be recovered per request or they kill the server.
- gopls and TypeScript servers can consume large CPU/memory during indexing; lazy startup and progress reporting prevent `initialize` from blocking — [gopls warm-load benchmark](https://github.com/golang/go/issues/83453) and [TypeScript benchmark](https://byroni.us/blog/one-typescript-server-per-agent-session).

**Security.**
- VS Code Workspace Trust exists because "a language extension, in order to provide functionality, may execute code from the currently loaded workspace"; Restricted Mode blocks automatic code execution, and extensions declare `untrustedWorkspaces` support — [Workspace Trust Extension Guide](https://code.visualstudio.com/api/extension-guides/workspace-trust).
- `typescript-language-server` by default prefers the workspace's own `node_modules/typescript` (its `fallbackPath` is only used when the workspace copy is unavailable), so opening an untrusted repo can execute workspace-supplied `tsserver.js`/plugins; pinning `tsserver.path` to a trusted installation is the mitigation — [typescript-language-server configuration](https://github.com/typescript-language-server/typescript-language-server/blob/master/docs/configuration.md) and [Serena tsserver pinning](https://github.com/oraios/serena/blob/main/src/solidlsp/language_servers/typescript_language_server.py).
- The TypeScript wiki states the language service executes only in a trusted workspace and has no guaranteed resource caps — [tsc Security Properties](https://github.com/microsoft/TypeScript/wiki/tsc-Security-Properties).
- gopls invokes the Go toolchain (`go list`, `go env`) during workspace load; benchmarks explicitly measure removing those subprocesses — [golang/go issue #83453](https://github.com/golang/go/issues/83453). Hardening can set `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOFLAGS=-mod=readonly`; a third-party harness documents this pattern — [Serena TypeScript/security notes](https://github.com/oraios/serena/blob/main/src/solidlsp/language_servers/typescript_language_server.py).
- `workspace/applyEdit` can modify files and `workspace/executeCommand` can run server-defined commands; a server should only emit edits in response to explicit user actions and should allowlist/namespace commands — [LSP 3.18 `workspace/applyEdit`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_applyEdit) and [`workspace/executeCommand`](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/specification/#workspace_executeCommand).
- Neovim's LSP client starts the configured `cmd` when filetype/root match and has no documented workspace-trust gate comparable to VS Code Restricted Mode — [Neovim `lsp-activate`](https://neovim.io/doc/user/lsp/#lsp-activate). Treat this as "the user is trusting the config", and do not auto-run project-local binaries.

### Inferences

**Realistic engineering targets (not protocol requirements).**

| Operation | Target | Basis / caveat |
|---|---|---|
| `initialize` response | <100 ms | Keep child spawn/indexing out of `initialize`; use `initialized`/lazy requests. No spec latency requirement. |
| First syntax diagnostics after open | <300 ms for a typical 1-2k-line template | In-process parser; gopls simple diagnostics are immediate. |
| Deep/semantic diagnostics after edit | 300-500 ms debounce + compute; <1 s typical | Neovim debounce 150 ms + gopls `diagnosticsDelay` 1 s upper bound; tune per feature. |
| Completion P50 / P95 | <100 ms / <300 ms for normal packages; <500 ms acceptable in very large packages | gopls 100 ms budget, 200 ms "OK", 489 ms large-package outlier. |
| Initial workspace index | <1 s warm, <10 s cold for large repos | gopls Kubernetes warm 173 ms, cold 7.94 s. |
| Memory, pure Go server | <200 MB resident | gopls ~130 MB live heap on Kubernetes; in-process parsers should be much less. |
| Memory, with TS child | 0.5-1.5 GB per workspace | TypeScript server measurements; do not spawn by default. |
| Binary startup | <50 ms | Go benchmark 28 ms; Node benchmark 410 ms. |

- **Default to a pure-Go core** (template + HTML + CSS + limited JS parsing) and make Node/TypeScript children opt-in. This keeps the common case fast and dependency-free; users who need full TS semantics can enable the child and accept the cost.
- **Start children lazily**: respond to `initialize` first, then spawn gopls/Node on `initialized` or first relevant document. Report indexing via `$/progress`/`window/logMessage`.
- **Supervise children**: restart on crash with exponential backoff, replay open documents, fail pending requests with a clear error, and never take down the parent. In-process parsers need per-request `recover` and limits.
- **Pin versions**: gopls version must be compatible with the workspace's Go version/toolchain; Node servers and TypeScript must be pinned. Expose parent + child versions in `serverInfo`/logs, and test the matrix in CI.
- **Security defaults**: do not execute project-local binaries by default; pin `tsserver.path`; disable ATA/plugins for untrusted workspaces; restrict gopls network/module writes; only allowlisted `workspace/executeCommand`s; never auto-apply workspace edits outside a user action.

### Gaps

- There is no authoritative benchmark for an all-in-one Go-template server; the numbers above are proxies from gopls/TypeScript/Node benchmarks, not the target workload.
- Memory/startup of `vscode-html-language-server`, `vscode-css-language-server`, and `vscode-json-language-server` individually were not measured; treating them as "Node-heavy" is an inference from the runtime and TypeScript data.
- gopls benchmark numbers are from a development branch and a specific Kubernetes fixture; production numbers will vary by repo/toolchain/cache.
- Mason dependency handling for a server that needs gopls/Node was not documented; plan for an installer or explicit user setup.

## 8. Testing strategy: protocol conformance, golden tests, headless Neovim, multi-client, fuzzing

### Takeaway

Test at three layers: (1) **protocol conformance/golden JSON-RPC transcripts** for lifecycle, sync, capabilities, positions, diagnostics, and edits; (2) **headless Neovim integration tests** with real server processes and fake multi-client servers; (3) **property/fuzz tests** for template parsing, incremental sync, and position/source-map conversions. Add an editor matrix (Neovim 0.11/0.12/0.13, VS Code extension host, Helix smoke, Eglot batch) but make Neovim the gating client.

### Cited Findings

- LSP publishes a machine-readable meta model (`metaModel.json`) for the 3.18 specification; it can be used to validate generated protocol types/capabilities — [LSP 3.18 metaModel](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/metaModel/metaModel.json).
- Neovim's own LSP test suite starts a fake server with `vim.lsp.start` and `vim.v.progpath -l fake_lsp_code`, uses `workspace_folders`, and asserts client counts/behavior; it is a concrete template for headless integration tests — [Neovim `test/functional/plugin/lsp_spec.lua`](https://github.com/neovim/neovim/blob/master/test/functional/plugin/lsp_spec.lua).
- `nvim --headless` and `nvim -l script.lua` are documented non-interactive modes; `-l` runs a Lua script in Nvim's embedded Lua and exposes `arg` — [Neovim `starting.txt`](https://neovim.io/doc/user/starting.html#-l).
- Go has built-in fuzzing (`go test -fuzz=Fuzz...`), including coverage-guided fuzzing and corpus management — [Go fuzzing docs](https://go.dev/doc/security/fuzz/).
- VS Code extensions can be integration-tested with the VS Code test runner/extension host — [VS Code testing extensions](https://code.visualstudio.com/api/working-with-extensions/testing-extension).
- Helix exposes `hx --health [LANG]` to check configured language servers/grammars, useful as a smoke test — [Helix language support docs](https://docs.helix-editor.com/lang-support.html).
- Eglot can be tested in batch Emacs with `eglot-server-programs`/`eglot-workspace-configuration`; the manual documents the configuration surface — [Eglot manual](https://www.gnu.org/software/emacs/manual/html_node/eglot/).

### Inferences

**Protocol/golden tests.**
- Record/normalize JSON-RPC transcripts for: `initialize` with UTF-16-only, UTF-8-first, and omitted `positionEncodings`; `didOpen` with `gotmpl`/`html`/`template`; full and incremental `didChange` (multi-change, undo/redo versions); completion/hover/definition; push diagnostics; pull diagnostics; code action + resolve; formatting; rename; `workspace/applyEdit`; `workspace/configuration`; cancellation.
- Validate every `initialize` result against the meta model and assert the server only advertises capabilities it implements. Assert `positionEncoding` is always one offered by the client (and defaults to UTF-16).
- Golden-test diagnostic ranges with non-ASCII text (CJK, emoji, combining marks), tabs, CRLF, and template actions at line starts/ends; compare UTF-16 and UTF-8 runs.
- Golden-test incremental sync by applying the same edit sequence incrementally and fully; assert the resulting document and diagnostics are identical.
- Test capability-gated behavior: a VS Code-like client (UTF-16 only, no dynamic completion) must not receive UTF-8 positions or dynamic-only features; a Neovim-like client (UTF-8 first, settings/config) must get UTF-8.

**Headless Neovim tests.**
- Use `nvim --headless -u NONE -l tests/integration.lua` with `vim.lsp.start({ name = 'gohtml', cmd = { './gohtml-lsp' }, root_dir = fixture })`; open a `.tmpl` fixture, set `filetype`, wait for attach, assert diagnostics/completion/formatting.
- Use `vim.wait(timeout, predicate)` rather than sleeps; assert `#vim.lsp.get_clients({ bufnr = 0 })`, `client.offset_encoding`, `client.attached_buffers[buf]` languageId, and `vim.diagnostic.get(0, { namespace = ... })`.
- For multi-client behavior, start a second fake server on the same buffer and assert: both clients visible; diagnostics appear in separate namespaces; completion merges items from both; `vim.lsp.buf.format({ async = false })` sends requests in sequence and applies both edits; rename picks the first successful client. This encodes Neovim's actual merge semantics and catches regressions.
- Test filetype transitions: `:set ft=html` then `:set ft=gotmpl` should detach/attach the client (0.12+ behavior), send `didClose`/`didOpen` with the new languageId, and not leak diagnostics.
- Test `workspace/applyEdit` against a closed file: assert the file is loaded as a modified buffer, not written to disk, and that a subsequent `:write` persists it.
- Test cancellation/timeout: issue a slow completion/format request, cancel it, assert the client remains usable and no stale response is applied.

**Fuzzing/property tests.**
- Fuzz the template parser and region model with arbitrary bytes; assert no panic, all spans in bounds, and no infinite loops.
- Fuzz incremental sync: generate random edits, apply them to the server's document and to a reference full-text model, assert equality and identical diagnostics.
- Fuzz position conversion: random Unicode strings and offsets, convert byte↔UTF-16↔UTF-32 and back; assert round-trip and bounds.
- If virtual documents/source maps exist, fuzz mapping round-trips and edit application: random source edits → virtual doc → mapped edits → apply to source; assert the result matches the intended transformation or is rejected safely.
- Seed corpora with real Hugo/Go template files, HTML with inline `<style>`/`<script>`, and templates with actions inside tags/attributes/comments.

**Editor matrix.**
- Gate CI on Neovim 0.11.x, 0.12.x, 0.13.x, and nightly; run the headless integration suite on Linux and at least one macOS/Windows runner (for file-watcher behavior).
- VS Code: run extension-host integration tests with a UTF-16-only client; assert no encoding errors, formatting one provider, diagnostics dedup.
- Helix: smoke test `hx --health` with a `languages.toml` that sets `language-id`/`language-servers`; optionally scripted LSP transcript if a headless harness is available.
- Eglot: batch Emacs test with `eglot-server-programs` and `eglot-workspace-configuration`; assert one server per buffer works (the key portability claim), and document `rass` only as an optional multi-server fallback.
- Performance regression: benchmark parse/completion/diagnostics on small/medium/large fixtures; fail on large regressions; track memory of the parent and optional children.

### Gaps

- There is no official LSP conformance test suite; the meta model validates shapes, not behavior. Golden transcripts are necessarily implementation-specific.
- Headless Helix and Eglot integration harnesses are less standardized than Neovim's; the plan may need custom scripting.
- Fuzzing a Go-template-aware HTML parser is nontrivial because inputs are often structurally invalid; define invariants carefully (no panic, spans bounded, graceful diagnostic) rather than "always parses".

## 9. Architecture implications: all-in-one vs multi-server

### Takeaway

For an editor-agnostic Go HTML template server with Neovim as the first client, build **one client-facing server** that owns the document model, region routing, diagnostics, formatting, and workspace edits. Internally, feed gopls the original document as `gotmpl` for Go-expression intelligence, parse HTML/CSS/JS in-process (v1), and optionally delegate CSS/JS/HTML to child servers via offset-preserving virtual documents. Do **not** make users assemble gopls + HTML + CSS + JS clients themselves: Eglot cannot do it without a multiplexer, and Neovim/Helix/VS Code merge the pieces differently.

### Cited Findings

- Eglot explicitly does not support multiple servers per buffer without an external multiplexer; its manual recommends `rass` and describes multi-language files (Vue) as a motivating case — [Eglot multi-server support](https://www.gnu.org/software/emacs/manual/html_node/eglot/Multi_002dserver-support.html).
- Neovim merges completion/code actions but keeps diagnostics per client and formats with all clients sequentially — [Neovim `buf.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/buf.lua#L748-L758) and [`diagnostic.lua`](https://github.com/neovim/neovim/blob/v0.13.0/runtime/lua/vim/lsp/diagnostic.lua#L211-L231).
- Helix merges diagnostics/code actions/completion/document symbols/workspace symbols across servers but prioritizes other features by `language-servers` order — [Helix docs](https://docs.helix-editor.com/languages.html).
- VS Code selects one formatting provider and aggregates diagnostics from separate collections; push+pull can double-report — [VS Code API](https://code.visualstudio.com/api/references/vscode-api#DocumentFormattingEditProvider) and [ryl issue #323](https://github.com/owenlamont/ryl/issues/323).
- Volar demonstrates a single server with embedded virtual code/source maps and language services, reusable across LSP clients — [Volar architecture](https://volarjs.dev/reference/languages) and [Volar: a New Beginning](https://blog.vuejs.org/posts/volar-a-new-beginning).
- rass demonstrates that a single-server multiplexer is possible but needs per-server config, message hooks for VS Code-centric JS servers, stale-diagnostic handling, and sometimes a non-standard streaming diagnostics extension — [rass README](https://github.com/joaotavora/rassumfrassum).
- gopls already understands `gotmpl`/`tmpl` template documents and returns diagnostics/definitions/references/completions inside `{{ ... }}` — [gopls template docs](https://go.dev/gopls/features/templates).
- VS Code's embedded-language guide recommends embedding language services in one server for editor-agnostic reuse; request forwarding is VS Code-specific and cannot forward diagnostics — [VS Code guide](https://code.visualstudio.com/api/language-extensions/embedded-languages).

### Inferences

**Recommended architecture (v1).**

```
Neovim / VS Code / Helix / Eglot
              │  one LSP client, one connection
              ▼
        gohtml-lsp (Go)
        ├─ document store: text, version, byte offsets, per-client position mapper
        ├─ template region parser: text/template actions + html/tokenizer + CSS/JS spans
        ├─ region router: completion/hover/definition/diagnostics by cursor region
        ├─ HTML/CSS/JS analyzers (in-process v1; optional child servers later)
        ├─ gopls child (optional): original document, languageId "gotmpl",
        │   templateExtensions configured, results filtered/merged
        ├─ formatter: template-aware, parent-owned, one WorkspaceEdit
        └─ child supervisor: lazy start, pinned versions, restart, logs, progress
```

**Concrete rules.**
1. **One client-facing server.** The editor sees one client, one diagnostic source, one formatter, one set of code actions, and one workspace-edit merger. This is the only design that works identically in Eglot and avoids Neovim's sequential-format/duplicate-diagnostic behavior.
2. **One canonical document model.** Store bytes + line index; convert to the negotiated encoding per client. Never let a child's encoding leak into the editor protocol. Support UTF-16 and UTF-8 from day one.
3. **Template-aware region model.** Parse `{{ ... }}` with Go's `text/template/parse` (or an equivalent scanner) and HTML with a tokenizer that treats actions as opaque nodes. Model HTML text, tag names, attribute names/values, `<style>`, `<script>`, comments, and template control-flow regions. This is required for correct routing and for suppressing HTML false positives caused by conditional markup.
4. **gopls as a Go-expression child, not a whole-document owner.** Start gopls with a trusted binary, configure `templateExtensions` to include your extensions, and `didOpen` the original document with `languageId: "gotmpl"` (or a synthetic `.gotmpl` URI if gopls requires an extension). Forward/filter diagnostics, completion, definition, references, hover, and rename for Go expressions; ignore gopls results outside `{{ ... }}` and do not rely on gopls for whole-template formatting (its template feature page does not advertise formatting). If gopls is missing, degrade Go-expression features, not the whole server.
5. **HTML/CSS/JS v1: in-process parsers.** Use Go HTML tokenizer/parser, CSS parser, and a JS lexer/parser for syntax-level features (completion in tags/attributes, CSS properties/selectors, JS identifiers/keywords, diagnostics). This avoids Node, keeps startup/memory low, and gives deterministic formatting. Full type-aware JS/TS is out of scope for v1; make it an optional child later.
6. **Optional child servers: offset-preserving virtual docs.** If/when you add `vscode-html-language-server`/`vscode-css-language-server`/`vscode-json-language-server` or a TS server, send a synthetic document of the same length with non-region text replaced by spaces (per the VS Code guide), and use the child's ranges directly. Filter edits that overlap template actions or blanked regions; never let a child format the whole document. For TypeScript, pin `tsserver.path` and treat the workspace as untrusted.
7. **Parent-owned formatting.** Implement `textDocument/formatting` (and optional `rangeFormatting`) in the parent: format HTML indentation, CSS, JS, and Go actions according to one config; return one `TextEdit[]`. Do not expose child HTML/CSS/JS formatters as whole-document formatters; even when they advertise `documentFormatting`, they understand only their region and can rewrite template actions. Neovim will otherwise run multiple formatters sequentially.
8. **Capabilities: small, static, honest.** Server capabilities: `textDocumentSync` (Incremental, openClose, save), `positionEncoding`, `completionProvider` (with trigger characters), `hoverProvider`, `definitionProvider`, `referencesProvider`, `documentSymbolProvider`, `codeActionProvider` (resolve optional), `documentFormattingProvider`, `documentRangeFormattingProvider` (if implemented), and diagnostics via push (respect the client's `textDocument.publishDiagnostics` capability). Rely on client capabilities `workspace.workspaceFolders`, `workspace.configuration`, and `workspace.applyEdit`. Leave semantic tokens, inlay hints, pull diagnostics, inline completion, code lens, document colors, folding, and dynamic registration for later; gate them on client capabilities and real demand.
9. **Diagnostics: one transport per client.** Default to push diagnostics for portability and Neovim compatibility; if you advertise pull, do not also push to the same client (Neovim #40774). Preserve child origin in `source`/`data`; dedupe identical ranges/messages when merging gopls + HTML/CSS/JS results; suppress HTML structural errors that cross template control flow.
10. **Configuration: project file first.** Read a per-root project file for template roots/extensions, gopls path/args, child enablement, formatting, and debounce. Use `initializationOptions` for process-wide overrides and `workspace/configuration` for editor/user overrides. Watch the project file and template tree yourself; do not depend on `workspace/didChangeWatchedFiles` (Linux Neovim disables it).
11. **Operations: lazy, supervised, pinned, secure.** Respond to `initialize` immediately; spawn gopls/Node after `initialized` or on first use; report progress; restart crashed children; pin versions; expose parent/child versions; never auto-run project-local binaries; pin tsserver; restrict gopls network/module writes; allowlist commands; only apply workspace edits on explicit user action.
12. **Testing: Neovim-first but protocol-first.** Golden JSON-RPC tests for capability/position/sync behavior; headless Neovim tests for attach/merge/format/applyEdit; fuzz the template parser and incremental sync; then a VS Code extension-host test, Helix smoke test, and Eglot batch test.

**All-in-one vs multi-server, concretely.**

| Dimension | All-in-one client-facing server | Multi-server (gopls + HTML + CSS + JS) |
|---|---|---|
| Editor support | One config everywhere; Eglot works without a multiplexer. | Eglot needs `rass` or similar; each editor needs its own glue. |
| Diagnostics | One source/namespace; parent can dedupe, suppress false positives, preserve origin. | Duplicates/conflicts; Neovim per-client namespaces, VS Code collections, Helix merge; no cross-server dedup. |
| Formatting | One deterministic formatter; one undo-able edit. | Neovim runs all sequentially; Helix first supporting; VS Code one provider; Eglot one server — behavior differs per editor. |
| Language fidelity | Must implement HTML/CSS/JS or proxy; can still use gopls for Go. | Best-in-class servers with full language semantics. |
| Complexity | High parent: region model, routing, merging, child supervision, edit mapping. | Low parent; high user/config complexity; hidden incompatibilities. |
| Crash isolation | Parent is a SPOF; optional children can be isolated. | Each server independent; one crash only loses that feature. |
| Startup/memory | Parent + optional children; pure-Go core can stay small. | Sum of all servers; TypeScript alone can be 0.5-1.5 GB. |
| Security | One trust boundary; parent controls child spawning/pinning. | Each server has its own trust/execution model; harder to audit. |
| Updates | Coordinated server release; child versions pinned by parent. | Independent upgrades; compatibility matrix grows. |
| Embedded-region awareness | Parent knows template/HTML/CSS/JS boundaries; can route and format correctly. | Standard servers see the whole `.tmpl` file and produce false positives; clients cannot region-filter. |

**When multi-server is still reasonable.**
- Power users who already run gopls + HTML/CSS/JS and want best-of-breed features, accept per-editor config, and use Neovim/Helix/VS Code (not Eglot).
- A transitional release where the all-in-one server only handles template/HTML and users add gopls separately for Go expressions; document the formatting-owner filter and diagnostic duplication.
- Never as the default for "editor-agnostic": Eglot users would be second-class, and Neovim users would see duplicate diagnostics/multiple formatters unless carefully configured.

**Suggested v1 scope.**
- Go template actions: parse, diagnostics for malformed actions, completion for functions/fields via gopls child (optional but strongly recommended), definition/references via gopls.
- HTML: tag/attribute completion, matching-tag diagnostics, hover for tags/attributes, document symbols for ids/classes? (optional).
- CSS: property/value completion and syntax diagnostics inside `<style>` and `style=""`.
- JS: syntax diagnostics and identifier/keyword completion inside `<script>`; no type-aware features.
- Formatting: template-aware HTML/CSS/JS indentation; one edit.
- Diagnostics: push-only; one source per feature; no duplicate gopls/HTML noise.
- Config: project file + init options; per-root; self-watch.
- Distribution: single Go binary; gopls optional; no Node required for v1.

**Later.**
- Optional child HTML/CSS/JS servers for fidelity, behind a config flag, with offset-preserving virtual docs and edit filtering.
- Optional TS child with pinned tsserver; only for trusted workspaces or with strict pinning.
- Pull diagnostics/workspace diagnostics, semantic tokens/inlay hints (if tree-sitter is not enough), code lens, inline completion, ranges formatting.
- Multi-root shared client/reuse optimization; remote/SSH support; Windows path/encoding tests.

### Gaps

- The implementation effort for a template-aware HTML parser and a correct formatter is significant and not estimated here; the architecture is clear, but the parser/formatter are the hard parts.
- gopls's behavior when fed a `gotmpl` document with HTML fragments, actions inside tags/attributes, and no `go.mod` needs experimental validation; the docs only guarantee default-delimiter action parsing.
- There is no standard for Go-template source maps or region metadata; the parent's region model will be proprietary.
- The performance/memory claims for optional child servers are projections from gopls/TypeScript/Node benchmarks, not measurements of this exact architecture.
- Editor-specific adoption of 3.18 optional capabilities (pull diagnostics, ranges formatting, inline completion) is evolving; keep them capability-gated and optional.
