import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface CorpusProject {
  id: string;
  repository: string;
  commit: string;
  dir: string;
}

interface CorpusManifest {
  projects: CorpusProject[];
}

const manifestPath = path.join(ROOT, 'corpus', 'manifest.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as CorpusManifest;
const corpusRoot = path.join(ROOT, '.corpus');
fs.mkdirSync(corpusRoot, { recursive: true });

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

for (const project of manifest.projects) {
  const dir = path.join(corpusRoot, project.dir);
  let currentCommit = '';
  if (fs.existsSync(path.join(dir, '.git'))) {
    try {
      currentCommit = git(dir, ['rev-parse', 'HEAD']);
    } catch {
      currentCommit = '';
    }
  }
  if (currentCommit === project.commit) {
    console.log(`[corpus] ${project.id}: already at ${project.commit.slice(0, 12)}`);
    continue;
  }
  if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  console.log(`[corpus] ${project.id}: fetching ${project.repository} @ ${project.commit.slice(0, 12)}`);
  git(dir, ['init', '--quiet']);
  git(dir, ['remote', 'add', 'origin', project.repository]);
  git(dir, ['fetch', '--quiet', '--depth', '1', 'origin', project.commit]);
  git(dir, ['checkout', '--quiet', 'FETCH_HEAD']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  if (head !== project.commit) {
    throw new Error(`${project.id}: checked out ${head}, expected ${project.commit}`);
  }
}
