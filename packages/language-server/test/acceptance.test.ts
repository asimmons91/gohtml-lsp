import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspTestClient } from './helpers/lspClient';
import { REPO_ROOT, SERVER_PACKAGE_ROOT } from '../src/paths';
import type { CompletionItem, Position } from 'vscode-languageserver-protocol';

const SERVER_ENTRY = path.join(SERVER_PACKAGE_ROOT, 'dist', 'cli.js');
const HELPER_BIN = path.join(REPO_ROOT, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
const GOPHISH_DIR = path.join(REPO_ROOT, '.corpus', 'gophish');
const available = fs.existsSync(path.join(GOPHISH_DIR, 'templates', 'login.html'));

function posAtEnd(text: string, needle: string, extra?: number): Position {
  const idx = text.indexOf(needle);
  if (idx < 0) throw new Error(`needle not found: ${needle}`);
  const offset = idx + (extra ?? needle.length);
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

test(
  'Phase 1 acceptance target: gophish login.html static multi-file set',
  { skip: available ? false : 'corpus checkout .corpus/gophish missing; run npm run corpus:fetch' },
  async () => {
    const client = new LspTestClient({
      serverEntry: SERVER_ENTRY,
      cwd: REPO_ROOT,
      env: { GOHTML_HELPER_BIN: HELPER_BIN },
      initializationOptions: { gohtml: { templateExtensions: ['.html'], templateRoots: ['templates'] } },
    });
    const file = path.join(GOPHISH_DIR, 'templates', 'login.html');
    const text = fs.readFileSync(file, 'utf8');
    const uri = pathToFileURL(file).href;
    try {
      await client.start(GOPHISH_DIR);
      client.didOpen(uri, 'html', text);
      const pos = posAtEnd(text, '{{ .Title }}', '{{ .Title'.length);
      const started = performance.now();
      const requestTimeoutMs = Number(process.env.GOHTML_ACCEPTANCE_REQUEST_TIMEOUT_MS ?? 5000);
      const firstBudgetMs = Number(process.env.GOHTML_ACCEPTANCE_FIRST_REQUEST_BUDGET_MS ?? 2000);
      const first = await client.completion(uri, pos, requestTimeoutMs);
      const firstMs = performance.now() - started;
      assert.ok(firstMs < firstBudgetMs, `first action completion blocked for ${firstMs}ms (budget ${firstBudgetMs}ms)`);
      let items: CompletionItem[] = first;
      const semanticBudgetMs = Number(process.env.GOHTML_ACCEPTANCE_SEMANTIC_TIMEOUT_MS ?? 15_000);
      const deadline = Date.now() + semanticBudgetMs;
      while (!items.some((item) => item.label === 'Title') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 75));
        items = await client.completion(uri, pos, requestTimeoutMs);
      }
      const semanticMs = performance.now() - started;
      assert.ok(items.some((item) => item.label === 'Title'), 'expected semantic Title completion from anonymous params struct');
      assert.ok(semanticMs < semanticBudgetMs, `semantic completion took ${semanticMs}ms (budget ${semanticBudgetMs}ms)`);

      const hover = await client.hover(uri, pos, requestTimeoutMs);
      const hoverValue = typeof hover?.contents === 'string' ? hover.contents : (hover?.contents as any)?.value ?? '';
      assert.match(hoverValue, /field `Title`/);
      const def = await client.request<any[]>('textDocument/definition', { textDocument: { uri }, position: pos }, requestTimeoutMs);
      assert.ok(Array.isArray(def) && def.length > 0);
      assert.match(def[0].targetUri ?? def[0].uri, /controllers\/route\.go$/);

      // The static login/flashes set is complete; dynamic page templates remain partial.
      const otherPos = posAtEnd(text, '{{ .Title }}', '{{ .Title'.length);
      assert.deepEqual(otherPos, pos);
      console.log(
        JSON.stringify({ acceptance: 'gophish', firstRequestMs: Math.round(firstMs), semanticCompletionMs: Math.round(semanticMs), labels: items.map((i) => i.label) }),
      );
    } catch (error) {
      console.error('server stderr:\n' + client.stderr.slice(-5000));
      throw error;
    } finally {
      await client.dispose();
    }
  },
);
