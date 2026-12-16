# ADR-002: Inline JavaScript/TypeScript Contract

- **Status:** Accepted — Gate 0 conditional pass, 2026-12-14; amended by [ADR-0005](0005-v1.3-editor-workspace-contract.md) for Phase 6/V1.3 project-wide TypeScript scope
- **Date:** 2026-12-14

## Context

V1 must provide real JavaScript completion and type checking inside `<script>` elements and `on*` handlers. The V1 boundary was deliberately deferred to Phase 0: per-script TypeScript is smaller and more predictable, while project-aware TypeScript can resolve project modules, `tsconfig` paths, and DOM types but costs more.

Phase 0 prototyped project-aware TypeScript first. The seam fixture uses a module script that imports:

- `@web/roles` through `tsconfig` `paths`, and
- `./web/user` through a relative import.

Template actions inside scripts and handlers are replaced with type-safe placeholders while their host spans remain mapped and disabled for TypeScript completion. Inline handlers are emitted as a TypeScript virtual document and receive DOM library completion.

## Evidence

- Completion after `web.` returns `formatRole` and `ROLES` from `web/roles.ts` through the `@web/*` path alias.
- Hover on `formatUser` resolves the function signature from the relative `./web/user` import.
- Completion after `console.` returns DOM members such as `log`, both in the module script and in the `onclick` handler.
- Completion inside a template action in the script routes to the Go helper rather than TypeScript.
- The clean full-seam fixture publishes zero diagnostics after placeholder masking.
- Neovim resolves the same project-aware TypeScript behavior through UTF-16 positions.
- The full evidence table is in `docs/phase-0-report.md`.

## Decision

Use **project-aware TypeScript virtual documents per template** for V1:

- Each `<script>` block and `on*` handler is a TypeScript/JavaScript virtual document.
- The TypeScript service receives the project's `tsconfig` options when resolvable, including `paths`, `baseUrl`, and DOM libs.
- Relative imports and project module aliases resolve against the template's directory.
- Template actions become type-safe placeholders with disabled semantic/verification/completion mappings.
- The V1 contract excludes project-wide TypeScript refactors and cross-file TypeScript rename.

If a hard blocker is discovered later, the documented fallback is per-script TypeScript: completion, hover, signature help, diagnostics, DOM lib, and `tsconfig` when resolvable, without project-aware module resolution.

## Consequences

- V1 carries the larger TypeScript-project integration; Phase 1 must solve scoped package loading/caching so first-request latency is not dominated by whole-module analysis.
- Virtual TS file paths must be stable and under/near the template directory so imports resolve.
- Actions inside JS strings and expressions need context-specific placeholders (`x`, `null`, or `(null as any)`).
- Inline scripts are not full TypeScript projects; project-wide refactors, cross-file rename, and arbitrary build semantics remain out of scope.
- If a hard blocker emerges, the recorded per-script fallback applies and V1 scope must be adjusted before Phase 2 freeze.
