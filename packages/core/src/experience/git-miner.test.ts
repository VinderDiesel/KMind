import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { collectGitChangeUnits, inferLanguage } from './git-miner.js';

describe('git-miner', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'kmind-git-mine-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('given extensions when inferLanguage then picks majority', () => {
    expect(
      inferLanguage(['src/a.ts', 'src/b.ts', 'src/c.py']),
    ).toBe('typescript');
  });

  it('given root commit when collect then includes initial files', () => {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 't@t.com']);
    git(dir, ['config', 'user.name', 't']);
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'feat: add a']);

    const units = collectGitChangeUnits({
      repoRoot: dir,
      sinceDate: new Date(Date.now() - 7 * 864e5).toISOString(),
      maxCommits: 10,
      includeWorkingTree: false,
    });

    expect(units.length).toBe(1);
    expect(units[0]?.kind).toBe('commit');
    expect(units[0]?.files.some((f) => f.path === 'src/a.ts')).toBe(true);
    expect(units[0]?.languageHint).toBe('typescript');
  });

  it('given repo with commit when collect then returns commit unit', () => {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 't@t.com']);
    git(dir, ['config', 'user.name', 't']);
    mkdirSync(path.join(dir, 'src'));
    writeFileSync(path.join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'feat: add a']);

    writeFileSync(
      path.join(dir, 'src', 'a.ts'),
      'export const a = 1;\nexport const b = 2;\n',
    );
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'fix: export b']);

    const units = collectGitChangeUnits({
      repoRoot: dir,
      sinceDate: new Date(Date.now() - 7 * 864e5).toISOString(),
      maxCommits: 10,
      includeWorkingTree: false,
    });

    expect(units.length).toBeGreaterThanOrEqual(1);
    expect(units.some((u) => u.kind === 'commit')).toBe(true);
    expect(units[0]?.languageHint).toBe('typescript');
  });

  it('given dirty tree when collect then includes working_tree unit', () => {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.email', 't@t.com']);
    git(dir, ['config', 'user.name', 't']);
    writeFileSync(path.join(dir, 'x.ts'), ' const x = 1;\n'.replace(' ', ''));
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-m', 'init']);
    writeFileSync(path.join(dir, 'x.ts'), 'export const x = 2;\n');

    const units = collectGitChangeUnits({
      repoRoot: dir,
      maxCommits: 5,
      includeWorkingTree: true,
    });
    expect(units.some((u) => u.kind === 'working_tree')).toBe(true);
  });
});

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${r.stderr || r.stdout}`);
  }
}
