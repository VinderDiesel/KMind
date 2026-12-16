import { afterEach, describe, expect, it } from 'vitest';
import { colorEnabled, style, vaultTag, badgeOk, badgeFail } from './style.js';

const prev = { ...process.env };

afterEach(() => {
  process.env.NO_COLOR = prev.NO_COLOR;
  process.env.FORCE_COLOR = prev.FORCE_COLOR;
  if (prev.NO_COLOR === undefined) delete process.env.NO_COLOR;
  if (prev.FORCE_COLOR === undefined) delete process.env.FORCE_COLOR;
});

describe('cli style', () => {
  it('disables color when NO_COLOR is set', () => {
    process.env.NO_COLOR = '1';
    delete process.env.FORCE_COLOR;
    expect(colorEnabled(process.stdout)).toBe(false);
    expect(style.red('x')).toBe('x');
  });

  it('forces color when FORCE_COLOR=1', () => {
    delete process.env.NO_COLOR;
    process.env.FORCE_COLOR = '1';
    expect(colorEnabled(process.stdout)).toBe(true);
    expect(style.red('x')).toContain('x');
    expect(style.red('x')).not.toBe('x');
  });

  it('vault tags differ for project vs personal', () => {
    process.env.FORCE_COLOR = '1';
    expect(vaultTag('project')).toContain('[P]');
    expect(vaultTag('personal')).toContain('[E]');
  });

  it('badges render labels', () => {
    process.env.FORCE_COLOR = '1';
    expect(badgeOk()).toContain('ok');
    expect(badgeFail()).toContain('FAIL');
  });
});
