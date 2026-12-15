import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LspTestClient } from '../packages/language-server/test/helpers/lspClient';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(root, 'dist');
const tarballs = fs.readdirSync(distDir).filter((name) => name.endsWith('.tgz'));
const tarball = tarballs.find((name) => name.startsWith('gohtml-language-server-'));
if (!tarball) throw new Error('no preview tarball in dist/; run npm run pack:preview first');
const platformLabel = `${process.platform}-${process.arch}`;
const platformTarball = tarballs.find((name) => name.startsWith(`gohtml-helper-${platformLabel}-`));
if (!platformTarball) throw new Error(`no optional platform helper tarball for ${platformLabel} in dist/`);
const tarballPath = path.join(distDir, tarball);
const platformTarballPath = path.join(distDir, platformTarball);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const npmShell = process.platform === 'win32';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-pack-verify-'));
try {
  fs.writeFileSync(path.join(temp, 'package.json'), JSON.stringify({ name: 'pack-verify', private: true }));
  execFileSync(npm, ['install', '--no-audit', '--no-fund', tarballPath, platformTarballPath], { cwd: temp, stdio: 'pipe', shell: npmShell });
  const installedRoot = path.join(temp, 'node_modules', '@gohtml', 'language-server');
  const cli = path.join(installedRoot, 'dist', 'cli.js');
  const exe = process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
  const packagedHelper = path.join(installedRoot, 'bin', platformLabel, exe);
  const optionalHelper = path.join(temp, 'node_modules', '@gohtml', `helper-${platformLabel}`, 'bin', exe);
  if (!fs.existsSync(cli)) throw new Error('installed tarball is missing dist/cli.js');
  if (!fs.existsSync(packagedHelper)) throw new Error('installed tarball is missing the packaged helper binary');
  if (!fs.existsSync(optionalHelper)) throw new Error('installed optional platform package is missing its helper binary');
  const installedLicense = path.join(installedRoot, 'LICENSE');
  if (!fs.existsSync(installedLicense)) throw new Error('installed tarball is missing LICENSE');
  if (!fs.readFileSync(installedLicense).equals(fs.readFileSync(path.join(root, 'LICENSE')))) {
    throw new Error('installed tarball LICENSE differs from repository LICENSE');
  }
  const serverManifest = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8'));
  if (!serverManifest.optionalDependencies || Object.keys(serverManifest.optionalDependencies).length !== 6) {
    throw new Error('language-server package.json is missing optionalDependencies platform metadata');
  }
  // Exercise optional platform package discovery by removing the bundled copy.
  fs.rmSync(path.join(installedRoot, 'bin'), { recursive: true, force: true });
  const version = execFileSync(process.execPath, [cli, '--version'], { cwd: temp, encoding: 'utf8' }).trim();
  const expectedVersion = `gohtml-lsp ${serverManifest.version}`;
  if (version !== expectedVersion) throw new Error(`unexpected version output: ${version} (expected ${expectedVersion})`);

  const env = { ...process.env } as NodeJS.ProcessEnv;
  delete env.GOHTML_HELPER_BIN;
  const client = new LspTestClient({ serverEntry: cli, cwd: temp, env });
  const fixture = path.join(root, 'fixtures', 'phase1');
  const page = path.join(fixture, 'page.gotmpl');
  const uri = pathToFileURL(page).href;
  const text = fs.readFileSync(page, 'utf8');
  const idx = text.indexOf('.User.}}');
  const off = idx + '.User.'.length;
  const linesBefore = text.slice(0, off).split('\n');
  const position = { line: linesBefore.length - 1, character: linesBefore[linesBefore.length - 1].length };
  try {
    const init = await client.start(fixture);
    if (init.capabilities.positionEncoding !== 'utf-16') throw new Error('server did not negotiate UTF-16');
    client.didOpen(uri, 'gotmpl', text);
    const start = Date.now();
    let labels: string[] = [];
    while (Date.now() - start < 15_000) {
      const items = await client.completion(uri, position, 5000);
      labels = items.map((item) => item.label);
      if (labels.includes('Email')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!labels.includes('Email')) throw new Error(`packaged server did not return semantic completion: ${JSON.stringify(labels)}`);
    console.log(JSON.stringify({ packVerify: 'ok', version, packagedHelper: path.relative(installedRoot, packagedHelper), optionalHelper: path.relative(temp, optionalHelper), labels }));
  } finally {
    await client.dispose();
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
