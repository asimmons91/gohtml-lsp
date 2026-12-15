#!/usr/bin/env node
import { getReleaseVersion } from './release-lib.mjs';
import { checkLicenseInventory, collectReleaseInventory } from './release-inventory.mjs';

const version = getReleaseVersion();
const inventory = collectReleaseInventory(version);
const errors = checkLicenseInventory(inventory);
if (errors.length > 0) {
  console.error(`license audit failed:\n${errors.map((error) => `- ${error}`).join('\n')}`);
  process.exit(1);
}
const licenseCounts = new Map();
for (const pkg of [...inventory.projectPackages, ...inventory.npmPackages]) {
  licenseCounts.set(pkg.license, (licenseCounts.get(pkg.license) ?? 0) + 1);
}
for (const mod of inventory.goModules) {
  licenseCounts.set(mod.license, (licenseCounts.get(mod.license) ?? 0) + 1);
}
licenseCounts.set(inventory.escapeFork.license, (licenseCounts.get(inventory.escapeFork.license) ?? 0) + 1);
licenseCounts.set(inventory.nodeRuntime.license, (licenseCounts.get(inventory.nodeRuntime.license) ?? 0) + 1);
const summary = [...licenseCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([license, count]) => `${license}=${count}`).join(', ');
console.log(`license audit passed: ${inventory.projectPackages.length} project packages, ${inventory.npmPackages.length} npm packages, ${inventory.goModules.length} Go modules, 1 escaping fork (${summary})`);
