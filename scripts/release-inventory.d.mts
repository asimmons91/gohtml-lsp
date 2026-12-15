export interface InventoryNoticeFile {
  file: string;
  repoPath: string;
  text: string;
  textSource?: string;
}

export interface InventoryPackage {
  name: string;
  version: string;
  license: string;
  purl: string;
  bomRef: string;
  licenseFile: string | null;
  licenseTextSource?: string;
  licenseText: string;
  noticeFiles?: InventoryNoticeFile[];
  packagePath?: string;
  externalReferences?: { type: string; url: string }[];
  hashes?: { alg: string; content: string }[];
}

export interface InventoryGoModule {
  path: string;
  version: string;
  license: string;
  purl: string;
  bomRef: string;
  licenseFile: string | null;
  licenseTextSource?: string;
  licenseText: string;
  noticeFiles?: InventoryNoticeFile[];
}

export interface InventoryProjectLicense {
  name: string;
  license: string;
  licenseFile: string;
  licenseTextSource?: string;
  licenseText: string;
}

export interface InventoryEscapeFork {
  name: string;
  version: string;
  license: string;
  purl: string;
  bomRef: string;
  licenseFile: string;
  noticeFile: string;
  licenseTextSource?: string;
  licenseText: string;
  noticeText: string;
}

export interface ReleaseInventory {
  version: string;
  projectLicense: InventoryProjectLicense;
  projectPackages: InventoryPackage[];
  npmPackages: InventoryPackage[];
  goModules: InventoryGoModule[];
  escapeFork: InventoryEscapeFork;
  nodeRuntime: InventoryPackage;
}

export const ALLOWED_LICENSES: Set<string>;
export function collectNpmRuntimePackages(): InventoryPackage[];
export function collectGoModules(): InventoryGoModule[];
export function collectProjectPackages(version: string): InventoryPackage[];
export function collectProjectLicense(): InventoryProjectLicense;
export function collectNodeRuntime(): InventoryPackage;
export function collectEscapeFork(): InventoryEscapeFork;
export function collectReleaseInventory(version: string): ReleaseInventory;
export function checkLicenseInventory(inventory: ReleaseInventory): string[];
