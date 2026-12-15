import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOT,
  TARGETS,
  assertManifests,
  expectedReleaseAssets,
  formatChecksumManifest,
  parseChecksumManifest,
  parseReleaseTag,
  sha256File,
  validateHelperPackage,
  validateManifests,
  validateServerPackage,
  verifyChecksumManifest,
} from '../../../scripts/release-lib.mjs';
import { checkLicenseInventory, collectReleaseInventory } from '../../../scripts/release-inventory.mjs';
import { buildSbom, validateSbom } from '../../../scripts/generate-sbom.mjs';
import { generateNotices } from '../../../scripts/generate-notices.mjs';
import { generateReleaseNotes, validateReleaseNotes } from '../../../scripts/generate-release-notes.mjs';

test('release version and tag parsing enforce SemVer RC/final forms', () => {
  assert.deepEqual(parseReleaseTag('v1.0.0'), { tag: 'v1.0.0', version: '1.0.0', prerelease: false, rc: null });
  assert.deepEqual(parseReleaseTag('v1.0.0-rc.2'), { tag: 'v1.0.0-rc.2', version: '1.0.0-rc.2', prerelease: true, rc: 2 });
  for (const bad of ['1.0.0', 'v1.0', 'v1.0.0-beta.1', 'v1.0.0-rc', 'v1.0.0-rc.x', '']) {
    assert.throws(() => parseReleaseTag(bad), /invalid release tag/);
  }
  assert.equal(assertManifests(), '1.0.0');
  assert.deepEqual(validateManifests('9.9.9').length > 0, true);
});

test('release asset contract lists the server and all six platform tarballs', () => {
  const version = '1.0.0';
  const assets = expectedReleaseAssets(version);
  assert.deepEqual(assets.tarballs, [
    'gohtml-language-server-1.0.0.tgz',
    ...TARGETS.map((target) => `gohtml-helper-${target.label}-1.0.0.tgz`),
  ]);
  assert.equal(assets.sbom, 'gohtml-lsp-1.0.0.cdx.json');
  assert.equal(assets.notices, 'THIRD_PARTY_NOTICES.md');
  assert.equal(assets.checksums, 'SHA256SUMS');
  assert.deepEqual(assets.uploadable, [
    ...assets.tarballs,
    'gohtml-lsp-1.0.0.cdx.json',
    'THIRD_PARTY_NOTICES.md',
    'SHA256SUMS',
  ]);
  assert.deepEqual(assets.checksummed, [
    ...assets.tarballs,
    'gohtml-lsp-1.0.0.cdx.json',
    'THIRD_PARTY_NOTICES.md',
  ]);
});

test('package validation rejects bundled helpers, wrong metadata, and missing platform targets', () => {
  const version = '1.0.0';
  const serverManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'language-server', 'package.json'), 'utf8'));
  assert.deepEqual(validateServerPackage(serverManifest, version, ['LICENSE', 'README.md', 'package.json', 'dist/cli.js']), []);
  assert.match(
    validateServerPackage(serverManifest, version, ['LICENSE', 'bin/linux-x64/gohtml-go-helper', 'dist/cli.js.map']).join('\n'),
    /must not bundle platform helper.*bin\/linux-x64\/gohtml-go-helper[\s\S]*source maps.*dist\/cli\.js\.map/,
  );
  assert.match(
    validateServerPackage({ ...serverManifest, version: '0.1.0' }, version, ['LICENSE']).join('\n'),
    /server package version must be 1\.0\.0/,
  );

  const linux = TARGETS.find((target) => target.label === 'linux-x64')!;
  const helperManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'platform-linux-x64', 'package.json'), 'utf8'));
  assert.deepEqual(validateHelperPackage(helperManifest, linux, version, ['bin/gohtml-go-helper', 'LICENSE', 'package.json']), []);
  assert.match(
    validateHelperPackage(helperManifest, linux, version, ['LICENSE', 'package.json']).join('\n'),
    /missing bin\/gohtml-go-helper/,
  );
  assert.match(
    validateHelperPackage({ ...helperManifest, cpu: ['arm64'] }, linux, version, ['bin/gohtml-go-helper']).join('\n'),
    /cpu must be \[x64\]/,
  );
  assert.match(
    validateHelperPackage({ ...helperManifest, name: '@gohtml/helper-linux-arm64' }, linux, version, ['bin/gohtml-go-helper']).join('\n'),
    /name must be @gohtml\/helper-linux-x64/,
  );
});

test('checksum manifest validation rejects tampering, missing files, duplicates, and unsafe paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-checksums-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.tgz'), 'alpha');
    fs.writeFileSync(path.join(dir, 'b.json'), 'beta');
    const manifest = formatChecksumManifest([
      { name: 'b.json', hash: sha256File(path.join(dir, 'b.json')) },
      { name: 'a.tgz', hash: sha256File(path.join(dir, 'a.tgz')) },
    ]);
    fs.writeFileSync(path.join(dir, 'SHA256SUMS'), manifest);
    assert.deepEqual(verifyChecksumManifest(dir, ['a.tgz', 'b.json']).errors, []);

    fs.writeFileSync(path.join(dir, 'a.tgz'), 'tampered');
    assert.match(verifyChecksumManifest(dir, ['a.tgz', 'b.json']).errors.join('\n'), /checksum mismatch for a\.tgz/);

    fs.writeFileSync(path.join(dir, 'a.tgz'), 'alpha');
    fs.rmSync(path.join(dir, 'b.json'));
    assert.match(verifyChecksumManifest(dir, ['a.tgz', 'b.json']).errors.join('\n'), /checksummed file missing: b\.json/);

    assert.match(parseChecksumManifest('not-a-line\n').errors.join('\n'), /malformed checksum/);
    assert.match(parseChecksumManifest(`${'0'.repeat(64)}  ../evil\n`).errors.join('\n'), /unsafe checksum path/);
    assert.match(parseChecksumManifest(`${'0'.repeat(64)}  a\n${'1'.repeat(64)}  a\n`).errors.join('\n'), /duplicate checksum entry/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SBOM, license inventory, notices, and release notes cover all shipped runtime components', () => {
  const version = '1.0.0';
  const inventory = collectReleaseInventory(version);
  assert.deepEqual(checkLicenseInventory(inventory), []);
  const notices = generateNotices(version);
  assert.match(notices, /@gohtml\/language-server/);
  assert.match(notices, /@gohtml\/helper-linux-x64/);
  assert.match(notices, /golang\.org\/x\/tools/);
  assert.match(notices, /go-html-template-escaping-fork/);
  assert.match(notices, /BSD-3-Clause/);

  const sbom = buildSbom(version, inventory);
  assert.deepEqual(validateSbom(sbom, version, inventory), []);
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.equal(sbom.metadata.component.version, version);
  assert.match(sbom.serialNumber, /^urn:uuid:/);
  const names = sbom.components.map((component) => component.name);
  assert.ok(names.includes('@gohtml/language-server'));
  assert.ok(names.includes('@gohtml/helper-win32-arm64'));
  assert.ok(names.includes('golang.org/x/tools'));
  assert.ok(names.includes('go-html-template-escaping-fork'));
  const tampered = structuredClone(sbom);
  tampered.components = tampered.components.filter((component) => component.name !== 'golang.org/x/tools');
  assert.match(validateSbom(tampered, version, inventory).join('\n'), /missing Go module golang\.org\/x\/tools/);

  const notes = generateReleaseNotes(version, { repository: 'example/repo', changes: '- fix: test release notes' });
  assert.deepEqual(validateReleaseNotes(notes, version), []);
  assert.match(notes, /# gohtml-lsp 1\.0\.0/);
  assert.match(notes, /gohtml-language-server-1\.0\.0\.tgz/);
  assert.match(notes, /fix: test release notes/);
  assert.match(notes, /Known limitations/);
  assert.match(validateReleaseNotes(notes.replace('## Installation', '## Setup'), version).join('\n'), /missing required content: ## Installation/);
});

test('V1 documentation reflects GitHub-Releases-only distribution and manual Neovim setup', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'packages', 'language-server', 'README.md'), 'utf8');
  assert.match(readme, /GitHub Releases/);
  assert.match(readme, /not published/i);
  assert.match(readme, /require\('gohtml'\)\.setup/);
  assert.match(readme, /go install \.\/gohelper\/cmd\/gohtml-go-helper/);
  assert.ok(!/npm install (?:-g )?@gohtml\//.test(readme), 'README must not present unpublished public npm install commands');
  const compatibility = fs.readFileSync(path.join(ROOT, 'docs', 'compatibility.md'), 'utf8');
  assert.match(compatibility, /26\.13\.1/);
  assert.match(compatibility, /1\.25.?1\.27/);
  assert.match(compatibility, /0\.11.?0\.13/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'release-checklist.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'known-limitations.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'release-notes-template.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')));
});
