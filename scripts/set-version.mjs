#!/usr/bin/env node
// Updates all workspace/package manifests and the npm lockfile to a release version.
// Usage: node scripts/set-version.mjs <X.Y.Z[-rc.N]>
import path from 'node:path';
import {
  ROOT,
  TARGETS,
  manifestPaths,
  platformPackageDir,
  readJson,
  validateVersion,
  writeJson,
} from './release-lib.mjs';

const version = process.argv[2];
if (!version) {
  console.error('usage: node scripts/set-version.mjs <X.Y.Z[-rc.N]>');
  process.exit(1);
}
validateVersion(version);

const paths = manifestPaths();
const updated = [];
const write = (file, value) => {
  writeJson(file, value);
  updated.push(path.relative(ROOT, file));
};

const root = readJson(paths.root);
root.version = version;
write(paths.root, root);

const protocol = readJson(paths.protocol);
protocol.version = version;
write(paths.protocol, protocol);

const server = readJson(paths.server);
server.version = version;
server.optionalDependencies ??= {};
for (const target of TARGETS) {
  server.optionalDependencies[`@gohtml/helper-${target.label}`] = version;
}
write(paths.server, server);

const vscode = readJson(paths.vscode);
vscode.version = version;
write(paths.vscode, vscode);

for (const target of TARGETS) {
  const file = path.join(platformPackageDir(target.label), 'package.json');
  const manifest = readJson(file);
  manifest.version = version;
  write(file, manifest);
}

const lock = readJson(paths.lock);
lock.version = version;
lock.packages ??= {};
lock.packages[''] ??= {};
lock.packages[''].version = version;
if (lock.packages['packages/protocol']) lock.packages['packages/protocol'].version = version;
if (lock.packages['packages/vscode']) lock.packages['packages/vscode'].version = version;
if (lock.packages['packages/language-server']) {
  lock.packages['packages/language-server'].version = version;
  lock.packages['packages/language-server'].optionalDependencies ??= {};
  for (const target of TARGETS) {
    lock.packages['packages/language-server'].optionalDependencies[`@gohtml/helper-${target.label}`] = version;
  }
}
for (const target of TARGETS) {
  const key = `packages/platform-${target.label}`;
  if (lock.packages[key]) lock.packages[key].version = version;
}
write(paths.lock, lock);

console.log(`set release version ${version} in:\n${updated.map((file) => `- ${file}`).join('\n')}`);
