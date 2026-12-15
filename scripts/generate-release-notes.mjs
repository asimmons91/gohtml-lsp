#!/usr/bin/env node
// Generates GitHub Release notes from docs/release-notes-template.md.
// Usage: node scripts/generate-release-notes.mjs [--version <version>] [--out <file>] [--changes <text>]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, expectedBinaryReleaseAssets, getReleaseVersion, normalizeNewlines, validateVersion } from './release-lib.mjs';
import { PINNED_NODE_VERSION } from './node-runtime.mjs';

function git(args, fallback = '') {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || fallback;
  } catch {
    return fallback;
  }
}

function collectChanges(version) {
  const tag = `v${version}`;
  const isPrerelease = version.includes('-rc.');
  const tagExists = Boolean(git(['rev-parse', '--verify', `${tag}^{commit}`]));
  const target = tagExists ? tag : 'HEAD';
  const describeArgs = ['describe', '--tags', '--abbrev=0'];
  if (!isPrerelease) describeArgs.push('--exclude', '*-rc.*');
  describeArgs.push(tagExists ? `${tag}^` : 'HEAD');
  const previous = git(describeArgs);
  const range = previous ? `${previous}..${target}` : target;
  const log = git(['log', '--no-merges', '--pretty=format:- %s (%h)', '-n', '200', range]);
  if (log) return log;
  return '- Initial V1 release.';
}

function assetList(version, repository) {
  const tag = `v${version}`;
  const assets = expectedBinaryReleaseAssets(version);
  return assets.uploadable.map((name) => {
    const label = name === assets.checksums
      ? 'Checksums'
      : name === assets.sbom
        ? 'SBOM (CycloneDX 1.5 JSON)'
        : name === assets.notices
          ? 'Third-party notices'
          : 'Release executable';
    return `- [\`${name}\`](https://github.com/${repository}/releases/download/${tag}/${name}) — ${label}`;
  }).join('\n');
}

export function generateReleaseNotes(version, options = {}) {
  validateVersion(version);
  const repository = options.repository || process.env.GITHUB_REPOSITORY || 'asimmons91/gohtml-lsp';
  const templatePath = path.join(ROOT, 'docs', 'release-notes-template.md');
  const knownLimitationsPath = path.join(ROOT, 'docs', 'known-limitations.md');
  const template = fs.readFileSync(templatePath, 'utf8');
  const knownLimitations = fs.readFileSync(knownLimitationsPath, 'utf8').trim().replace(/^## Known limitations\s*/i, '').trim();
  const assets = expectedBinaryReleaseAssets(version);
  const replacements = {
    VERSION: version,
    TAG: `v${version}`,
    REPOSITORY: repository,
    CHANGES: options.changes ?? collectChanges(version),
    KNOWN_LIMITATIONS: knownLimitations,
    ASSETS: assetList(version, repository),
    SBOM: assets.sbom,
    NODE_VERSION: PINNED_NODE_VERSION,
  };
  let content = template;
  for (const [key, value] of Object.entries(replacements)) {
    content = content.split(`{{${key}}}`).join(value);
  }
  return content.endsWith('\n') ? content : `${content}\n`;
}

export function validateReleaseNotes(content, version) {
  const errors = [];
  const required = [
    `# gohtml-lsp ${version}`,
    '## Summary',
    '## Changes and fixes',
    '## Breaking changes and migration',
    '## Installation',
    '## Compatibility',
    '## Known limitations',
    '## Integrity and provenance',
    '## License, SBOM, and notices',
    `gohtml-lsp-${version}-linux-x64`,
    `gohtml-lsp-${version}.cdx.json`,
    '--extract-plugin',
    'embedded Node.js runtime',
    'XDG_CACHE_HOME/gohtml-lsp',
    'Library/Caches/gohtml-lsp',
    'LOCALAPPDATA%\\gohtml-lsp',
    'GOHTML_CACHE_DIR',
    'uninstall',
    'Gatekeeper',
    'SmartScreen',
    'Project license: MIT',
  ];
  for (const needle of required) {
    if (!content.includes(needle)) errors.push(`release notes missing required content: ${needle}`);
  }
  if (/\{\{[A-Z_]+\}\}/.test(content)) errors.push('release notes contain unresolved template placeholders');
  return errors;
}

export function writeReleaseNotes(version, outFile = path.join(ROOT, 'dist', 'RELEASE_NOTES.md'), options = {}) {
  const content = generateReleaseNotes(version, options);
  const errors = validateReleaseNotes(content, version);
  if (errors.length > 0) throw new Error(`release notes validation failed:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, content, 'utf8');
  return { content, outFile };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const versionIndex = args.indexOf('--version');
  const version = versionIndex >= 0 && args[versionIndex + 1] ? args[versionIndex + 1] : getReleaseVersion();
  const outIndex = args.indexOf('--out');
  const outFile = outIndex >= 0 && args[outIndex + 1]
    ? path.resolve(process.cwd(), args[outIndex + 1])
    : path.join(ROOT, 'dist', 'RELEASE_NOTES.md');
  const changesIndex = args.indexOf('--changes');
  const changes = changesIndex >= 0 && args[changesIndex + 1] ? args[changesIndex + 1] : undefined;
  const { content } = writeReleaseNotes(version, outFile, { changes });
  console.log(`wrote ${path.relative(process.cwd(), outFile)} (${normalizeNewlines(content).length} bytes)`);
}
