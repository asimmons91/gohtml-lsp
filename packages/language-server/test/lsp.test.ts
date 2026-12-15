import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspTestClient } from './helpers/lspClient';
import { FIXTURE_DIR, REPO_ROOT, SERVER_PACKAGE_ROOT } from '../src/paths';
import type { CompletionItem, Position } from 'vscode-languageserver-protocol';

const SERVER_ENTRY = path.join(SERVER_PACKAGE_ROOT, 'dist', 'cli.js');
const HELPER_BIN = path.join(REPO_ROOT, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');

function posAtEndOfNeedle(text: string, needle: string, extra?: number): Position {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function posAtLastEndOfNeedle(text: string, needle: string): Position {
  const last = text.lastIndexOf(needle);
  if (last < 0) throw new Error(`needle not found: ${needle}`);
  const offset = last + needle.length;
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function positionToOffset(text: string, pos: Position): number {
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < pos.line; i++) offset += lines[i].length + 1;
  return offset + pos.character;
}

function applyCompletion(text: string, item: CompletionItem): string {
  const edit = item.textEdit;
  assert.ok(edit && !Array.isArray(edit) && 'range' in edit, 'completion should have a TextEdit');
  const start = positionToOffset(text, edit.range.start);
  const end = positionToOffset(text, edit.range.end);
  return text.slice(0, start) + edit.newText + text.slice(end);
}

const labels = (items: CompletionItem[]) => items.map((item) => item.label);

function hoverText(hover: { contents: unknown } | null): string {
  if (!hover) return '';
  const c = hover.contents as any;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x: any) => (typeof x === 'string' ? x : x.value)).join('\n');
  return c?.value ?? '';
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

function tempProject(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(REPO_ROOT, '.tmp-phase1-'));
  files = { 'go.mod': 'module example.com/phase1test\n\ngo 1.25.0\n', ...files };
  for (const [name, content] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, content, 'utf8');
  }
  return dir;
}

test('Phase 1 LSP integration: completions, navigation, diagnostics, and fast degrade', async (t) => {
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  const pageFile = path.join(FIXTURE_DIR, 'page.gotmpl');
  const pageUri = pathToFileURL(pageFile).href;
  const pageText = fs.readFileSync(pageFile, 'utf8');

  try {
    const init = await client.start(FIXTURE_DIR);
    assert.equal(init.capabilities.positionEncoding, 'utf-16');
    assert.ok(init.capabilities.completionProvider);
    assert.ok(init.capabilities.hoverProvider);
    assert.ok(init.capabilities.definitionProvider);
    assert.ok(init.capabilities.documentFormattingProvider);
    client.didOpen(pageUri, 'gotmpl', pageText);

    await t.test('cold action completion returns fast and semantic items arrive after indexing', async () => {
      const pos = posAtEndOfNeedle(pageText, '.User.}}', '.User.'.length);
      const start = performance.now();
      const coldBudgetMs = Number(process.env.GOHTML_TEST_COLD_COMPLETION_BUDGET_MS ?? 2000);
      const cold = await client.completion(pageUri, pos, Math.max(5000, coldBudgetMs));
      const elapsed = performance.now() - start;
      assert.ok(elapsed < coldBudgetMs, `cold completion took ${elapsed}ms (budget ${coldBudgetMs}ms)`);
      const items = await waitFor(
        () => client.completion(pageUri, pos, 5000),
        (value) => labels(value).includes('Email'),
      );
      assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
      void cold;
      const email = items.find((item) => item.label === 'Email');
      assert.ok(email);
      assert.ok(applyCompletion(pageText, email).includes('{{.User.Email}}'));
    });

    await t.test('embedded HTML/CSS/TS completions route to the right services', async () => {
      const lines = pageText.split('\n');
      const blank = lines.findIndex((line, idx) => idx > 5 && line.trim() === '');
      assert.ok(blank > 0);
      const cssItems = await waitFor(
        () => client.completion(pageUri, { line: blank, character: 0 }),
        (value) => labels(value).includes('color'),
      );
      assert.ok(labels(cssItems).includes('display'));

      const webItems = await waitFor(
        () => client.completion(pageUri, posAtEndOfNeedle(pageText, 'const role = web.')),
        (value) => labels(value).includes('formatRole'),
      );
      assert.deepEqual(labels(webItems).sort(), ['ROLES', 'formatRole']);
      const scriptConsole = await client.completion(pageUri, posAtLastEndOfNeedle(pageText, 'console.'));
      assert.ok(labels(scriptConsole).includes('log'));
      const handlerConsole = await client.completion(pageUri, posAtEndOfNeedle(pageText, 'console.'));
      assert.ok(labels(handlerConsole).includes('log'));

      const probeFile = path.join(FIXTURE_DIR, 'html-probe.gotmpl');
      const probeText = fs.readFileSync(probeFile, 'utf8');
      const probeUri = pathToFileURL(probeFile).href;
      client.didOpen(probeUri, 'gotmpl', probeText);
      const tagItems = await client.completion(probeUri, posAtEndOfNeedle(probeText, '<di'));
      assert.ok(labels(tagItems).includes('div'));
      const attrFile = path.join(FIXTURE_DIR, 'attr-probe.gotmpl');
      const attrText = fs.readFileSync(attrFile, 'utf8');
      const attrUri = pathToFileURL(attrFile).href;
      client.didOpen(attrUri, 'gotmpl', attrText);
      const attrItems = await client.completion(attrUri, { line: 0, character: 7 });
      assert.ok(labels(attrItems).includes('class'));
    });

    await t.test('script actions route to the helper, not TypeScript', async () => {
      const items = await waitFor(
        () => client.completion(pageUri, posAtEndOfNeedle(pageText, '{{.User}};', '{{.User'.length)),
        (value) => labels(value).includes('User'),
      );
      assert.deepEqual(labels(items), ['User']);
    });

    await t.test('hover and definition cover FuncMap, template names, variables, and dot fields', async () => {
      const upperPos = posAtEndOfNeedle(pageText, '{{upper .User.Name}}', '{{upper'.length);
      const upperHover = await waitFor(
        () => client.hover(pageUri, upperPos),
        (value) => hoverText(value).includes('upper'),
      );
      assert.match(hoverText(upperHover), /upper/);
      const upperDef = await client.request<any[]>('textDocument/definition', { textDocument: { uri: pageUri }, position: upperPos });
      assert.ok(Array.isArray(upperDef) && upperDef.length > 0, 'expected definition for upper');
      assert.match(upperDef[0].targetUri ?? upperDef[0].uri, /strings\.go/);

      const cardPos = posAtEndOfNeedle(pageText, '{{template "card" .}}', '{{template "card'.length);
      const cardDef = await waitFor(
        () => client.request<any[]>('textDocument/definition', { textDocument: { uri: pageUri }, position: cardPos }),
        (value) => Array.isArray(value) && value.length > 0,
      );
      assert.match(cardDef[0].targetUri ?? cardDef[0].uri, /partials\.gotmpl$/);

      const varPos = posAtEndOfNeedle(pageText, 'Role: {{$role}}', 'Role: {{$role'.length);
      const varHover = await waitFor(
        () => client.hover(pageUri, varPos),
        (value) => hoverText(value).includes('$role'),
      );
      assert.match(hoverText(varHover), /\$role := \.User\.Role/);
      const varDef = await client.request<any[]>('textDocument/definition', { textDocument: { uri: pageUri }, position: varPos });
      assert.ok(Array.isArray(varDef) && varDef.length > 0);

      const fieldPos = posAtEndOfNeedle(pageText, '{{.User.Name}}', '{{.User.'.length + 2);
      const fieldHover = await waitFor(
        () => client.hover(pageUri, fieldPos),
        (value) => hoverText(value).includes('field `Name`'),
      );
      assert.match(hoverText(fieldHover), /field `Name`/);
    });

    await t.test('.gohtml and .tmpl files use the same pipeline', async () => {
      for (const [file, needle] of [
        ['page.gohtml', '.User.}}'],
        ['extra.tmpl', '.User.}}'],
      ] as const) {
        const full = path.join(FIXTURE_DIR, file);
        const text = fs.readFileSync(full, 'utf8');
        const uri = pathToFileURL(full).href;
        client.didOpen(uri, 'gotmpl', text);
        const extra = file.endsWith('.tmpl') ? '.User.'.length : '.User.'.length;
        const items = await waitFor(
          () => client.completion(uri, posAtEndOfNeedle(text, needle, extra)),
          (value) => labels(value).includes('Email'),
        );
        assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
      }
    });

    await t.test('clean fixture has no diagnostics; broken action has a mapped helper diagnostic', async () => {
      const cleanFile = path.join(FIXTURE_DIR, 'clean.gotmpl');
      const cleanText = fs.readFileSync(cleanFile, 'utf8');
      const cleanUri = pathToFileURL(cleanFile).href;
      client.didOpen(cleanUri, 'gotmpl', cleanText);
      await client.waitForDiagnostics(cleanUri, () => true, 30_000);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      assert.deepEqual(client.diagnostics.get(cleanUri) ?? [], []);

      const brokenUri = pathToFileURL(path.join(FIXTURE_DIR, 'broken-phase1.gotmpl')).href;
      const broken = '<h1>{{.User.Name}</h1>\n';
      client.didOpen(brokenUri, 'gotmpl', broken, 1);
      client.didChangeFull(brokenUri, broken, 2);
      const diags = await client.waitForDiagnostics(brokenUri, (items) => items.some((d) => d.code === 'template/parse'), 30_000);
      const parseDiag = diags.find((d) => d.code === 'template/parse');
      assert.ok(parseDiag);
      assert.equal(parseDiag.range.start.line, 0);
      assert.equal(parseDiag.range.start.character, 4);
      assert.equal(diags.filter((d) => d.code === 'template/parse').length, 1, 'parse diagnostic must not be duplicated');
    });

    await t.test('formatting is disabled by default', async () => {
      const result = await client.request<unknown>('textDocument/formatting', {
        textDocument: { uri: pageUri },
        options: { tabSize: 2, insertSpaces: true },
      });
      assert.ok(result === null || (Array.isArray(result) && result.length === 0));
    });
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
  }
});

test('LSP conformance rejects malformed requests and stays responsive', async () => {
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  const pageFile = path.join(FIXTURE_DIR, 'page.gotmpl');
  const pageUri = pathToFileURL(pageFile).href;
  const pageText = fs.readFileSync(pageFile, 'utf8');
  try {
    await client.start(FIXTURE_DIR);
    await assert.rejects(() => client.request('workspace/unknownMethod', {}), /failed|error/i);
    await assert.rejects(
      () => client.request('textDocument/completion', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/hover', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/definition', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/signatureHelp', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/documentHighlight', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/selectionRange', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    await assert.rejects(
      () => client.request('textDocument/formatting', { textDocument: { uri: pageUri } }),
      /failed|error/i,
    );
    client.didOpen(pageUri, 'gotmpl', pageText);
    const items = await waitFor(
      () => client.completion(pageUri, posAtEndOfNeedle(pageText, '.User.}}', '.User.'.length), 5000),
      (value) => labels(value).includes('Email'),
      15_000,
    );
    assert.ok(labels(items).includes('Email'));
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
  }
});

test('project config enables formatting, diagnostics, and .html opt-in', async (t) => {
  const root = tempProject({
    '.gohtml-lsp.json': JSON.stringify({
      templateExtensions: ['.gotmpl', '.html'],
      format: { enabled: true, tabWidth: 2 },
      diagnostics: { undefined: 'error' },
    }),
    'main.go': `package main

import (
	"html/template"
	"os"
)

type User struct{ Name, Email, Role string }
type PageData struct{ Title string; User User }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "page.html"))
	_ = tmpl.ExecuteTemplate(os.Stdout, "page.gotmpl", PageData{})
}
`,
    'page.gotmpl': `<div>
<p>{{.Title}}</p>
{{template "missing" .}}
<p>{{.User.}}</p>
</div>
`,
    'page.html': `<p>{{.User.}}</p>`,
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    const tmplFile = path.join(root, 'page.gotmpl');
    const tmplUri = pathToFileURL(tmplFile).href;
    const tmplText = fs.readFileSync(tmplFile, 'utf8');
    client.didOpen(tmplUri, 'gotmpl', tmplText);

    const pos = posAtEndOfNeedle(tmplText, '.User.}}', '.User.'.length);
    const items = await waitFor(
      () => client.completion(tmplUri, pos, 5000),
      (value) => labels(value).includes('Email'),
    );
    assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);

    const diags = await client.waitForDiagnostics(
      tmplUri,
      (value) => value.some((d) => d.code === 'template/undefined'),
      30_000,
    );
    const undef = diags.find((d) => d.code === 'template/undefined');
    assert.ok(undef);
    assert.equal(undef.severity, 1, 'diagnostics.undefined=error should publish severity 1');
    const undefMessage = typeof undef.message === 'string' ? undef.message : (undef.message as any).value ?? '';
    assert.match(String(undefMessage), /undefined template "missing"/);

    const edits = await client.request<any[]>('textDocument/formatting', {
      textDocument: { uri: tmplUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.ok(Array.isArray(edits) && edits.length === 1, `expected formatting edit: ${JSON.stringify(edits)}`);
    assert.equal(edits[0].newText, `<div>
  <p>{{.Title}}</p>
  {{template "missing" .}}
  <p>{{.User.}}</p>
</div>
`);

    // .html is explicitly listed in this project's config, so it is treated as a template.
    const htmlFile = path.join(root, 'page.html');
    const htmlText = fs.readFileSync(htmlFile, 'utf8');
    const htmlUri = pathToFileURL(htmlFile).href;
    client.didOpen(htmlUri, 'html', htmlText);
    const htmlItems = await waitFor(
      () => client.completion(htmlUri, posAtEndOfNeedle(htmlText, '.User.}}', '.User.'.length), 5000),
      (value) => labels(value).includes('Email'),
    );
    assert.deepEqual(labels(htmlItems), ['Email', 'Name', 'Role']);
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('project config file changes reload without restarting the server', async () => {
  const root = tempProject({
    '.gohtml-lsp.json': JSON.stringify({ templateExtensions: ['.gotmpl'], format: { enabled: false } }),
    'main.go': `package main

import (
	"html/template"
	"os"
)

type User struct{ Name, Email, Role string }
type PageData struct {
	Title string
	User  User
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "page.html"))
	_ = tmpl.ExecuteTemplate(os.Stdout, "page.gotmpl", PageData{})
}
`,
    'page.gotmpl': '<div>\n<p>{{.Title}}</p>\n</div>\n',
    'page.html': '<p>{{.User.}}</p>\n',
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    const tmplFile = path.join(root, 'page.gotmpl');
    const tmplUri = pathToFileURL(tmplFile).href;
    const tmplText = fs.readFileSync(tmplFile, 'utf8');
    client.didOpen(tmplUri, 'gotmpl', tmplText);
    const pos = posAtEndOfNeedle(tmplText, '{{.Title}}', '{{.Title'.length);
    await waitFor(
      () => client.completion(tmplUri, pos, 5000),
      (value) => labels(value).includes('Title'),
    );
    const initialFormat = await client.request<unknown>('textDocument/formatting', {
      textDocument: { uri: tmplUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.ok(initialFormat === null || (Array.isArray(initialFormat) && initialFormat.length === 0));

    // Enable formatting and .html templates through the watched project config.
    fs.writeFileSync(
      path.join(root, '.gohtml-lsp.json'),
      JSON.stringify({ templateExtensions: ['.gotmpl', '.html'], format: { enabled: true, tabWidth: 2 } }),
    );
    const edits = await waitFor(
      async () => {
        const result = await client.request<any>('textDocument/formatting', {
          textDocument: { uri: tmplUri },
          options: { tabSize: 2, insertSpaces: true },
        });
        return Array.isArray(result) ? result : null;
      },
      (value) => Array.isArray(value) && value.length > 0,
      10_000,
    );
    assert.ok(edits);
    assert.equal(edits[0].newText, '<div>\n  <p>{{.Title}}</p>\n</div>\n');

    const htmlFile = path.join(root, 'page.html');
    const htmlText = fs.readFileSync(htmlFile, 'utf8');
    const htmlUri = pathToFileURL(htmlFile).href;
    client.didOpen(htmlUri, 'html', htmlText);
    const items = await waitFor(
      () => client.completion(htmlUri, posAtEndOfNeedle(htmlText, '.User.}}', '.User.'.length), 5000),
      (value) => labels(value).includes('Email'),
      15_000,
    );
    assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('custom --config files and changed template roots reload without restarting', async () => {
  const mainGo = `package main

import (
	"html/template"
	"os"
)

type PageData struct {
	Title string
}

func main() {
	tmpl := template.Must(template.ParseFiles("views/page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`;
  const root = tempProject({
    'custom.json': JSON.stringify({
      templateExtensions: ['.gotmpl'],
      templateRoots: ['views'],
      format: { enabled: false },
    }),
    'main.go': mainGo,
    'views/page.gotmpl': '<div>\n<p>{{.}}</p>\n</div>\n',
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
    args: ['--config', 'custom.json'],
  });
  try {
    await client.start(root);
    const tmplFile = path.join(root, 'views/page.gotmpl');
    const tmplUri = pathToFileURL(tmplFile).href;
    const tmplText = fs.readFileSync(tmplFile, 'utf8');
    client.didOpen(tmplUri, 'gotmpl', tmplText);
    const pos = posAtEndOfNeedle(tmplText, '{{.}}', '{{.'.length);
    await waitFor(
      () => client.completion(tmplUri, pos, 5000),
      (value) => labels(value).includes('Title'),
    );
    const initialFormat = await client.request<unknown>('textDocument/formatting', {
      textDocument: { uri: tmplUri },
      options: { tabSize: 2, insertSpaces: true },
    });
    assert.ok(initialFormat === null || (Array.isArray(initialFormat) && initialFormat.length === 0));

    // Edit the explicit --config file: formatting and watched template roots change.
    fs.writeFileSync(
      path.join(root, 'custom.json'),
      JSON.stringify({
        templateExtensions: ['.gotmpl'],
        templateRoots: ['views', '.'],
        format: { enabled: true, tabWidth: 2 },
      }),
    );
    const edits = await waitFor(
      async () => {
        const result = await client.request<any>('textDocument/formatting', {
          textDocument: { uri: tmplUri },
          options: { tabSize: 2, insertSpaces: true },
        });
        return Array.isArray(result) ? result : null;
      },
      (value) => Array.isArray(value) && value.length > 0,
      15_000,
    );
    assert.ok(edits);
    assert.equal(edits[0].newText, '<div>\n  <p>{{.}}</p>\n</div>\n');
    await new Promise((resolve) => setTimeout(resolve, 2500));

    // Edit a Go file under the newly added root; the watcher should reindex.
    fs.writeFileSync(path.join(root, 'main.go'), mainGo.replace('Title string', 'NewTitle string'));
    await waitFor(
      () => client.completion(tmplUri, pos, 5000),
      (value) => labels(value).includes('NewTitle'),
      15_000,
    );
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('template edits refresh without helper reindex and Go edits reindex', async () => {
  const mainGo = `package main

import (
	"html/template"
	"os"
)

type PageData struct{ Title string }

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`;
  const root = tempProject({
    'main.go': mainGo,
    'page.gotmpl': '<p>{{.Title}}</p>\n',
  });
  const logPath = path.join(root, 'helper.log');
  const packagedWindows = Boolean(process.env.GOHTML_TEST_SERVER_BIN) && process.platform === 'win32';
  let stubPath = path.join(root, 'stub-helper.mjs');
  if (packagedWindows) {
    // Packaged Windows SEA cannot use process.execPath (the SEA binary) to run
    // a JS helper stub override, so compile a tiny native Go helper stub instead.
    stubPath = path.join(root, 'stub-helper.exe');
    const stubSource = path.join(root, 'stub-helper.go');
    fs.writeFileSync(
      stubSource,
      `package main

import (
	"bufio"
	"encoding/json"
	"os"
)

func main() {
	logPath := ${JSON.stringify(logPath)}
	logFile, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer logFile.Close()
	scanner := bufio.NewScanner(os.Stdin)
	encoder := json.NewEncoder(os.Stdout)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var req struct {
			ID     json.RawMessage \`json:"id"\`
			Method string          \`json:"method"\`
		}
		if err := json.Unmarshal(line, &req); err != nil {
			continue
		}
		var result any
		switch req.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": "0.3.0", "helperVersion": "stub", "capabilities": map[string]any{}}
		case "configure":
			_, _ = logFile.WriteString("configure\\n")
			result = map[string]any{"ok": true}
		case "parseTemplate":
			result = map[string]any{"actions": []any{}, "diagnostics": []any{}}
		case "diagnostics":
			result = map[string]any{"diagnostics": []any{}}
		case "completeAction":
			result = map[string]any{"status": "indexing", "items": []any{}, "indexing": true}
		case "hover":
			result = map[string]any{"status": "none"}
		case "definition":
			result = map[string]any{"status": "none", "locations": []any{}}
		case "format":
			result = map[string]any{"text": "", "changed": false}
		case "shutdown":
			result = nil
		}
		_ = encoder.Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
	}
}
`,
    );
    execFileSync('go', ['build', '-o', stubPath, stubSource], { cwd: root, env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'pipe' });
  } else {
    fs.writeFileSync(
      stubPath,
      `#!${process.execPath}
import fs from 'node:fs';
import readline from 'node:readline';

const logPath = ${JSON.stringify(logPath)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  let result = null;
  if (req.method === 'initialize') {
    result = { protocolVersion: '0.3.0', helperVersion: 'stub', capabilities: {} };
  } else if (req.method === 'configure') {
    fs.appendFileSync(logPath, 'configure\\n');
    result = { ok: true };
  } else if (req.method === 'parseTemplate') {
    result = { actions: [], diagnostics: [] };
  } else if (req.method === 'diagnostics') {
    result = { diagnostics: [] };
  } else if (req.method === 'completeAction') {
    result = { status: 'indexing', items: [], indexing: true };
  } else if (req.method === 'hover') {
    result = { status: 'none' };
  } else if (req.method === 'definition') {
    result = { status: 'none', locations: [] };
  } else if (req.method === 'format') {
    result = { text: '', changed: false };
  } else if (req.method === 'shutdown') {
    result = null;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
});
`,
      { mode: 0o755 },
    );
    fs.chmodSync(stubPath, 0o755);
  }
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: stubPath },
  });
  try {
    await client.start(root);
    const file = path.join(root, 'page.gotmpl');
    const uri = pathToFileURL(file).href;
    const text = fs.readFileSync(file, 'utf8');
    client.didOpen(uri, 'gotmpl', text);
    const configureCount = () =>
      Promise.resolve(fs.existsSync(logPath) ? (fs.readFileSync(logPath, 'utf8').match(/^configure$/gm) ?? []).length : 0);
    await waitFor(configureCount, (count) => count >= 1, 10_000);

    // In-memory document edits must not reconfigure/reload the Go helper.
    for (let version = 2; version <= 4; version++) {
      client.didChangeFull(uri, `<p>{{.Title}} ${version}</p>\n`, version);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(await configureCount(), 1);

    // Template-only disk edits refresh without reloading Go packages.
    fs.writeFileSync(file, '<p>{{.Title}} changed</p>\n');
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(await configureCount(), 1);

    // Go file edits still trigger helper reconfiguration/reindexing.
    fs.writeFileSync(path.join(root, 'main.go'), mainGo.replace('Title string', 'Renamed string'));
    await waitFor(configureCount, (count) => count >= 2, 10_000);
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('single-file template outside a Go module uses file-directory fallback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-single-'));
  const file = path.join(root, 'page.gotmpl');
  const text = '<div>\n<style>.a { color: red;\n\n}</style>\n<p>{{.Title}}</p>\n</div>\n';
  fs.writeFileSync(file, text);
  const uri = pathToFileURL(file).href;
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    client.didOpen(uri, 'gotmpl', text);
    const actionItems = await client.completion(uri, posAtEndOfNeedle(text, '{{.Title}}', '{{.Title'.length), 5000);
    assert.deepEqual(labels(actionItems), []);
    const cssItems = await waitFor(
      () => client.completion(uri, { line: 2, character: 0 }, 5000),
      (value) => labels(value).includes('color'),
      15_000,
    );
    assert.ok(labels(cssItems).includes('display'));
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('Phase 2 semantics: branch flow and call-edge unions through LSP', async () => {
  const root = tempProject({
    'main.go': `package main

import (
	"html/template"
	"os"
)

type User struct{ Name, Email string }
func (u User) Greet() string { return u.Name }
type Admin struct{ Name, Role string }
type PageData struct {
	User User
	Admin Admin
	Items []User
}

func main() {
	tmpl := template.Must(template.ParseFiles("page.gotmpl", "partials.gotmpl"))
	_ = tmpl.Execute(os.Stdout, PageData{})
}
`,
    'page.gotmpl': '{{with .User}}<span>{{.}}</span>{{end}}\n{{template "card" .User}}{{template "card" .Admin}}\n',
    'partials.gotmpl': '{{define "card"}}<article>{{.}}</article>{{end}}\n',
  });
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: REPO_ROOT, env: { GOHTML_HELPER_BIN: HELPER_BIN } });
  try {
    await client.start(root);
    const pageFile = path.join(root, 'page.gotmpl');
    const pageUri = pathToFileURL(pageFile).href;
    const pageText = fs.readFileSync(pageFile, 'utf8');
    client.didOpen(pageUri, 'gotmpl', pageText);
    const withItems = await waitFor(
      () => client.completion(pageUri, posAtEndOfNeedle(pageText, '<span>{{.}}', '<span>{{.'.length), 5000),
      (value) => labels(value).includes('Name'),
      15_000,
    );
    assert.deepEqual(labels(withItems), ['Email', 'Greet', 'Name']);

    const partialFile = path.join(root, 'partials.gotmpl');
    const partialUri = pathToFileURL(partialFile).href;
    const partialText = fs.readFileSync(partialFile, 'utf8');
    client.didOpen(partialUri, 'gotmpl', partialText);
    const cardItems = await waitFor(
      () => client.completion(partialUri, posAtEndOfNeedle(partialText, '<article>{{.}}', '<article>{{.'.length), 5000),
      (value) => labels(value).includes('Name'),
      15_000,
    );
    assert.deepEqual(labels(cardItems), ['Name']);
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('project-aware TypeScript synthesizes default compiler options when no tsconfig exists', async () => {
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
    'math.ts': 'export function add(a: number, b: number): number { return a + b; }\n',
    'page.gotmpl': `<p>{{.Title}}</p>
<script type="module">
  import * as math from "./math";
  const value = math.;
  document.;
  console.;
</script>
`,
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    const file = path.join(root, 'page.gotmpl');
    const uri = pathToFileURL(file).href;
    const text = fs.readFileSync(file, 'utf8');
    client.didOpen(uri, 'gotmpl', text);
    const mathItems = await waitFor(
      () => client.completion(uri, posAtEndOfNeedle(text, 'const value = math.'), 5000),
      (value) => labels(value).includes('add'),
      15_000,
    );
    assert.ok(labels(mathItems).includes('add'));
    const docItems = await waitFor(
      () => client.completion(uri, posAtEndOfNeedle(text, 'document.')),
      (value) => labels(value).includes('querySelector'),
    );
    assert.ok(labels(docItems).includes('querySelector'));
    const consoleItems = await client.completion(uri, posAtEndOfNeedle(text, 'console.'));
    assert.ok(labels(consoleItems).includes('log'));
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('project config tsconfig object overrides synthesized compiler options', async () => {
  const root = tempProject({
    '.gohtml-lsp.json': JSON.stringify({
      tsconfig: {
        compilerOptions: {
          baseUrl: '.',
          paths: { '@lib/*': ['lib/*'] },
        },
      },
    }),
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
    'lib/util.ts': 'export const greeting = "hello";\nexport function shout(s: string): string { return s.toUpperCase(); }\n',
    'page.gotmpl': `<p>{{.Title}}</p>
<script type="module">
  import { shout } from "@lib/util";
  const x = shout("hi");
  const y = ".";
</script>
`,
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    const file = path.join(root, 'page.gotmpl');
    const uri = pathToFileURL(file).href;
    const text = fs.readFileSync(file, 'utf8');
    client.didOpen(uri, 'gotmpl', text);
    // Hover resolves the imported symbol's type through the configured path alias.
    const shoutPos = posAtEndOfNeedle(text, 'import { shout } from "@lib/util";', 'import { shout'.length);
    const hover = await waitFor(
      () => client.hover(uri, shoutPos),
      (value) => hoverText(value).includes('shout'),
      15_000,
    );
    assert.match(hoverText(hover), /shout/);
    // No diagnostics should complain that @lib/util cannot be resolved.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    const diags = client.diagnostics.get(uri) ?? [];
    for (const d of diags) {
      const msg = typeof d.message === 'string' ? d.message : '';
      assert.ok(!msg.includes("Cannot find module '@lib/util'"), `unexpected unresolved alias diagnostic: ${msg}`);
    }
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('project config tsconfig override reloads synthesized tsconfig without restarting', async () => {
  const root = tempProject({
    '.gohtml-lsp.json': JSON.stringify({ templateExtensions: ['.gotmpl'] }),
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
    'lib/util.ts': 'export function shout(s: string): string { return s.toUpperCase(); }\n',
    'page.gotmpl': `<p>{{.Title}}</p>
<script type="module">
  import { shout } from "@lib/util";
  const x = shout("hi");
  console.log(x);
</script>
`,
  });
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
  });
  try {
    await client.start(root);
    const file = path.join(root, 'page.gotmpl');
    const uri = pathToFileURL(file).href;
    const text = fs.readFileSync(file, 'utf8');
    client.didOpen(uri, 'gotmpl', text);
    const before = await waitFor(
      () => Promise.resolve(client.diagnostics.get(uri) ?? []),
      (value) => value.some((d) => String(d.message).includes("Cannot find module '@lib/util'")),
      15_000,
    );
    assert.ok(before.some((d) => String(d.message).includes("Cannot find module '@lib/util'")));

    fs.writeFileSync(
      path.join(root, '.gohtml-lsp.json'),
      JSON.stringify({
        templateExtensions: ['.gotmpl'],
        tsconfig: { compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['lib/*'] } } },
      }),
    );
    await waitFor(
      () => Promise.resolve(client.diagnostics.get(uri) ?? []),
      (value) => !value.some((d) => String(d.message).includes("Cannot find module '@lib/util'")),
      15_000,
    );
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('helper outage degrades fast while HTML/CSS/TS and local template syntax keep working', async () => {
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: REPO_ROOT,
    env: { GOHTML_HELPER_BIN: path.join(REPO_ROOT, 'does-not-exist', 'gohtml-go-helper') },
  });
  const pageFile = path.join(FIXTURE_DIR, 'page.gotmpl');
  const pageUri = pathToFileURL(pageFile).href;
  const pageText = fs.readFileSync(pageFile, 'utf8');
  try {
    await client.start(FIXTURE_DIR);
    client.didOpen(pageUri, 'gotmpl', pageText);
    const pos = posAtEndOfNeedle(pageText, '.User.}}', '.User.'.length);
    const start = performance.now();
    const items = await client.completion(pageUri, pos, 5000);
    const outageBudgetMs = Number(process.env.GOHTML_TEST_HELPER_OUTAGE_BUDGET_MS ?? 1500);
    assert.ok(performance.now() - start < outageBudgetMs, `helper outage completion exceeded ${outageBudgetMs}ms budget`);
    assert.deepEqual(labels(items), []);

    const lines = pageText.split('\n');
    const blank = lines.findIndex((line, idx) => idx > 5 && line.trim() === '');
    const cssItems = await waitFor(
      () => client.completion(pageUri, { line: blank, character: 0 }, 5000),
      (value) => labels(value).includes('color'),
    );
    assert.ok(labels(cssItems).includes('display'));
    const webItems = await waitFor(
      () => client.completion(pageUri, posAtEndOfNeedle(pageText, 'const role = web.'), 5000),
      (value) => labels(value).includes('formatRole'),
    );
    assert.ok(labels(webItems).includes('formatRole'));

    const brokenUri = pathToFileURL(path.join(FIXTURE_DIR, 'broken-no-helper.gotmpl')).href;
    const broken = '<h1>{{.User.Name}</h1>\n';
    client.didOpen(brokenUri, 'gotmpl', broken, 1);
    client.didChangeFull(brokenUri, broken, 2);
    const diags = await client.waitForDiagnostics(
      brokenUri,
      (value) => value.some((d) => d.code === 'template/parse'),
      30_000,
    );
    assert.ok(diags.some((d) => d.code === 'template/parse'));
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
  }
});
