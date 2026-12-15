import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const TARGETS = [
  { platform: 'linux', arch: 'x64', label: 'linux-x64', goos: 'linux', goarch: 'amd64', exe: 'gohtml-go-helper' },
  { platform: 'linux', arch: 'arm64', label: 'linux-arm64', goos: 'linux', goarch: 'arm64', exe: 'gohtml-go-helper' },
  { platform: 'darwin', arch: 'x64', label: 'darwin-x64', goos: 'darwin', goarch: 'amd64', exe: 'gohtml-go-helper' },
  { platform: 'darwin', arch: 'arm64', label: 'darwin-arm64', goos: 'darwin', goarch: 'arm64', exe: 'gohtml-go-helper' },
  { platform: 'win32', arch: 'x64', label: 'win32-x64', goos: 'windows', goarch: 'amd64', exe: 'gohtml-go-helper.exe' },
  { platform: 'win32', arch: 'arm64', label: 'win32-arm64', goos: 'windows', goarch: 'arm64', exe: 'gohtml-go-helper.exe' },
];

export const SERVER_PACKAGE_DIR = path.join(ROOT, 'packages', 'language-server');
export const PROTOCOL_PACKAGE_DIR = path.join(ROOT, 'packages', 'protocol');
export const VSCODE_PACKAGE_DIR = path.join(ROOT, 'packages', 'vscode');
export const EXTENSION_PUBLISHER = 'asimmons91';
export const EXTENSION_NAME = 'gohtml-lsp';
export const EXTENSION_ID = `${EXTENSION_PUBLISHER}.${EXTENSION_NAME}`;
export const VSCODE_ENGINE = '^1.91.0';
export const VSCODE_MIN_VERSION = '1.91.0';
export const VSCODE_TEST_STABLE_VERSION = '1.148.0';

const NUM = '(?:0|[1-9]\\d*)';
const VERSION_RE = new RegExp(`^${NUM}\\.${NUM}\\.${NUM}(?:-rc\\.${NUM})?$`);
const TAG_RE = new RegExp(`^v(${NUM}\\.${NUM}\\.${NUM})(?:-rc\\.(${NUM}))?$`);

export function toRepoRelative(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

export function validateVersion(version) {
  if (typeof version !== 'string' || !VERSION_RE.test(version)) {
    throw new Error(`invalid release version "${version}"; expected X.Y.Z or X.Y.Z-rc.N`);
  }
  return version;
}

export function parseReleaseTag(tag) {
  if (typeof tag !== 'string') throw new Error('release tag must be a string');
  const match = TAG_RE.exec(tag);
  if (!match) {
    throw new Error(`invalid release tag "${tag}"; expected vX.Y.Z or vX.Y.Z-rc.N`);
  }
  return {
    tag,
    version: match[1] + (match[2] !== undefined ? `-rc.${match[2]}` : ''),
    prerelease: match[2] !== undefined,
    rc: match[2] !== undefined ? Number(match[2]) : null,
  };
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

export function getReleaseVersion() {
  return validateVersion(readJson(path.join(SERVER_PACKAGE_DIR, 'package.json')).version);
}

export function expectedReleaseAssets(version) {
  validateVersion(version);
  const tarballs = [
    `gohtml-language-server-${version}.tgz`,
    ...TARGETS.map((target) => `gohtml-helper-${target.label}-${version}.tgz`),
  ];
  return {
    tarballs,
    serverTarball: tarballs[0],
    platformTarballs: tarballs.slice(1),
    sbom: `gohtml-lsp-${version}.cdx.json`,
    notices: 'THIRD_PARTY_NOTICES.md',
    checksums: 'SHA256SUMS',
    releaseNotes: 'RELEASE_NOTES.md',
    uploadable: [...tarballs, `gohtml-lsp-${version}.cdx.json`, 'THIRD_PARTY_NOTICES.md', 'SHA256SUMS'],
    checksummed: [...tarballs, `gohtml-lsp-${version}.cdx.json`, 'THIRD_PARTY_NOTICES.md'],
  };
}

export function binaryExecutableName(version, targetOrLabel) {
  validateVersion(version);
  const target = typeof targetOrLabel === 'string'
    ? TARGETS.find((candidate) => candidate.label === targetOrLabel)
    : targetOrLabel;
  if (!target) throw new Error(`unsupported target label: ${String(targetOrLabel)}`);
  const suffix = target.platform === 'win32' ? '.exe' : '';
  return `gohtml-lsp-${version}-${target.label}${suffix}`;
}

export function vscodeVsixName(version, targetOrLabel) {
  validateVersion(version);
  const target = typeof targetOrLabel === 'string'
    ? TARGETS.find((candidate) => candidate.label === targetOrLabel)
    : targetOrLabel;
  if (!target) throw new Error(`unsupported target label: ${String(targetOrLabel)}`);
  return `gohtml-lsp-${version}-vscode-${target.label}.vsix`;
}

export function expectedBinaryReleaseAssets(version) {
  validateVersion(version);
  const executables = TARGETS.map((target) => binaryExecutableName(version, target));
  const vsixs = TARGETS.map((target) => vscodeVsixName(version, target));
  const sbom = `gohtml-lsp-${version}.cdx.json`;
  return {
    executables,
    vsixs,
    sbom,
    notices: 'THIRD_PARTY_NOTICES.md',
    checksums: 'SHA256SUMS',
    releaseNotes: 'RELEASE_NOTES.md',
    uploadable: [...executables, ...vsixs, sbom, 'THIRD_PARTY_NOTICES.md', 'SHA256SUMS'],
    checksummed: [...executables, ...vsixs, sbom, 'THIRD_PARTY_NOTICES.md'],
  };
}

export function platformPackageDir(label) {
  return path.join(ROOT, 'packages', `platform-${label}`);
}

export function manifestPaths() {
  return {
    root: path.join(ROOT, 'package.json'),
    lock: path.join(ROOT, 'package-lock.json'),
    protocol: path.join(PROTOCOL_PACKAGE_DIR, 'package.json'),
    server: path.join(SERVER_PACKAGE_DIR, 'package.json'),
    vscode: path.join(VSCODE_PACKAGE_DIR, 'package.json'),
    platforms: TARGETS.map((target) => ({
      target,
      file: path.join(platformPackageDir(target.label), 'package.json'),
    })),
  };
}

export function validateManifests(expectedVersion = getReleaseVersion()) {
  validateVersion(expectedVersion);
  const errors = [];
  const paths = manifestPaths();
  const checkVersion = (label, actual) => {
    if (actual !== expectedVersion) errors.push(`${label}: expected ${expectedVersion}, found ${String(actual)}`);
  };

  const root = readJson(paths.root);
  const protocol = readJson(paths.protocol);
  const server = readJson(paths.server);
  const vscode = readJson(paths.vscode);
  const lock = readJson(paths.lock);

  checkVersion('package.json', root.version);
  checkVersion('packages/protocol/package.json', protocol.version);
  checkVersion('packages/language-server/package.json', server.version);
  for (const { target, file } of paths.platforms) {
    const manifest = readJson(file);
    checkVersion(`packages/platform-${target.label}/package.json`, manifest.version);
    const expectedName = `@gohtml/helper-${target.label}`;
    if (manifest.name !== expectedName) errors.push(`packages/platform-${target.label}/package.json: expected name ${expectedName}, found ${String(manifest.name)}`);
    if (!Array.isArray(manifest.os) || manifest.os.length !== 1 || manifest.os[0] !== target.platform) {
      errors.push(`packages/platform-${target.label}/package.json: expected os [${target.platform}]`);
    }
    if (!Array.isArray(manifest.cpu) || manifest.cpu.length !== 1 || manifest.cpu[0] !== target.arch) {
      errors.push(`packages/platform-${target.label}/package.json: expected cpu [${target.arch}]`);
    }
    if (manifest.license !== 'MIT') errors.push(`packages/platform-${target.label}/package.json: expected license MIT`);
  }
  if (server.license !== 'MIT') errors.push('packages/language-server/package.json: expected license MIT');
  checkVersion('packages/vscode/package.json', vscode.version);
  if (vscode.name !== EXTENSION_NAME) errors.push(`packages/vscode/package.json: expected name ${EXTENSION_NAME}, found ${String(vscode.name)}`);
  if (vscode.publisher !== EXTENSION_PUBLISHER) errors.push(`packages/vscode/package.json: expected publisher ${EXTENSION_PUBLISHER}, found ${String(vscode.publisher)}`);
  if (vscode.license !== 'MIT') errors.push('packages/vscode/package.json: expected license MIT');
  if (vscode.engines?.vscode !== VSCODE_ENGINE) errors.push(`packages/vscode/package.json: expected engines.vscode ${VSCODE_ENGINE}, found ${String(vscode.engines?.vscode)}`);

  checkVersion('package-lock.json', lock.version);
  checkVersion('package-lock.json packages[""]', lock.packages?.['']?.version);
  checkVersion('package-lock.json packages["packages/protocol"]', lock.packages?.['packages/protocol']?.version);
  checkVersion('package-lock.json packages["packages/language-server"]', lock.packages?.['packages/language-server']?.version);
  checkVersion('package-lock.json packages["packages/vscode"]', lock.packages?.['packages/vscode']?.version);
  for (const target of TARGETS) {
    const key = `packages/platform-${target.label}`;
    checkVersion(`package-lock.json packages["${key}"]`, lock.packages?.[key]?.version);
  }

  for (const target of TARGETS) {
    const depName = `@gohtml/helper-${target.label}`;
    checkVersion(`packages/language-server/package.json optionalDependencies.${depName}`, server.optionalDependencies?.[depName]);
    checkVersion(`package-lock.json packages["packages/language-server"] optionalDependencies.${depName}`, lock.packages?.['packages/language-server']?.optionalDependencies?.[depName]);
  }

  return errors;
}

export function assertManifests(expectedVersion = getReleaseVersion()) {
  const errors = validateManifests(expectedVersion);
  if (errors.length > 0) {
    throw new Error(`release manifest version mismatch:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  }
  return expectedVersion;
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function formatChecksumManifest(entries) {
  return entries
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => `${entry.hash}  ${entry.name}`)
    .join('\n') + '\n';
}

export function parseChecksumManifest(text) {
  const entries = [];
  const errors = [];
  const seen = new Set();
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64}) [ *](.+)$/.exec(line);
    if (!match) {
      errors.push(`malformed checksum line: ${rawLine}`);
      continue;
    }
    const hash = match[1].toLowerCase();
    const name = match[2];
    if (name.includes('/') || name.includes('\\') || name === '.' || name === '..') {
      errors.push(`unsafe checksum path: ${name}`);
      continue;
    }
    if (seen.has(name)) {
      errors.push(`duplicate checksum entry: ${name}`);
      continue;
    }
    seen.add(name);
    entries.push({ hash, name });
  }
  return { entries, errors };
}

export function verifyChecksumManifest(distDir, expectedNames, checksumFile = path.join(distDir, 'SHA256SUMS')) {
  const errors = [];
  if (!fs.existsSync(checksumFile)) {
    return { entries: [], errors: [`missing checksum manifest: ${checksumFile}`] };
  }
  const parsed = parseChecksumManifest(fs.readFileSync(checksumFile, 'utf8'));
  errors.push(...parsed.errors);
  const expected = new Set(expectedNames);
  const present = new Set(parsed.entries.map((entry) => entry.name));
  for (const name of expected) {
    if (!present.has(name)) errors.push(`checksum manifest missing ${name}`);
  }
  for (const entry of parsed.entries) {
    if (!expected.has(entry.name)) {
      errors.push(`checksum manifest has unexpected entry ${entry.name}`);
      continue;
    }
    const file = path.join(distDir, entry.name);
    if (!fs.existsSync(file)) {
      errors.push(`checksummed file missing: ${entry.name}`);
      continue;
    }
    const actual = sha256File(file);
    if (actual !== entry.hash) errors.push(`checksum mismatch for ${entry.name}: expected ${entry.hash}, got ${actual}`);
  }
  return { entries: parsed.entries, errors };
}

export function validateServerPackage(manifest, version, files = []) {
  const errors = [];
  if (manifest?.name !== '@gohtml/language-server') errors.push(`server package name must be @gohtml/language-server, got ${String(manifest?.name)}`);
  if (manifest?.version !== version) errors.push(`server package version must be ${version}, got ${String(manifest?.version)}`);
  if (manifest?.license !== 'MIT') errors.push('server package license must be MIT');
  const binTarget = String(manifest?.bin?.['gohtml-lsp'] ?? '').replace(/^\.\//, '');
  if (binTarget !== 'dist/cli.js') errors.push('server package bin.gohtml-lsp must be dist/cli.js');
  for (const target of TARGETS) {
    const dep = `@gohtml/helper-${target.label}`;
    if (manifest?.optionalDependencies?.[dep] !== version) {
      errors.push(`server package optionalDependencies.${dep} must be ${version}`);
    }
  }
  const allowed = new Set(['LICENSE', 'README.md', 'package.json', 'dist/cli.js']);
  for (const file of files) {
    const normalized = String(file).replace(/\\/g, '/');
    if (normalized === 'bin' || normalized.startsWith('bin/')) {
      errors.push(`server tarball must not bundle platform helper: ${normalized}`);
    }
    if (normalized.endsWith('.map')) errors.push(`server tarball must not contain source maps: ${normalized}`);
    if (/(^|\/)(test|tests|fixtures|corpus|\.corpus|\.git)(\/|$)/.test(normalized)) {
      errors.push(`server tarball contains disallowed path: ${normalized}`);
    }
    if (!allowed.has(normalized)) errors.push(`server tarball contains disallowed file: ${normalized}`);
  }
  for (const required of allowed) {
    if (!files.some((file) => String(file).replace(/\\/g, '/') === required)) {
      errors.push(`server tarball is missing ${required}`);
    }
  }
  return errors;
}

export function validateHelperPackage(manifest, target, version, files = []) {
  const errors = [];
  if (manifest?.name !== `@gohtml/helper-${target.label}`) {
    errors.push(`helper package name must be @gohtml/helper-${target.label}, got ${String(manifest?.name)}`);
  }
  if (manifest?.version !== version) errors.push(`helper package version must be ${version}, got ${String(manifest?.version)}`);
  if (manifest?.license !== 'MIT') errors.push('helper package license must be MIT');
  if (!Array.isArray(manifest?.os) || manifest.os.length !== 1 || manifest.os[0] !== target.platform) {
    errors.push(`helper package os must be [${target.platform}]`);
  }
  if (!Array.isArray(manifest?.cpu) || manifest.cpu.length !== 1 || manifest.cpu[0] !== target.arch) {
    errors.push(`helper package cpu must be [${target.arch}]`);
  }
  const expectedBinary = `bin/${target.exe}`;
  const allowed = new Set([expectedBinary, 'package.json']);
  const normalizedFiles = files.map((file) => String(file).replace(/\\/g, '/'));
  if (!normalizedFiles.includes(expectedBinary)) {
    errors.push(`helper tarball is missing ${expectedBinary}`);
  }
  for (const file of normalizedFiles) {
    if (!allowed.has(file)) {
      errors.push(`helper tarball ${target.label} contains disallowed file: ${file}`);
    }
  }
  return errors;
}

export function normalizeNewlines(value) {
  return value.replace(/\r\n/g, '\n');
}
