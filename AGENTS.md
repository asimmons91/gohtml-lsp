# AGENTS.md

gohtml-lsp is a planned editor-agnostic LSP for Go `html/template`, covering template actions plus embedded HTML/CSS/JS. This repo is currently **docs and research only**: no source code, manifests, lockfiles, CI, or build/test commands exist. Do not invent commands or assume Phase 0 has started.

## Read first

- `docs/roadmap.md` — current scope, decisions, phases, and gates.
- `docs/phase-0-requirements.md` — requirements for Phase 0 and Gate 0; read before starting any spike work.
- `reports/Go HTML template LSP architecture.md` — model B+ architecture and rationale.
- `research_notes/Go HTML template LSP architecture/` — raw evidence, not decisions. It contains earlier/superseded recommendations (for example model E); if it conflicts with `docs/`, follow `docs/`.

## Locked architecture (do not relitigate without an explicit user decision)

- **Model B+:** a Node/TypeScript Volar LSP owns template buffers; a native Go helper owns template/Go semantics; gopls remains a sibling for `.go` files only.
- Never attach gopls to template buffers, and never spawn or proxy gopls from the template server.
- One client-facing LSP per template buffer. No multi-client-per-region design, no pure-Go rewrite, and no single Go binary for V1.
- LSP positions are UTF-16 end to end; the Go helper may use byte offsets internally.
- Never execute Go templates in tests, analyzers, or escaping checks.

## Phase 0 guardrails

- Phase 0 is a throwaway spike in an isolated location (for example `spike/phase0/`); keep ADRs, fixtures, tests, measurements, and lessons, not production code. Phase 1 must not start before Gate 0 passes.
- Prototype **project-aware TypeScript first**; the final V1 inline JS/TS contract is decided at Gate 0. Per-script TypeScript is the recorded fallback.
- Go helper scope is tolerant action spans + JSON-RPC + real `go/packages`/`go/types` dot lookup. No template graph, FuncMaps, escaping analyzer, or formatter yet.
- Volar fallback to a custom virtual-document layer only on a hard blocker defined in `docs/phase-0-requirements.md`; awkward APIs, debugging cost, or unoptimized latency do not trigger it.
- Correctness/mapping invariants are pass/fail; coverage, latency, and memory are advisory baselines. Corpus is a hand-written full-seam fixture + 2–3 pinned public projects; never modify corpus checkouts.

## Tooling and doc conventions

- When implementation starts: `mise` pins exact Node LTS and Go (1.25+) versions; npm only with a committed `package-lock.json` (no pnpm/Yarn/Bun). Neovim 0.11+ is installed separately, not managed by mise.
- This is a solo side project. Roadmap and planning docs are gate-driven: do not add engineering-week/duration estimates, owners, lane leads, staffing, or team/calendar commitments.
- Gate 0 artifacts, when produced, belong at `docs/adr/0001-runtime-contract.md`, `docs/adr/0002-inline-js-contract.md`, and `docs/phase-0-report.md`. If a decision changes, update `docs/roadmap.md` and `docs/phase-0-requirements.md` together so they do not contradict each other.
