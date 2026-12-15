import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HelperClient } from '../packages/language-server/src/helper/client';
import { PROTOCOL_VERSION } from '../packages/protocol/src/index';
import { scanTemplateActions, trimmedContent } from '../packages/language-server/src/template/scanner';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_HELPER_BIN = process.env.GOHTML_HELPER_BIN ?? path.join(ROOT, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');

interface CorpusProject {
  id: string;
  repository: string;
  commit: string;
  license: string;
  dir: string;
  templateRoots: string[];
  templateExtensions: string[];
  notes?: string;
}

interface CorpusManifest {
  version: number;
  projects: CorpusProject[];
}

interface CompletionTally {
  concrete: number;
  dynamic: number;
  unresolved: number;
  unresolvedReasons: Record<string, string>;
}

const TIMEOUT_MS = Number(process.env.GOHTML_CORPUS_TIMEOUT_MS ?? 60_000);
const manifestPath = path.join(ROOT, 'corpus', 'manifest.json');
const resultsPath = path.join(ROOT, 'corpus', 'results.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as CorpusManifest;

function collectFiles(root: string, extensions: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'vendor') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) out.push(full);
    }
  };
  if (fs.existsSync(root)) walk(root);
  return out;
}

function positionAt(text: string, offset: number) {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function percentile(sorted: number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 10) / 10;
}

function latencyStats(samples: number[]) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    count: sorted.length,
    p50Ms: percentile(sorted, 50),
    p95Ms: percentile(sorted, 95),
    maxMs: sorted.length ? Math.round(sorted[sorted.length - 1] * 10) / 10 : null,
  };
}

function classifyReason(reason: string | undefined): string {
  const r = reason ?? 'unknown';
  if (r.includes('no supported template call site')) return 'no supported template call site';
  if (r.includes('no go.mod')) return 'no go.mod found';
  if (r.startsWith('cannot resolve')) return 'chain/type unresolved';
  if (r.includes('timed out')) return 'timeout';
  if (r.includes('helper unavailable')) return 'helper unavailable';
  if (r.includes('project index is being built')) return 'indexing';
  return r.length > 120 ? r.slice(0, 117) + '...' : r;
}

async function scanProject(project: CorpusProject) {
  const checkout = path.join(ROOT, '.corpus', project.dir);
  if (!fs.existsSync(path.join(checkout, '.git'))) {
    throw new Error(`Corpus checkout missing for ${project.id}. Run: npm run corpus:fetch`);
  }
  let head = '';
  try {
    head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
  } catch {
    // ignore
  }
  if (head !== project.commit) {
    throw new Error(`Corpus checkout for ${project.id} is at ${head || 'unknown'}, expected ${project.commit}. Run: npm run corpus:fetch`);
  }

  const files = project.templateRoots.flatMap((root) =>
    collectFiles(path.join(checkout, root), project.templateExtensions),
  );
  const helper = new HelperClient({
    binPath: DEFAULT_HELPER_BIN,
    cwd: ROOT,
    requestTimeoutMs: TIMEOUT_MS,
    log: () => {},
  });
  const tally: CompletionTally = { concrete: 0, dynamic: 0, unresolved: 0, unresolvedReasons: {} };
  const actionKinds: Record<string, number> = {};
  const parseLatencies: number[] = [];
  const completionLatencies: number[] = [];
  let totalActions = 0;
  let totalDiagnostics = 0;
  let blockDotArgs = 0;
  let dotActions = 0;
  let expressionActions = 0;
  let filesScanned = 0;
  let helperFailure: string | undefined;
  let stopProject = false;
  let indexReadyMs: number | null = null;
  let indexState = 'unloaded';
  let candidatePackages = 0;
  let indexedPackages = 0;
  let helperError: string | null = null;

  try {
    await helper.initialize();
    const rootUri = pathToFileURL(checkout).href;
    const indexStart = performance.now();
    await helper.configure({
      rootUri,
      settings: {
        templateExtensions: project.templateExtensions,
        templateRoots: project.templateRoots,
        exclude: ['**/node_modules/**', '**/vendor/**', '**/.git/**', '**/.corpus/**'],
        templateSets: [],
        dataTypes: {},
        goBuildTags: [],
        undefinedDiagnosticSeverity: 'warning',
      },
    });
    // Wait for the background scoped index before measuring semantic completions.
    // Cold-request fast-degrade behavior is measured separately by the LSP tests.
    const readyDeadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < readyDeadline) {
      const status = await helper.projectStatus({ rootUri });
      indexState = status.state;
      candidatePackages = status.candidatePackages;
      indexedPackages = status.indexedPackages;
      helperError = status.error ?? null;
      if (status.state === 'ready' || status.state === 'error') {
        indexReadyMs = Math.round((performance.now() - indexStart) * 10) / 10;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    for (const file of files) {
      if (stopProject) break;
      const text = fs.readFileSync(file, 'utf8');
      if (!text.includes('{{')) continue;
      filesScanned += 1;
      const uri = pathToFileURL(file).href;
      let parsed;
      const t0 = performance.now();
      try {
        parsed = await helper.parseTemplate({ uri, text });
        parseLatencies.push(performance.now() - t0);
      } catch (error) {
        // Record the file as unscannable; keep the rest of the project measurement going.
        helperFailure = classifyReason(String(error));
        tally.unresolved += 1;
        tally.unresolvedReasons[helperFailure] = (tally.unresolvedReasons[helperFailure] ?? '0') + ' action(s)';
        continue;
      }
      totalActions += parsed.actions.length;
      totalDiagnostics += parsed.diagnostics.length;
      for (const action of parsed.actions) {
        actionKinds[action.kind] = (actionKinds[action.kind] ?? 0) + 1;
      }

      const tsActions = scanTemplateActions(text);
      for (const action of tsActions) {
        const content = trimmedContent(text, action.contentStart, action.contentEnd).text;
        if (action.kind === 'block') {
          if (content.includes('.')) blockDotArgs += 1;
          continue;
        }
        if (action.kind !== 'expression') continue;
        expressionActions += 1;
        if (!content.startsWith('.')) continue;
        dotActions += 1;
        const position = positionAt(text, action.contentEnd);
        const c0 = performance.now();
        try {
          const result = await helper.completeAction({ uri, text, position });
          completionLatencies.push(performance.now() - c0);
          if (result.status === 'ok') {
            if ((result.reason ?? '').startsWith('dynamic type')) tally.dynamic += 1;
            else tally.concrete += 1;
          } else {
            tally.unresolved += 1;
            const reason = classifyReason(result.reason ?? result.status);
            tally.unresolvedReasons[reason] = String(Number(tally.unresolvedReasons[reason] ?? 0) + 1);
          }
        } catch (error) {
          completionLatencies.push(performance.now() - c0);
          tally.unresolved += 1;
          const reason = classifyReason(String(error));
          tally.unresolvedReasons[reason] = String(Number(tally.unresolvedReasons[reason] ?? 0) + 1);
          helperFailure = reason;
          // Helper is likely stuck or dead; stop measuring this project cleanly.
          stopProject = true;
          break;
        }
      }
    }
  } finally {
    await helper.dispose().catch(() => {});
  }

  return {
    id: project.id,
    repository: project.repository,
    commit: project.commit,
    license: project.license,
    templateRoots: project.templateRoots,
    filesScanned,
    totalActions,
    actionKinds,
    expressionActions,
    blockDotArgs,
    dotActions,
    diagnostics: totalDiagnostics,
    dotCompletion: tally,
    completionLatencyMs: latencyStats(completionLatencies),
    parseLatencyMs: latencyStats(parseLatencies),
    indexReadyMs,
    indexState,
    candidatePackages,
    indexedPackages,
    helperError,
    helperFailure: helperFailure ?? null,
    notes: project.notes ?? '',
  };
}

const projectResults = [];
for (const project of manifest.projects) {
  const result = await scanProject(project);
  projectResults.push(result);
  console.log(
    `[corpus] ${project.id}: files=${result.filesScanned} actions=${result.totalActions} dotActions=${result.dotActions} concrete=${result.dotCompletion.concrete} dynamic=${result.dotCompletion.dynamic} unresolved=${result.dotCompletion.unresolved}`,
  );
}

const output = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    helperProtocol: PROTOCOL_VERSION,
    timeoutMs: TIMEOUT_MS,
  },
  manifest: 'corpus/manifest.json',
  projects: projectResults,
};
fs.writeFileSync(resultsPath, JSON.stringify(output, null, 2) + '\n', 'utf8');
console.log(`Wrote ${path.relative(ROOT, resultsPath)}`);
const totalDiagnostics = projectResults.reduce((sum, project) => sum + project.diagnostics, 0);
const failures = projectResults.filter((project) => project.helperFailure !== null);
if (totalDiagnostics > 0) {
  console.error(`corpus gate failed: ${totalDiagnostics} diagnostics reported on clean corpus`);
  process.exitCode = 1;
}
if (failures.length > 0) {
  console.error(`corpus gate failed: helper failures in ${failures.map((project) => `${project.id} (${project.helperFailure})`).join(', ')}`);
  process.exitCode = 1;
}
