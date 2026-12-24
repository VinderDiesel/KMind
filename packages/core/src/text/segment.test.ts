import { describe, expect, it } from 'vitest';
import {
  buildFtsMatch,
  identifierParts,
  queryTokens,
  segmentText,
  toIndexText,
} from './segment.js';

describe('segmentText', () => {
  it('given a Chinese run when segmenting then words and bigrams are emitted', () => {
    const tokens = segmentText('索引重建');
    expect(tokens).toContain('索引');
    expect(tokens).toContain('重建');
    expect(tokens).toContain('引重');
  });

  it('given index side when segmenting then unigrams are included', () => {
    expect(toIndexText('踩坑').split(' ')).toEqual(expect.arrayContaining(['踩坑', '踩', '坑']));
  });

  it('given mixed Latin identifiers when segmenting then lowercase words and sub-words appear', () => {
    const tokens = segmentText('调用 buildContextPack 与 snake_case_name');
    expect(tokens).toEqual(
      expect.arrayContaining(['buildcontextpack', 'build', 'context', 'pack', 'snake_case_name']),
    );
  });

  it('given a single CJK char query when tokenizing then the char itself is kept', () => {
    expect(queryTokens('坑')).toEqual(['坑']);
  });
});

describe('identifierParts', () => {
  it('given camelCase when splitting then parts are lowercase words', () => {
    expect(identifierParts('rebuildFromMarkdown')).toEqual(['rebuild', 'from', 'markdown']);
  });

  it('given a plain word when splitting then no parts are returned', () => {
    expect(identifierParts('vector')).toEqual([]);
  });
});

describe('buildFtsMatch', () => {
  it('given quotes and operators when building then terms are quoted and OR-joined', () => {
    const match = buildFtsMatch('a"b OR 索引');
    expect(match).toContain('"索引"');
    expect(match.split(' OR ').every((t) => /^".*"$/.test(t))).toBe(true);
  });

  it('given empty query when building then empty string is returned', () => {
    expect(buildFtsMatch('  ')).toBe('');
  });

  it('given extra terms when building then expansions are appended once', () => {
    const match = buildFtsMatch('召回', ['检索', '召回']);
    expect(match.match(/"召回"/g)?.length).toBe(1);
    expect(match).toContain('"检索"');
  });

  it('given a question with function words when building then only content terms are matched', () => {
    const match = buildFtsMatch('查看 coverage 是否完整的命令');
    expect(match).toContain('"coverage"');
    expect(match).toContain('"完整"');
    expect(match).not.toContain('"的"');
    expect(match).not.toContain('"是否"');
    expect(match).not.toContain('"否完"');
  });

  it('given a query made only of stopwords when building then raw tokens are kept', () => {
    expect(buildFtsMatch('是什么')).not.toBe('');
  });
});
