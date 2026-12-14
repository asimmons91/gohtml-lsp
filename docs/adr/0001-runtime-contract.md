# ADR-001: Model B+ Runtime and Install Contract

- **Status:** Accepted
- **Date:** 2026-12-14

## Context

The project needs full HTML/CSS/JS IntelliSense, Go template semantics, an editor-agnostic single client per template buffer, and a Neovim-first installation path. The research concluded that a single Go binary cannot provide full JavaScript/TypeScript IntelliSense for V1 without a fragile bundled runtime, while a Go-only template backend would duplicate mature web language services.

## Decision

Use model B+:

- One editor-facing **Node/TypeScript LSP server**, built Volar-style, owns template buffers, virtual HTML/CSS/TypeScript documents, source maps, routing, diagnostics, and formatting.
- One **native Go helper** speaks a small versioned JSON-RPC protocol over stdio. It owns template action scanning, call-site discovery, `go/packages`/`go/types` analysis, and later contextual escaping and formatting.
- **gopls remains a sibling** for ordinary `.go` files. It is not attached to template buffers, and the template server neither spawns nor proxies it.
- Editor server packaging is an npm package on Node LTS; the helper ships as platform-specific binaries with a `go install` fallback; gopls is installed separately. A single Go binary is a non-goal for V1.

Phase 0 uses mise to pin exact Node and Go versions and npm for Node dependency management. Production packaging is deferred until the Gate 0 decision.

## Consequences

- The editor sees one LSP client per template buffer, which is required for Eglot and avoids Neovim multi-client conflicts.
- Web-language behavior comes from Volar/HTML/CSS/TypeScript services rather than a new implementation.
- Template semantics require an independent Go analyzer because gopls's template support is syntactic and cannot supply dot types or FuncMaps.
- gopls and the helper load overlapping Go package information; this is accepted as the cost of keeping gopls as the ordinary-Go authority.
- Phase 0 must prove Volar can host the template root language and that project-aware TypeScript virtual documents resolve in a real fixture. If Volar hits a hard blocker, a custom virtual-document layer is the fallback defined in the requirements.
