import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HelperClient } from '../src/helper/client';

function stubClient(dir: string, source: (logPath: string) => string, timeoutMs = 2000): HelperClient {
  const stubPath = path.join(dir, 'helper.mjs');
  fs.writeFileSync(stubPath, source(path.join(dir, 'lifecycle.log')), { mode: 0o755 });
  fs.chmodSync(stubPath, 0o755);
  return new HelperClient({ binPath: stubPath, cwd: dir, requestTimeoutMs: timeoutMs, log: () => {} });
}

async function waitForLines(logPath: string, prefix: string, count: number): Promise<string[]> {
  let lines: string[] = [];
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    lines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n') : [];
    if (lines.filter((line) => line.startsWith(prefix)).length >= count) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return lines;
}

test('helper client restarts a stuck helper after a request timeout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-helper-timeout-'));
  const helper = stubClient(
    dir,
    (logPath) => `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';

const logPath = ${JSON.stringify(logPath)};
fs.appendFileSync(logPath, \`start \${process.pid}\\n\`);
process.on('SIGTERM', () => {
  fs.appendFileSync(logPath, \`exit \${process.pid}\\n\`);
  process.exit(0);
});
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let stuck = false;
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  const respond = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }) + '\\n');
  if (req.method === 'initialize') {
    respond({ protocolVersion: '0.3.0', helperVersion: 'stub', capabilities: {} });
  } else if (req.method === 'parseTemplate') {
    if (!stuck) respond({ actions: [], diagnostics: [] });
  } else if (req.method === 'completeAction') {
    stuck = true;
  } else if (req.method === 'shutdown') {
    respond(null);
  }
});
`,
    200,
  );
  try {
    const init = await helper.initialize();
    assert.equal(init.protocolVersion, '0.3.0');
    const uri = pathToFileURL(path.join(dir, 'page.gotmpl')).href;
    const complete = helper.completeAction({ uri, text: '{{.User.}}', position: { line: 0, character: 7 } });
    await new Promise((resolve) => setTimeout(resolve, 25));
    const queued = helper.parseTemplate({ uri, text: '<h1>{{.Title}}</h1>' });
    await assert.rejects(() => complete, /timed out after 200ms/);
    await assert.rejects(() => queued, /helper unavailable: helper request completeAction timed out after 200ms; restarting helper/);
    const parsed = await helper.parseTemplate({ uri, text: '<h1>{{.Title}}</h1>' });
    assert.deepEqual(parsed.actions, []);
    const lines = await waitForLines(path.join(dir, 'lifecycle.log'), 'start ', 2);
    assert.equal(lines.filter((line) => line.startsWith('start ')).length, 2);
  } finally {
    await helper.dispose();
    if (process.platform !== 'win32') {
      await waitForLines(path.join(dir, 'lifecycle.log'), 'exit ', 2);
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('helper client terminates processes after failed initialization', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-helper-init-'));
  const logPath = path.join(dir, 'lifecycle.log');
  const helper = stubClient(
    dir,
    () => `#!/usr/bin/env node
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
`,
  );
  try {
    for (let i = 0; i < 2; i++) {
      await assert.rejects(() => helper.initialize(), /helper protocol mismatch/);
    }
    if (process.platform !== 'win32') {
      const lines = await waitForLines(logPath, 'exit ', 2);
      assert.equal(lines.filter((line) => line.startsWith('exit ')).length, 2);
    }
    const lines = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').trim().split('\n') : [];
    assert.equal(lines.filter((line) => line.startsWith('start ')).length, 2);
  } finally {
    await helper.dispose();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
