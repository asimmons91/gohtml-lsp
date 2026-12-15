import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, TARGETS, readJson } from './release-lib.mjs';

export const ALLOWED_LICENSES = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-3-Clause', 'BSD-2-Clause', '0BSD']);
const GO_MODULE_PATH = 'gohtml-lsp/gohelper';

function normalizeText(text) {
  return text.replace(/\r\n/g, '\n').trim() + '\n';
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

function findLicenseFile(dir) {
  if (!fs.existsSync(dir)) return null;
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const matches = names
    .filter((name) => /^(licen[cs]e|copying)(\.(md|txt|markdown))?$/i.test(name))
    .sort((a, b) => a.localeCompare(b));
  if (matches.length === 0) return null;
  return path.join(dir, matches[0]);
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
    if (!value?.version || !value?.license) continue;
    const marker = 'node_modules/';
    const name = value.name ?? key.slice(key.lastIndexOf(marker) + marker.length);
    const license = normalizeLicense(value.license);
    const dir = path.join(ROOT, key);
    const licenseFile = findLicenseFile(dir);
    const licenseText = readLicenseText(
      licenseFile,
      `${name} is distributed under the ${license} license (declared in package.json; no standalone LICENSE file was shipped).`,
    );
    packages.push({
      name,
      version: value.version,
      license,
      purl: npmPurl(name, value.version),
      bomRef: npmPurl(name, value.version),
      externalReferences: value.resolved ? [{ type: 'distribution', url: value.resolved }] : [],
      hashes: integrityHash(value.integrity),
      packagePath: key,
      licenseFile: licenseFile ? path.relative(ROOT, licenseFile) : null,
      licenseText,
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

  const goFallbackLicense = readLicenseText(path.join(ROOT, 'gohelper', 'internal', 'escape', 'LICENSE'), '');
  const modules = [];
  for (const [key, info] of required) {
    const dir = dirs.get(key) ?? '';
    const licenseFile = dir ? findLicenseFile(dir) : null;
    const licenseText = readLicenseText(licenseFile, goFallbackLicense);
    const detected = detectLicenseFromText(licenseText);
    modules.push({
      path: info.path,
      version: info.version,
      license: detected === 'UNKNOWN' && /^golang\.org\/x\//.test(info.path) ? 'BSD-3-Clause' : detected,
      purl: golangPurl(info.path, info.version),
      bomRef: golangPurl(info.path, info.version),
      licenseFile: licenseFile ? path.relative(ROOT, licenseFile) : null,
      licenseText,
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
        licenseText: rootLicense,
      };
    }),
  ];
  packages.sort((a, b) => a.name.localeCompare(b.name));
  return packages;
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
    licenseFile: path.relative(ROOT, licenseFile),
    noticeFile: path.relative(ROOT, noticeFile),
    licenseText: normalizeText(fs.readFileSync(licenseFile, 'utf8')),
    noticeText: normalizeText(fs.readFileSync(noticeFile, 'utf8')),
  };
}

export function collectReleaseInventory(version) {
  return {
    version,
    projectPackages: collectProjectPackages(version),
    npmPackages: collectNpmRuntimePackages(),
    goModules: collectGoModules(),
    escapeFork: collectEscapeFork(),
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
  };
  for (const pkg of inventory.projectPackages) check(`project ${pkg.name}@${pkg.version}`, pkg);
  for (const pkg of inventory.npmPackages) check(`npm ${pkg.name}@${pkg.version}`, pkg);
  for (const mod of inventory.goModules) check(`go ${mod.path}@${mod.version}`, mod);
  check(`escaping fork ${inventory.escapeFork.version}`, inventory.escapeFork);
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
