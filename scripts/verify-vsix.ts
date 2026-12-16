import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EXTENSION_NAME,
  EXTENSION_PUBLISHER,
  ROOT,
  TARGETS,
  VSCODE_ENGINE,
  assertManifests,
  binaryExecutableName,
  expectedBinaryReleaseAssets,
  getReleaseVersion,
  sha256File,
  verifyChecksumManifest,
  vscodeVsixName,
  type ReleaseTarget,
} from './release-lib.mjs';
import { findSecretInText, listFilesRecursive } from './secret-scan.mjs';
import { listZipEntries, readZipEntry, type ZipEntry } from './vsix-utils.mjs';
import { validateBuildManifest } from '../packages/vscode/src/config';

const distDir = path.join(ROOT, 'dist');

export interface VerifyVsixOptions {
  allowUnsignedDarwin?: boolean;
  requireCanonicalExecutable?: boolean;
}

export interface VerifyVsixResult {
  version: string;
  target: string;
  asset: string;
  sizeBytes: number;
  executableSha256: string;
  unsignedDarwin: boolean;
  entryCount: number;
}

function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function sha256Buffer(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function parseJsonEntry<T>(vsixPath: string, entries: ZipEntry[], name: string): T {
  const entry = entries.find((candidate) => candidate.name === name);
  ensure(entry, `missing ${name} in ${path.basename(vsixPath)}`);
  try {
    return JSON.parse(readZipEntry(vsixPath, entry).toString('utf8')) as T;
  } catch (error) {
    throw new Error(`invalid JSON in ${name} of ${path.basename(vsixPath)}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function validateExtensionManifest(manifest: any, version: string): string[] {
  const errors: string[] = [];
  const check = (condition: boolean, message: string): void => {
    if (!condition) errors.push(message);
  };
  check(manifest?.name === EXTENSION_NAME, `extension package name must be ${EXTENSION_NAME}`);
  check(manifest?.publisher === EXTENSION_PUBLISHER, `extension publisher must be ${EXTENSION_PUBLISHER}`);
  check(manifest?.version === version, `extension version must be ${version}, found ${String(manifest?.version)}`);
  check(manifest?.license === 'MIT', 'extension license must be MIT');
  check(manifest?.engines?.vscode === VSCODE_ENGINE, `extension engines.vscode must be ${VSCODE_ENGINE}`);
  check(manifest?.main === './out/extension.js', 'extension main must be ./out/extension.js');
  check(Array.isArray(manifest?.extensionKind) && manifest.extensionKind.includes('workspace'), 'extensionKind must include workspace');
  check(manifest?.capabilities?.untrustedWorkspaces?.supported === false, 'extension must not run in untrusted workspaces');
  check(manifest?.capabilities?.virtualWorkspaces?.supported === false, 'extension must not run in virtual workspaces');
  const languages = Array.isArray(manifest?.contributes?.languages) ? manifest.contributes.languages : [];
  const gotmpl = languages.find((language: any) => language?.id === 'gotmpl');
  check(Boolean(gotmpl), 'languages must contribute gotmpl');
  check(
    JSON.stringify(gotmpl?.extensions) === JSON.stringify(['.gotmpl', '.gohtml', '.tmpl']),
    'gotmpl language extensions must be [.gotmpl, .gohtml, .tmpl]',
  );
  check(!languages.some((language: any) => language?.id === 'html'), 'extension must not contribute the html language');
  const grammars = Array.isArray(manifest?.contributes?.grammars) ? manifest.contributes.grammars : [];
  check(
    grammars.some((grammar: any) => grammar?.language === 'gotmpl' && grammar?.scopeName === 'source.gotmpl' && grammar?.path === './syntaxes/gotmpl.tmLanguage.json'),
    'grammar contribution must map gotmpl to source.gotmpl',
  );
  const jsonValidation = Array.isArray(manifest?.contributes?.jsonValidation) ? manifest.contributes.jsonValidation : [];
  check(
    jsonValidation.some((entry: any) => Array.isArray(entry?.fileMatch) && entry.fileMatch.includes('.gohtml-lsp.json') && entry?.url === './schemas/gohtml-lsp.schema.json'),
    'jsonValidation must validate .gohtml-lsp.json with the bundled schema',
  );
  const properties = manifest?.contributes?.configuration?.properties ?? {};
  for (const requiredSetting of ['gohtmlLsp.executable', 'gohtmlLsp.helperPath', 'gohtmlLsp.cacheDir', 'gohtmlLsp.configPath', 'gohtmlLsp.trace.server']) {
    check(Object.prototype.hasOwnProperty.call(properties, requiredSetting), `missing extension setting ${requiredSetting}`);
  }
  check(!Object.prototype.hasOwnProperty.call(properties, 'gohtmlLsp.html'), 'extension must not expose a gohtmlLsp.html language-attachment setting');
  const commands = Array.isArray(manifest?.contributes?.commands) ? manifest.contributes.commands.map((command: any) => command?.command) : [];
  for (const requiredCommand of ['gohtmlLsp.restart', 'gohtmlLsp.showManifest', 'gohtmlLsp.checkSetup']) {
    check(commands.includes(requiredCommand), `missing extension command ${requiredCommand}`);
  }
  const activationEvents = Array.isArray(manifest?.activationEvents) ? manifest.activationEvents : [];
  check(activationEvents.includes('onLanguage:gotmpl'), 'activationEvents must include onLanguage:gotmpl');
  return errors;
}

export function verifyVsixArtifact(
  targetOrLabel: ReleaseTarget | string,
  version: string,
  options: VerifyVsixOptions = {},
): VerifyVsixResult {
  const target = typeof targetOrLabel === 'string'
    ? TARGETS.find((candidate) => candidate.label === targetOrLabel)
    : targetOrLabel;
  ensure(target, `unsupported target label: ${String(targetOrLabel)}`);
  const asset = vscodeVsixName(version, target);
  const vsixPath = path.join(distDir, asset);
  ensure(fs.existsSync(vsixPath), `missing VSIX asset: ${asset}`);
  const entries = listZipEntries(vsixPath);
  const names = entries.map((entry) => entry.name);
  ensure(new Set(names).size === names.length, `${asset}: duplicate zip entry names`);
  const errors: string[] = [];

  const requiredEntries = [
    'extension/package.json',
    'extension/out/extension.js',
    'extension/THIRD_PARTY_NOTICES.md',
    'extension/language-configuration.json',
    'extension/syntaxes/gotmpl.tmLanguage.json',
    'extension/schemas/gohtml-lsp.schema.json',
    'extension/resources/build-manifest.json',
    'extension.vsixmanifest',
  ];
  for (const required of requiredEntries) {
    if (!names.includes(required)) errors.push(`${asset}: missing required entry ${required}`);
  }
  if (!names.includes('extension/README.md') && !names.includes('extension/readme.md')) {
    errors.push(`${asset}: missing required extension README`);
  }
  if (!names.includes('extension/LICENSE') && !names.includes('extension/LICENSE.txt')) {
    errors.push(`${asset}: missing required extension LICENSE`);
  }
  const exeName = target.platform === 'win32' ? 'gohtml-lsp.exe' : 'gohtml-lsp';
  const executableEntry = `extension/resources/bin/${target.label}/${exeName}`;
  if (!names.includes(executableEntry)) errors.push(`${asset}: missing target executable ${executableEntry}`);
  const binEntries = names.filter((name) => name.startsWith('extension/resources/bin/'));
  for (const entry of binEntries) {
    if (entry !== executableEntry) errors.push(`${asset}: unexpected target/host payload ${entry}`);
  }
  for (const entry of names) {
    if (entry.startsWith('extension/node_modules/')) errors.push(`${asset}: VSIX must not require external node_modules (${entry})`);
    if (entry.endsWith('.map')) errors.push(`${asset}: VSIX must not include source maps (${entry})`);
    if (/(^|\/)(src|test|tests)(\/|$)/.test(entry.replace(/^extension\//, ''))) {
      errors.push(`${asset}: VSIX contains development-only path ${entry}`);
    }
  }
  if (errors.length > 0) throw new Error(`VSIX validation failed:\n${errors.map((error) => `- ${error}`).join('\n')}`);

  const extensionManifest = parseJsonEntry<any>(vsixPath, entries, 'extension/package.json');
  const manifestErrors = validateExtensionManifest(extensionManifest, version);
  if (manifestErrors.length > 0) {
    throw new Error(`VSIX extension manifest validation failed for ${asset}:\n${manifestErrors.map((error) => `- ${error}`).join('\n')}`);
  }
  const buildManifest = parseJsonEntry<any>(vsixPath, entries, 'extension/resources/build-manifest.json');
  const buildErrors = validateBuildManifest(buildManifest, {
    version,
    extensionPublisher: EXTENSION_PUBLISHER,
    extensionName: EXTENSION_NAME,
    vscodeEngine: VSCODE_ENGINE,
    target: {
      platform: target.platform as 'linux' | 'darwin' | 'win32',
      arch: target.arch as 'x64' | 'arm64',
      label: target.label,
      executableName: exeName,
    },
  });
  if (buildErrors.length > 0) {
    throw new Error(`VSIX build manifest validation failed for ${asset}:\n${buildErrors.map((error) => `- ${error}`).join('\n')}`);
  }
  if (buildManifest.unsignedDarwin && !options.allowUnsignedDarwin) {
    throw new Error(`${asset}: unsigned Darwin development artifact is not publishable (build manifest unsignedDarwin=true)`);
  }

  const vsixManifest = readZipEntry(vsixPath, entries.find((entry) => entry.name === 'extension.vsixmanifest')!).toString('utf8');
  const targetPlatformMatch = /TargetPlatform\s*=\s*["']([^"']+)["']/i.exec(vsixManifest);
  if (!targetPlatformMatch || targetPlatformMatch[1] !== target.label) {
    throw new Error(`${asset}: VSIX manifest TargetPlatform must be ${target.label}, found ${targetPlatformMatch?.[1] ?? 'missing'}`);
  }

  const grammar = parseJsonEntry<any>(vsixPath, entries, 'extension/syntaxes/gotmpl.tmLanguage.json');
  if (grammar?.scopeName !== 'source.gotmpl') throw new Error(`${asset}: grammar scopeName must be source.gotmpl`);
  const schema = parseJsonEntry<any>(vsixPath, entries, 'extension/schemas/gohtml-lsp.schema.json');
  if (schema?.type !== 'object' || schema?.properties?.templateRoots?.type !== 'array') {
    throw new Error(`${asset}: config JSON schema is missing required object structure`);
  }
  const languageConfig = parseJsonEntry<any>(vsixPath, entries, 'extension/language-configuration.json');
  if (!Array.isArray(languageConfig?.brackets)) throw new Error(`${asset}: language-configuration.json missing brackets`);
  const noticesEntry = entries.find((entry) => entry.name === 'extension/THIRD_PARTY_NOTICES.md')!;
  const noticesData = readZipEntry(vsixPath, noticesEntry);
  const notices = noticesData.toString('utf8');
  for (const needle of ['vscode-languageclient', 'gohtml-lsp-vscode-extension', 'Project license (MIT)']) {
    if (!notices.includes(needle)) throw new Error(`${asset}: bundled THIRD_PARTY_NOTICES.md missing ${needle}`);
  }
  const normalizeText = (data: Buffer): string => data.toString('utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const rootNotices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'));
  if (normalizeText(noticesData) !== normalizeText(rootNotices)) {
    throw new Error(`${asset}: bundled THIRD_PARTY_NOTICES.md is out of date with repository THIRD_PARTY_NOTICES.md; regenerate notices before packaging`);
  }

  const executableData = readZipEntry(vsixPath, entries.find((entry) => entry.name === executableEntry)!);
  const executableHash = sha256Buffer(executableData);
  if (executableHash !== buildManifest.executableSha256) {
    throw new Error(`${asset}: embedded executable SHA-256 ${executableHash} does not match build manifest ${buildManifest.executableSha256}`);
  }
  if (executableData.length !== buildManifest.executableSize) {
    throw new Error(`${asset}: embedded executable size ${executableData.length} does not match build manifest ${buildManifest.executableSize}`);
  }
  const executableZipEntry = entries.find((entry) => entry.name === executableEntry);
  if (target.platform !== 'win32' && executableZipEntry && executableZipEntry.mode !== 0 && (executableZipEntry.mode & 0o111) === 0) {
    throw new Error(`${asset}: embedded Unix executable lacks executable mode bits (mode ${executableZipEntry.mode.toString(8)})`);
  }
  if (target.platform === 'darwin' && process.platform === 'darwin' && !options.allowUnsignedDarwin) {
    const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gohtml-vsix-codesign-'));
    const extracted = path.join(verifyDir, exeName);
    try {
      fs.writeFileSync(extracted, executableData, { mode: 0o700 });
      execFileSync('codesign', ['--verify', '--strict', extracted], { stdio: 'pipe' });
    } catch (error) {
      throw new Error(`${asset}: embedded macOS executable failed codesign verification after VSIX extraction: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }
  }
  const canonicalExecutable = path.join(distDir, binaryExecutableName(version, target));
  if (options.requireCanonicalExecutable !== false || fs.existsSync(canonicalExecutable)) {
    ensure(fs.existsSync(canonicalExecutable), `${asset}: missing canonical executable ${path.basename(canonicalExecutable)}`);
    const canonicalData = fs.readFileSync(canonicalExecutable);
    if (sha256File(canonicalExecutable) !== executableHash || !canonicalData.equals(executableData)) {
      throw new Error(`${asset}: embedded executable is not byte-identical to canonical ${path.basename(canonicalExecutable)}`);
    }
  }

  // Scan text entries and the embedded binary for secret-like content (the
  // stock Node runtime's PEM parser header literals are covered by the pinned
  // canonical executable checksum and existing binary verification).
  for (const entry of entries) {
    if (disabledSecretScanEntry(entry.name)) continue;
    const data = readZipEntry(vsixPath, entry);
    let text: string;
    if (entry.name === executableEntry) {
      text = data.toString('latin1');
    } else {
      text = data.includes(0) ? data.toString('latin1') : data.toString('utf8');
    }
    const skipPatterns = entry.name === executableEntry ? ['private key'] : [];
    const secret = findSecretInText(`${asset}:${entry.name}`, text, skipPatterns);
    if (secret) throw new Error(secret);
  }

  for (const sourceFile of listFilesRecursive(path.join(ROOT, 'packages', 'vscode', 'src'))) {
    const sourcePath = path.join(ROOT, 'packages', 'vscode', 'src', sourceFile);
    const text = fs.readFileSync(sourcePath, 'utf8');
    const secret = findSecretInText(`packages/vscode/src/${sourceFile}`, text);
    if (secret) throw new Error(secret);
  }

  return {
    version,
    target: target.label,
    asset,
    sizeBytes: fs.statSync(vsixPath).size,
    executableSha256: executableHash,
    unsignedDarwin: Boolean(buildManifest.unsignedDarwin),
    entryCount: entries.length,
  };
}

function disabledSecretScanEntry(name: string): boolean {
  return name === 'extension/THIRD_PARTY_NOTICES.md';
}

export function verifyAllVsixArtifacts(
  version: string,
  options: VerifyVsixOptions = {},
): VerifyVsixResult[] {
  const results = TARGETS.map((target) => verifyVsixArtifact(target, version, options));
  return results;
}

export function verifyVscodeReleaseMetadata(version: string, options: VerifyVsixOptions = {}): VerifyVsixResult[] {
  const results = verifyAllVsixArtifacts(version, options);
  const assets = expectedBinaryReleaseAssets(version);
  const checksumFile = path.join(distDir, assets.checksums);
  ensure(fs.existsSync(checksumFile), `missing checksum manifest: ${assets.checksums}`);
  const checksum = verifyChecksumManifest(distDir, assets.checksummed, checksumFile);
  if (checksum.errors.length > 0) {
    throw new Error(`release checksums invalid:\n${checksum.errors.map((error) => `- ${error}`).join('\n')}`);
  }
  const notices = fs.readFileSync(path.join(distDir, assets.notices), 'utf8');
  for (const needle of ['vscode-languageclient', 'gohtml-lsp-vscode-extension']) {
    ensure(notices.includes(needle), `${assets.notices}: missing ${needle}`);
  }
  const sbom = JSON.parse(fs.readFileSync(path.join(distDir, assets.sbom), 'utf8'));
  const componentNames = Array.isArray(sbom.components) ? sbom.components.map((component: any) => component?.name) : [];
  for (const required of ['gohtml-lsp-vscode-extension', 'vscode-languageclient']) {
    ensure(componentNames.includes(required), `${assets.sbom}: missing component ${required}`);
  }
  const notesPath = path.join(distDir, assets.releaseNotes);
  if (fs.existsSync(notesPath)) {
    const notes = fs.readFileSync(notesPath, 'utf8');
    for (const target of TARGETS) {
      ensure(notes.includes(vscodeVsixName(version, target)), `${assets.releaseNotes}: missing VSIX link for ${target.label}`);
    }
  }
  return results;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const allowUnsignedDarwin = args.includes('--allow-unsigned-darwin');
  const metadataOnly = args.includes('--metadata-only');
  const all = args.includes('--all');
  let targetArg: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target' && args[i + 1]) targetArg = args[++i];
  }
  try {
    const version = assertManifests(getReleaseVersion());
    const options: VerifyVsixOptions = { allowUnsignedDarwin, requireCanonicalExecutable: true };
    let results: VerifyVsixResult[];
    if (metadataOnly) {
      results = verifyVscodeReleaseMetadata(version, options);
    } else if (all) {
      results = verifyAllVsixArtifacts(version, options);
    } else {
      const label = targetArg ?? `${process.platform}-${process.arch}`;
      results = [verifyVsixArtifact(label, version, options)];
    }
    console.log(JSON.stringify({ verified: results.length, results }));
  } catch (error) {
    console.error(`VSIX verification failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
