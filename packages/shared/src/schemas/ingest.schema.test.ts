import { describe, expect, it } from 'vitest';
import {
  IngestStateSchema,
  ingestWatermarkKey,
} from './ingest.schema.js';

describe('IngestStateSchema', () => {
  it('given valid state when parse then succeeds', () => {
    const result = IngestStateSchema.safeParse({
      version: '1',
      watermarks: {
        [ingestWatermarkKey('openclaw', 'sess-1')]: {
          platform: 'openclaw',
          sessionId: 'sess-1',
          rawPath: 'sessions/openclaw/sess-1.jsonl',
          size: 120,
          mtime: '2026-12-14T02:00:00.000Z',
          lastMessageIdx: 3,
          updatedAt: '2026-12-14T02:00:00.000Z',
        },
      },
      lastRunAt: '2026-12-14T02:00:00.000Z',
    });
    expect(result.success).toBe(true);
  });

  it('given empty object when parse then defaults watermarks', () => {
    const result = IngestStateSchema.safeParse({ version: '1' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.watermarks).toEqual({});
    }
  });

  it('given wrong version when parse then fails', () => {
    const result = IngestStateSchema.safeParse({ version: '2', watermarks: {} });
    expect(result.success).toBe(false);
  });
});
