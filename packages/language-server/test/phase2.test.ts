import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspTestClient, fileUri } from './helpers/lspClient';
import { REPO_ROOT, SERVER_PACKAGE_ROOT } from '../src/paths';
import type { Position } from 'vscode-languageserver-protocol';

const SERVER_ENTRY = path.join(SERVER_PACKAGE_ROOT, 'dist', 'cli.js');
const HELPER_BIN = path.join(REPO_ROOT, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase2-'));
  files = { 'go.mod': 'module example.com/phase2test\n\ngo 1.25.0\n', ...files };
  for (const [name, content] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  }
  return dir;
}

function posAtNeedle(text: string, needle: string, extra?: number, last = false): Position {
  const idx = last ? text.lastIndexOf(needle) : text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

async function waitFor<T>(fn: () => Promise<T>, predicate: (value: T) => boolean, timeoutMs = 15_000): Promise<T> {
  const start = Date.now();
  let last: T = await fn();
  while (!predicate(last)) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`timed out waiting for condition; last=${JSON.stringify(last).slice(0, 800)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    last = await fn();
  }
  return last;
}

test('Phase 2 LSP navigation, rename, symbols, folding, links, code actions, signature help', async () => {
  const pageText = '{{template "card" .}}\n{{printf "%s" .User.Name}}';
  const partialsText = '{{define "card"}}\n<article>\n{{with .User}}\n<span>{{.Name}}</span>\n{{end}}\n</article>\n{{end}}';
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type User struct{ Name string }
type PageData struct{ User User; Flag bool }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'page.gotmpl': pageText,
    'partials.gotmpl': partialsText,
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    const init = await client.start(root);
    assert.ok(init.capabilities.referencesProvider);
    assert.ok(init.capabilities.renameProvider);
    assert.ok(init.capabilities.documentSymbolProvider);
    assert.ok(init.capabilities.foldingRangeProvider);
    assert.ok(init.capabilities.documentLinkProvider);
    assert.ok(init.capabilities.codeActionProvider);
    assert.ok(init.capabilities.signatureHelpProvider);
    const pageFile = path.join(root, 'page.gotmpl');
    const pageUri = fileUri(pageFile);
    const partialFile = path.join(root, 'partials.gotmpl');
    const partialUri = fileUri(partialFile);
    client.didOpen(pageUri, 'gotmpl', pageText);
    client.didOpen(partialUri, 'gotmpl', partialsText);

    const cardPos = posAtNeedle(pageText, '"card"', 1);
    const refs = await waitFor(
      () => client.request<any[]>('textDocument/references', {
        textDocument: { uri: pageUri },
        position: cardPos,
        context: { includeDeclaration: true },
      }),
      (result) => Array.isArray(result) && result.length >= 2,
    );
    assert.ok(refs.some((loc) => loc.uri === partialUri));
    const prepare = await client.request<any>('textDocument/prepareRename', {
      textDocument: { uri: pageUri },
      position: cardPos,
    });
    assert.ok(prepare && prepare.range);
    const rename = await client.request<any>('textDocument/rename', {
      textDocument: { uri: pageUri },
      position: cardPos,
      newName: 'panel',
    });
    const renameEdits = Object.values(rename?.changes ?? {}).flat() as any[];
    assert.ok(renameEdits.length >= 2);
    assert.ok(renameEdits.every((edit) => edit.newText === 'panel'));
    assert.ok(rename.changes[pageUri] && rename.changes[partialUri]);

    const symbols = await client.request<any[]>('textDocument/documentSymbol', { textDocument: { uri: partialUri } });
    assert.ok(Array.isArray(symbols) && symbols.some((s) => s.name === 'card'));
    const folding = await client.request<any[]>('textDocument/foldingRange', { textDocument: { uri: partialUri } });
    assert.ok(Array.isArray(folding) && folding.length >= 1);
    const links = await client.request<any[]>('textDocument/documentLink', { textDocument: { uri: pageUri } });
    assert.ok(Array.isArray(links) && links.some((l) => String(l.target).includes('partials.gotmpl')));

    const sig = await client.request<any>('textDocument/signatureHelp', {
      textDocument: { uri: pageUri },
      position: posAtNeedle(pageText, '{{printf ', '{{printf '.length),
    });
    assert.ok(sig && sig.signatures?.length > 0);
    assert.ok(String(sig.signatures[0].label).includes('printf'));

    const actions = await client.request<any[]>('textDocument/codeAction', {
      textDocument: { uri: pageUri },
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
      context: { diagnostics: [] },
    });
    assert.ok(Array.isArray(actions));
  } catch (error) {
    console.error(client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 LSP custom delimiters and config validation', async () => {
  const pageText = '<div>\n[[with .User]]<span>[[.Name]]</span>[[end]]\n</div>\n';
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type User struct{ Name string }
type PageData struct{ User User }

func main() {
	tmpl := template.Must(template.New("page").Delims("[[", "]]").ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    '.gohtml-lsp.json': JSON.stringify({ delimiters: { left: '[[', right: ']]' }, format: { enabled: true } }),
    'page.gotmpl': pageText,
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageFile = path.join(root, 'page.gotmpl');
    const pageUri = fileUri(pageFile);
    client.didOpen(pageUri, 'gotmpl', pageText);
    const items = await waitFor(
      () => client.completion(pageUri, posAtNeedle(pageText, '[[.Name]]', '[[.Na'.length), 5000),
      (value) => value.some((item) => item.label === 'Name'),
    );
    assert.ok(items.some((item) => item.label === 'Name'));
    const formatted = await client.request<any[]>('textDocument/formatting', {
      textDocument: { uri: pageUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.ok(Array.isArray(formatted) && formatted.length === 1);
    assert.ok(String(formatted[0].newText).includes('  [[with .User]]'));
    // Invalid delimiters are rejected and surfaced as a config diagnostic instead of crashing.
    fs.writeFileSync(path.join(root, '.gohtml-lsp.json'), JSON.stringify({ delimiters: { left: '[[', right: ']]' }, format: { enabled: true } }));
    const invalid = tempProject({
      '.gohtml-lsp.json': JSON.stringify({ delimiters: { left: '[[', right: '[[' } }),
      'page.gotmpl': '<p>{{.Title}}</p>',
    });
    const invalidClient = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
    try {
      await invalidClient.start(invalid);
      const uri = pathToFileURL(path.join(invalid, 'page.gotmpl')).href;
      invalidClient.didOpen(uri, 'gotmpl', '<p>{{.Title}}</p>');
      const diags = await invalidClient.waitForDiagnostics(uri, (value) => value.some((d) => d.code === 'gohtml/config/delimiters'), 15_000);
      assert.ok(diags.some((d) => d.code === 'gohtml/config/delimiters'));
    } finally {
      await invalidClient.dispose();
      fs.rmSync(invalid, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  } catch (error) {
    console.error(client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 LSP pull diagnostics honor capability and never double publish', async () => {
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Title string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'page.gotmpl': '<p>{{template "missing" .}}</p>',
  });
  const pullClient = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
    capabilities: { textDocument: { diagnostic: { dynamicRegistration: false } } },
  });
  const pushClient = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    const init = await pullClient.start(root);
    assert.ok(init.capabilities.diagnosticProvider, 'pull client should receive diagnosticProvider');
    const pageUri = pathToFileURL(path.join(root, 'page.gotmpl')).href;
    pullClient.didOpen(pageUri, 'gotmpl', '<p>{{template "missing" .}}</p>');
    const pulled = await waitFor(
      () => pullClient.diagnostic(pageUri, 5000),
      (items) => items.some((d) => d.code === 'template/undefined'),
      15_000,
    );
    assert.ok(pulled.some((d) => d.code === 'template/undefined'));
    assert.equal(pullClient.publishDiagnosticsCount, 0, 'pull client must not also receive push diagnostics');

    const pushInit = await pushClient.start(root);
    assert.equal(pushInit.capabilities.diagnosticProvider, undefined, 'push client should not advertise pull diagnostics');
    pushClient.didOpen(pageUri, 'gotmpl', '<p>{{template "missing" .}}</p>');
    const pushed = await pushClient.waitForDiagnostics(
      pageUri,
      (items) => items.some((d) => d.code === 'template/undefined'),
      15_000,
    );
    assert.ok(pushed.some((d) => d.code === 'template/undefined'));
    assert.ok(pushClient.publishDiagnosticsCount >= 1);
  } catch (error) {
    console.error('pull stderr:\n' + pullClient.stderr.slice(-3000));
    console.error('push stderr:\n' + pushClient.stderr.slice(-3000));
    throw error;
  } finally {
    await pullClient.dispose();
    await pushClient.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 embedded TypeScript diagnostics, local rename, and cross-file refusal', async () => {
  const pageText = [
    '<script>',
    'const greeting = "hi";',
    'console.log(greeting);',
    'const branch = {{if .Flag}}1{{else}}2{{end}};',
    'if (true) { console.log(branch); }',
    '</script>',
  ].join('\n');
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Flag bool }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "other.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'page.gotmpl': pageText,
    'other.gotmpl': '<p>{{.Flag}}</p>',
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageFile = path.join(root, 'page.gotmpl');
    const pageUri = fileUri(pageFile);
    client.didOpen(pageUri, 'gotmpl', pageText);
    // Branch/placeholder Action inside a script must not fabricate TS errors.
    const diags = await waitFor(
      () => client.diagnostic(pageUri, 5000),
      (items) => items.some((d) => d.code === 'template/undefined') || items.length === 0,
      10_000,
    );
    assert.ok(!diags.some((d) => String(d.code).startsWith('TS')), `unexpected TS placeholder diagnostics: ${JSON.stringify(diags)}`);

    // Hover resolves DOM types inside the script through Volar TS service.
    const hover = await waitFor(
      () => client.hover(pageUri, posAtNeedle(pageText, 'console.log', 'console.'.length), 5000),
      (value) => Boolean(value),
      10_000,
    );
    assert.ok(hover);

    const localPos = posAtNeedle(pageText, 'console.log(greeting)', 'console.log('.length + 2);
    const refs = await client.request<any[]>('textDocument/references', {
      textDocument: { uri: pageUri },
      position: localPos,
      context: { includeDeclaration: true },
    });
    assert.ok(Array.isArray(refs) && refs.length >= 2);
    assert.ok(refs.every((loc) => loc.uri === pageUri));
    const rename = await client.request<any>('textDocument/rename', {
      textDocument: { uri: pageUri },
      position: localPos,
      newName: 'hello',
    });
    assert.ok(rename?.changes?.[pageUri]?.length >= 2);
    assert.ok(Object.keys(rename.changes).every((uri) => uri === pageUri));
  } catch (error) {
    console.error(client.stderr.slice(-4000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 code actions expose config association quick fix through LSP', async () => {
  const root = tempProject({
    'page.gotmpl': '<p>{{.Title}}</p>',
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageFile = path.join(root, 'page.gotmpl');
    const uri = fileUri(pageFile);
    client.didOpen(uri, 'gotmpl', '<p>{{.Title}}</p>');
    const actions = await waitFor(
      () => client.request<any[]>('textDocument/codeAction', {
        textDocument: { uri },
        range: { start: { line: 0, character: 0 }, end: { line: 0, character: 2 } },
        context: { diagnostics: [] },
      }),
      (value) => Array.isArray(value) && value.length > 0,
      15_000,
    );
    const edit = actions[0]?.edit;
    const configEdits = edit?.changes ? Object.values(edit.changes).flat() as any[] : [];
    assert.ok(configEdits.some((e) => String(e.newText).includes('templateSets')));
  } catch (error) {
    console.error(client.stderr.slice(-4000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 diagnostics refresh under one second and cross-file TS rename refusal', async () => {
  const pageText = '<script>\nimport { value } from "./util";\nconsole.log(value);\n</script>\n<p>{{.Title}}</p>\n';
  const utilText = 'export const value = 1;\n';
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Title string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'util.ts': utilText,
    'page.gotmpl': pageText,
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageFile = path.join(root, 'page.gotmpl');
    const pageUri = fileUri(pageFile);
    const utilUri = pathToFileURL(path.join(root, 'util.ts')).href;
    client.didOpen(pageUri, 'gotmpl', pageText);
    // Wait for helper indexing and TS project readiness.
    await waitFor(
      () => client.completion(pageUri, posAtNeedle(pageText, '{{.Title}}', '{{.'.length), 5000),
      (items) => items.some((i) => i.label === 'Title'),
      15_000,
    );
    // Wait for initial clean diagnostics, then measure refresh after an edit.
    await client.waitForDiagnostics(pageUri, (items) => !items.some((d) => d.code === 'template/undefined'), 15_000);
    const changed = pageText.replace('{{.Title}}', '{{template "missing" .}}');
    const start = performance.now();
    client.didChangeFull(pageUri, changed, 2);
    await client.waitForDiagnostics(pageUri, (items) => items.some((d) => d.code === 'template/undefined'), 15_000);
    const elapsed = performance.now() - start;
    const refreshBudgetMs = Number(process.env.GOHTML_TEST_DIAGNOSTIC_REFRESH_BUDGET_MS ?? 1000);
    assert.ok(elapsed < refreshBudgetMs, `diagnostics refresh took ${elapsed}ms, budget ${refreshBudgetMs}ms`);

    // Cross-file TypeScript rename from an embedded script must be refused.
    const valuePos = posAtNeedle(pageText, 'console.log(value)', 'console.log('.length + 2);
    const refs = await client.request<any[]>('textDocument/references', {
      textDocument: { uri: pageUri },
      position: valuePos,
      context: { includeDeclaration: true },
    });
    assert.ok(Array.isArray(refs));
    assert.ok(!refs.some((loc) => loc.uri === utilUri), 'references must not leak cross-file TS locations');
    const rename = await client.request<any>('textDocument/rename', {
      textDocument: { uri: pageUri },
      position: valuePos,
      newName: 'renamed',
    });
    assert.ok(rename === null || !rename.changes?.[utilUri], `cross-file TS rename must be refused: ${JSON.stringify(rename)}`);
  } catch (error) {
    console.error(client.stderr.slice(-4000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 embedded HTML/CSS/TS service feature matrix remains routed through Volar', async () => {
  const text = [
    '<style>',
    '.box { color: red; }',
    '</style>',
    '<div class="box">Hello</div>',
    '<script>',
    'console.log("x");',
    '</script>',
  ].join('\n');
  const root = tempProject({ 'page.gotmpl': text });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const uri = pathToFileURL(path.join(root, 'page.gotmpl')).href;
    client.didOpen(uri, 'gotmpl', text);
    const cssPos = posAtNeedle(text, 'color', 2);
    const cssHover = await waitFor(
      () => client.hover(uri, cssPos, 5000),
      (value) => Boolean(value),
      10_000,
    );
    assert.ok(cssHover, 'CSS hover missing');
    const colors = await client.request<any[]>('textDocument/documentColor', { textDocument: { uri } });
    assert.ok(Array.isArray(colors) && colors.length > 0, 'CSS document colors missing');
    const tsSig = await waitFor(
      () => client.request<any>('textDocument/signatureHelp', {
        textDocument: { uri },
        position: posAtNeedle(text, 'console.log("x")', 'console.log('.length),
      }),
      (value) => Boolean(value && value.signatures?.length),
      10_000,
    );
    assert.ok(String(tsSig.signatures[0].label).includes('log'), 'TS signature help missing');
    const symbols = await client.request<any[]>('textDocument/documentSymbol', { textDocument: { uri } });
    assert.ok(Array.isArray(symbols) && symbols.length > 0, 'embedded document symbols missing');
  } catch (error) {
    console.error(client.stderr.slice(-4000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 go install helper fallback', () => {
  const gobin = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-gobin-'));
  try {
    const go = process.platform === 'win32' ? 'go.exe' : 'go';
    execFileSync(go, ['install', './cmd/gohtml-go-helper'], {
      cwd: path.join(REPO_ROOT, 'gohelper'),
      env: { ...process.env, GOBIN: gobin },
      stdio: 'pipe',
    });
    const exe = path.join(gobin, process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
    assert.ok(fs.existsSync(exe), 'go install did not produce helper binary');
    const output = execFileSync(exe, [], {
      input: '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"0.3.0"}}\n',
      encoding: 'utf8',
    });
    const response = JSON.parse(output.trim().split(/\r?\n/).pop() ?? '{}');
    assert.equal(response.result?.protocolVersion, '0.3.0');
    assert.ok(response.result?.escapeForkVersion, 'go install helper should report escaping fork version');
  } finally {
    fs.rmSync(gobin, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 real TS error maps to host range without placeholder false positives', async () => {
  const pageText = '<script>\nconsole.log(unknownIdentifier);\n</script>\n<p>{{if .Flag}}ok{{end}}</p>\n';
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Flag bool }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'page.gotmpl': pageText,
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageUri = pathToFileURL(path.join(root, 'page.gotmpl')).href;
    client.didOpen(pageUri, 'gotmpl', pageText);
    const diags = await client.waitForDiagnostics(
      pageUri,
      (items) => items.some((d) => String(d.code).includes('2304')),
      15_000,
    );
    const tsDiag = diags.find((d) => String(d.code).includes('2304'));
    assert.ok(tsDiag);
    assert.equal(tsDiag.range.start.line, 1, 'TS diagnostic should map to script host line');
    assert.ok(!diags.some((d) => String(d.message).includes('placeholder')), 'placeholder must not produce diagnostics');
  } catch (error) {
    console.error(client.stderr.slice(-4000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
