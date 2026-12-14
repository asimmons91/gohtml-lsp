# AGENTS.md

gohtml-lsp is a planned editor-agnostic LSP for Go `html/template`, covering template actions plus embedded HTML/CSS/JS. The repository is **pre-V1**: docs plus a throwaway Phase 0 spike at `spike/phase0/`. There are no production packages, release tooling, or CI yet.

## Read first

- `docs/roadmap.md` — current scope, decisions, phases, and gates.
- `docs/phase-0-requirements.md` — Phase 0 requirements and Gate 0 criteria.
- `docs/phase-0-report.md` — Gate 0 evidence, corpus results, and conditional-pass follow-ups.
- `docs/phase-1-requirements.md` — Phase 1 v0.1 developer-preview requirements and exit gate.
- `docs/adr/` — ADR-001 (runtime contract) and accepted ADR-002 (project-aware inline JS/TS contract).
- `spike/phase0/README.md` — spike layout, commands, and limitations.
- `reports/Go HTML template LSP architecture.md` — model B+ rationale.
- `research_notes/Go HTML template LSP architecture/` — raw evidence, not decisions. It contains earlier/superseded recommendations (for example model E); if it conflicts with `docs/`, follow `docs/`.

## Current state and commands

- `mise.toml` at the repo root pins Node 26.13.1 and Go 1.27.4. Use `mise install` before running the spike.
- From `spike/phase0/`: `npm ci`, then `npm run test:all` (typecheck + Go tests + TS/LSP tests + headless Neovim).
- Build the native helper with `npm run build:helper`; output is `gohelper/bin/gohtml-go-helper` and is gitignored.
- Corpus checkouts live under `spike/phase0/.corpus/` and are gitignored. Fetch/measure with `npm run corpus:fetch` and `npm run corpus:scan`; never modify corpus checkouts. Results are written to `spike/phase0/corpus/results.json`.
- The spike server runs over stdio: `node --import tsx src/server/main.ts --stdio` from `spike/phase0/`.
- Phase 1 requirements are drafted, but the production workspace/packages described in `docs/phase-1-requirements.md` do not exist yet; only the spike commands above are real.

## Locked architecture (do not relitigate without an explicit user decision)

- **Model B+:** a Node/TypeScript Volar LSP owns template buffers; a native Go helper owns template/Go semantics; gopls remains a sibling for `.go` files only.
- Never attach gopls to template buffers, and never spawn or proxy gopls from the template server.
- One client-facing LSP per template buffer. No multi-client-per-region design, no pure-Go rewrite, and no single Go binary for V1.
- LSP positions are UTF-16 end to end; the Go helper may use byte offsets internally.
- Never execute Go templates in tests, analyzers, or escaping checks.
- Use npm only for Node packages (no pnpm/Yarn/Bun); TypeScript must stay `<7` because Volar 2.x requires it.

## Phase 0 guardrails

- Phase 0 is a throwaway spike; keep ADRs, fixtures, tests, measurements, and lessons, not production code. Gate 0 received a **conditional pass**; Phase 1 may start only with the recorded entry risks, and spike code must not be imported by production packages.
- **Project-aware TypeScript is accepted** (ADR-002). Per-script TypeScript remains the recorded fallback if a hard blocker appears.
- Go helper scope is tolerant action spans + JSON-RPC + real `go/packages`/`go/types` dot lookup. No template graph, FuncMaps, escaping analyzer, formatter, or dynamic call-site discovery yet.
- Volar fallback to a custom virtual-document layer only on a hard blocker defined in `docs/phase-0-requirements.md`; awkward APIs, debugging cost, or unoptimized latency do not trigger it. Do not patch Volar upstream.
- Correctness/mapping invariants are pass/fail; coverage, latency, and memory are advisory baselines. Record corpus evidence rather than guessing. The V1 dot-type target is **80%** for direct dot actions in projects with a supported static call site.
- Large-module first-completion load is a **Phase 1 entry blocker**; do not treat the ~29 s corpus case as acceptable default UX. Source-map unsafe-edit validation/fuzzing is also Phase 1 work.
- `.gotmpl` and `.gohtml` are the Phase 0 file types. `.html` remains opt-in/Phase 1 scope.

## Documentation conventions

- This is a solo side project. Roadmap and planning docs are gate-driven: do not add engineering-week/duration estimates, owners, lane leads, staffing, or team/calendar commitments.
- When a decision or evidence changes, update `docs/roadmap.md`, `docs/phase-0-requirements.md`, `docs/phase-0-report.md`, and the relevant ADR together so they do not contradict each other.
- Gate 0 artifacts belong at `docs/adr/0001-runtime-contract.md`, `docs/adr/0002-inline-js-contract.md`, and `docs/phase-0-report.md`.
