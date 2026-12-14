import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_HELPER_REQUEST_TIMEOUT_MS, HelperClient } from '../src/helper/client';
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

    // Cursor between the opening braces is inside the span but before content.
    const beforeContent = await helper.completeAction({ uri, text: '{{.User.}}', position: { line: 0, character: 1 } });
    assert.equal(beforeContent.status, 'unsupported');
    assert.deepEqual(beforeContent.items, []);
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

test('default helper timeout covers documented corpus first-completion loads', () => {
  assert.ok(DEFAULT_HELPER_REQUEST_TIMEOUT_MS >= 60_000);
});

test('helper client terminates processes after failed initialization', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-helper-init-'));
  const stubPath = path.join(dir, 'helper.mjs');
  const logPath = path.join(dir, 'lifecycle.log');
  const stub = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';

const logPath = ${JSON.stringify(logPath)};
fs.appendFileSync(logPath, \`start \${process.pid}\\n\`);
process.on('SIGTERM', () => {
  fs.appendFileSync(logPath, \`exit \${process.pid}\\n\`);
  process.exit(0);
});
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const respond = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
  if (req.method === 'initialize') {
    respond({ protocolVersion: '9.9.9', helperVersion: 'stub', capabilities: {} });
  } else if (req.method === 'shutdown') {
    respond(null);
  }
});
`;
  fs.writeFileSync(stubPath, stub, { mode: 0o755 });
  fs.chmodSync(stubPath, 0o755);
  const helper = new HelperClient({
    binPath: stubPath,
    cwd: dir,
    requestTimeoutMs: 2000,
    log: () => {},
  });
  try {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(() => helper.initialize(), /helper protocol mismatch/);
    }
    let lines: string[] = [];
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      lines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n') : [];
      if (lines.filter((line) => line.startsWith('exit ')).length === 2) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(lines.filter((line) => line.startsWith('start ')).length, 2);
    assert.equal(lines.filter((line) => line.startsWith('exit ')).length, 2);
  } finally {
    await helper.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('helper client restarts the helper after a request times out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-helper-stub-'));
  const stubPath = path.join(dir, 'helper.mjs');
  const logPath = path.join(dir, 'starts.log');
  const stub = `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';

fs.appendFileSync(${JSON.stringify(logPath)}, \`start \${process.pid}\\n\`);
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let stuck = false;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const respond = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
  if (req.method === 'initialize') {
    respond({ protocolVersion: '0.1.0', helperVersion: 'stub', capabilities: { parseTemplate: true, completeAction: true } });
  } else if (req.method === 'parseTemplate') {
    if (!stuck) respond({ actions: [], diagnostics: [] });
  } else if (req.method === 'completeAction') {
    // Deliberately never respond, simulating a stuck sequential package load.
    stuck = true;
  } else if (req.method === 'shutdown') {
    respond(null);
  }
});
`;
  fs.writeFileSync(stubPath, stub, { mode: 0o755 });
  fs.chmodSync(stubPath, 0o755);
  const helper = new HelperClient({
    binPath: stubPath,
    cwd: dir,
    requestTimeoutMs: 200,
    log: () => {},
  });
  try {
    const init = await helper.initialize();
    assert.equal(init.helperVersion, 'stub');
    const uri = pathToFileURL(path.join(dir, 'page.gotmpl')).href;
    const complete = helper.completeAction({ uri, text: '{{.User.}}', position: { line: 0, character: 7 } });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const queued = helper.parseTemplate({ uri, text: '<h1>{{.Title}}</h1>' });
    await assert.rejects(() => complete, /timed out after 200ms/);
    await assert.rejects(() => queued, /helper unavailable: helper request completeAction timed out after 200ms; restarting helper/);
    // The timed-out child was killed and the next request starts a fresh helper.
    const parsed = await helper.parseTemplate({ uri, text: '<h1>{{.Title}}</h1>' });
    assert.deepEqual(parsed.actions, []);
    const starts = fs.readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(starts.length, 2);
  } finally {
    await helper.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
