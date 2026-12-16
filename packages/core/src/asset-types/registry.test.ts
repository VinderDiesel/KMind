import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { KMindError } from '@kmind/shared';
import { createAssetTypeRegistry } from './registry.js';
import { mergeAssetTypeDef } from './merge.js';
import { loadBuiltinAssetTypes } from './loader.js';

describe('AssetTypeRegistry', () => {
  it('given builtins when load then eleven enabled types', async () => {
    const reg = await createAssetTypeRegistry();
    expect(reg.listEnabled()).toHaveLength(11);
    expect(reg.isCapturable('problem')).toBe(true);
    expect(reg.isCapturable('concept')).toBe(true);
    expect(reg.isCapturable('incident')).toBe(true);
    expect(() => reg.assertCapturable('incident')).not.toThrow();
  });

  it('given incident type when inspected then incident scaffold and classify patterns', async () => {
    const reg = await createAssetTypeRegistry();
    const incident = reg.get('incident');
    expect(incident?.label).toBe('事件/故障');
    expect(incident?.scaffold).toContain('## 时间线');
    expect(incident?.scaffold).toContain('## 根因');
    expect(incident?.ontologyClass).toBe('Incident');
    expect(incident?.classifyPatterns).toContain('事故');
  });

  it('given concept type when inspected then semantic scaffold + code citation rule', async () => {
    const reg = await createAssetTypeRegistry();
    const concept = reg.get('concept');
    expect(concept?.label).toBe('项目概念');
    expect(concept?.scaffold).toContain('## 定义');
    expect(concept?.scaffold).toContain('## 工程映射');
    expect(concept?.rules).toEqual([{ requireCodeCitation: true }]);
  });

  it('given vault overlay enabled false when merge then type not capturable', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-at-'));
    await fs.writeFile(
      path.join(dir, 'pitfall.yaml'),
      'enabled: false\n',
      'utf8',
    );
    const reg = await createAssetTypeRegistry(dir);
    expect(reg.isCapturable('pitfall')).toBe(false);
    expect(reg.get('pitfall')?.label).toBe('踩坑记录');
    expect(() => reg.assertCapturable('pitfall')).toThrow(KMindError);
  });

  it('given kernel disable when merge then throws', () => {
    const base = loadBuiltinAssetTypes().get('problem')!;
    expect(() => mergeAssetTypeDef(base, { enabled: false })).toThrow(
      /Cannot disable kernel/,
    );
  });

  it('given custom type yaml when load then capturable with patterns', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-at-'));
    await fs.writeFile(
      path.join(dir, 'runbook.yaml'),
      [
        'id: runbook',
        'label: Runbook',
        'guidance: Write steps.',
        'requiredSections: [步骤]',
        'classifyPatterns: ["runbook", "手册"]',
        'rules:',
        '  - minBodyChars: 80',
        '',
      ].join('\n'),
      'utf8',
    );
    const reg = await createAssetTypeRegistry(dir);
    expect(reg.isCapturable('runbook')).toBe(true);
    const rules = reg.getClassifyRules().filter((r) => r.type === 'runbook');
    expect(rules).toHaveLength(1);
    expect(rules[0]?.patterns.some((p) => p.test('runbook ops'))).toBe(true);
  });
});
