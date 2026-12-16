# Phase 6 Requirements — V1.3 Editor/Workspace Integrations and Semantic Depth

- **Status:** Requirements drafted — Phase 6 decisions recorded; implementation not started
- **Date:** 2026-12-16
- **Parent roadmap:** [High-Level Roadmap to V1–V1.3](roadmap.md)
- **Phase 5 baseline:** [Phase 5 Requirements](phase-5-requirements.md), [Phase 5 Report](phase-5-report.md), and [ADR-0004](adr/0004-vscode-extension-distribution.md)
- **Compatibility baseline:** [Compatibility Matrix](compatibility.md) and [Known Limitations](known-limitations.md)
- **Architecture:** [Model B+ report](../reports/Go%20HTML%20template%20LSP%20architecture.md), [ADR-001](adr/0001-runtime-contract.md), [ADR-002](adr/0002-inline-js-contract.md), [ADR-0003](adr/0003-single-binary-distribution.md), [ADR-0004](adr/0004-vscode-extension-distribution.md), and [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md)

## 1. Purpose

Phase 6 is the **V1.3 editor/workspace and semantic depth phase**. It starts from the Phase 5 V1.2 VS Code extension baseline and closes the post-V1.2 gaps deferred in earlier phases.

Editor/workspace integrations are the primary focus:

- extension-level multi-root workspaces with isolated per-folder server/helper clients;
- server-side workspace diagnostics and workspace symbols;
- inline completion, inlay hints, and editor web-language integration;
- degraded in-memory support for untitled/non-`file:` template buffers;
- documented remote/WSL/dev-container verification guidance.

The phase also includes the selected semantic/editing workstream:

- deeper static framework/dynamic template discovery;
- bidirectional Go/template rename and validated Go/template edits;
- improved contextual-escaping and diagnostic precision;
- a project-wide TypeScript service with cross-file references/rename and embedded data/config parity;
- Prettier support for CSS/JS blocks containing template actions under strict byte-preservation validation.

Distribution remains **GitHub Releases only for now**. Phase 6 adds no Marketplace/Open VSX publication, public npm/Mason/nvim-lspconfig packaging, auto-update channel, web/virtual-workspace support, or new OS/arch target. V1.3 keeps the six standalone executables + six target-specific VSIXs release asset model.

**Requirement language:** **MUST** = required for the Phase 6 V1.3 release gate; **SHOULD** = required unless a documented blocker is accepted; **MAY** = optional. “Existing Phase 1–5 behavior” means behavior verified by the Phase 5 merged baseline and CI.

## 2. Decisions carried into Phase 6

| Area | Phase 6 decision |
|---|---|
| Phase placement and version | Phase 6 follows the V1.1/V1.2 release baseline and delivers **V1.3** (`v1.3.0-rc.N` candidates then `v1.3.0`). Extension/server/helper/tag versions remain lockstep. Requirements may be written now; implementation starts from the accepted V1.2 release baseline. |
| Distribution and targets | **GitHub Releases only for now.** Keep six standalone executables + six target-specific VSIXs + `SHA256SUMS`, SBOM, notices, release notes, and OIDC attestations. No Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update; no new target classes (Alpine/musl, BSD, 32-bit, web/virtual remain out of scope); expanding distribution requires a new decision/ADR. |
| Phase scope and sequencing | Editor/workspace integrations are the primary focus (Workstreams A–E); the selected semantic/editing requirements (Workstreams F–J) are also in V1.3 scope. Both workstreams must pass before the V1.3 release gate; editor/workspace behavior must not be destabilized by semantic changes. |
| Multi-root workspace architecture | VS Code extension runs **one independent client/server/helper per trusted local `file:` workspace folder**, preserving the single-root server/config/helper contract. No cross-folder shared index/sets/config; per-folder lifecycle, settings, logs/status, and commands; unsupported folder schemes are skipped with a warning without blocking local folders. |
| Workspace diagnostics and symbols | Implemented as **standard server LSP capabilities** (`workspace/diagnostic` and `workspace/symbol`), capability-gated and scoped to the server's folder root so VS Code and Neovim can use them. Per-folder servers provide per-folder results; clients aggregate without duplicates. |
| Editor providers | Use standard LSP capabilities where available for multi-client parity, plus minimal VS Code/editor-specific UX for editor-only APIs. Inline completion/inlay hints are opt-in through editor-native controls and MUST preserve action/placeholder routing; inlay hints are the chosen type-hint mechanism. Emmet/Tailwind integration is documented/opt-in and never attaches the extension to built-in `html` by default. |
| VS Code compatibility | Allow raising the minimum VS Code floor to the **lowest stable version supporting the chosen Phase 6 editor APIs**. The exact floor and current-stable test pin MUST be recorded in the extension manifest/types, lockfile, compatibility docs, ADR-0005/ADR-0004 amendment, and CI matrix; minimum floor + current stable are tested. No proposed APIs. |
| Untitled/non-`file:` buffers | Support **degraded in-memory editing**: local template scanner/parser/actions, syntax diagnostics, local completion/hover for built-ins/lexical variables, formatting, symbols/folding/links, and embedded HTML/CSS/TS where available. No implicit disk root, no arbitrary `.gohtml-lsp.json` discovery, no Go package/type inference, and no completeness-dependent false diagnostics. Saving to a file transitions to full file-rooted semantics. |
| Go/template editing policy | Support **both directions**: template-initiated rename/edits may update Go declarations; Go-initiated coordinated rename/edits update template usages through an explicit client command/request. Go edits use a validated Go AST edit planner; template edits use source-map/`actionsPreserved` validation. The template server MUST NOT spawn/proxy/attach gopls; gopls remains the sibling for ordinary `.go` files. Code actions remain a bounded, documented allowlist; no arbitrary refactor engine. |
| TypeScript boundary | Replace per-template TypeScript isolation with a **project-wide TypeScript language service** shared by project TS/JS files and template script/handler virtual documents, supporting cross-file references/rename and diagnostics/edits while preserving template action bytes. This amends ADR-002's project-wide exclusion. |
| Discovery/diagnostic policy | Static analysis + configuration escape hatches only. Extend adapters/static evaluation conservatively; never execute templates, project functions, or user code. Preserve partial suppression and improve escaping/diagnostic precision and locations. |
| Formatting policy | Keep conservative formatter as default and formatting opt-in/off by default. Extend optional Prettier to CSS/JS blocks containing template actions via action masking and strict byte-preservation validation, falling back to no edit/conservative result when safety cannot be proven. No aggressive reflow formatter; no automatic format-on-save installation. |
| Remote/WSL/dev-container | **Best-effort documented** support only: matching target VSIX on the extension host and Go/gopls on that host. Phase 6 adds explicit setup/verification guidance and host-aware setup diagnostics; no release-gated remote CI matrix. |
| Locked invariants | Model B+, one client-facing LSP per template buffer, no gopls on template buffers, no template execution, UTF-16 end to end, source-map edit validation, `actionsPreserved`, embedded mappings `format: false`, placeholder mappings disabled, workspace-trust restrictions, existing config precedence, and Phase 1–5 compatibility behavior remain locked unless explicitly amended above. |

## 3. Goals and non-goals

### 3.1 Goals

- Open a multi-root VS Code workspace and get isolated, working language servers and setup diagnostics for every trusted local file folder.
- Serve workspace diagnostics and workspace symbols through standard LSP capabilities with bounded, cancellable behavior for VS Code and Neovim.
- Provide opt-in inline completion, inlay type hints, and documented Emmet/Tailwind integration without breaking action ownership or source-map safety.
- Allow editing unsaved/untitled templates with clear, conservative degraded behavior and clean transition when saved to a file.
- Provide documented remote/WSL/dev-container setup verification while remaining best-effort.
- Close the selected semantic gaps: wider static discovery, bidirectional validated Go/template edits and rename, more precise escaping diagnostics, project-wide TypeScript references/rename, and Prettier-safe formatting of action-containing blocks.
- Preserve all Phase 1–5 gates, six-target GitHub-Releases-only artifacts, license/security/integrity checks, and no-template-execution guarantees.

### 3.2 Non-goals

- Microsoft Marketplace or Open VSX publication, Marketplace signing/auto-update, public npm/Mason/nvim-lspconfig distribution, or a new release channel.
- Web extensions, web/virtual workspaces, Alpine/musl, BSD, 32-bit, or new OS/arch targets.
- Bundling/auto-installing Go, `gopls`, Node, npm, or helper packages; runtime network fetches; or spawning/proxying/attaching gopls from the template server.
- Telemetry/crash reporting, an aggressive HTML reflow formatter, `gotype:` comment syntax, or automatic format-on-save installation.
- Running Go templates, project functions, or user code in analyzers, edit planners, differential tests, or formatting.
- An open-ended refactoring engine or Go-source edits outside the explicitly validated Go-edit planner.
- Release-gating remote/WSL/dev-container CI across platforms in Phase 6.

## 4. Entry criteria

- Phase 5 V1.2 release validation is complete (or an explicitly accepted V1.2 baseline tag/commit is recorded) and includes the six-target executable + VSIX clean-install/VS Code smoke, release-dry-run metadata, VS Code compatibility matrix, and PR CI evidence.
- [ADR-0005](adr/0005-v1.3-editor-workspace-contract.md) is accepted, and ADR-0002/ADR-0004 are updated or annotated to reference Phase 6 amendments; decisions in this document are authoritative for Phase 6 scope.
- The exact Phase 6 VS Code minimum floor is determined from the chosen editor APIs before extension implementation is merged, with `@types/vscode`, `vscode-languageclient`, `engines.vscode`, CI matrix, and compatibility docs updated together.
- All Phase 1–5 source/Go/LSP/acceptance/Neovim/VS Code/binary/VSIX/corpus/performance/license/security gates are green as the regression baseline; test fixtures/corpus additions are pinned and licensed.
- Protocol additions are planned through `packages/protocol/protocol.json` generation; no hand-edited generated protocol files.
- Distribution decisions remain fixed: V1.3 uses the existing six-target standalone executables + six target-specific VSIXs and GitHub Releases-only publication/release gates.

## 5. Workstreams, layout, and release artifacts

Phase 6 extends the existing workspace:

```text
gohtml-lsp/
├── docs/
│   ├── phase-6-requirements.md
│   ├── phase-6-report.md               # created at Phase 6 exit
│   └── adr/0005-v1.3-editor-workspace-contract.md
├── packages/
│   ├── protocol/                       # generated protocol additions (workspace/editor/edit requests)
│   ├── language-server/                # workspace diagnostics/symbols, untitled mode, TS project service, Prettier masking, edit planning
│   ├── nvim/                           # editor parity commands/API, formatting/rename integration updates
│   └── vscode/                         # multi-root client manager, document selector, editor providers/commands, settings/floor updates
├── gohelper/
│   └── internal/engine/                # adapters/static evaluation, escaping locations, Go AST edit planner
├── fixtures/                           # Phase 6 multi-root, untitled, workspace, edit, TS, formatter, discovery fixtures
├── scripts/                            # integration/verification/release-script updates
└── dist/                               # generated artifacts, not committed
```

**V1.3 release asset contract:** same shape as V1.2 using version `<version>` (`1.3.0-rc.N` or `1.3.0`):

- six standalone executables `gohtml-lsp-<version>-<target>[.exe]`;
- six target-specific VSIXs `gohtml-lsp-<version>-vscode-<target>.vsix`;
- `SHA256SUMS`, CycloneDX SBOM, `THIRD_PARTY_NOTICES.md`, and `RELEASE_NOTES.md`, with GitHub OIDC provenance attestations from the release workflow.

No new artifact type, package registry, or publication target is introduced. `version:set`, manifest/lock assertions, release inventory, expected-asset tests, release notes generation/validation, and the tag/RC gate MUST be updated for `v1.3.0-rc.N` → `v1.3.0` lockstep.

## 6. Functional requirements

### 6.1 Multi-root VS Code extension (Workstream A)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-MR1** | The VS Code extension MUST support multi-root workspaces by launching and managing one independent language client/server/helper process per trusted local `file:` workspace folder. Each folder MUST use its own resolved `.gohtml-lsp.json`, template sets, custom delimiters, config precedence, and helper/server state; no template set, config value, or index may leak across folders. Single-root behavior remains unchanged. | Multi-root extension integration fixture with at least two folders using distinct `.gohtml-lsp.json` `templateSets`/`dataTypes`/delimiters/config paths proves completion/hover/definition/diagnostics operate only on each folder's own templates/sets; single-root tests remain green. |
| **P6-MR2** | Folder lifecycle MUST be dynamic: adding/removing/reordering folders and workspace trust changes start/stop affected clients without reloading the window; deactivation stops all servers/helpers cleanly. A folder that fails to start (unsupported scheme, missing executable/helper/config error, untrusted workspace) MUST report an isolated error/warning and MUST NOT block or stop healthy local-folder clients. | Integration tests add/remove a second folder, simulate a bad/unsupported folder alongside a healthy folder, verify isolated error/status, clean shutdown with no orphan server/helper processes, and no window reload. |
| **P6-MR3** | Commands `gohtmlLsp.restart`, `gohtmlLsp.showManifest`, and `gohtmlLsp.checkSetup` MUST operate on the workspace folder selected by the active editor, or prompt via quick pick when ambiguous; output/log entries MUST identify the folder. Per-folder settings (`gohtmlLsp.*` resolved with folder scope) changes restart only that folder's client; global extension settings propagate to all folders; `.gohtml-lsp.json` live reload remains per folder. | Command tests in a two-folder workspace verify target selection/prompting, folder-labelled output, isolated restart on one folder's setting change, global setting propagation, and live config reload in one folder only. |
| **P6-MR4** | Multi-root support MUST remove the Phase 5 unsupported-multi-root warning/first-folder-only behavior and update extension manifest/README/docs (`docs/vscode.md`, compatibility/known limitations) to describe per-folder behavior, folders-unsupported cases, and remote-host folder roots. | Docs assertions and integration tests prove no multi-root warning is emitted for healthy local folders and all folders are served; documentation no longer describes multi-root as unsupported. |

### 6.2 Workspace diagnostics and workspace symbols (Workstream B)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-WS1** | The server MUST advertise `workspace.diagnostics` capability only when the client supports workspace pull diagnostics, and MUST implement `workspace/diagnostic` over all template files known to its single workspace root (open documents plus indexed/known closed template files). Workspace diagnostic reports MUST use previous result IDs/full-unchanged semantics correctly, remain capability-gated, and never publish duplicate diagnostics over push and pull transports to one client. When the helper index is not ready, results MUST use only locally valid parse/syntax diagnostics and refresh again when the index becomes ready. | LSP conformance tests cover capability-negotiated clients, full/unchanged result IDs, open + closed template files, indexing-not-ready state + refresh after ready, cancellation, and exactly one diagnostic transport/publisher per client. |
| **P6-WS2** | Workspace diagnostics MUST be bounded, cancellable, non-blocking, and cached per indexed generation; foreground completion/hover/definition MUST remain responsive during workspace scans. Cleared/fixed files MUST disappear from subsequent workspace reports, and document/config change invalidation MUST refresh stale results. | Fault/latency tests with a large fixture prove cold/degraded foreground requests stay within existing budgets, cancellation stops work, fixes/removals refresh correctly, and no stale diagnostics remain after edits/config reloads. |
| **P6-WS3** | The server MUST advertise a workspace symbol provider and implement `workspace/symbol` over template definitions/blocks, file-root template names, and resolved template-set/template symbols across its workspace root. Results MUST use deterministic ranking/filtering, UTF-16 ranges, custom-delimiter awareness, deduplication, result limits, and conservative handling of partial indexes. Symbols MUST be template-owned; Go-file symbols remain `gopls`' responsibility and MUST NOT be emitted/duplicated by the template server. | LSP tests cover queries by name/substring, definitions/blocks/file roots, cross-file sets, custom delimiters, deterministic ordering, result caps, partial-index behavior, no duplicates, no Go-file locations, and cancellation; Neovim and VS Code integration tests exercise workspace symbols. |
| **P6-WS4** | Per-folder multi-root servers MUST scope workspace diagnostics/symbols to their own folder, and the VS Code extension MUST ensure all healthy folders are represented without duplicate entries or cross-folder path leaks. Push-only clients MUST retain current document diagnostics behavior without requiring workspace diagnostics. | Multi-root + workspace capability integration tests verify both folders' results are returned and attributed correctly with no duplicates; push-only client tests pass unchanged behavior. |

### 6.3 Editor providers and VS Code UX (Workstream C)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-ED1** | Provide opt-in inline completion for template actions using the resolved semantic model (keywords, dot fields/methods, lexical variables, FuncMap functions, template names) and/or embedded language services where appropriate. Where a standard LSP capability exists it MUST be used; otherwise expose a documented server request consumed by the VS Code extension. Suggestions MUST respect custom delimiters and UTF-16 ranges, MUST NOT cross action delimiters/placeholder-disabled regions, MUST be suppressed for dynamic/partial/unknown results, and MUST be cancellable. | Unit/LSP/VS Code integration tests verify inline completion items and insert/edit ranges at action boundaries, emoji/CJK/CRLF/custom delimiters, no suggestions in disabled/placeholder/dynamic contexts, cancellation, and no template execution. |
| **P6-ED2** | Provide LSP inlay hints (`textDocument/inlayHint`) for statically resolved template type information (e.g., inferred dot/variable/field/function types at safe action positions). Hints MUST omit dynamic/partial/ambiguous/unresolved types, MUST never be placed in placeholder-disabled or non-action regions, MUST preserve UTF-16/custom delimiters/CRLF, respect client capability/visibility controls, be cancellable, and make no document edits. Inlay hints are the Phase 6 type-hint mechanism; `gotype:` comments remain out of scope. | Protocol/LSP/VS Code/Neovim tests cover static hints, dynamic suppression, action boundaries, custom delimiters, Unicode/CRLF, capability gating, cancellation, and verification that hints produce no edits. |
| **P6-ED3** | Support opt-in Emmet/Tailwind and editor web-language integration for `gotmpl` without attaching to built-in `html` by default or overriding the locked routing: template actions remain helper-owned, embedded HTML/CSS/TS remain web-service-owned outside actions. Provide documented workspace-scoped setup/command guidance using supported editor mechanisms or minimal extension integration; never silently edit user/editor settings; preserve `.html` opt-in semantics and no duplicate provider/incorrect edit behavior. | Integration tests/config checks verify documented opt-in Emmet/Tailwind workspace setup, action ownership and HTML/CSS routing, no duplicate completion providers or conflicting edits, unmapped `.html` remains `html`, mapped `.html` keeps existing opt-in warnings/semantics. |
| **P6-ED4** | The VS Code minimum floor MUST be raised only as required by the chosen Phase 6 editor APIs to the lowest stable supporting version (never below the current `^1.91.0` floor), using no proposed APIs. The exact floor, current-stable pin, `@types/vscode`/`vscode-languageclient`/lockfile versions, CI `vscode-compat` minimum/current matrix, `docs/compatibility.md`, `docs/vscode.md`, and ADR amendment MUST all agree and be verified. | Manifest/lock/docs assertions plus `vscode-compat` matrix runs on the declared minimum floor and current stable on Linux/macOS/Windows prove the new features work at both pins with no stale `1.91.0` claims if the floor changed. |

### 6.4 Untitled and non-`file:` degraded buffers (Workstream D)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-UB1** | The extension/server MUST accept `gotmpl` text documents for untitled/non-`file:` URIs in memory (including updating the extension document selector beyond `file:` for degraded mode) without requiring a file on disk. In degraded mode, local template scanning/parsing actions and syntax diagnostics, local action completion/hover for keywords/built-ins/lexical variables, document symbols/folding/document links, formatting (according to defaults/opt-in config), and embedded HTML/CSS/TS features where the client/service supports virtual documents MUST work. | LSP/Volar and VS Code integration tests open/edit/close untitled and non-`file:` `gotmpl` documents; verify local syntax diagnostics, action completion/hover, symbols/folding/links, formatting, and embedded HTML/CSS/TS features update from in-memory text. |
| **P6-UB2** | Untitled/non-`file:` mode MUST be explicitly degraded: no implicit/synthetic disk root, no arbitrary `.gohtml-lsp.json`/template-tree scanning, no Go package loading/type inference/template-set discovery, no workspace diagnostic/symbol contribution, and no completeness-dependent undefined/function/escaping false diagnostics. Only defaults/explicit client-provided config may apply; degradation reasons MUST be visible in status/log/health/setup output, not fabricated semantic results. | Tests prove no disk reads/arbitrary config discovery, no Go type/package calls, no completeness-dependent false diagnostics, workspace features exclude untitled URIs, explicit config/default delimiters still work, and status/setup reports degraded mode clearly. |
| **P6-UB3** | Saving/moving an untitled document to a real `.gotmpl`/`.gohtml`/`.tmpl` file URI MUST transition cleanly to full file-rooted semantics: the old untitled document is closed without stale overlays, the new file enters discovery/index, and semantic/workspace features become available or report conservative indexing state. Closing without saving MUST leave no stale state. | Integration tests save an untitled template into a workspace folder, verify old URI cleanup and new file completion/hover/definition/workspace results, and verify close-without-save leaves no stale diagnostics/symbols/cache entries. |
| **P6-UB4** | In-memory updates MUST reach helper/embedded services without reading disk; cancellation and request latency for degraded document features MUST satisfy existing cold/degraded budgets and MUST NOT block on Go indexing. | Fault/timing tests prove untitled edits reflect immediately in diagnostics/completion/formatting, no disk reads occur, cold/degraded latency budget holds, and a broken helper does not break local degraded features. |

### 6.5 Remote/WSL/dev-container best-effort documentation (Workstream E)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-REM1** | Keep remote/WSL/dev-container support best-effort and add explicit setup/verification guidance covering: matching target VSIX installed on the extension host, Go/gopls availability on that host, trusted local file workspace requirements, helper/cache paths, per-folder multi-root host roots, and known unsupported web/virtual cases. | Docs/link checks verify `docs/vscode.md`, `docs/troubleshooting.md`, `docs/install.md`, `docs/compatibility.md`, and extension README contain the remote/WSL/dev-container workflow and limitations; Phase 6 report records manual verification evidence. |
| **P6-REM2** | `Gohtml: Check Setup`/setup output MUST report the extension-host OS/arch target, selected executable source, Go/gopls resolution, and remote-local context enough to diagnose a mismatched VSIX or missing host prerequisites; no new remote CI matrix is required. | Setup-report unit/integration tests cover target/host diagnostics and missing Go/gopls cases; docs describe interpreting the report remotely. |

### 6.6 Framework and dynamic discovery depth (Workstream F)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-DISC1** | Extend conservative static discovery beyond Hugo/Gin/Echo/Fiber with at least two additional documented framework/loader adapters/patterns (selected from pinned real-project/fixture evidence and recorded in the Phase 6 report), plus improved coverage for existing adapter loaders/conventions. All adapter/config detection remains static and syntax/type-aware; no template or user code execution. | New pinned fixtures/corpus cases exercise at least two new adapter/loader patterns and improved existing adapter patterns; statuses distinguish complete/partial/unknown, root data resolves where statically provable, and config overrides remain the escape hatch. |
| **P6-DISC2** | Extend bounded static evaluation for additional common patterns: constant/package/local values, constant slices/maps/struct fields/config-free providers, concatenation/format/join/path/strconv, helper/factory/wrapper call chains, method/selector wrappers, and constant `embed.FS`/`ParseFS`/`ParseGlob`/`fs.Sub`/`ReadDir` patterns where statically provable. The evaluator MUST enforce bounded depth/step/iteration limits and MUST NOT execute arbitrary user functions/templates. | Discovery unit/fixture tests cover resolved, partial, and unknown cases for each new pattern, depth/step limits, and verify no template/user-code execution; unresolved runtime expressions remain explicitly partial with no false diagnostics. |
| **P6-DISC3** | Partial/convention-only/ambiguous adapter results MUST expose precise status/reasons, remain suppressed for completeness-dependent diagnostics, and never guess types or fabricate root data. Config overrides (`templateSets`/`dataTypes`/adapter settings) MUST take precedence and config diagnostics/quick fixes remain available for unresolved patterns. | Adapter/partial/precedence tests prove no false undefined/escaping diagnostics on partial/dynamic/ambiguous sets, config override fixes resolve them, and setup/status reports include actionable reasons. |
| **P6-DISC4** | Discovery expansion MUST preserve scoped, cached, cancellable, non-blocking loading and existing large-project/startup/memory budgets; stale-generation results MUST not overwrite newer config/indexes. | Slow-load/concurrency/large-project tests prove no blocking `go/packages.Load` on requests, bounded index/scan behavior, cancellation/staleness checks, and existing performance gates pass. |

### 6.7 Bidirectional Go/template edits and rename (Workstream G)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-EDIT1** | Template-initiated rename MUST support Go struct fields/methods referenced by dot chains and static FuncMap functions/keys, updating template usages plus exact Go declarations/references using Go AST/type positions. Edits MUST be returned as coordinated workspace edits; template edits MUST pass source-map/`actionsPreserved` validation and Go edits MUST be re-parsed/validated to contain only intended identifier/declaration changes. Dynamic/unresolved/ambiguous/incomplete sets, duplicate/file-root ambiguous template names, and unsafe edits MUST be refused with a clear reason and no partial edits. The template server MUST NOT spawn/proxy/attach gopls. | LSP/property/fixture tests cover field/method/FuncMap rename across multiple template and Go files, custom delimiters/UTF-16/Unicode/CRLF, refusal cases, render/validate failure paths returning no partial edits, and assertion that no gopls process is spawned/proxied. |
| **P6-EDIT2** | Go-initiated coordinated rename MUST be available through an explicit client command/request taking a `.go` file/position (and new name) and producing one coordinated workspace edit across Go declarations/usages and template usages, without spawning/proxying/attaching gopls. Native `gopls` rename remains a sibling `.go`-only operation; docs MUST explain the coordinated command for Go-to-template updates. The same validation/ambiguity/refusal guarantees as P6-EDIT1 apply. | LSP + VS Code/Neovim command tests initiate rename from a `.go` field/FuncMap position, verify Go + template edits, verify refusal on dynamic/ambiguous cases, verify gopls is never spawned/proxied, and verify workspaces without templates still behave normally. |
| **P6-EDIT3** | Code actions MUST remain a bounded, documented allowlist using the validated edit planners: the existing config-association quick fix, plus at least one bounded template/Go quick fix derived from an existing diagnostic (for example creating/associating a missing template definition/set or unambiguous missing FuncMap association). Arbitrary refactors, multi-purpose Go refactoring engines, and unvalidated Go edits remain out of scope and MUST be refused. | Code-action tests cover each allowed action, verify source-map/Go AST validation and no partial edits, prove Go edits only go through the planner, and verify unsafe/unsupported actions are absent/refused. |
| **P6-EDIT4** | Inline type hints use LSP inlay hints (P6-ED2); `gotype:` comments remain out of scope. Existing `dataTypes`/`templateSets` overrides continue to take precedence for type resolution, and edit planning must respect those overrides. | Config override + inlay-hint + rename tests prove overridden types drive hints/completion/rename and no `gotype:` parsing is added. |
| **P6-EDIT5** | Cross-file edit safety MUST be preserved end to end: template action bodies remain byte-for-byte unchanged by source-map validation, Go files are never edited by embedded HTML/CSS/TS services, TS edits never touch Go files and Go edits never touch TS files, public API changes are generated through protocol definitions, and failure/conflict handling MUST not leave partial workspace edits. | Property/fuzz tests over random templates/actions and Go source fixtures verify action preservation/refusal invariants; integration tests verify workspace edit atomicity/refusal and no cross-language file corruption. |

### 6.8 Escaping and diagnostic precision (Workstream H)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-DIAG1** | Contextual-escaping and template semantic diagnostics MUST improve source precision: emit exact action/attribute/expression ranges whenever the analyzer/parser can identify them; otherwise use a deterministic documented conservative range. Duplicate/cascading errors MUST be deduplicated, missing-template escaping errors remain deduplicated against undefined-template diagnostics, and error codes/severity/config behavior remain compatible. | Differential Go 1.25–1.27 and LSP diagnostic tests cover exact ranges, fallback ranges, deduplication, severity/config behavior, custom delimiters/UTF-16/Unicode/CRLF, and corpus zero-false-positive baselines. |
| **P6-DIAG2** | Malformed/parser-failed templates MUST NOT emit cascading escaping diagnostics from parser failures. Escaping analysis remains gated on parse validity for the affected template/definition; independent valid definitions/sets MUST still receive applicable diagnostics where the parser permits, and parser diagnostics retain ownership of malformed syntax. | Fixture tests combine malformed templates/definitions with valid siblings and prove no escaping cascade, parser diagnostics remain, valid independent definitions are analyzed, and no template execution occurs. |
| **P6-DIAG3** | Completeness-dependent undefined/function/escaping diagnostics MUST remain suppressed for dynamic/partial/incomplete sets and FuncMaps, with precise partial reasons where status/setup exposes them; configuration overrides MUST restore checks. Uncertain union/dynamic type cases MUST not fabricate fields or escaping results. | Dynamic/partial/union/override fixture tests verify suppression, zero false positives on corpus/convention-only projects, actionable statuses, and restored diagnostics after config fixes. |
| **P6-DIAG4** | The isolated escaping fork and Go 1.25–1.27 differential suite MUST remain intact with no template execution or user-function calls; any new diagnostic behavior MUST have matching differential/unit tests and maintain license/notices isolation. | `go test` differential/escaping tests pass on all supported Go minors in CI; notices/license audits pass; static checks confirm the fork remains isolated. |

### 6.9 Project-wide TypeScript and embedded web-language depth (Workstream I)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-TS1** | Replace per-template TypeScript isolation with a shared project-wide TypeScript language service that includes project TS/JS files (`.ts`/`.tsx`/`.js`/`.jsx`/`.mjs`/`.cjs`) and template `<script>`/`on*` virtual documents. If a `tsconfig.json` exists it MUST be used unchanged for the project; if absent, the existing synthesized tsconfig defaults/override behavior applies without writing files. Existing `.gohtml-lsp.json` `tsconfig` override/precedence remains supported and applies consistently to the shared project/virtual documents. | LSP/TS integration tests verify template script imports/tsconfig paths and project symbols resolve in one service, cross-file diagnostics include both project and template scripts without duplicates, no-tsconfig synthesis and config object/string overrides still pass, and no tsconfig is written to disk. |
| **P6-TS2** | Project-wide TypeScript MUST support cross-file references and rename across template script/handler virtual documents and project TS/JS files, returning coordinated workspace edits. TS edits to real project files MUST be limited to validated TypeScript/JavaScript source edits; template edits MUST use source-map/`actionsPreserved` validation; template action bodies and Go files MUST never be edited by the TS service. Cross-file refusal/filtering behavior is removed for in-project TS symbols but remains conservative for unsupported/external/ambiguous cases. | LSP conformance tests cover references and rename from template script to `.ts` file and vice versa, multi-file workspace edits, `workspace/applyEdit` conflict/failure handling, custom delimiters/placeholders/action preservation, no Go/action edits, and external/unresolved refusal diagnostics. |
| **P6-TS3** | Separate `<script>` blocks in one template MUST participate in the same project service with normal JS/TS module/global semantics: symbols are shared when valid via explicit imports/globals/module rules, not by ad-hoc cross-block concatenation; diagnostics/rename follow TypeScript semantics across blocks and project files. | Fixture tests cover module vs non-module `<script>` blocks, explicit imports/globals, cross-block references/rename valid cases, isolated module non-leak cases, and `on*` handlers; old per-script isolation limitation docs are updated. |
| **P6-TS4** | Honor client/workspace embedded web-language configuration where provided through standard LSP `workspace/configuration` (e.g., `html.customData`, CSS/TS/JS preferences) as well as project tsconfig/config overrides. Custom data paths MUST resolve within the workspace folder/root with bounded path handling; missing/invalid custom data MUST log/degrade without crashing. The template action service remains the helper owner; web services remain outside-action owners; no duplicate providers/diagnostics. | Extension/server tests configure `html.customData`/CSS/TS preferences, verify completion/data actually changes, missing/invalid file degrades safely, path traversal is bounded, and routing/ownership/no-duplicates tests pass. |
| **P6-TS5** | Project-wide TypeScript requests MUST remain non-blocking, scoped, cached, and cancellable, meeting existing large-project readiness/memory budgets (<5 s target warm readiness, <1 GB large TS memory) and not blocking helper/template foreground requests. Stale project/version results MUST not overwrite newer config changes. | Performance/fault tests run a large TS project with template scripts, verify readiness/memory budgets, cancellation, config/project reload invalidation, stale-result protection, and foreground request latency budgets. |
| **P6-TS6** | ADR-0002 MUST be amended/superseded by ADR-0005 references before implementation, and docs/tests MUST stop claiming project-wide TS refactors/cross-file rename are out of scope; compatibility/known limitations and TypeScript fallback notes MUST describe the new project-wide contract. | Docs/link/assertion checks verify ADR references and Phase 6 docs; TS integration suite covers the amended contract. |

### 6.10 Prettier formatting of action-containing blocks (Workstream J)

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-FMT1** | When optional Prettier formatting is enabled, CSS/JS blocks containing template actions MUST be formatted using a safe action-masking/placeholder strategy that preserves every template action byte-for-byte (including custom delimiters/trim markers/strings/comments) and passes `actionsPreserved`/source-map validation. If safe masking/round-trip validation cannot be proven, the server MUST fall back to the conservative formatter/no edit and log the reason; it MUST NOT emit an unsafe edit or execute templates. | Formatter unit/integration/property/fuzz tests cover actions in CSS/JS strings/comments/expressions, custom delimiters, CRLF/LF, Unicode/non-BMP, multiple blocks, idempotence, fallback on unsafe output, and byte-for-byte action preservation. |
| **P6-FMT2** | Conservative built-in formatting remains the default and formatting remains opt-in/off by default; Prettier remains project-local/dependency-resolved and missing/failing Prettier degrades to unchanged/conservative output with a log. Existing `format.enabled`/`format.prettier`/tab settings and schema remain compatible; no automatic format-on-save installation or aggressive reflow formatter is added. | Config/format tests cover off-by-default no-op, enabled conservative behavior, enabled Prettier action-block behavior/fallback, missing Prettier, config reload live behavior, schema validation, and extension never installing format-on-save. |
| **P6-FMT3** | Whole-document formatting edits MUST remain action-boundary-safe and reject/refuse unsafe edits; formatter capability remains capability-gated/advertised consistently with existing no-op behavior when disabled; performance/cancellation remains bounded for large templates. | Source-map/property/fuzz tests reject unsafe edits; LSP formatting tests verify capability/no-op/cancellation; large-template perf test remains within existing budgets. |

## 7. Non-functional, compatibility, security, and documentation requirements

| ID | Requirement | Acceptance |
|---|---|---|
| **P6-NF1** | Existing performance/resource budgets remain mandatory; multi-root, workspace diagnostics/symbols, project-wide TS, and editing features MUST be lazy/non-blocking, bounded, cancellable, and must not create unbounded process/cache growth. Multi-root starts per-folder clients without blocking activation; closing/removing folders releases resources. | Perf/fault/integration tests cover cold/degraded latency, large-project readiness/memory, multi-root lazy start/shutdown, workspace query cancellation/caps, and project-wide TS budgets. |
| **P6-NF2** | Security/trust invariants remain locked: no server in untrusted workspaces, no template/user-code execution, bounded path/config resolution, no arbitrary extension setting writes, safe custom-data path resolution, secret/lock/license/security audits, and validated Go/TS/template edits. | Trust/conformance/security/property/fuzz tests and `check:security`/`check:licenses`/`check:notices` pass; secret scans/VSIX/executable verification remain clean. |
| **P6-NF3** | Compatibility remains: six OS/arch targets, embedded Node 26.13.1, Go 1.25–1.27 + separately installed gopls, Neovim 0.11–0.13, VS Code new minimum floor + current stable per P6-ED4, `.html` opt-in semantics, `.gohtml-lsp.json` backward compatibility (new optional fields only, unknown-field warnings/no crash), generated protocol types, and existing CLI/env/config precedence. | Compatibility matrix/docs/tests and generated protocol checks pass; `.gohtml-lsp.json` old fixtures still validate; `.html` opt-in/no-built-in-html-attachment tests pass; VS Code floor/current matrix passes. |
| **P6-NF4** | All Phase 1–5 tests, corpus, performance gates, Neovim/LSP/VS Code/binary/VSIX integration suites, property/fuzz tests, and Go 1.25–1.27 escaping differential tests MUST remain green. Add pinned fixtures for multi-root, workspace diagnostics/symbols, untitled buffers, editor providers, Go/template bidirectional edits, discovery adapters, project-wide TS, Prettier action blocks, and malformed/ambiguous escaping. | CI matrix runs all existing and new suites on Linux/macOS/Windows with supported toolchains; no test executes templates/user code; new fixtures are pinned/licensed and included in corpus/report evidence. |
| **P6-NF5** | V1.3 release automation/docs MUST remain GitHub-Releases-only and lockstep: `v1.3.0-rc.N` → `v1.3.0`, six executables + six VSIXs + checksums/SBOM/notices/release notes/attestations, release-dry-run metadata verification, six-target clean-install/VS Code smoke, VS Code minimum/current compatibility matrix, and updated release checklist/release notes/issue templates/README/docs/ADR/roadmap/AGENTS/Phase 6 report. | Release tests assert V1.3 tag/asset/version/workspace lockstep and docs/workflow consistency; release dry-run and six-target clean-install matrix pass; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update path exists. |

## 8. Deliverables

- Extension multi-root client lifecycle/commands/settings isolation; degraded untitled document selector/handling; editor providers/commands/Emmet-Tailwind opt-in support; VS Code floor update if required.
- Server/helper workspace diagnostics + workspace symbol capabilities; shared project-wide TypeScript service + cross-file edit validation; degraded untitled mode; static discovery extensions; Go AST bidirectional edit planner; escaping/diagnostic precision improvements; Prettier action-masking/validation; generated protocol updates.
- New/changed tests, fixtures, corpus cases, docs, ADR-0005, ADR-0002/ADR-0004 amendments, and `docs/phase-6-report.md` evidence.
- `version:set`/lockstep manifests and V1.3 release workflow/tag validation/release assets/release checklist updates under GitHub Releases-only distribution.

## 9. Exit gate (V1.3 release)

- ADR-0005 and ADR-0002/ADR-0004 amendments are published; all Phase 6 MUST requirements have tests/evidence and no release-blocking bugs remain.
- Multi-root extension, workspace diagnostics/symbols, editor providers, degraded untitled buffers, remote best-effort docs, discovery depth, bidirectional Go/template edits, escaping precision, project-wide TS, and Prettier action-block formatting pass automated and manual evidence as specified.
- All Phase 1–5 functional, compatibility, corpus, performance, security, license, SBOM/notices, binary/VSIX, and release-dry-run gates remain green; VS Code minimum/current matrix and six-target clean-install/VS Code smoke pass.
- `v1.3.0-rc.N` and final `v1.3.0` reuse the six-target GitHub-Releases-only asset contract with checksums, SBOM, notices, release notes, and attestations; no Marketplace/Open VSX/public npm/Mason/nvim-lspconfig/auto-update or new target/channel exists.
- Docs, compatibility/known limitations, roadmap, AGENTS, ADRs, release notes/checklist, and Phase 6 report are consistent with the shipped V1.3 behavior.
