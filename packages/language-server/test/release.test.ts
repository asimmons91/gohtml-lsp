import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ROOT,
  TARGETS,
  assertManifests,
  binaryExecutableName,
  expectedBinaryReleaseAssets,
  formatChecksumManifest,
  parseChecksumManifest,
  parseReleaseTag,
  sha256File,
  validateHelperPackage,
  validateManifests,
  validateServerPackage,
  verifyChecksumManifest,
  vscodeVsixName,
} from '../../../scripts/release-lib.mjs';
import { checkLicenseInventory, collectReleaseInventory } from '../../../scripts/release-inventory.mjs';
import { expectedNodeBinarySha256 } from '../../../scripts/node-runtime.mjs';
import { assertNoSecrets, findSecretInText } from '../../../scripts/secret-scan.mjs';
import { buildSbom, validateSbom } from '../../../scripts/generate-sbom.mjs';
import { generateNotices } from '../../../scripts/generate-notices.mjs';
import { generateReleaseNotes, validateReleaseNotes } from '../../../scripts/generate-release-notes.mjs';

test('release version and tag parsing enforce SemVer RC/final forms', () => {
  assert.deepEqual(parseReleaseTag('v1.0.0'), { tag: 'v1.0.0', version: '1.0.0', prerelease: false, rc: null });
  assert.deepEqual(parseReleaseTag('v1.1.0-rc.2'), { tag: 'v1.1.0-rc.2', version: '1.1.0-rc.2', prerelease: true, rc: 2 });
  for (const bad of ['1.0.0', 'v1.0', 'v1.0.0-beta.1', 'v1.0.0-rc', 'v1.0.0-rc.x', 'v01.0.0', 'v1.0.0-rc.01', '']) {
    assert.throws(() => parseReleaseTag(bad), /invalid release tag/);
  }
  assert.throws(() => parseReleaseTag('v1.02.0'), /invalid release tag/);
  assert.throws(() => parseReleaseTag('v1.0.01'), /invalid release tag/);
  const version = assertManifests();
  assert.match(version, /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/);
  const wrongVersion = version === '9.9.9' ? '8.8.8' : '9.9.9';
  assert.ok(validateManifests(wrongVersion).length > 0);
});

test('binary release asset contract lists six executables and metadata', () => {
  const version = assertManifests();
  const assets = expectedBinaryReleaseAssets(version);
  assert.deepEqual(assets.executables, [
    `gohtml-lsp-${version}-linux-x64`,
    `gohtml-lsp-${version}-linux-arm64`,
    `gohtml-lsp-${version}-darwin-x64`,
    `gohtml-lsp-${version}-darwin-arm64`,
    `gohtml-lsp-${version}-win32-x64.exe`,
    `gohtml-lsp-${version}-win32-arm64.exe`,
  ]);
  assert.deepEqual(assets.vsixs, [
    `gohtml-lsp-${version}-vscode-linux-x64.vsix`,
    `gohtml-lsp-${version}-vscode-linux-arm64.vsix`,
    `gohtml-lsp-${version}-vscode-darwin-x64.vsix`,
    `gohtml-lsp-${version}-vscode-darwin-arm64.vsix`,
    `gohtml-lsp-${version}-vscode-win32-x64.vsix`,
    `gohtml-lsp-${version}-vscode-win32-arm64.vsix`,
  ]);
  assert.equal(binaryExecutableName(version, 'linux-x64'), `gohtml-lsp-${version}-linux-x64`);
  assert.equal(binaryExecutableName(version, 'win32-arm64'), `gohtml-lsp-${version}-win32-arm64.exe`);
  assert.equal(vscodeVsixName(version, 'linux-x64'), `gohtml-lsp-${version}-vscode-linux-x64.vsix`);
  assert.equal(vscodeVsixName(version, 'win32-arm64'), `gohtml-lsp-${version}-vscode-win32-arm64.vsix`);
  assert.equal(assets.sbom, `gohtml-lsp-${version}.cdx.json`);
  assert.equal(assets.notices, 'THIRD_PARTY_NOTICES.md');
  assert.equal(assets.checksums, 'SHA256SUMS');
  assert.deepEqual(assets.uploadable, [
    ...assets.executables,
    ...assets.vsixs,
    `gohtml-lsp-${version}.cdx.json`,
    'THIRD_PARTY_NOTICES.md',
    'SHA256SUMS',
  ]);
  assert.deepEqual(assets.checksummed, [
    ...assets.executables,
    ...assets.vsixs,
    `gohtml-lsp-${version}.cdx.json`,
    'THIRD_PARTY_NOTICES.md',
  ]);
  assert.equal(TARGETS.length, 6);
});

test('package validation rejects bundled helpers, wrong metadata, and missing platform targets', () => {
  const version = assertManifests();
  const wrongVersion = version === '0.1.0' ? '0.2.0' : '0.1.0';
  const serverManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'language-server', 'package.json'), 'utf8'));
  const validServerFiles = ['LICENSE', 'README.md', 'package.json', 'dist/cli.js'];
  assert.deepEqual(validateServerPackage(serverManifest, version, validServerFiles), []);
  assert.match(
    validateServerPackage(serverManifest, version, ['README.md', 'package.json', 'dist/cli.js']).join('\n'),
    /server tarball is missing LICENSE/,
  );
  assert.match(
    validateServerPackage(serverManifest, version, ['bin/linux-x64/gohtml-go-helper', 'dist/cli.js.map']).join('\n'),
    /must not bundle platform helper.*bin\/linux-x64\/gohtml-go-helper[\s\S]*source maps.*dist\/cli\.js\.map/,
  );
  assert.match(
    validateServerPackage(serverManifest, version, [...validServerFiles, 'test/evil.js']).join('\n'),
    /disallowed file: test\/evil\.js/,
  );
  assert.match(
    validateServerPackage({ ...serverManifest, bin: { 'gohtml-lsp': 'dist/other.js' } }, version, validServerFiles).join('\n'),
    /bin\.gohtml-lsp must be dist\/cli\.js/,
  );
  assert.match(
    validateServerPackage({ ...serverManifest, version: wrongVersion }, version, validServerFiles).join('\n'),
    new RegExp(`server package version must be ${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );

  const linux = TARGETS.find((target) => target.label === 'linux-x64')!;
  const helperManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'packages', 'platform-linux-x64', 'package.json'), 'utf8'));
  const validHelperFiles = ['bin/gohtml-go-helper', 'package.json'];
  assert.deepEqual(validateHelperPackage(helperManifest, linux, version, validHelperFiles), []);
  assert.match(
    validateHelperPackage(helperManifest, linux, version, ['package.json']).join('\n'),
    /missing bin\/gohtml-go-helper/,
  );
  assert.match(
    validateHelperPackage(helperManifest, linux, version, [...validHelperFiles, 'test/evil.js']).join('\n'),
    /contains disallowed file: test\/evil\.js/,
  );
  assert.match(
    validateHelperPackage({ ...helperManifest, cpu: ['arm64'] }, linux, version, validHelperFiles).join('\n'),
    /cpu must be \[x64\]/,
  );
  assert.match(
    validateHelperPackage({ ...helperManifest, name: '@gohtml/helper-linux-arm64' }, linux, version, validHelperFiles).join('\n'),
    /name must be @gohtml\/helper-linux-x64/,
  );
});

test('pinned Node runtime checksums include archive and binary hashes for all six targets', () => {
  const hashes = new Set<string>();
  for (const target of TARGETS) {
    const hash = expectedNodeBinarySha256(target.label);
    assert.match(hash, /^[a-f0-9]{64}$/);
    hashes.add(hash);
  }
  assert.equal(hashes.size, TARGETS.length);
});

test('secret scanner rejects tokens and assigned secrets in embedded payloads', () => {
  assert.equal(findSecretInText('clean', 'nothing sensitive here'), null);
  assert.match(findSecretInText('token', `ghp_${'a'.repeat(24)}`) ?? '', /GitHub token/);
  assert.match(findSecretInText('pat', `github_pat_${'a'.repeat(24)}`) ?? '', /GitHub token/);
  assert.match(findSecretInText('aws', `ASIA${'A'.repeat(16)}`) ?? '', /AWS access key/);
  assert.match(findSecretInText('secret', 'AWS_SECRET_ACCESS_KEY="super-secret-value"') ?? '', /assigned secret/);
  assert.match(findSecretInText('secret', 'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG') ?? '', /assigned secret/);
  assert.throws(() => assertNoSecrets('private key', '-----BEGIN OPENSSH PRIVATE KEY-----'), /private key/);
  assert.throws(() => assertNoSecrets('private key', '-----BEGIN ENCRYPTED PRIVATE KEY-----'), /private key/);
  assert.throws(() => assertNoSecrets('private key', '-----BEGIN PGP PRIVATE KEY BLOCK-----'), /private key/);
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
  const version = assertManifests();
  const inventory = collectReleaseInventory(version);
  assert.deepEqual(checkLicenseInventory(inventory), []);
  assert.equal(inventory.nodeRuntime.version, '26.13.1');
  const notices = generateNotices(version);
  const rootLicenseText = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8').replace(/\r\n/g, '\n').trim();
  assert.match(notices, /@gohtml\/language-server/);
  assert.match(notices, /@gohtml\/helper-linux-x64/);
  assert.match(notices, /gohtml-lsp-neovim-plugin/);
  assert.match(notices, /gohtml-lsp-vscode-extension/);
  assert.match(notices, /vscode-languageclient/);
  assert.match(notices, /golang\.org\/x\/tools/);
  assert.match(notices, /go-html-template-escaping-fork/);
  assert.match(notices, /BSD-3-Clause/);
  assert.match(notices, /Copyright \(c\) Microsoft Corporation/);
  assert.match(notices, /## Project license \(MIT\)/);
  assert.ok(notices.includes(rootLicenseText), 'notices must include the full project MIT license text');
  assert.match(notices, /## Embedded Node\.js runtime/);
  assert.match(notices, /Component: `node@26\.13\.1` \(MIT\)/);
  assert.match(notices, /Node\.js is licensed for use as follows/);
  assert.match(notices, /##### ThirdPartyNoticeText\.txt/);
  assert.match(notices, /##### thirdpartynotices\.txt/);
  assert.match(notices, /##### PATENTS/);
  const typescriptPackage = inventory.npmPackages.find((pkg) => pkg.name === 'typescript');
  assert.ok(typescriptPackage?.noticeFiles?.some((notice) => notice.file === 'ThirdPartyNoticeText.txt'));
  const toolsModule = inventory.goModules.find((mod) => mod.path === 'golang.org/x/tools');
  assert.ok(toolsModule?.noticeFiles?.some((notice) => notice.file === 'PATENTS'));
  assert.ok(!notices.includes('no standalone LICENSE file was shipped'), 'notices must contain real license text, not placeholders');

  const sbom = buildSbom(version, inventory);
  assert.deepEqual(validateSbom(sbom, version, inventory), []);
  const missingNodeInventory = structuredClone(inventory) as any;
  delete missingNodeInventory.nodeRuntime;
  assert.match(validateSbom(sbom, version, missingNodeInventory).join('\n'), /missing embedded Node runtime/);
  assert.match(validateSbom(sbom, version, { ...inventory, npmPackages: undefined } as any).join('\n'), /SBOM inventory incomplete/);
  assert.equal(sbom.bomFormat, 'CycloneDX');
  assert.equal(sbom.specVersion, '1.5');
  assert.equal(sbom.metadata.component.version, version);
  assert.match(sbom.serialNumber, /^urn:uuid:/);
  const names = sbom.components.map((component) => component.name);
  assert.ok(names.includes('@gohtml/language-server'));
  assert.ok(names.includes('@gohtml/helper-win32-arm64'));
  assert.ok(names.includes('gohtml-lsp-neovim-plugin'));
  assert.ok(names.includes('gohtml-lsp-vscode-extension'));
  assert.ok(names.includes('vscode-languageclient'));
  assert.ok(names.includes('golang.org/x/tools'));
  assert.ok(names.includes('go-html-template-escaping-fork'));
  assert.ok(names.includes('node'));
  const tampered = structuredClone(sbom);
  tampered.components = tampered.components.filter((component) => component.name !== 'golang.org/x/tools');
  assert.match(validateSbom(tampered, version, inventory).join('\n'), /missing component golang\.org\/x\/tools/);
  const nodeTampered = structuredClone(sbom);
  const nodeComponent = nodeTampered.components.find((component: any) => component.name === 'node');
  nodeComponent.version = '26.0.0';
  assert.match(validateSbom(nodeTampered, version, inventory).join('\n'), /missing component node@26\.13\.1/);
  const extra = structuredClone(sbom);
  extra.components.push({
    type: 'library',
    'bom-ref': 'pkg:generic/extra@1.0.0',
    name: 'extra',
    version: '1.0.0',
    purl: 'pkg:generic/extra@1.0.0',
    licenses: [{ license: { id: 'MIT' } }],
  });
  assert.match(validateSbom(extra, version, inventory).join('\n'), /unexpected component extra@1\.0\.0/);
  const missingEdge = structuredClone(sbom);
  missingEdge.dependencies[0].dependsOn.pop();
  assert.match(validateSbom(missingEdge, version, inventory).join('\n'), /root dependency list missing component bom-ref/);
  const purlTampered = structuredClone(sbom);
  purlTampered.components[0].purl = 'pkg:npm/evil@9.9.9';
  assert.match(validateSbom(purlTampered, version, inventory).join('\n'), /purl must be/);
  const licenseTampered = structuredClone(sbom);
  licenseTampered.components[0].licenses = [{ license: { id: 'GPL-3.0-only' } }];
  assert.match(validateSbom(licenseTampered, version, inventory).join('\n'), /invalid\/empty license/);
  const hashTampered = structuredClone(sbom);
  const hashed = hashTampered.components.find((component) => Array.isArray(component.hashes) && component.hashes.length > 0)!;
  hashed.hashes[0].content = '00';
  assert.match(validateSbom(hashTampered, version, inventory).join('\n'), /hashes do not match inventory/);
  const metadataTampered = structuredClone(sbom);
  metadataTampered.metadata.component.licenses = [{ license: { id: 'Apache-2.0' } }];
  assert.match(validateSbom(metadataTampered, version, inventory).join('\n'), /metadata\.component license must be MIT/);

  const notes = generateReleaseNotes(version, { repository: 'example/repo', changes: '- fix: test release notes' });
  assert.deepEqual(validateReleaseNotes(notes, version), []);
  assert.match(notes, new RegExp(`# gohtml-lsp ${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.match(notes, new RegExp(`gohtml-lsp-${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-linux-x64`));
  assert.match(notes, /--extract-plugin/);
  assert.match(notes, /embedded Node\.js runtime/);
  assert.match(notes, /Project license|MIT/);
  assert.match(notes, /fix: test release notes/);
  assert.match(notes, /Known limitations/);
  assert.match(notes, /gh attestation verify/);
  assert.match(notes, /XDG_CACHE_HOME\/gohtml-lsp/);
  assert.match(notes, /Library\/Caches\/gohtml-lsp/);
  assert.match(notes, /LOCALAPPDATA.*gohtml-lsp/);
  assert.match(notes, /GOHTML_CACHE_DIR/);
  assert.match(notes, /uninstall/i);
  assert.ok(!notes.includes('gohtml-language-server-'), 'release notes must not advertise retired tarball assets');
  assert.match(validateReleaseNotes(notes.replace('## Installation', '## Setup'), version).join('\n'), /missing required content: ## Installation/);
  assert.match(
    validateReleaseNotes(notes.split('Library/Caches/gohtml-lsp').join('Library/Caches/removed'), version).join('\n'),
    /missing required content: Library\/Caches\/gohtml-lsp/,
  );
  assert.match(notes, /expected one SHA256SUMS entry/);
  assert.match(notes, new RegExp(`gohtml-lsp-${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-vscode-linux-x64\\.vsix`));
  assert.match(notes, /code --install-extension/);
  assert.match(notes, /Marketplace/);
  assert.match(notes, /VS Code/);
  const baseNotes = generateReleaseNotes(version, { repository: 'example/repo', base: 'HEAD' });
  assert.match(baseNotes, /Initial V1\.2 single-binary and VS Code extension release\./);
  assert.deepEqual(validateReleaseNotes(baseNotes, version), []);
  assert.throws(() => generateReleaseNotes(version, { repository: 'example/repo', base: 'no-such-ref-for-test' }), /invalid release-notes base ref/);
});

test('V1.1 documentation reflects single-binary distribution, plugin extraction, migration, and workspace trust', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'packages', 'language-server', 'README.md'), 'utf8');
  assert.match(readme, /GitHub Releases single executable|single executable/i);
  assert.match(readme, /not published/i);
  assert.match(readme, /--extract-plugin/);
  assert.match(readme, /require\('gohtml'\)\.setup/);
  assert.match(readme, /Go 1\.25.?1\.27/);
  assert.match(readme, /gopls/);
  assert.match(readme, /embedded Node/i);
  assert.match(readme, /--force/);
  assert.match(readme, /Workspace trust and security/);
  assert.match(readme, /never executes Go templates/i);
  assert.match(readme, /GOHTML_CACHE_DIR/);
  assert.match(readme, /expected one SHA256SUMS entry/);
  assert.ok(!/npm install (?:-g )?@gohtml\//.test(readme), 'README must not present unpublished public npm install commands');
  assert.ok(!/npm install --no-save \.\/gohtml-language-server/.test(readme), 'README must not present retired tarball install commands');
  assert.ok(!/curl -LO .*gohtml-language-server-/.test(readme), 'README must not present retired tarball download commands');
  assert.ok(!/templateExtensions = \[\]/.test(readme), 'README must not misuse gohtml-lsp templateExtensions for gopls exclusion');
  const rootReadme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(rootReadme, /AI agents and opencode/i);
  for (const doc of ['install.md', 'configuration.md', 'usage.md', 'troubleshooting.md', 'vscode.md']) {
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', doc)), `missing end-user doc: docs/${doc}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, 'packages', 'nvim', 'README.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'packages', 'nvim', 'doc', 'gohtml-lsp.txt')));
  assert.ok(fs.existsSync(path.join(ROOT, 'packages', 'vscode', 'README.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'packages', 'vscode', 'schemas', 'gohtml-lsp.schema.json')));
  assert.ok(fs.existsSync(path.join(ROOT, 'packages', 'vscode', 'syntaxes', 'gotmpl.tmLanguage.json')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'adr', '0004-vscode-extension-distribution.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'phase-5-report.md')));
  const compatibility = fs.readFileSync(path.join(ROOT, 'docs', 'compatibility.md'), 'utf8');
  assert.match(compatibility, /26\.13\.1/);
  assert.match(compatibility, /1\.25.?1\.27/);
  assert.match(compatibility, /0\.11.?0\.13/);
  assert.match(compatibility, /--extract-plugin/);
  assert.match(compatibility, /1\.91\.0/);
  assert.match(compatibility, /1\.148\.0/);
  assert.match(compatibility, /vscode-linux-x64\.vsix/);
  assert.match(compatibility, /Go 1\.25–1\.27.*installed separately/i);
  const roadmap = fs.readFileSync(path.join(ROOT, 'docs', 'roadmap.md'), 'utf8');
  assert.ok(!/templateExtensions = \[\]/.test(roadmap), 'roadmap must not recommend clearing gohtml-lsp templateExtensions for gopls');
  const checklist = fs.readFileSync(path.join(ROOT, 'docs', 'release-checklist.md'), 'utf8');
  assert.match(checklist, /perf:measure/);
  assert.match(checklist, /pack:binary/);
  assert.match(checklist, /codesign --verify/);
  assert.match(checklist, /pack:vscode/);
  assert.match(checklist, /VS Code/);
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'adr', '0003-single-binary-distribution.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'phase-4-report.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'known-limitations.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'release-notes-template.md')));
  assert.ok(fs.existsSync(path.join(ROOT, 'LICENSE')));
  assert.ok(fs.existsSync(path.join(ROOT, 'licenses', 'node', 'LICENSE')));
  for (const duplicate of [
    path.join('packages', 'language-server', 'LICENSE'),
    path.join('packages', 'nvim', 'LICENSE'),
    path.join('packages', 'protocol', 'LICENSE'),
    ...TARGETS.map((target) => path.join('packages', `platform-${target.label}`, 'LICENSE')),
  ]) {
    assert.ok(!fs.existsSync(path.join(ROOT, duplicate)), `duplicate package LICENSE should be removed: ${duplicate}`);
  }
});

test('binary release and CI workflows enforce build matrix, canonical clean-install, signing, checksums, attestations, and RC gates', () => {
  const release = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'release.yml'), 'utf8');
  assert.ok(!/npm publish|npm\s+publish/.test(release), 'release workflow must not publish to npm');
  assert.ok(!/gohtml-helper-.*\.tgz|gohtml-language-server-.*\.tgz/.test(release), 'release workflow must not publish tarballs');
  assert.match(release, /requires a verified passing v\$\{base\}-rc/);
  assert.match(release, /actions\/attest@v4/);
  assert.match(release, /--draft/);
  assert.match(release, /CREATED=1/);
  assert.match(release, /gh release edit "\$TAG" --draft=false --prerelease/);
  assert.match(release, /gh release edit "\$TAG" --draft=false/);
  assert.match(release, /gh release upload/);
  assert.match(release, /gh release download/);
  assert.match(release, /sha256sum -c SHA256SUMS/);
  assert.match(release, /gh attestation verify/);
  assert.match(release, /--signer-workflow/);
  assert.match(release, /--source-ref/);
  assert.match(release, /persist-credentials: false/);
  assert.match(release, /merge-base --is-ancestor/);
  assert.match(release, /verify-release-tag\.mjs/);
  assert.match(release, /all_releases=\$\(gh api/);
  assert.match(release, /build-binaries/);
  assert.match(release, /pack-binary\.mjs --target/);
  assert.match(release, /pack-vscode\.mjs --target/);
  assert.match(release, /verify:vsix -- --metadata-only/);
  assert.match(release, /gohtml-lsp-\*-vscode-linux-x64\.vsix/);
  assert.match(release, /gohtml-lsp-\*-vscode-win32-arm64\.vsix/);
  assert.match(release, /vscode-\$\{label\}\.vsix/);
  assert.match(release, /pack:binary:finalize/);
  assert.match(release, /verify:binary -- --metadata-only/);
  assert.match(release, /clean-install canonical/);
  assert.ok((release.match(/needs: \[validate, finalize\]/g) ?? []).length >= 2, 'finalize consumer jobs must directly depend on validate for sha output');
  assert.match(release, /expectedBinaryReleaseAssets/);
  assert.match(release, /Restore Unix executable modes after artifact download/);
  assert.match(release, /find dist -maxdepth 1 -type f -name 'gohtml-lsp-\*' ! -name '\*\.exe' -exec chmod \+x/);
  assert.match(release, /golang\.org\/x\/tools\/gopls@v0\.25\.0/);
  assert.match(release, /golang\.org\/x\/tools\/gopls@\$\{\{ matrix\.gopls \}\}/);
  assert.match(release, /gopls: 'v0\.21\.0'[\s\S]*gopls: 'v0\.23\.0'[\s\S]*gopls: 'v0\.25\.0'/);
  assert.match(release, /binary-compat/);
  assert.match(release, /go: '1\.25\.x'[\s\S]*go: '1\.26\.x'[\s\S]*go: '1\.27\.x'/);
  assert.match(release, /neovim: 'v0\.11\.0'[\s\S]*neovim: 'v0\.12\.0'[\s\S]*neovim: 'v0\.13\.0'/);
  assert.match(release, /--report binary-report-/);
  assert.match(release, /binary-report-summary\.mjs/);
  assert.ok((release.match(/run: npm run build\r?\n/g) ?? []).length >= 4, 'release verification jobs must build the server bundle before secret scanning');
  assert.match(release, /finalize:[\s\S]*run: npm run build\r?\n/);
  assert.ok((release.match(/npm run corpus:fetch/g) ?? []).length >= 2, 'release binary jobs must fetch the pinned corpus for packaged acceptance coverage');
  assert.ok((release.match(/go -C \.corpus\/gophish mod download/g) ?? []).length >= 2, 'release binary jobs must pre-download pinned gophish modules for packaged acceptance');
  assert.equal((release.match(/uses: actions\/checkout@v4/g) ?? []).length, 6);
  assert.equal((release.match(/persist-credentials: false/g) ?? []).length, 6);

  const ci = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.match(ci, /clean-install/);
  assert.match(ci, /windows-11-arm/);
  assert.match(ci, /nvim-win-arm64\.zip/);
  assert.match(ci, /pack-binary\.mjs --target/);
  assert.match(ci, /pack-vscode\.mjs --target/);
  assert.match(ci, /verify:vsix/);
  assert.match(ci, /vscode-compat/);
  assert.match(ci, /test:vscode:integration/);
  assert.match(ci, /vscode: '1\.91\.0'/);
  assert.match(ci, /vscode: '1\.148\.0'/);
  assert.match(ci, /test:binary/);
  assert.match(ci, /golang\.org\/x\/tools\/gopls@v0\.25\.0/);
  assert.match(ci, /golang\.org\/x\/tools\/gopls@\$\{\{ matrix\.gopls \}\}/);
  assert.match(ci, /gopls: 'v0\.21\.0'[\s\S]*gopls: 'v0\.23\.0'[\s\S]*gopls: 'v0\.25\.0'/);
  assert.match(ci, /binary-compat/);
  assert.match(ci, /go: '1\.25\.x'[\s\S]*go: '1\.26\.x'[\s\S]*go: '1\.27\.x'/);
  assert.match(ci, /neovim: 'v0\.11\.0'[\s\S]*neovim: 'v0\.12\.0'[\s\S]*neovim: 'v0\.13\.0'/);
  assert.match(ci, /release-dry-run/);
  assert.match(ci, /name: executable-\$\{\{ matrix\.label \}\}/);
  assert.match(ci, /pattern: executable-\*/);
  assert.match(ci, /Restore Unix executable modes after artifact download/);
  assert.match(ci, /pack:binary:finalize/);
  assert.match(ci, /verify:binary -- --metadata-only/);
  assert.match(ci, /release-dry-run:[\s\S]*run: npm run build\r?\n/);
  assert.ok((ci.match(/npm run corpus:fetch/g) ?? []).length >= 2, 'CI binary jobs must fetch the pinned corpus for packaged acceptance coverage');
  assert.ok((ci.match(/go -C \.corpus\/gophish mod download/g) ?? []).length >= 2, 'CI binary jobs must pre-download pinned gophish modules for packaged acceptance');
  assert.match(ci, /npm run corpus:scan/);
  assert.match(ci, /npm run perf:measure/);
  assert.match(ci, /v0\.12\.0/);
  assert.match(ci, /26\.13\.1/);
  assert.match(ci, /26\.x/);

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.match(pkg.scripts['pack:binary:dev'], /--allow-unsigned-darwin/);
  assert.match(pkg.scripts['pack:binary:dev'], /--finalize-only/);
  assert.match(pkg.scripts['test:release'], /pack:binary:dev/);
  assert.match(pkg.scripts['test:release'], /test:binary/);
  assert.match(pkg.scripts['test:release'], /verify:vsix/);
  assert.match(pkg.scripts['pack:vscode'], /pack-vscode\.mjs --all/);
  assert.match(pkg.scripts['pack:vscode:dev'], /--allow-unsigned-darwin/);
});

test('issue templates collect V1.1 executable/runtime details without requiring a user Node install', () => {
  const bug = fs.readFileSync(path.join(ROOT, '.github', 'ISSUE_TEMPLATE', 'bug_report.yml'), 'utf8');
  assert.match(bug, /--print-manifest/);
  assert.ok(!/Output of `node --version`/.test(bug), 'bug report must not require a user-installed Node runtime');
  assert.match(bug, /gohtml-lsp version and executable target/i);
  assert.match(bug, /embedded Node runtime/i);
  assert.match(bug, /--extract-plugin|--print-helper-path/);
  assert.match(bug, /Visual Studio Code/);
  assert.match(bug, /vscode_version/);
  assert.match(bug, /VS Code VSIX/);
  const feature = fs.readFileSync(path.join(ROOT, '.github', 'ISSUE_TEMPLATE', 'feature_request.yml'), 'utf8');
  assert.match(feature, /embedded Node/i);
  assert.match(feature, /Go, gopls, (?:and )?Neovim|Go\/gopls\/Neovim/i);
  const config = fs.readFileSync(path.join(ROOT, '.github', 'ISSUE_TEMPLATE', 'config.yml'), 'utf8');
  assert.match(config, /V1\.1 limitations/);
  assert.match(config, /docs\/vscode\.md/);
});
