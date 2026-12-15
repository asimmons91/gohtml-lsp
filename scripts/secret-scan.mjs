// Secret-like content patterns used by release and binary verification.
import fs from 'node:fs';
import path from 'node:path';

export const SECRET_PATTERNS = [
  { name: 'private key', re: /-----BEGIN (?:ENCRYPTED )?(?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|-----BEGIN PGP PRIVATE KEY BLOCK-----/ },
  { name: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: 'npm token', re: /\bnpm_[A-Za-z0-9]{30,}\b/ },
  { name: 'AWS access key', re: /\b(?:AKIA|ASIA|AIDA|AROA|AIPA|ANPA|ANVA)[0-9A-Z]{16}\b/ },
  { name: 'assigned secret', re: /\b(?:AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|NPM_TOKEN)\s*[:=]\s*(?:["'][^"']{8,}["']|[^\s"'`]{8,})/ },
];

export function findSecretInText(label, text, skipPatterns = []) {
  for (const pattern of SECRET_PATTERNS) {
    if (skipPatterns.includes(pattern.name)) continue;
    if (pattern.re.test(text)) return `${label}: secret-like ${pattern.name} content found`;
  }
  return null;
}

export function assertNoSecrets(label, text, skipPatterns = []) {
  const error = findSecretInText(label, text, skipPatterns);
  if (error) throw new Error(error);
}

export function scanFileForSecrets(file, label = file, options = {}) {
  const buffer = fs.readFileSync(file);
  const text = buffer.includes(0) ? buffer.toString('latin1') : buffer.toString('utf8');
  assertNoSecrets(label, text, options.skipPatterns ?? []);
}

export function listFilesRecursive(dir, prefix = '') {
  const entries = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) entries.push(...listFilesRecursive(path.join(dir, entry.name), relative));
    else if (entry.isFile()) entries.push(relative);
  }
  return entries.sort();
}

export function scanDirectoryForSecrets(dir, label) {
  for (const relative of listFilesRecursive(dir)) {
    scanFileForSecrets(path.join(dir, relative), `${label}/${relative}`);
  }
}
