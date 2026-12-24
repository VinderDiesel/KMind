import { describe, expect, it } from 'vitest';
import type { GitChangeUnit } from '@kmind/shared';
import { draftFromGitChangeUnit, isLowSignalMineUnit } from './mine-draft.js';

function unit(partial: Partial<GitChangeUnit> = {}): GitChangeUnit {
  return {
    id: 'unit-1',
    kind: 'commit',
    repoRoot: '/tmp/demo',
    commitSha: 'abcdef123456',
    subject: 'feat: add module a',
    files: [
      {
        path: 'src/a.ts',
        status: 'A',
        patch: '+export const a = 1;\n',
        truncated: false,
      },
    ],
    ...partial,
  };
}

describe('mine draft value', () => {
  it('given lockfile-only unit when checked then low signal', () => {
    expect(
      isLowSignalMineUnit(
        unit({
          files: [
            {
              path: 'pnpm-lock.yaml',
              status: 'M',
              patch: '+lock\n',
              truncated: false,
            },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('given source change when drafted by rules then verification is actionable', async () => {
    const draft = await draftFromGitChangeUnit(unit(), { llm: null });
    expect(draft).not.toBeNull();
    expect(draft?.content).toContain('## 验证方式');
    expect(draft?.content).toContain('`git show`');
    expect(draft?.content).not.toContain('确认前补充可核对证据');
    expect(draft?.content.trim().startsWith('##')).toBe(false);
  });
});
