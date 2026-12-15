#!/usr/bin/env node
// Cross-compiles the Go helper into optional platform packages.
// Usage: node scripts/build-platform-packages.mjs [--all] [--host]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const all = process.argv.includes('--all');
const TARGETS = [
  { platform: 'linux', arch: 'x64', goos: 'linux', goarch: 'amd64' },
  { platform: 'linux', arch: 'arm64', goos: 'linux', goarch: 'arm64' },
  { platform: 'darwin', arch: 'x64', goos: 'darwin', goarch: 'amd64' },
  { platform: 'darwin', arch: 'arm64', goos: 'darwin', goarch: 'arm64' },
  { platform: 'win32', arch: 'x64', goos: 'windows', goarch: 'amd64' },
  { platform: 'win32', arch: 'arm64', goos: 'windows', goarch: 'arm64' },
];
const targets = all ? TARGETS : TARGETS.filter((t) => t.platform === process.platform && t.arch === process.arch);
if (targets.length === 0) {
  console.error(`unsupported host platform ${process.platform}-${process.arch}`);
  process.exit(0);
}
for (const target of targets) {
  const label = `${target.platform}-${target.arch}`;
  const pkgDir = path.join(root, 'packages', `platform-${label}`);
  const exe = target.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
  const binDir = path.join(pkgDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const out = path.join(binDir, exe);
  execFileSync('go', ['build', '-trimpath', '-o', out, './cmd/gohtml-go-helper'], {
    cwd: path.join(root, 'gohelper'),
    env: { ...process.env, GOOS: target.goos, GOARCH: target.goarch, CGO_ENABLED: '0' },
    stdio: 'pipe',
  });
  if (!out.endsWith('.exe')) fs.chmodSync(out, 0o755);
  console.log(`built ${path.relative(root, out)}`);
}
