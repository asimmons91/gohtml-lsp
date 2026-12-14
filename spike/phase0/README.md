# gohtml-lsp Phase 0 Spike

**Throwaway spike. Not production code.**

Phase 0 proves the seam for model B+: one editor-facing Node/TypeScript LSP built on Volar, one native Go semantic helper, and gopls kept out of template buffers. Gate 0 received a **conditional pass** on 2026-12-14; Phase 1 must address large-module load latency and source-map edit validation/fuzzing. See the [Phase 0 requirements](../../docs/phase-0-requirements.md) and [Gate 0 report](../../docs/phase-0-report.md).

## What works

- One LSP client for `.gotmpl` and `.gohtml` files.
- Volar root virtual code with embedded HTML, CSS, JavaScript, and TypeScript documents.
- Same-length masked HTML with exact host offsets; extracted CSS and TS/JS virtual documents with bidirectional mappings.
- Go template action completion via the native helper, including real `go/packages` + `go/types` dot-type lookup.
- Project-aware TypeScript: `tsconfig` paths, relative imports, DOM lib, and `on*` handlers.
- CSS and HTML completion through the Volar HTML/CSS services.
- Helper parse diagnostics and placeholder diagnostic suppression.
- Headless Neovim integration with UTF-16 positions, emoji/CJK text, one client, and no gopls attachment.

## Setup

The repository root pins tool versions with mise:

```bash
mise install
cd spike/phase0
npm ci
```

Neovim 0.11+ is required for the headless integration test but is not managed by mise.

## Commands

Run from `spike/phase0`:

```bash
npm run build:helper   # build gohelper/bin/gohtml-go-helper
npm run typecheck
npm run test:go        # Go scanner/project/protocol tests
npm test               # TypeScript unit + LSP integration tests (builds helper first)
npm run test:neovim    # headless Neovim integration test
npm run test:all       # typecheck + Go tests + TS/LSP tests + Neovim
```

Corpus measurement (network required for the first fetch; checkouts live in `.corpus/`, which is gitignored):

```bash
npm run corpus:fetch
npm run corpus:scan    # writes corpus/results.json
```

Manual server launch for a local client:

```bash
node --import tsx src/server/main.ts --stdio
```

The server expects the client to open `.gotmpl`/`.gohtml` with language id `gotmpl`. A minimal Neovim setup needs `get_language_id` to return `gotmpl` and must not attach gopls to template buffers. `GOHTML_HELPER_BIN` overrides the helper binary path. Helper requests default to a 60,000 ms timeout (above the documented ~29 s corpus first-completion load) and can be overridden with `GOHTML_HELPER_TIMEOUT_MS`; a timed-out or failed-initialization helper process is killed so the next request restarts cleanly.

## Layout

```text
src/
  server/main.ts          Volar server entry, LSP lifecycle, UTF-16 pin
  server/languagePlugin.ts Volar plugin for .gotmpl/.gohtml
  server/templateService.ts helper-backed action completion + diagnostics
  template/scanner.ts     tolerant template action scanner (UTF-16 indices)
  template/htmlScan.ts    tag/attribute/raw-text scanner for masking
  template/virtualCode.ts regions, masks, virtual docs, mappings
  helper/client.ts        NDJSON JSON-RPC client for the Go helper
  helper/protocol.ts      helper protocol types
gohelper/
  cmd/gohtml-go-helper/   helper process
  internal/scan/          action scanner + diagnostics
  internal/project/       call-site discovery + go/types dot completion
  internal/position/      UTF-16 <-> byte offset conversion
fixtures/
  seam/                   full-seam Go project and templates
  micro/                  CRLF, Unicode, edge-action, nested-branch fixtures
corpus/                   pinned public-project manifest + measured results
test/                     unit, LSP, and headless Neovim tests
```

The helper protocol is newline-delimited JSON-RPC 2.0 over stdio with one object per line. Stdout is protocol-only; logs go to stderr.

## Current limitations

- Helper completion only supports direct dot expressions (`{{.User.}}`); block-keyword arguments and FuncMaps/template graphs are Phase 1 scope.
- Call-site discovery supports static `ParseFiles`/`ParseGlob` patterns only. Dynamic paths, embedded-string templates, and `ParseFS` remain unresolved in the corpus.
- Contextual escaping, full formatting, template `define`/`template` navigation, and custom delimiters are not implemented. Formatting is disabled on all virtual mappings, so formatting requests safely return no edits rather than combining embedded HTML/CSS/TS edits.
- `.html` is not auto-associated; Phase 0 targets `.gotmpl`/`.gohtml`.
- The project-aware TypeScript path is proven on the fixture, not yet on large real projects.
- Source-map edit validation is enforced by disabled placeholder mappings for completion; a dedicated edit validator and fuzz pass remain Gate 0 follow-ups.

See [docs/phase-0-report.md](../../docs/phase-0-report.md) for the evidence and remaining Gate 0 items.
