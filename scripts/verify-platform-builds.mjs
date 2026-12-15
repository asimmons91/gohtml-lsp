#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const targets = ['linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64', 'win32-x64', 'win32-arm64'];
for (const label of targets) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'packages', `platform-${label}`, 'package.json'), 'utf8'));
  if (manifest.name !== `@gohtml/helper-${label}`) throw new Error(`bad platform manifest name for ${label}`);
  if (!Array.isArray(manifest.os) || manifest.os.length !== 1 || !Array.isArray(manifest.cpu) || manifest.cpu.length !== 1) {
    throw new Error(`platform manifest ${label} missing os/cpu metadata`);
  }
  const exe = label.startsWith('win32-') ? 'gohtml-go-helper.exe' : 'gohtml-go-helper';
  const bin = path.join(root, 'packages', `platform-${label}`, 'bin', exe);
  if (!fs.existsSync(bin) || fs.statSync(bin).size === 0) throw new Error(`missing helper binary for ${label}: ${bin}`);
}
const server = JSON.parse(fs.readFileSync(path.join(root, 'packages', 'language-server', 'package.json'), 'utf8'));
for (const label of targets) {
  if (!server.optionalDependencies?.[`@gohtml/helper-${label}`]) {
    throw new Error(`language-server missing optional dependency for ${label}`);
  }
}
console.log('verified all six platform helper packages and metadata');
