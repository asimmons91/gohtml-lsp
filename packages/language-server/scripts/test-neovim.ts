import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(packageRoot, '..', '..');
const luaScript = path.join(packageRoot, 'test', 'neovim', 'phase1_spec.lua');
const serverEntry = path.join(packageRoot, 'dist', 'cli.js');
const helperBin = path.join(repoRoot, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');
const fixtureDir = path.join(repoRoot, 'fixtures', 'phase1');
const nvimRuntime = path.join(repoRoot, 'packages', 'nvim');

function makeTempHtmlProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-html-'));
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/phase1html\n\ngo 1.25.0\n');
  fs.writeFileSync(
    path.join(dir, 'main.go'),
    `package main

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
	tmpl := template.Must(template.ParseFiles("page.html", "bad.gotmpl", "format.gotmpl"))
	_ = tmpl.ExecuteTemplate(os.Stdout, "page.html", PageData{})
}
`,
  );
  fs.writeFileSync(
    path.join(dir, '.gohtml-lsp.json'),
    JSON.stringify({
      templateExtensions: ['.gotmpl', '.html'],
      format: { enabled: true, tabWidth: 2 },
      diagnostics: { undefined: 'error' },
    }),
  );
  fs.writeFileSync(path.join(dir, 'page.html'), '<p>{{.User.}}</p>\n');
  fs.writeFileSync(path.join(dir, 'bad.gotmpl'), '<div>{{template "missing" .}}</div>\n');
  fs.writeFileSync(path.join(dir, 'format.gotmpl'), '<div>\n<p>{{.Title}}</p>\n</div>\n');
  return dir;
}

function makeTempNoHtmlProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-nohtml-'));
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/phase1nohtml\n\ngo 1.25.0\n');
  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), JSON.stringify({ templateExtensions: ['.gotmpl'] }));
  fs.writeFileSync(path.join(dir, 'page.html'), '<p>{{.User.}}</p>\n');
  return dir;
}

function makeTempCustomDelimProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase2-delims-'));
  fs.writeFileSync(path.join(dir, 'go.mod'), 'module example.com/phase2delims\n\ngo 1.25.0\n');
  fs.writeFileSync(
    path.join(dir, 'main.go'),
    `package main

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
  );
  fs.writeFileSync(
    path.join(dir, '.gohtml-lsp.json'),
    JSON.stringify({ delimiters: { left: '[[', right: ']]' } }),
  );
  fs.writeFileSync(path.join(dir, 'page.gotmpl'), '<div>\n[[with .User]]<span>[[.Name]]</span>[[end]]\n</div>\n');
  return dir;
}

function makeTempOrphanProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase2-orphan-'));
  fs.writeFileSync(path.join(dir, 'page.gotmpl'), '<p>{{.Title}}</p>\n');
  return dir;
}

function makeTempBadDelimProject(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase2-baddelims-'));
  fs.writeFileSync(path.join(dir, '.gohtml-lsp.json'), JSON.stringify({ delimiters: { left: '[[', right: '[[' } }));
  return dir;
}

function removeTempDir(dir: string): void {
  // On Windows, child server/helper processes can briefly keep temp project
  // directories locked after Neovim exits, causing EPERM during cleanup.
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

const htmlProjectDir = makeTempHtmlProject();
const noHtmlProjectDir = makeTempNoHtmlProject();
const customDelimProjectDir = makeTempCustomDelimProject();
const orphanProjectDir = makeTempOrphanProject();
const badDelimProjectDir = makeTempBadDelimProject();
const resultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-phase1-result-'));
const resultFile = path.join(resultDir, 'result.json');

function run(): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('nvim', ['--headless', '-u', 'NONE', '-n', '-l', luaScript], {
      cwd: repoRoot,
      env: {
        ...process.env,
        GOHTML_NODE: process.execPath,
        GOHTML_SERVER_ENTRY: serverEntry,
        GOHTML_HELPER_BIN: helperBin,
        GOHTML_FIXTURE_DIR: fixtureDir,
        GOHTML_HTML_PROJECT_DIR: htmlProjectDir,
        GOHTML_NO_HTML_PROJECT_DIR: noHtmlProjectDir,
        GOHTML_CUSTOM_DELIM_PROJECT_DIR: customDelimProjectDir,
        GOHTML_ORPHAN_PROJECT_DIR: orphanProjectDir,
        GOHTML_BAD_DELIM_PROJECT_DIR: badDelimProjectDir,
        GOHTML_RUNTIME: nvimRuntime,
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
      resolve({ code: 124, stdout, stderr: stderr + '\nneovim test timed out after 120s' });
    }, 120_000);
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

let failed = false;
try {
  const result = await run();
  if (result.stdout.trim()) console.log(result.stdout.trim());
  if (result.stderr.trim()) console.error(result.stderr.trim());
  if (result.code !== 0) {
    console.error(`neovim Phase 1 test failed with exit code ${result.code}`);
    failed = true;
  } else if (!fs.existsSync(resultFile)) {
    console.error('neovim test exited 0 but produced no result file');
    failed = true;
  } else {
    const summary = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    if (summary.encoding !== 'utf-16' || !summary.action || !summary.action.includes('Email') || !summary.phase2) {
      console.error('unexpected neovim summary: ' + JSON.stringify(summary).slice(0, 1000));
      failed = true;
    } else {
      console.log('Neovim Phase 1 integration test passed.');
    }
  }
} finally {
  removeTempDir(htmlProjectDir);
  removeTempDir(noHtmlProjectDir);
  removeTempDir(customDelimProjectDir);
  removeTempDir(orphanProjectDir);
  removeTempDir(badDelimProjectDir);
  removeTempDir(resultDir);
}
if (failed) process.exit(1);
