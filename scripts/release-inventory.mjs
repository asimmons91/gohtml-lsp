import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, TARGETS, readJson, toRepoRelative } from './release-lib.mjs';

export const ALLOWED_LICENSES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', '0BSD', 'BlueOak-1.0.0']);
const GO_MODULE_PATH = 'gohtml-lsp/gohelper';
const NPM_LICENSE_OVERRIDES = {
  '@vscode/l10n@0.0.18': {
    license: 'MIT',
    text: `MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  },
};

function normalizeText(text) {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, '  ')
    .split('\n')
    .map((line) => line.replace(/[ ]+$/, ''))
    .join('\n')
    .trim() + '\n';
}

function npmPurl(name, version) {
  const encoded = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encoded}@${version}`;
}

function golangPurl(modulePath, version) {
  return `pkg:golang/${modulePath}@${version}`;
}

function normalizeLicense(license) {
  if (typeof license === 'string') return license;
  if (Array.isArray(license)) return license.map((item) => normalizeLicense(item)).filter(Boolean).join(' OR ');
  if (license && typeof license === 'object') return normalizeLicense(license.type ?? license.name ?? '');
  return '';
}

function findLegalFiles(dir, { goModule = false } = {}) {
  if (!fs.existsSync(dir)) return [];
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const pattern = goModule
    ? /^(licen[cs]e|copying|notice|patents)(\.[A-Za-z0-9]+)?$/i
    : /^(licen[cs]e|copying|notice|patents|third.?party.?notice)/i;
  return names
    .filter((name) => {
      if (!pattern.test(name)) return false;
      try {
        return fs.statSync(path.join(dir, name)).isFile();
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b))
    .map((name) => path.join(dir, name));
}

function findLicenseFile(dir, options) {
  const files = findLegalFiles(dir, options);
  return files.find((file) => /^(licen[cs]e|copying)/i.test(path.basename(file))) ?? files[0] ?? null;
}

function collectNoticeFiles(legalFiles, licenseFile) {
  return legalFiles
    .filter((file) => file !== licenseFile)
    .map((file) => ({
      file: path.basename(file),
      repoPath: toRepoRelative(file),
      text: readLicenseText(file, ''),
      textSource: 'source-file',
    }));
}

function readLicenseText(file, fallback) {
  try {
    if (file && fs.existsSync(file)) return normalizeText(fs.readFileSync(file, 'utf8'));
  } catch {
    // fall back below
  }
  return normalizeText(fallback);
}

function detectLicenseFromText(text) {
  if (/Apache License\s+Version 2\.0/i.test(text)) return 'Apache-2.0';
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT';
  if (/Redistribution and use in source and binary forms/i.test(text)) {
    return /Neither the name/i.test(text) ? 'BSD-3-Clause' : 'BSD-2-Clause';
  }
  if (/Permission to use, copy, modify, and\/or distribute/i.test(text)) return 'ISC';
  return 'UNKNOWN';
}

function integrityHash(integrity) {
  if (typeof integrity !== 'string') return [];
  const dash = integrity.indexOf('-');
  if (dash < 0) return [];
  const algorithm = integrity.slice(0, dash).toLowerCase();
  const payload = integrity.slice(dash + 1);
  if (!['sha512', 'sha384', 'sha256'].includes(algorithm)) return [];
  try {
    return [{
      alg: algorithm.toUpperCase().replace('SHA', 'SHA-'),
      content: Buffer.from(payload, 'base64').toString('hex'),
    }];
  } catch {
    return [];
  }
}

export function collectNpmRuntimePackages() {
  const lock = readJson(path.join(ROOT, 'package-lock.json'));
  const packages = [];
  for (const [key, value] of Object.entries(lock.packages ?? {})) {
    if (!key.startsWith('node_modules/')) continue;
    if (value?.dev === true) continue;
    if (key.startsWith('node_modules/@gohtml/')) continue;
    if (value?.link === true) continue;
    const marker = 'node_modules/';
    const name = value.name ?? key.slice(key.lastIndexOf(marker) + marker.length);
    const version = typeof value.version === 'string' && value.version ? value.version : 'unknown';
    const dir = path.join(ROOT, key);
    const legalFiles = findLegalFiles(dir);
    const licenseFile = findLicenseFile(dir);
    const override = NPM_LICENSE_OVERRIDES[`${name}@${version}`];
    const license = normalizeLicense(value.license) || override?.license || 'UNKNOWN';
    let licenseText = '';
    let licenseTextSource = 'missing';
    if (licenseFile) {
      licenseText = readLicenseText(licenseFile, '');
      licenseTextSource = 'package-file';
    } else if (override) {
      licenseText = normalizeText(override.text);
      licenseTextSource = 'override';
    }
    packages.push({
      name,
      version,
      license,
      purl: npmPurl(name, version),
      bomRef: npmPurl(name, version),
      externalReferences: value.resolved ? [{ type: 'distribution', url: value.resolved }] : [],
      hashes: integrityHash(value.integrity),
      packagePath: key,
      licenseFile: licenseFile ? toRepoRelative(licenseFile) : null,
      licenseTextSource,
      licenseText,
      noticeFiles: collectNoticeFiles(legalFiles, licenseFile),
    });
  }
  packages.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version) || a.packagePath.localeCompare(b.packagePath));
  return packages;
}

export function collectGoModules() {
  const gohelperDir = path.join(ROOT, 'gohelper');
  const depsRaw = execFileSync(
    'go',
    ['list', '-deps', '-f', '{{if not .Standard}}{{with .Module}}{{.Path}}|{{.Version}}{{end}}{{end}}', './cmd/gohtml-go-helper'],
    { cwd: gohelperDir, encoding: 'utf8' },
  );
  const required = new Map();
  for (const rawLine of depsRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [modulePath, version = ''] = line.split('|');
    if (!modulePath || modulePath === GO_MODULE_PATH || !version) continue;
    required.set(`${modulePath}@${version}`, { path: modulePath, version });
  }

  const modulesRaw = execFileSync(
    'go',
    ['list', '-m', '-f', '{{.Path}}|{{.Version}}|{{.Dir}}', 'all'],
    { cwd: gohelperDir, encoding: 'utf8' },
  );
  const dirs = new Map();
  for (const rawLine of modulesRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [modulePath, version, dir = ''] = line.split('|');
    if (modulePath && version) dirs.set(`${modulePath}@${version}`, dir);
  }

  const modules = [];
  for (const [key, info] of required) {
    const dir = dirs.get(key) ?? '';
    const legalFiles = dir ? findLegalFiles(dir, { goModule: true }) : [];
    const licenseFile = dir ? findLicenseFile(dir, { goModule: true }) : null;
    const licenseText = readLicenseText(licenseFile, '');
    const detected = detectLicenseFromText(licenseText);
    modules.push({
      path: info.path,
      version: info.version,
      license: detected,
      purl: golangPurl(info.path, info.version),
      bomRef: golangPurl(info.path, info.version),
      licenseFile: licenseFile ? toRepoRelative(licenseFile) : null,
      licenseTextSource: licenseFile ? 'source-file' : 'missing',
      licenseText,
      noticeFiles: collectNoticeFiles(legalFiles, licenseFile),
    });
  }
  modules.sort((a, b) => a.path.localeCompare(b.path) || a.version.localeCompare(b.version));
  return modules;
}

export function collectProjectPackages(version) {
  const rootLicense = readLicenseText(path.join(ROOT, 'LICENSE'), 'MIT License');
  const packages = [
    {
      name: '@gohtml/language-server',
      version,
      license: 'MIT',
      purl: npmPurl('@gohtml/language-server', version),
      bomRef: npmPurl('@gohtml/language-server', version),
      licenseFile: 'LICENSE',
      licenseTextSource: 'override',
      licenseText: rootLicense,
    },
    ...TARGETS.map((target) => {
      const name = `@gohtml/helper-${target.label}`;
      return {
        name,
        version,
        license: 'MIT',
        purl: npmPurl(name, version),
        bomRef: npmPurl(name, version),
        licenseFile: 'LICENSE',
        licenseTextSource: 'override',
        licenseText: rootLicense,
      };
    }),
    {
      name: 'gohtml-lsp-neovim-plugin',
      version,
      license: 'MIT',
      purl: `pkg:generic/gohtml-lsp-neovim-plugin@${version}`,
      bomRef: `pkg:generic/gohtml-lsp-neovim-plugin@${version}`,
      licenseFile: 'LICENSE',
      licenseTextSource: 'source-file',
      licenseText: rootLicense,
    },
    {
      name: 'gohtml-lsp-vscode-extension',
      version,
      license: 'MIT',
      purl: `pkg:generic/gohtml-lsp-vscode-extension@${version}`,
      bomRef: `pkg:generic/gohtml-lsp-vscode-extension@${version}`,
      licenseFile: 'LICENSE',
      licenseTextSource: 'source-file',
      licenseText: rootLicense,
    },
  ];
  packages.sort((a, b) => a.name.localeCompare(b.name));
  return packages;
}

export function collectNodeRuntime() {
  const checksums = readJson(path.join(ROOT, 'scripts', 'node-runtime-checksums.json'));
  const version = checksums.version;
  const licenseFile = path.join(ROOT, 'licenses', 'node', 'LICENSE');
  return {
    name: 'node',
    version,
    license: 'MIT',
    purl: `pkg:generic/node@${version}`,
    bomRef: `pkg:generic/node@${version}`,
    licenseFile: toRepoRelative(licenseFile),
    licenseTextSource: 'source-file',
    licenseText: normalizeText(fs.readFileSync(licenseFile, 'utf8')),
  };
}

export function collectEscapeFork() {
  const licenseFile = path.join(ROOT, 'gohelper', 'internal', 'escape', 'LICENSE');
  const noticeFile = path.join(ROOT, 'gohelper', 'internal', 'escape', 'NOTICE');
  return {
    name: 'go-html-template-escaping-fork',
    version: 'go1.25-1.27',
    license: 'BSD-3-Clause',
    purl: golangPurl('stdlib-derived/html-template-escaping-fork', 'go1.25-1.27'),
    bomRef: golangPurl('stdlib-derived/html-template-escaping-fork', 'go1.25-1.27'),
    licenseTextSource: 'source-file',
    licenseFile: toRepoRelative(licenseFile),
    noticeFile: toRepoRelative(noticeFile),
    licenseText: normalizeText(fs.readFileSync(licenseFile, 'utf8')),
    noticeText: normalizeText(fs.readFileSync(noticeFile, 'utf8')),
  };
}

export function collectProjectLicense() {
  const licenseFile = path.join(ROOT, 'LICENSE');
  return {
    name: 'gohtml-lsp',
    license: 'MIT',
    licenseFile: toRepoRelative(licenseFile),
    licenseTextSource: fs.existsSync(licenseFile) ? 'source-file' : 'missing',
    licenseText: readLicenseText(licenseFile, ''),
  };
}

export function collectReleaseInventory(version) {
  return {
    version,
    projectLicense: collectProjectLicense(),
    projectPackages: collectProjectPackages(version),
    npmPackages: collectNpmRuntimePackages(),
    goModules: collectGoModules(),
    escapeFork: collectEscapeFork(),
    nodeRuntime: collectNodeRuntime(),
  };
}

export function checkLicenseInventory(inventory) {
  const errors = [];
  const check = (label, item) => {
    if (!item.license || !ALLOWED_LICENSES.has(item.license)) {
      errors.push(`${label}: disallowed or unknown license "${item.license ?? ''}"`);
    }
    if (!item.licenseText || !item.licenseText.trim()) {
      errors.push(`${label}: missing license text/attribution`);
    }
    if (item.licenseTextSource === 'missing' || item.licenseTextSource === 'placeholder') {
      errors.push(`${label}: missing resolved license source (${String(item.licenseTextSource ?? 'unknown')})`);
    }
  };
  const checkNotices = (label, item) => {
    for (const notice of item.noticeFiles ?? []) {
      if (!notice.file || !notice.text || !notice.text.trim()) {
        errors.push(`${label}: missing text for notice file ${String(notice.file ?? 'unknown')}`);
      }
      if (notice.textSource === 'missing' || notice.textSource === 'placeholder') {
        errors.push(`${label}: missing resolved source for notice file ${String(notice.file ?? 'unknown')}`);
      }
    }
  };
  if (!inventory.projectLicense) errors.push('missing project license inventory');
  else check('project license', inventory.projectLicense);
  for (const pkg of inventory.projectPackages) {
    check(`project ${pkg.name}@${pkg.version}`, pkg);
    checkNotices(`project ${pkg.name}@${pkg.version}`, pkg);
  }
  for (const pkg of inventory.npmPackages) {
    check(`npm ${pkg.name}@${pkg.version}`, pkg);
    checkNotices(`npm ${pkg.name}@${pkg.version}`, pkg);
  }
  for (const mod of inventory.goModules) {
    check(`go ${mod.path}@${mod.version}`, mod);
    checkNotices(`go ${mod.path}@${mod.version}`, mod);
  }
  check(`escaping fork ${inventory.escapeFork.version}`, inventory.escapeFork);
  if (!inventory.nodeRuntime) errors.push('missing embedded Node runtime inventory');
  else check(`node ${inventory.nodeRuntime.version}`, inventory.nodeRuntime);
  const escapeDir = path.join(ROOT, 'gohelper', 'internal', 'escape');
  for (const requiredFile of ['LICENSE', 'NOTICE']) {
    if (!fs.existsSync(path.join(escapeDir, requiredFile))) errors.push(`missing gohelper/internal/escape/${requiredFile}`);
  }
  const noticePath = path.join(escapeDir, 'NOTICE');
  if (fs.existsSync(noticePath)) {
    const notice = fs.readFileSync(noticePath, 'utf8');
    if (!/analysis-only/i.test(notice) || !/never executes templates/i.test(notice)) {
      errors.push('gohelper/internal/escape/NOTICE must document analysis-only/no-template-execution behavior');
    }
  }
  return errors;
}
