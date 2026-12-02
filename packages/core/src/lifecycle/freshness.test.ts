import { describe, expect, it } from 'vitest';
import { createKnowledgeAsset } from '@kmind/shared';
import { KMindError } from '@kmind/shared';
import {
  isCurrent,
  isCurrentView,
  isVisibleAt,
  parseAsOf,
} from './freshness.js';

describe('freshness predicates', () => {
  const now = new Date('2026-12-02T00:00:00.000Z');

  it('given deprecated card when isCurrent then false', () => {
    const asset = createKnowledgeAsset({ title: 'old' });
    asset.status = 'deprecated';
    expect(isCurrent(asset, now)).toBe(false);
  });

  it('given expiresAt in the past when isCurrent then false', () => {
    const asset = createKnowledgeAsset({ title: 'old' });
    asset.expiresAt = '2020-01-01T00:00:00.000Z';
    expect(isCurrent(asset, now)).toBe(false);
  });

  it('given supersede edge when isCurrentView then false', () => {
    const asset = createKnowledgeAsset({ id: 'k-2026-01-01-001', title: 'old' });
    expect(isCurrentView(asset, now, new Set([asset.id]))).toBe(false);
  });

  it('given asOf before superseder when isVisibleAt then true', () => {
    const asset = createKnowledgeAsset({ id: 'k-2026-01-01-001', title: 'old' });
    asset.timestamp = '2026-01-01T00:00:00.000Z';
    const t = parseAsOf('2026-03-01T00:00:00.000Z');
    expect(isVisibleAt(asset, t, new Set())).toBe(true);
  });

  it('given asOf after superseder when isVisibleAt then false', () => {
    const asset = createKnowledgeAsset({ id: 'k-2026-01-01-001', title: 'old' });
    asset.timestamp = '2026-01-01T00:00:00.000Z';
    const t = parseAsOf('2026-07-01T00:00:00.000Z');
    expect(isVisibleAt(asset, t, new Set([asset.id]))).toBe(false);
  });

  it('given retiredAt at or before t when isVisibleAt then false', () => {
    const asset = createKnowledgeAsset({ title: 'old' });
    asset.timestamp = '2026-01-01T00:00:00.000Z';
    asset.metadata = { retiredAt: '2026-02-01T00:00:00.000Z' };
    const t = parseAsOf('2026-03-01T00:00:00.000Z');
    expect(isVisibleAt(asset, t, new Set())).toBe(false);
  });

  it('given malformed asOf when parse then throws', () => {
    expect(() => parseAsOf('yesterday')).toThrow(KMindError);
  });
});
