import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspTestClient } from './helpers/lspClient';
import { FIXTURE_DIR, SERVER_ENTRY, SPIKE_ROOT } from '../src/paths';
import type { CompletionItem, Position } from 'vscode-languageserver-protocol';

function posAtEndOfNeedle(text: string, needle: string, extra?: number): Position {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

function posAtLastEndOfNeedle(text: string, needle: string, extra?: number): Position {
  const last = text.lastIndexOf(needle);
  if (last < 0) throw new Error(`needle not found: ${needle}`);
  const offset = last + (extra ?? needle.length);
  const before = text.slice(0, offset);
  const lines = before.split('\n');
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

function labels(items: CompletionItem[]): string[] {
  return items.map((item) => item.label);
}

test('Phase 0 LSP vertical slice', async (t) => {
  const client = new LspTestClient({ serverEntry: SERVER_ENTRY, cwd: SPIKE_ROOT });
  const pageFile = path.join(FIXTURE_DIR, 'page.gotmpl');
  const pageUri = pathToFileURL(pageFile).href;
  const pageText = fs.readFileSync(pageFile, 'utf8');

  try {
    const init = await client.start(FIXTURE_DIR);
    assert.equal(init.capabilities.positionEncoding, 'utf-16');
    assert.ok(init.capabilities.completionProvider);

    await t.test('initializes and opens a .gotmpl document', () => {
      client.didOpen(pageUri, 'gotmpl', pageText);
    });

    await t.test('formatting request returns no edits and keeps the server alive', async () => {
      const edits = await client.request<unknown[] | null>('textDocument/formatting', {
        textDocument: { uri: pageUri },
        options: { tabSize: 2, insertSpaces: true },
      });
      assert.ok(edits === null || edits.length === 0, `expected no formatting edits, got ${JSON.stringify(edits)}`);
      const items = await client.completion(pageUri, posAtEndOfNeedle(pageText, '.User.}}', '.User.'.length));
      assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
    });

    await t.test('action completion uses real Go dot types and applies a valid host edit', async () => {
      const pos = posAtEndOfNeedle(pageText, '.User.}}', '.User.'.length);
      const items = await client.completion(pageUri, pos);
      assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
      const email = items.find((item) => item.label === 'Email');
      assert.ok(email);
      const updated = applyCompletion(pageText, email);
      assert.ok(updated.includes('{{.User.Email}}'));
      assert.ok(!updated.includes('{{.User.}}'));
    });

    await t.test('CSS completion maps into the style block around an action placeholder', async () => {
      const lines = pageText.split('\n');
      const blank = lines.findIndex((line, idx) => idx > 5 && line.trim() === '');
      assert.ok(blank > 0);
      const items = await client.completion(pageUri, { line: blank, character: 0 });
      const names = labels(items);
      assert.ok(names.includes('color'), 'expected CSS property color');
      assert.ok(names.includes('display'), 'expected CSS property display');
    });

    await t.test('project-aware TypeScript resolves tsconfig paths, relative imports, and DOM lib', async () => {
      const webItems = await client.completion(pageUri, posAtEndOfNeedle(pageText, 'const role = web.'));
      assert.deepEqual(labels(webItems).sort(), ['ROLES', 'formatRole']);

      // First console. is the on* handler; last is the module script.
      const handlerItems = await client.completion(pageUri, posAtEndOfNeedle(pageText, 'console.'));
      assert.ok(labels(handlerItems).includes('log'), 'expected DOM console.log completion in on* handler');
      const consoleItems = await client.completion(pageUri, posAtLastEndOfNeedle(pageText, 'console.'));
      assert.ok(labels(consoleItems).includes('log'), 'expected DOM console.log completion in script');

      const hover = await client.hover(pageUri, posAtEndOfNeedle(pageText, 'formatUser(user)', 4));
      assert.ok(hover, 'expected hover for formatUser');
      const hoverText = Array.isArray(hover.contents)
        ? hover.contents.map((part) => (typeof part === 'string' ? part : part.value)).join('\n')
        : typeof hover.contents === 'string'
          ? hover.contents
          : hover.contents.value;
      assert.match(hoverText, /formatUser/);
      assert.match(hoverText, /user: unknown/);
      assert.match(hoverText, /string/);
    });

    await t.test('completion inside a script action routes to the Go helper, not TypeScript', async () => {
      const pos = posAtEndOfNeedle(pageText, '{{.User}};', '{{.User'.length);
      const items = await client.completion(pageUri, pos);
      assert.deepEqual(labels(items), ['User']);
    });

    await t.test('HTML tag and attribute completion work in masked HTML', async () => {
      const probeFile = path.join(FIXTURE_DIR, 'html-probe.gotmpl');
      const probeText = fs.readFileSync(probeFile, 'utf8');
      const probeUri = pathToFileURL(probeFile).href;
      client.didOpen(probeUri, 'gotmpl', probeText);
      const tagItems = await client.completion(probeUri, posAtEndOfNeedle(probeText, '<di'));
      assert.ok(labels(tagItems).includes('div'), 'expected div tag completion');

      const attrFile = path.join(FIXTURE_DIR, 'attr-probe.gotmpl');
      const attrText = fs.readFileSync(attrFile, 'utf8');
      const attrUri = pathToFileURL(attrFile).href;
      client.didOpen(attrUri, 'gotmpl', attrText);
      const attrItems = await client.completion(attrUri, { line: 0, character: 7 });
      assert.ok(labels(attrItems).includes('class'), 'expected class attribute completion');
      assert.ok(labels(attrItems).includes('id'), 'expected id attribute completion');
    });

    await t.test('.gohtml files use the same pipeline and resolve dot types', async () => {
      const gohtmlFile = path.join(FIXTURE_DIR, 'page.gohtml');
      const text = fs.readFileSync(gohtmlFile, 'utf8');
      const uri = pathToFileURL(gohtmlFile).href;
      client.didOpen(uri, 'gotmpl', text);
      const items = await client.completion(uri, posAtEndOfNeedle(text, '.User.}}', '.User.'.length));
      assert.deepEqual(labels(items), ['Email', 'Name', 'Role']);
    });

    await t.test('clean full-seam document publishes no placeholder or syntax diagnostics', async () => {
      const cleanFile = path.join(FIXTURE_DIR, 'clean.gotmpl');
      const cleanText = fs.readFileSync(cleanFile, 'utf8');
      const cleanUri = pathToFileURL(cleanFile).href;
      client.didOpen(cleanUri, 'gotmpl', cleanText);
      // Push diagnostics arrive asynchronously; wait for the first report, then
      // let the semantic pass settle and require an empty list.
      await client.waitForDiagnostics(cleanUri, () => true, 30_000);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      assert.deepEqual(client.diagnostics.get(cleanUri) ?? [], []);
    });

    await t.test('broken action produces a helper diagnostic at host ranges', async () => {
      const brokenUri = pathToFileURL(path.join(FIXTURE_DIR, 'broken.gotmpl')).href;
      const broken = '<h1>{{.User.Name}</h1>\n';
      client.didOpen(brokenUri, 'gotmpl', broken, 1);
      client.didChangeFull(brokenUri, broken, 2);
      const diags = await client.waitForDiagnostics(
        brokenUri,
        (items) => items.some((d) => d.code === 'template/parse'),
        30_000,
      );
      const parseDiag = diags.find((d) => d.code === 'template/parse');
      assert.ok(parseDiag);
      assert.equal(parseDiag.range.start.line, 0);
      assert.equal(parseDiag.range.start.character, 4);
      assert.equal(parseDiag.source, 'gohtml-template');
    });
  } catch (error) {
    console.error('server stderr:\n' + client.stderr.slice(-5000));
    throw error;
  } finally {
    await client.dispose();
  }
});
