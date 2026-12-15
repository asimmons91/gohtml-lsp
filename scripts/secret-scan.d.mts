export interface SecretPattern {
  name: string;
  re: RegExp;
}
export const SECRET_PATTERNS: SecretPattern[];
export function findSecretInText(label: string, text: string, skipPatterns?: string[]): string | null;
export function assertNoSecrets(label: string, text: string, skipPatterns?: string[]): void;
export function scanFileForSecrets(file: string, label?: string, options?: { skipPatterns?: string[] }): void;
export function listFilesRecursive(dir: string, prefix?: string): string[];
export function scanDirectoryForSecrets(dir: string, label: string): void;
