import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURE_DIR, SERVER_ENTRY, SPIKE_ROOT } from '../src/paths';

const luaScript = path.join(SPIKE_ROOT, 'test', 'neovim', 'phase0_spec.lua');
const resultFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-neovim-')), 'result.json');

function run(): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('nvim', ['--headless', '-u', 'NONE', '-n', '-l', luaScript], {
      cwd: SPIKE_ROOT,
      env: {
        ...process.env,
        GOHTML_NODE: process.execPath,
        GOHTML_SPIKE_DIR: SPIKE_ROOT,
        GOHTML_FIXTURE_DIR: FIXTURE_DIR,
        GOHTML_SERVER_ENTRY: SERVER_ENTRY,
        GOHTML_RESULT_FILE: resultFile,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (process.env.GOHTML_LSP_TEST_VERBOSE) process.stderr.write(`[neovim] ${chunk}`);
    });
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: 124, stdout, stderr: stderr + '\nneovim test timed out after 90s' });
    }, 90_000);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr + '\n' + String(error) });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const result = await run();
if (result.stdout.trim()) console.log(result.stdout.trim());
if (result.stderr.trim()) console.error(result.stderr.trim());
if (result.code !== 0) {
  console.error(`neovim test failed with exit code ${result.code}`);
  process.exit(result.code ?? 1);
}
if (!fs.existsSync(resultFile)) {
  console.error('neovim test exited 0 but produced no result file');
  process.exit(1);
}
const summary = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
if (summary.encoding !== 'utf-16') {
  console.error(`unexpected encoding: ${summary.encoding}`);
  process.exit(1);
}
if (!Array.isArray(summary.action) || !summary.action.includes('Email')) {
  console.error('action completion summary missing Email');
  process.exit(1);
}
console.log('Neovim Phase 0 integration test passed.');
