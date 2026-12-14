import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HelperClient } from '../src/helper/client';
import { DEFAULT_HELPER_BIN, FIXTURE_DIR, SPIKE_ROOT } from '../src/paths';

function offsetToPosition(text: string, offset: number) {
  const lines = text.slice(0, offset).split('\n');
  return { line: lines.length - 1, character: lines[lines.length - 1].length };
}

test('helper handshake, scan, diagnostics, and dot completion', async () => {
  const helper = new HelperClient({ binPath: DEFAULT_HELPER_BIN, cwd: SPIKE_ROOT, log: () => {} });
  try {
    const init = await helper.initialize();
    assert.equal(init.protocolVersion, '0.1.0');
    assert.equal(init.capabilities.parseTemplate, true);
    assert.equal(init.capabilities.completeAction, true);

    const file = path.join(FIXTURE_DIR, 'page.gotmpl');
    const text = fs.readFileSync(file, 'utf8');
    const uri = pathToFileURL(file).href;
    const parsed = await helper.parseTemplate({ uri, text });
    assert.ok(parsed.actions.length >= 15);
    assert.equal(parsed.diagnostics.length, 0);
    const userDot = parsed.actions.find((a) => a.raw === '{{.User.}}');
    assert.ok(userDot, 'fixture should contain {{.User.}}');

    const off = text.indexOf('.User.}}') + '.User.'.length;
    const completed = await helper.completeAction({ uri, text, position: offsetToPosition(text, off) });
    assert.equal(completed.status, 'ok');
    assert.match(completed.dotType ?? '', /User/);
    assert.deepEqual(completed.items.map((i) => i.label), ['Email', 'Name', 'Role']);
    assert.ok(completed.items.every((i) => i.kind === 'field' && i.detail === 'string' && i.location));
    assert.ok(completed.replacement);
    assert.deepEqual(completed.replacement.start, offsetToPosition(text, off));

    // Incomplete action: tolerant span and one diagnostic.
    const broken = '<h1>{{.User.';
    const brokenParsed = await helper.parseTemplate({ uri, text: broken });
    assert.equal(brokenParsed.actions.length, 1);
    assert.equal(brokenParsed.actions[0].terminated, false);
    assert.equal(brokenParsed.diagnostics.length, 1);
    assert.equal(brokenParsed.diagnostics[0].code, 'template/parse');

    // Outside an action: explicitly not-in-action.
    const outside = await helper.completeAction({ uri, text, position: { line: 0, character: 0 } });
    assert.equal(outside.status, 'not-in-action');
    assert.deepEqual(outside.items, []);
  } finally {
    await helper.dispose();
  }
});

test('helper client degrades cleanly when binary is missing', async () => {
  const helper = new HelperClient({
    binPath: path.join(SPIKE_ROOT, 'does-not-exist', 'helper'),
    cwd: SPIKE_ROOT,
    requestTimeoutMs: 2000,
    log: () => {},
  });
  await assert.rejects(() => helper.initialize());
  await helper.dispose();
});
