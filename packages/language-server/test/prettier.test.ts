import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_CONFIG, type GohtmlConfig } from '../src/config/index';
import { formatEmbeddedWithPrettier } from '../src/format/prettier';
import { REPO_ROOT } from '../src/paths';

function prettierConfig(enabled: boolean): GohtmlConfig {
  return {
    ...DEFAULT_CONFIG,
    format: { ...DEFAULT_CONFIG.format, enabled: true, prettier: enabled, tabWidth: 2, useTabs: false },
  };
}

test('optional Prettier formats action-free CSS/JS blocks when enabled', async () => {
  const doc = '<div>\n<style>\n.a{color:red;margin:0}\n</style>\n<script>\nconst x={a:1}\n</script>\n</div>\n';
  const disabled = await formatEmbeddedWithPrettier(doc, prettierConfig(false), REPO_ROOT);
  assert.equal(disabled, doc);

  const logs: string[] = [];
  const formatted = await formatEmbeddedWithPrettier(doc, prettierConfig(true), REPO_ROOT, (m) => logs.push(m));
  assert.notEqual(formatted, doc);
  assert.match(formatted, /\.a \{\n  color: red;\n  margin: 0;\n\}/);
  assert.match(formatted, /const x = \{ a: 1 \};/);
  assert.deepEqual(logs, []);
});

test('Prettier skips blocks containing template actions', async () => {
  const doc = '<style>.a { color: {{.Color}}; }</style>\n<script>const x = {{.User}};</script>\n';
  const out = await formatEmbeddedWithPrettier(doc, prettierConfig(true), REPO_ROOT, () => {});
  assert.equal(out, doc);
});

test('Prettier formats multiple action-free blocks and preserves action blocks', async () => {
  const doc = [
    '<div>',
    '<style>.a{color:red}</style>',
    '<style>.b { color: {{.Color}}; }</style>',
    '<script>const x={a:1}</script>',
    '</div>',
    '',
  ].join('\n');
  const logs: string[] = [];
  const once = await formatEmbeddedWithPrettier(doc, prettierConfig(true), REPO_ROOT, (m) => logs.push(m));
  assert.match(once, /\.a \{\n  color: red;\n\}/);
  assert.match(once, /<style>\.b \{ color: \{\{\.Color\}\}; \}<\/style>/);
  assert.match(once, /const x = \{ a: 1 \};/);
  assert.equal(logs.length, 0);
  const twice = await formatEmbeddedWithPrettier(once, prettierConfig(true), REPO_ROOT, (m) => logs.push(m));
  assert.equal(twice, once);
});

test('Prettier failure/missing degrades to unchanged output with a log', async () => {
  const doc = '<style>.a{color:red}</style>\n';
  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-no-prettier-'));
  try {
    const logs: string[] = [];
    const out = await formatEmbeddedWithPrettier(doc, prettierConfig(true), emptyDir, (m) => logs.push(m));
    assert.equal(out, doc);
    assert.ok(logs.some((m) => m.includes('Prettier is not available')));
  } finally {
    fs.rmSync(emptyDir, { recursive: true, force: true });
  }
});
