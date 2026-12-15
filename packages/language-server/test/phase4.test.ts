import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractEmbeddedPlugin, listEmbeddedPluginFiles, readEmbeddedPluginFile } from '../src/runtime';
import { REPO_ROOT } from '../src/paths';

test('Phase 4 embedded plugin extraction is fresh, idempotent, conflict-safe, and forceable', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase4-plugin-'));
  try {
    const files = listEmbeddedPluginFiles();
    assert.ok(files.includes('plugin/gohtml.lua'));
    assert.ok(files.includes('lua/gohtml/init.lua'));
    assert.ok(files.includes('lua/gohtml_lsp/health.lua'));
    assert.ok(files.includes('LICENSE'));

    const first = extractEmbeddedPlugin(dir);
    assert.equal(first.extracted.length, files.length);
    assert.equal(first.unchanged.length, 0);
    for (const relative of files) {
      assert.ok(fs.readFileSync(path.join(dir, relative)).equals(readEmbeddedPluginFile(relative)));
    }
    assert.ok(
      fs.readFileSync(path.join(dir, 'LICENSE')).equals(fs.readFileSync(path.join(REPO_ROOT, 'LICENSE'))),
      'extracted plugin LICENSE must match the repository LICENSE',
    );

    const second = extractEmbeddedPlugin(dir);
    assert.equal(second.extracted.length, 0);
    assert.equal(second.unchanged.length, files.length);

    const conflict = path.join(dir, 'plugin', 'gohtml.lua');
    fs.appendFileSync(conflict, '\n-- local edit\n');
    assert.throws(() => extractEmbeddedPlugin(dir), /differing files.*--force/s);
    const forced = extractEmbeddedPlugin(dir, true);
    assert.ok(forced.extracted.includes('plugin/gohtml.lua'));
    assert.ok(fs.readFileSync(conflict).equals(readEmbeddedPluginFile('plugin/gohtml.lua')));

    const fileTarget = path.join(dir, 'not-a-directory');
    fs.writeFileSync(fileTarget, 'x');
    assert.throws(() => extractEmbeddedPlugin(fileTarget), /not a directory/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
