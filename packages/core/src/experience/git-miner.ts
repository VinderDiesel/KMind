import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  GENERAL_INDUSTRY_ID,
  GitChangeUnitSchema,
  KMindError,
  TaxonomyIdSchema,
  type GitChangeUnit,
  type GitDiffFile,
} from '@kmind/shared';

const EXT_TO_LANG: Record<string, string> = {
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.java': 'java',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
  '.rb': 'ruby',
  '.php': 'php',
  '.cs': 'csharp',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.c': 'c',
  '.h': 'c',
  '.scala': 'scala',
};

export interface MineGitOptions {
  repoRoot: string;
  /** Exclusive lower bound: commits after this SHA (parent..HEAD style). */
  sinceCommitSha?: string;
  /** ISO date — used on first run (lookback). */
  sinceDate?: string;
  maxCommits?: number;
  /** Include dirty working tree as one unit. */
  includeWorkingTree?: boolean;
  /** Max patch chars per file. */
  maxPatchChars?: number;
  /** Max files per unit. */
  maxFiles?: number;
}

/**
 * Collect commit + optional working-tree change units from a local git repo.
 */
export function collectGitChangeUnits(
  options: MineGitOptions,
): GitChangeUnit[] {
  const repoRoot = path.resolve(options.repoRoot);
  assertGitRepo(repoRoot);

  const maxCommits = options.maxCommits ?? 50;
  const maxPatchChars = options.maxPatchChars ?? 4_000;
  const maxFiles = options.maxFiles ?? 12;
  const units: GitChangeUnit[] = [];

  const shas = listCommitShas(repoRoot, {
    sinceCommitSha: options.sinceCommitSha,
    sinceDate: options.sinceDate,
    maxCommits,
  });

  for (const sha of shas) {
    const meta = commitMeta(repoRoot, sha);
    const files = commitDiffFiles(repoRoot, sha, maxFiles, maxPatchChars);
    if (files.length === 0) continue;
    const languageHint = inferLanguage(files.map((f) => f.path));
    units.push(
      GitChangeUnitSchema.parse({
        id: `commit:${sha.slice(0, 12)}`,
        kind: 'commit',
        repoRoot,
        commitSha: sha,
        subject: meta.subject,
        author: meta.author,
        committedAt: meta.committedAt,
        files,
        ...(languageHint ? { languageHint } : {}),
        industryHint: GENERAL_INDUSTRY_ID,
      }),
    );
  }

  if (options.includeWorkingTree !== false) {
    const wt = workingTreeUnit(repoRoot, maxFiles, maxPatchChars);
    if (wt) units.push(wt);
  }

  return units;
}

/**
 * Infer taxonomy language id from changed paths.
 */
export function inferLanguage(paths: string[]): string | undefined {
  const counts = new Map<string, number>();
  for (const p of paths) {
    const ext = path.extname(p).toLowerCase();
    const lang = EXT_TO_LANG[ext];
    if (!lang) continue;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
  }
  let best: string | undefined;
  let bestN = 0;
  for (const [lang, n] of counts) {
    if (n > bestN) {
      best = lang;
      bestN = n;
    }
  }
  if (!best) return undefined;
  const parsed = TaxonomyIdSchema.safeParse(best);
  return parsed.success ? parsed.data : undefined;
}

function assertGitRepo(repoRoot: string): void {
  const r = runGit(repoRoot, ['rev-parse', '--is-inside-work-tree'], true);
  if (r.status !== 0 || !r.stdout.trim().includes('true')) {
    throw new KMindError(`Not a git work tree: ${repoRoot}`, {
      category: 'CONFIG_ERROR',
      severity: 'high',
      retryable: false,
      suggestion: 'Pass a local project git root to experience mine repos',
    });
  }
}

function listCommitShas(
  repoRoot: string,
  options: {
    sinceCommitSha?: string;
    sinceDate?: string;
    maxCommits: number;
  },
): string[] {
  const args = [
    'log',
    `--max-count=${options.maxCommits}`,
    '--format=%H',
  ];
  if (options.sinceCommitSha) {
    // Commits reachable from HEAD but not from since (exclusive).
    args.push(`${options.sinceCommitSha}..HEAD`);
  } else if (options.sinceDate) {
    args.push(`--since=${options.sinceDate}`);
  }

  const r = runGit(repoRoot, args, true);
  if (r.status !== 0) return [];
  return r.stdout
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function commitMeta(
  repoRoot: string,
  sha: string,
): { subject: string; author: string; committedAt: string } {
  const r = runGit(
    repoRoot,
    ['show', '-s', '--format=%s%n%an%n%cI', sha],
    true,
  );
  const lines = r.stdout.split('\n');
  return {
    subject: (lines[0] ?? '').trim(),
    author: (lines[1] ?? '').trim(),
    committedAt: (lines[2] ?? new Date().toISOString()).trim(),
  };
}

function commitDiffFiles(
  repoRoot: string,
  sha: string,
  maxFiles: number,
  maxPatchChars: number,
): GitDiffFile[] {
  // --root: include the initial commit (otherwise diff-tree is empty).
  const nameStatus = runGit(
    repoRoot,
    ['diff-tree', '--root', '--no-commit-id', '--name-status', '-r', sha],
    true,
  );
  if (nameStatus.status !== 0) return [];
  const entries = nameStatus.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, maxFiles);

  const files: GitDiffFile[] = [];
  for (const line of entries) {
    const parts = line.split(/\t/);
    const status = parts[0] ?? 'M';
    const filePath = parts[parts.length - 1] ?? '';
    if (!filePath || !isMineablePath(filePath)) continue;
    const patchResult = runGit(
      repoRoot,
      ['show', '--format=', '--unified=3', sha, '--', filePath],
      true,
    );
    let patch = patchResult.stdout ?? '';
    let truncated = false;
    if (patch.length > maxPatchChars) {
      patch = patch.slice(0, maxPatchChars);
      truncated = true;
    }
    files.push({ path: filePath, status, patch, truncated });
  }
  return files;
}

function workingTreeUnit(
  repoRoot: string,
  maxFiles: number,
  maxPatchChars: number,
): GitChangeUnit | null {
  const status = runGit(
    repoRoot,
    ['status', '--porcelain', '-uall'],
    true,
  );
  if (status.status !== 0 || !status.stdout.trim()) return null;

  const paths: Array<{ status: string; path: string }> = [];
  for (const line of status.stdout.split('\n')) {
    if (!line.trim()) continue;
    const st = line.slice(0, 2).trim() || 'M';
    const rawPath = line.slice(3).trim().replace(/^"|"$/g, '');
    // Handle renames "R  a -> b"
    const pathPart = rawPath.includes(' -> ')
      ? rawPath.split(' -> ').pop()!.trim()
      : rawPath;
    if (!pathPart || !isMineablePath(pathPart)) continue;
    paths.push({ status: st, path: pathPart });
    if (paths.length >= maxFiles) break;
  }
  if (paths.length === 0) return null;

  const files: GitDiffFile[] = [];
  for (const entry of paths) {
    const unstaged = runGit(
      repoRoot,
      ['diff', '--unified=3', '--', entry.path],
      true,
    );
    const staged = runGit(
      repoRoot,
      ['diff', '--cached', '--unified=3', '--', entry.path],
      true,
    );
    let patch = `${staged.stdout ?? ''}\n${unstaged.stdout ?? ''}`.trim();
    // Untracked: no diff; note path only
    if (!patch) {
      patch = `--- /dev/null\n+++ b/${entry.path}\n@@ (untracked or binary) @@\n`;
    }
    let truncated = false;
    if (patch.length > maxPatchChars) {
      patch = patch.slice(0, maxPatchChars);
      truncated = true;
    }
    files.push({
      path: entry.path,
      status: entry.status,
      patch,
      truncated,
    });
  }

  const languageHint = inferLanguage(files.map((f) => f.path));
  const fingerprint = createHash('sha1')
    .update(files.map((f) => `${f.path}:${f.patch.length}`).join('|'))
    .digest('hex')
    .slice(0, 12);

  return GitChangeUnitSchema.parse({
    id: `working_tree:${fingerprint}`,
    kind: 'working_tree',
    repoRoot,
    subject: `Uncommitted changes (${files.length} files)`,
    files,
    ...(languageHint ? { languageHint } : {}),
    industryHint: GENERAL_INDUSTRY_ID,
  });
}

function isMineablePath(rel: string): boolean {
  const norm = rel.replace(/\\/g, '/');
  if (norm.startsWith('.kmind-knowledge/')) return false;
  if (norm.includes('/node_modules/') || norm.startsWith('node_modules/')) {
    return false;
  }
  if (norm.includes('/dist/') || norm.startsWith('dist/')) return false;
  if (norm.includes('/coverage/')) return false;
  const ext = path.extname(norm).toLowerCase();
  if (!ext) return false;
  return Boolean(EXT_TO_LANG[ext] || ext === '.md' || ext === '.mdx');
}

function runGit(
  cwd: string,
  args: string[],
  allowFail: boolean,
): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 8_000_000 });
  if (!allowFail && r.status !== 0) {
    throw new KMindError(
      `git ${args.join(' ')} failed: ${r.stderr || r.stdout}`,
      {
        category: 'CONFIG_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: 'Check git repo and permissions',
      },
    );
  }
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  };
}
