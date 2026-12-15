#!/usr/bin/env node
// Generates or checks THIRD_PARTY_NOTICES.md from shipped runtime dependencies.
// Usage: node scripts/generate-notices.mjs [--check] [--out <file>]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, getReleaseVersion, normalizeNewlines } from './release-lib.mjs';
import { checkLicenseInventory, collectReleaseInventory } from './release-inventory.mjs';

const args = process.argv.slice(2);
const check = args.includes('--check');
const outIndex = args.indexOf('--out');
const outFile = outIndex >= 0 && args[outIndex + 1]
  ? path.resolve(process.cwd(), args[outIndex + 1])
  : path.join(ROOT, 'THIRD_PARTY_NOTICES.md');

export function renderNotices(inventory) {
  const lines = [];
  lines.push('# Third-Party Notices');
  lines.push('');
  lines.push('gohtml-lsp is licensed under the MIT License. The repository `LICENSE` file is also embedded in each standalone executable, extracted alongside the Neovim plugin, and packaged in each VS Code extension VSIX.');
  lines.push('');
  lines.push(`Release version: ${inventory.version}`);
  lines.push('');
  lines.push('## Project license (MIT)');
  lines.push('');
  lines.push('```text');
  lines.push(inventory.projectLicense.licenseText.trimEnd());
  lines.push('```');
  lines.push('');
  lines.push('## Shipped npm packages');
  lines.push('');
  lines.push('| Package | Version | License |');
  lines.push('|---|---|---|');
  for (const pkg of [...inventory.projectPackages, ...inventory.npmPackages].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))) {
    lines.push(`| \`${pkg.name}\` | ${pkg.version} | ${pkg.license} |`);
  }
  lines.push('');
  lines.push('### npm package license texts and attributions');
  lines.push('');
  for (const pkg of inventory.projectPackages) {
    lines.push(`#### ${pkg.name}@${pkg.version} (${pkg.license})`);
    lines.push('');
    lines.push('```text');
    lines.push(pkg.licenseText.trimEnd());
    lines.push('```');
    lines.push('');
    for (const notice of pkg.noticeFiles ?? []) {
      lines.push(`##### ${notice.file}`);
      lines.push('');
      lines.push('```text');
      lines.push(notice.text.trimEnd());
      lines.push('```');
      lines.push('');
    }
  }
  for (const pkg of inventory.npmPackages) {
    lines.push(`#### ${pkg.name}@${pkg.version} (${pkg.license})`);
    lines.push('');
    lines.push('```text');
    lines.push(pkg.licenseText.trimEnd());
    lines.push('```');
    lines.push('');
    for (const notice of pkg.noticeFiles ?? []) {
      lines.push(`##### ${notice.file}`);
      lines.push('');
      lines.push('```text');
      lines.push(notice.text.trimEnd());
      lines.push('```');
      lines.push('');
    }
  }
  lines.push('## Embedded Node.js runtime');
  lines.push('');
  lines.push(`Component: \`${inventory.nodeRuntime.name}@${inventory.nodeRuntime.version}\` (${inventory.nodeRuntime.license}); source: \`${inventory.nodeRuntime.licenseFile}\`.`);
  lines.push('');
  lines.push('```text');
  lines.push(inventory.nodeRuntime.licenseText.trimEnd());
  lines.push('```');
  lines.push('');
  lines.push('## Go modules linked by the native helper');
  lines.push('');
  lines.push('| Module | Version | License |');
  lines.push('|---|---|---|');
  for (const mod of inventory.goModules) {
    lines.push(`| \`${mod.path}\` | ${mod.version} | ${mod.license} |`);
  }
  lines.push('');
  lines.push('### Go module license texts and attributions');
  lines.push('');
  for (const mod of inventory.goModules) {
    lines.push(`#### ${mod.path}@${mod.version} (${mod.license})`);
    lines.push('');
    lines.push('```text');
    lines.push(mod.licenseText.trimEnd());
    lines.push('```');
    lines.push('');
    for (const notice of mod.noticeFiles ?? []) {
      lines.push(`##### ${notice.file}`);
      lines.push('');
      lines.push('```text');
      lines.push(notice.text.trimEnd());
      lines.push('```');
      lines.push('');
    }
  }
  lines.push('## Go html/template escaping fork');
  lines.push('');
  lines.push(`Component: \`${inventory.escapeFork.name}@${inventory.escapeFork.version}\` (${inventory.escapeFork.license}).`);
  lines.push('');
  lines.push(`Source: \`${inventory.escapeFork.licenseFile}\` and \`${inventory.escapeFork.noticeFile}\`.`);
  lines.push('');
  lines.push('```text');
  lines.push(inventory.escapeFork.licenseText.trimEnd());
  lines.push('```');
  lines.push('');
  lines.push('```text');
  lines.push(inventory.escapeFork.noticeText.trimEnd());
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

export function generateNotices(version = getReleaseVersion()) {
  const inventory = collectReleaseInventory(version);
  const licenseErrors = checkLicenseInventory(inventory);
  if (licenseErrors.length > 0) {
    throw new Error(`license audit failed:\n${licenseErrors.map((error) => `- ${error}`).join('\n')}`);
  }
  return renderNotices(inventory);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const version = getReleaseVersion();
  const content = generateNotices(version);
  if (check) {
    const existing = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
    if (normalizeNewlines(existing) !== normalizeNewlines(content)) {
      console.error(`out of date: ${path.relative(process.cwd(), outFile)}`);
      process.exit(1);
    }
    console.log(`third-party notices are up to date (${path.relative(process.cwd(), outFile)})`);
  } else {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, content, 'utf8');
    console.log(`wrote ${path.relative(process.cwd(), outFile)}`);
  }
}
