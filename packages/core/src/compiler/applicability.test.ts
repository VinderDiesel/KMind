import { describe, expect, it } from 'vitest';
import { normalizeApplicability } from './applicability.js';

describe('normalizeApplicability', () => {
  it('given shorthand flags when normalized then splits lists and dedupes', () => {
    const res = normalizeApplicability({
      appliesTo: 'packages/a/**, packages/b/**, packages/a/**',
      versionRange: '>=2.0 <3.0',
      excluded: 'legacy',
    });
    expect(res).toEqual({
      paths: ['packages/a/**', 'packages/b/**'],
      versions: ['>=2.0 <3.0'],
      environments: [],
      excluded: ['legacy'],
    });
  });

  it('given applicability JSON string when normalized then parses condition', () => {
    const res = normalizeApplicability({
      applicability: JSON.stringify({
        condition: '仅当订单包含子发货单',
        paths: ['packages/order/**'],
      }),
    });
    expect(res?.condition).toBe('仅当订单包含子发货单');
    expect(res?.paths).toEqual(['packages/order/**']);
  });

  it('given object applicability when normalized then keeps fields', () => {
    const res = normalizeApplicability({
      applicability: {
        condition: '仅 PostgreSQL',
        environments: ['prod'],
      },
    });
    expect(res?.condition).toBe('仅 PostgreSQL');
    expect(res?.environments).toEqual(['prod']);
  });

  it('given nothing when normalized then undefined', () => {
    expect(normalizeApplicability({})).toBeUndefined();
    expect(normalizeApplicability({ applicability: '{bad json' })).toBeUndefined();
  });
});
