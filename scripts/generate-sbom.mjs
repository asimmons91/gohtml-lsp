#!/usr/bin/env node
// Generates a CycloneDX 1.5 JSON SBOM covering shipped runtime npm and Go dependencies.
// Usage: node scripts/generate-sbom.mjs [--out <file>] [--version <version>]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, getReleaseVersion, normalizeNewlines, validateVersion } from './release-lib.mjs';
import { collectReleaseInventory } from './release-inventory.mjs';

function deterministicUuid(seed) {
  const hash = crypto.createHash('sha256').update(seed).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function licenseEntry(license) {
  return [{ license: { id: license } }];
}

function componentFromPackage(pkg, type = 'library') {
  const component = {
    type,
    'bom-ref': pkg.bomRef,
    name: pkg.name,
    version: pkg.version,
    scope: 'required',
    purl: pkg.purl,
    licenses: licenseEntry(pkg.license),
  };
  if (pkg.hashes?.length) component.hashes = pkg.hashes;
  if (pkg.externalReferences?.length) component.externalReferences = pkg.externalReferences;
  return component;
}

function componentFromGoModule(mod) {
  return {
    type: 'library',
    'bom-ref': mod.bomRef,
    name: mod.path,
    version: mod.version,
    scope: 'required',
    purl: mod.purl,
    licenses: licenseEntry(mod.license),
  };
}

export function buildSbom(version = getReleaseVersion(), inventory = collectReleaseInventory(version)) {
  validateVersion(version);
  const rootRef = `pkg:generic/gohtml-lsp@${version}`;
  const components = [
    ...inventory.projectPackages.map((pkg) => componentFromPackage(pkg)),
    ...inventory.npmPackages.map((pkg) => componentFromPackage(pkg)),
    ...inventory.goModules.map(componentFromGoModule),
    {
      type: 'library',
      'bom-ref': inventory.escapeFork.bomRef,
      name: inventory.escapeFork.name,
      version: inventory.escapeFork.version,
      scope: 'required',
      purl: inventory.escapeFork.purl,
      licenses: licenseEntry(inventory.escapeFork.license),
      properties: [
        { name: 'gohtml-lsp:provenance', value: 'analysis-only fork of Go html/template escaping analyzer (BSD-3-Clause)' },
      ],
    },
  ];
  const seen = new Map();
  for (const component of components) {
    const existing = seen.get(component['bom-ref']);
    if (existing) {
      const suffix = existing + 1;
      seen.set(component['bom-ref'], suffix);
      component['bom-ref'] = `${component['bom-ref']}#${suffix}`;
    } else {
      seen.set(component['bom-ref'], 1);
    }
  }
  const refs = components.map((component) => component['bom-ref']);
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: `urn:uuid:${deterministicUuid(`${version}|${refs.join('|')}`)}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      lifecycles: [{ phase: 'build' }],
      tools: [{ vendor: 'gohtml-lsp', name: 'release scripts', version }],
      component: {
        type: 'application',
        'bom-ref': rootRef,
        name: 'gohtml-lsp',
        version,
        licenses: licenseEntry('MIT'),
        purl: rootRef,
      },
    },
    components,
    dependencies: [{ ref: rootRef, dependsOn: refs }],
  };
}

export function validateSbom(sbom, version, inventory = collectReleaseInventory(version)) {
  const errors = [];
  if (!sbom || typeof sbom !== 'object') return ['SBOM is not a JSON object'];
  if (sbom.bomFormat !== 'CycloneDX') errors.push('SBOM bomFormat is not CycloneDX');
  if (sbom.specVersion !== '1.5') errors.push(`SBOM specVersion must be 1.5, got ${String(sbom.specVersion)}`);
  if (!/^urn:uuid:[0-9a-f-]{36}$/i.test(sbom.serialNumber ?? '')) errors.push('SBOM serialNumber is not a UUID URN');
  if (sbom.metadata?.component?.version !== version) errors.push(`SBOM metadata.component.version must be ${version}`);
  const components = Array.isArray(sbom.components) ? sbom.components : [];
  const byName = new Map();
  for (const component of components) {
    const key = `${component.name}@${component.version}`;
    if (byName.has(key)) errors.push(`SBOM duplicate component ${key}`);
    byName.set(key, component);
    if (!component.purl) errors.push(`SBOM component ${key} missing purl`);
    const licenses = Array.isArray(component.licenses) ? component.licenses : [];
    if (licenses.length === 0) errors.push(`SBOM component ${key} missing license`);
  }
  for (const pkg of [...inventory.projectPackages, ...inventory.npmPackages]) {
    const key = `${pkg.name}@${pkg.version}`;
    if (!byName.has(key)) errors.push(`SBOM missing npm package ${key}`);
  }
  for (const mod of inventory.goModules) {
    const key = `${mod.path}@${mod.version}`;
    if (!byName.has(key)) errors.push(`SBOM missing Go module ${key}`);
  }
  const forkKey = `${inventory.escapeFork.name}@${inventory.escapeFork.version}`;
  if (!byName.has(forkKey)) errors.push(`SBOM missing escaping fork component ${forkKey}`);
  const refs = new Set(components.map((component) => component['bom-ref']));
  const rootDep = Array.isArray(sbom.dependencies) ? sbom.dependencies.find((dep) => dep.ref === sbom.metadata?.component?.['bom-ref']) : undefined;
  if (!rootDep) errors.push('SBOM missing root dependency entry');
  for (const ref of rootDep?.dependsOn ?? []) {
    if (!refs.has(ref)) errors.push(`SBOM dependency references unknown bom-ref ${ref}`);
  }
  return errors;
}

export function writeSbom(version = getReleaseVersion(), outFile = path.join(ROOT, 'dist', `gohtml-lsp-${version}.cdx.json`)) {
  const sbom = buildSbom(version);
  const errors = validateSbom(sbom, version);
  if (errors.length > 0) throw new Error(`SBOM validation failed:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(sbom, null, 2)}\n`, 'utf8');
  return { sbom, outFile };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const versionIndex = args.indexOf('--version');
  const version = versionIndex >= 0 && args[versionIndex + 1] ? args[versionIndex + 1] : getReleaseVersion();
  const outIndex = args.indexOf('--out');
  const outFile = outIndex >= 0 && args[outIndex + 1]
    ? path.resolve(process.cwd(), args[outIndex + 1])
    : path.join(ROOT, 'dist', `gohtml-lsp-${version}.cdx.json`);
  const { sbom } = writeSbom(version, outFile);
  console.log(`wrote ${path.relative(process.cwd(), outFile)} (${sbom.components.length} components)`);
}
