export type TargetPlatform = 'linux' | 'darwin' | 'win32';
export type TargetArch = 'x64' | 'arm64';

export interface ExtensionTarget {
  platform: TargetPlatform;
  arch: TargetArch;
  label: string;
  executableName: string;
}

export const EXTENSION_TARGETS: ExtensionTarget[] = [
  { platform: 'linux', arch: 'x64', label: 'linux-x64', executableName: 'gohtml-lsp' },
  { platform: 'linux', arch: 'arm64', label: 'linux-arm64', executableName: 'gohtml-lsp' },
  { platform: 'darwin', arch: 'x64', label: 'darwin-x64', executableName: 'gohtml-lsp' },
  { platform: 'darwin', arch: 'arm64', label: 'darwin-arm64', executableName: 'gohtml-lsp' },
  { platform: 'win32', arch: 'x64', label: 'win32-x64', executableName: 'gohtml-lsp.exe' },
  { platform: 'win32', arch: 'arm64', label: 'win32-arm64', executableName: 'gohtml-lsp.exe' },
];

export function targetForHost(
  platform: string = process.platform,
  arch: string = process.arch,
): ExtensionTarget | undefined {
  return EXTENSION_TARGETS.find((target) => target.platform === platform && target.arch === arch);
}

export function bundledExecutableRelativePath(target: ExtensionTarget): string {
  return `resources/bin/${target.label}/${target.executableName}`;
}

export function supportedTargetLabels(): string[] {
  return EXTENSION_TARGETS.map((target) => target.label);
}
