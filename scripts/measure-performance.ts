// Measures scoped readiness and server RSS on representative small and large
// TypeScript-in-template projects. Linux reads /proc for child RSS; other
// platforms report null RSS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LspTestClient } from '../packages/language-server/test/helpers/lspClient';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(ROOT, 'packages', 'language-server', 'dist', 'cli.js');
const HELPER_BIN = path.join(ROOT, 'gohelper', 'bin', process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper');

function rssMB(pid?: number): number | null {
  if (!pid) return null;
  try {
    const status = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const match = /VmRSS:\s+(\d+) kB/.exec(status);
    return match ? Math.round((Number(match[1]) / 1024) * 10) / 10 : null;
  } catch {
    return null;
  }
}

const READY_BUDGET_MS = 5000;
const RSS_BUDGET_MB: Record<string, number> = { 'typical-ts': 500, 'large-ts-blocks': 1000 };

async function measure(name: string, files: Record<string, string>, needle: string, wanted: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-measure-'));
  const allFiles = { 'go.mod': 'module example.com/measure\n\ngo 1.25.0\n', ...files };
  for (const [file, content] of Object.entries(allFiles)) {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const client = new LspTestClient({
    serverEntry: SERVER_ENTRY,
    cwd: ROOT,
    env: { GOHTML_HELPER_BIN: HELPER_BIN },
    capabilities: { textDocument: { diagnostic: { dynamicRegistration: false } } },
  });
  const started = performance.now();
  try {
    const init = await client.start(dir);
    const file = path.join(dir, 'page.gotmpl');
    const uri = pathToFileURL(file).href;
    const text = fs.readFileSync(file, 'utf8');
    client.didOpen(uri, 'gotmpl', text);
    const idx = text.indexOf(needle) + needle.length;
    const lines = text.slice(0, idx).split('\n');
    const position = { line: lines.length - 1, character: lines[lines.length - 1].length };
    let readyMs: number | null = null;
    let labels: string[] = [];
    while (performance.now() - started < 20_000) {
      const items = await client.completion(uri, position, 5000);
      labels = items.map((item) => item.label);
      if (wanted.every((label) => labels.includes(label))) {
        readyMs = Math.round(performance.now() - started);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const measuredRssMB = rssMB(client.pid);
    console.log(
      JSON.stringify({
        name,
        readyMs,
        rssMB: measuredRssMB,
        labels: labels.slice(0, 6),
        diagnosticProvider: Boolean(init.capabilities.diagnosticProvider),
      }),
    );
    if (readyMs === null || readyMs > READY_BUDGET_MS) {
      throw new Error(`${name}: semantic readiness ${String(readyMs)}ms exceeds ${READY_BUDGET_MS}ms budget`);
    }
    const rssBudget = RSS_BUDGET_MB[name];
    if (measuredRssMB !== null && typeof rssBudget === 'number' && measuredRssMB > rssBudget) {
      throw new Error(`${name}: RSS ${measuredRssMB}MB exceeds ${rssBudget}MB budget`);
    }
  } finally {
    await client.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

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
const utilTs =
  'export const value = 1;\n' +
  Array.from({ length: 200 }, (_, i) => `export function fn${i}(x: string): string { return x + "${i}"; }`).join('\n') +
  '\n';

await measure(
  'typical-ts',
  {
    'main.go': mainGo,
    'util.ts': utilTs,
    'page.gotmpl': '<script>\nimport { fn1 } from "./util";\nconsole.log(fn1("x"));\n</script>\n<p>{{.Title}}</p>\n',
  },
  '<p>{{.',
  ['Title'],
);
const scriptBlocks = Array.from({ length: 120 }, (_, i) => `<script>\nconst v${i} = ${i};\nconsole.log(v${i});\n</script>\n`).join('');
await measure(
  'large-ts-blocks',
  {
    'main.go': mainGo,
    'util.ts': utilTs,
    'page.gotmpl': `${scriptBlocks}<p>{{.Title}}</p>\n`,
  },
  '<p>{{.',
  ['Title'],
);
