#!/usr/bin/env node
// Validates a release tag against all workspace/package manifests.
// Usage: node scripts/verify-release-tag.mjs <vX.Y.Z[-rc.N]>
import fs from 'node:fs';
import { assertManifests, parseReleaseTag } from './release-lib.mjs';

const args = process.argv.slice(2);
const noOutput = args.includes('--no-output');
const tag = args.find((arg) => !arg.startsWith('--')) || process.env.GITHUB_REF_NAME || '';
let parsed;
try {
  parsed = parseReleaseTag(tag);
  assertManifests(parsed.version);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

if (!noOutput && process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(
    process.env.GITHUB_OUTPUT,
    `version=${parsed.version}\nprerelease=${parsed.prerelease}\ntag=${parsed.tag}\n`,
    'utf8',
  );
}
console.log(JSON.stringify(parsed));
