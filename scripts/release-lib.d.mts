export const ROOT: string;

export interface ReleaseTarget {
  platform: string;
  arch: string;
  label: string;
  goos: string;
  goarch: string;
  exe: string;
}

export const TARGETS: readonly ReleaseTarget[];
export const SERVER_PACKAGE_DIR: string;
export const PROTOCOL_PACKAGE_DIR: string;
export const VSCODE_PACKAGE_DIR: string;
export const EXTENSION_PUBLISHER: string;
export const EXTENSION_NAME: string;
export const EXTENSION_ID: string;
export const VSCODE_ENGINE: string;
export const VSCODE_MIN_VERSION: string;
export const VSCODE_TEST_STABLE_VERSION: string;

export interface ParsedReleaseTag {
  tag: string;
  version: string;
  prerelease: boolean;
  rc: number | null;
}

export interface ReleaseAssets {
  tarballs: string[];
  serverTarball: string;
  platformTarballs: string[];
  sbom: string;
  notices: string;
  checksums: string;
  releaseNotes: string;
  uploadable: string[];
  checksummed: string[];
}

export interface ChecksumEntry {
  hash: string;
  name: string;
}

export function validateVersion(version: string): string;
export function parseReleaseTag(tag: string): ParsedReleaseTag;
export function readJson<T = any>(file: string): T;
export function writeJson(file: string, value: unknown): void;
export function getReleaseVersion(): string;
export function expectedReleaseAssets(version: string): ReleaseAssets;
export interface BinaryReleaseAssets {
  executables: string[];
  vsixs: string[];
  sbom: string;
  notices: string;
  checksums: string;
  releaseNotes: string;
  uploadable: string[];
  checksummed: string[];
}
export function binaryExecutableName(version: string, targetOrLabel: string | ReleaseTarget): string;
export function vscodeVsixName(version: string, targetOrLabel: string | ReleaseTarget): string;
export function expectedBinaryReleaseAssets(version: string): BinaryReleaseAssets;
export function platformPackageDir(label: string): string;
export function manifestPaths(): {
  root: string;
  lock: string;
  protocol: string;
  server: string;
  vscode: string;
  platforms: { target: ReleaseTarget; file: string }[];
};
export function validateManifests(expectedVersion?: string): string[];
export function assertManifests(expectedVersion?: string): string;
export function sha256File(file: string): string;
export function formatChecksumManifest(entries: { name: string; hash: string }[]): string;
export function parseChecksumManifest(text: string): { entries: ChecksumEntry[]; errors: string[] };
export function verifyChecksumManifest(
  distDir: string,
  expectedNames: string[],
  checksumFile?: string,
): { entries: ChecksumEntry[]; errors: string[] };
export function validateServerPackage(manifest: any, version: string, files?: string[]): string[];
export function validateHelperPackage(manifest: any, target: ReleaseTarget, version: string, files?: string[]): string[];
export function normalizeNewlines(value: string): string;
export function toRepoRelative(file: string): string;
