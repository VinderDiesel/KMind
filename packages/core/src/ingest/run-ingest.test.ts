import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createVault, type Vault } from '../storage/vault.js';
import { runIngest, sessionIdFromPath } from './run-ingest.js';

const VALID_AUTO_REVIEW = {
  enabled: true,
  rubric: '至少一次用户提问 + 明确结论；密钥已脱敏',
  definedAt: '2026-12-14T02:00:00.000Z',
  minConfidence: 0.7,
  requireQualityGate: true,
  allowRuleFallback: false,
  llmReview: true,
  promoteTo: 'reviewed',
};

describe('runIngest', () => {
  let home: string;
  let vault: Vault;

  beforeEach(async () => {
    home = await fs.mkdtemp(path.join(os.tmpdir(), 'kmind-ingest-'));
    vault = createVault(path.join(home, 'vault'));
    await vault.init();
  });

  afterEach(async () => {
    await fs.rm(home, { recursive: true, force: true });
  });

  async function seedSession(
    name: string,
    lines: string[],
  ): Promise<void> {
    const dir = path.join(home, 'fakeplat', 'sessions');
    const file = path.join(dir, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, lines.join('\n'), 'utf8');
  }

  function goodLines(): string[] {
    return [
      JSON.stringify({ role: 'user', content: '帮我排查构建失败', timestamp: '2026-12-14T02:00:00.000Z' }),
      JSON.stringify({ role: 'assistant', content: '看日志发现缺依赖', timestamp: '2026-12-14T02:00:05.000Z' }),
      JSON.stringify({ role: 'user', content: '装了就好了？', timestamp: '2026-12-14T02:00:10.000Z' }),
      JSON.stringify({ role: 'assistant', content: '对，pnpm add 缺的包', timestamp: '2026-12-14T02:00:15.000Z' }),
    ];
  }

  const baseSources = [
    { platform: 'fakeplat', glob: '~/fakeplat/sessions/**/*.jsonl', format: 'plain-jsonl' },
  ];

  function baseOptions(overrides: Record<string, unknown> = {}) {
    return {
      sources: baseSources,
      policy: 'draft' as const,
      minMessages: 4,
      maxPerRun: 20,
      homedir: home,
      ...overrides,
    };
  }

  it('given policy off when run then nothing scanned or written', async () => {
    await seedSession('s1.jsonl', goodLines());
    const report = await runIngest(vault, baseOptions({ policy: 'off' }));
    expect(report.ran).toBe(false);
    expect(report.ingested).toBe(0);
    const rawDir = path.join(vault.rawDir, 'sessions', 'fakeplat');
    await expect(fs.access(rawDir)).rejects.toThrow();
  });

  it('given draft policy when run then writes redacted raw + daily proposal + watermark', async () => {
    await seedSession(
      's1.jsonl',
      goodLines().concat([
        JSON.stringify({ role: 'user', content: 'key=sk-abcdefghijklmnop123456', timestamp: '2026-12-14T02:00:20.000Z' }),
      ]),
    );
    const report = await runIngest(vault, baseOptions());
    expect(report.ran).toBe(true);
    expect(report.effectivePolicy).toBe('draft');
    expect(report.ingested).toBe(1);

    const rawFile = path.join(vault.rawDir, 'sessions', 'fakeplat', 's1.jsonl');
    const raw = await fs.readFile(rawFile, 'utf8');
    expect(raw).toContain('<redacted:api-key>');
    expect(raw).not.toContain('sk-abcdefghijklmnop');

    const proposalsDir = path.join(vault.auditDir, 'proposals');
    const files = (await fs.readdir(proposalsDir)).filter((f) =>
      f.startsWith('ingest-'),
    );
    expect(files).toHaveLength(1);
    const digest = JSON.parse(
      await fs.readFile(path.join(proposalsDir, files[0]!), 'utf8'),
    ) as { items: Array<{ platform: string; sessionId: string; rawPath: string }> };
    expect(digest.items[0]!.platform).toBe('fakeplat');
    expect(digest.items[0]!.sessionId).toBe('s1');
    expect(digest.items[0]!.rawPath).toBe(rawFile);

    const state = JSON.parse(
      await fs.readFile(path.join(vault.auditDir, 'ingest-state.json'), 'utf8'),
    ) as { watermarks: Record<string, { lastMessageIdx: number }> };
    expect(state.watermarks['fakeplat::s1']!.lastMessageIdx).toBe(4);
  });

  it('given toolInput with secret when run then redacted in raw', async () => {
    await seedSession('s1.jsonl', [
      JSON.stringify({ role: 'user', content: '跑一下', timestamp: '2026-12-14T02:00:00.000Z' }),
      JSON.stringify({
        role: 'assistant',
        content: '执行命令',
        timestamp: '2026-12-14T02:00:05.000Z',
        toolName: 'shell',
        toolInput: { command: 'export AWS_ACCESS_KEY=AKIAIOSFODNN7EXAMPLE' },
        toolOutput: { text: 'token=ghp_abcdefghijklmnopqrstuvwxyz1234567890' },
      }),
      JSON.stringify({ role: 'user', content: '看到了', timestamp: '2026-12-14T02:00:10.000Z' }),
      JSON.stringify({ role: 'assistant', content: '好', timestamp: '2026-12-14T02:00:15.000Z' }),
    ]);
    const report = await runIngest(vault, baseOptions());
    expect(report.ingested).toBe(1);
    const raw = await fs.readFile(
      path.join(vault.rawDir, 'sessions', 'fakeplat', 's1.jsonl'),
      'utf8',
    );
    expect(raw).toContain('<redacted:aws-access-key>');
    expect(raw).toContain('<redacted:github-token>');
    expect(raw).not.toContain('AKIAIOSFODNN7');
    expect(raw).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
  });

  it('given same sessionId in two dirs when run then both ingested without overwrite (I2)', async () => {
    await seedSession('a/s1.jsonl', goodLines());
    await seedSession('b/s1.jsonl', goodLines());
    const report = await runIngest(vault, baseOptions());
    expect(report.ingested).toBe(2);
    const rawA = path.join(vault.rawDir, 'sessions', 'fakeplat', 'a', 's1.jsonl');
    const rawB = path.join(vault.rawDir, 'sessions', 'fakeplat', 'b', 's1.jsonl');
    expect(await fs.readFile(rawA, 'utf8')).toContain('帮我排查构建失败');
    expect(await fs.readFile(rawB, 'utf8')).toContain('帮我排查构建失败');
    // Distinct watermark keys → no mutual skip.
    const state = JSON.parse(
      await fs.readFile(path.join(vault.auditDir, 'ingest-state.json'), 'utf8'),
    ) as { watermarks: Record<string, unknown> };
    expect(Object.keys(state.watermarks)).toHaveLength(2);
  });

  it('given same-size file with advanced mtime when run then re-ingested (I3)', async () => {
    const file = path.join(home, 'fakeplat', 'sessions', 's1.jsonl');
    await seedSession('s1.jsonl', goodLines());
    const first = await runIngest(vault, baseOptions());
    expect(first.ingested).toBe(1);

    // Same size, but mtime advanced (e.g. in-place rewrite that changed content
    // without changing length is a boundary; an append changes size — here we
    // simulate the tricky case: content changed, size kept, mtime advanced).
    const stat = await fs.stat(file);
    const future = new Date(stat.mtime.getTime() + 2_000);
    await fs.utimes(file, future, future);
    const second = await runIngest(vault, baseOptions());
    expect(second.ingested).toBe(1);

    // mtime back to recorded value → unchanged, skipped.
    await fs.utimes(file, stat.mtime, stat.mtime);
    const third = await runIngest(vault, baseOptions());
    expect(third.ingested).toBe(0);
    expect(third.skipped[0]?.reason).toMatch(/watermark/);
  });

  it('given same file unchanged when run twice then second run ingests nothing', async () => {
    await seedSession('s1.jsonl', goodLines());
    await runIngest(vault, baseOptions());
    const rawFile = path.join(vault.rawDir, 'sessions', 'fakeplat', 's1.jsonl');
    const before = await fs.readFile(rawFile, 'utf8');
    const second = await runIngest(vault, baseOptions());
    expect(second.ingested).toBe(0);
    expect(second.skipped.some((s) => s.reason.includes('watermark'))).toBe(
      true,
    );
    const after = await fs.readFile(rawFile, 'utf8');
    expect(after).toBe(before);
  });

  it('given auto policy without autoReview when run then degrades to draft', async () => {
    await seedSession('s1.jsonl', goodLines());
    const report = await runIngest(
      vault,
      baseOptions({ policy: 'auto', autoReview: undefined }),
    );
    expect(report.degradedFromAuto).toBe(true);
    expect(report.effectivePolicy).toBe('draft');
  });

  it('given auto policy with autoReview when run then flags candidates pending-review (not auto-reviewed)', async () => {
    await seedSession('s1.jsonl', goodLines());
    const report = await runIngest(
      vault,
      baseOptions({ policy: 'auto', autoReview: VALID_AUTO_REVIEW }),
    );
    expect(report.degradedFromAuto).toBe(false);
    expect(report.effectivePolicy).toBe('auto');
    const proposalsDir = path.join(vault.auditDir, 'proposals');
    const files = (await fs.readdir(proposalsDir)).filter((f) =>
      f.startsWith('ingest-'),
    );
    const digest = JSON.parse(
      await fs.readFile(path.join(proposalsDir, files[0]!), 'utf8'),
    ) as { items: Array<{ status: string }> };
    expect(digest.items[0]!.status).toBe('pending-review');
  });

  it('given short session when run then skipped with minMessages reason', async () => {
    await seedSession('short.jsonl', goodLines().slice(0, 2));
    const report = await runIngest(vault, baseOptions());
    expect(report.ingested).toBe(0);
    expect(report.skipped[0]!.reason).toMatch(/minMessages/i);
  });

  it('given maxPerRun when run then caps ingested sessions', async () => {
    await seedSession('a.jsonl', goodLines());
    await seedSession('b.jsonl', goodLines());
    await seedSession('c.jsonl', goodLines());
    const report = await runIngest(vault, baseOptions({ maxPerRun: 2 }));
    expect(report.ingested).toBe(2);
  });

  it('given dryRun when run then no files written', async () => {
    await seedSession('s1.jsonl', goodLines());
    const report = await runIngest(vault, baseOptions({ dryRun: true }));
    expect(report.ingested).toBe(1);
    await expect(
      fs.access(path.join(vault.rawDir, 'sessions', 'fakeplat')),
    ).rejects.toThrow();
    await expect(
      fs.access(path.join(vault.auditDir, 'ingest-state.json')),
    ).rejects.toThrow();
  });

  describe('dsh zstd sessions', () => {
    const zstd = (
      zlib as unknown as { zstdCompressSync?: (input: Buffer) => Buffer }
    ).zstdCompressSync;

    it('given session path when derive id then prefers the session directory', () => {
      expect(
        sessionIdFromPath('/h/.dsh/sessions/proj/session-abc/session.v4.jsonl.zstd'),
      ).toBe('session-abc');
      expect(sessionIdFromPath('/h/x/sessions/s1.jsonl')).toBe('s1');
    });

    it.skipIf(!zstd)(
      'given multi-frame dsh zstd session when run then decodes every frame',
      async () => {
        const dir = path.join(home, 'fakedsh', 'sessions', 'proj', 'session-abc');
        await fs.mkdir(dir, { recursive: true });
        // dsh appends one zstd frame per event batch — concatenate several.
        const events = [
          { type: 'session', id: 'session-abc', cwd: '/w/proj', version: 4 },
          {
            type: 'user/message',
            time: 1797217692920,
            data: { content: [{ type: 'text', text: '帮我排查构建失败' }], source: { kind: 'user' } },
          },
          {
            type: 'assistant/message',
            time: 1797217699046,
            data: {
              message: {
                role: 'assistant',
                content: [
                  { type: 'reasoning', text: 'thinking' },
                  { type: 'text', text: '看日志发现缺依赖' },
                ],
              },
            },
          },
          {
            type: 'user/message',
            time: 1797217700000,
            data: { content: [{ type: 'text', text: '装了就好了？' }], source: { kind: 'user' } },
          },
          {
            type: 'assistant/message',
            time: 1797217701000,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: '对，pnpm add 缺的包' }] } },
          },
        ];
        const frames = events.map((e) =>
          zstd!(Buffer.from(`${JSON.stringify(e)}\n`, 'utf8')),
        );
        await fs.writeFile(
          path.join(dir, 'session.v4.jsonl.zstd'),
          Buffer.concat(frames),
        );

        const sources = [
          {
            platform: 'deepseek-harness',
            glob: '~/fakedsh/sessions/**/session.v4.jsonl.zstd',
            format: 'dsh-jsonl',
          },
        ];
        const report = await runIngest(vault, {
          sources,
          policy: 'draft',
          minMessages: 4,
          homedir: home,
        });
        expect(report.ingested).toBe(1);
        expect(report.items[0]!.sessionId).toBe('proj/session-abc');
        expect(report.items[0]!.messageCount).toBe(4);
        const rawFile = path.join(
          vault.rawDir,
          'sessions',
          'deepseek-harness',
          'proj',
          'session-abc',
          'session-abc.jsonl',
        );
        const raw = await fs.readFile(rawFile, 'utf8');
        expect(raw).toContain('帮我排查构建失败');
        expect(raw).toContain('装了就好了？');

        // Second pass: unchanged zstd file is skipped by watermark.
        const second = await runIngest(vault, {
          sources,
          policy: 'draft',
          minMessages: 4,
          homedir: home,
        });
        expect(second.ingested).toBe(0);
      },
    );

    it.skipIf(!zstd)(
      'given dsh session with tool events when run then .trace.json sidecar written',
      async () => {
        const dir = path.join(home, 'fakedsh', 'sessions', 'proj2', 'session-tr');
        await fs.mkdir(dir, { recursive: true });
        const T0 = 1797217692000;
        const events = [
          { type: 'session', id: 'session-tr', cwd: '/w/tr', version: 4 },
          {
            type: 'request/context',
            time: T0,
            data: { provider: 'deepseek', model: 'deepseek-v3', contextWindow: 65536 },
          },
          {
            type: 'user/message',
            time: T0 + 1,
            data: { content: [{ type: 'text', text: '帮我排查构建失败' }], source: { kind: 'user' } },
          },
          {
            type: 'user/message',
            time: T0 + 2,
            data: {
              content: [{ type: 'text', text: '<system-reminder>injected ctx</system-reminder>' }],
              source: { kind: 'runtime-context' },
            },
          },
          {
            type: 'assistant/message',
            time: T0 + 3,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: '先看日志' }] } },
          },
          {
            type: 'tool/call',
            time: T0 + 4,
            data: { turn: 0, step: 1, callId: 'c1', name: 'read', arguments: '{"path":"build.log"}' },
          },
          {
            type: 'tool/result',
            time: T0 + 5,
            data: { turn: 0, step: 1, callId: 'c1', message: { content: [{ type: 'text', text: 'missing dep' }] } },
          },
          {
            type: 'tool/call',
            time: T0 + 6,
            data: { turn: 0, step: 2, callId: 'c2', name: 'kmind_pack', arguments: '{"q":"构建失败"}' },
          },
          {
            type: 'tool/result',
            time: T0 + 7,
            data: { turn: 0, step: 2, callId: 'c2', message: { content: [{ type: 'text', text: 'pack output' }] } },
          },
          {
            type: 'assistant/message',
            time: T0 + 8,
            data: { message: { role: 'assistant', content: [{ type: 'text', text: 'pnpm add 缺的包' }] } },
          },
          {
            type: 'user/message',
            time: T0 + 9,
            data: { content: [{ type: 'text', text: '好了，谢谢' }], source: { kind: 'user' } },
          },
          { type: 'step/end', time: T0 + 10, data: { turn: 0, step: 1 } },
          { type: 'step/end', time: T0 + 11, data: { turn: 0, step: 2 } },
          { type: 'turn/end', time: T0 + 12, data: { turn: 0 } },
        ];
        const frames = events.map((e) =>
          zstd!(Buffer.from(`${JSON.stringify(e)}\n`, 'utf8')),
        );
        await fs.writeFile(
          path.join(dir, 'session.v4.jsonl.zstd'),
          Buffer.concat(frames),
        );

        const report = await runIngest(vault, {
          sources: [
            {
              platform: 'deepseek-harness',
              glob: '~/fakedsh/sessions/**/session.v4.jsonl.zstd',
              format: 'dsh-jsonl',
            },
          ],
          policy: 'draft',
          minMessages: 4,
          homedir: home,
        });
        expect(report.ingested).toBe(1);

        const traceFile = path.join(
          vault.rawDir,
          'sessions',
          'deepseek-harness',
          'proj2',
          'session-tr',
          'session-tr.trace.json',
        );
        const trace = JSON.parse(await fs.readFile(traceFile, 'utf8')) as {
          turns: number;
          steps: number;
          toolCalls: Array<{ name: string; resultBytes: number }>;
          kmindCalls: Array<{ name: string }>;
          injectedCount: number;
          injectedBytes: number;
          model: string;
          contextWindow: number;
          startedAt: string;
          endedAt: string;
        };
        expect(trace.turns).toBe(1);
        expect(trace.steps).toBe(2);
        expect(trace.toolCalls).toHaveLength(2);
        expect(trace.toolCalls[0]).toMatchObject({
          name: 'read',
          resultBytes: Buffer.byteLength('missing dep', 'utf8'),
        });
        expect(trace.kmindCalls.map((c) => c.name)).toEqual(['kmind_pack']);
        expect(trace.injectedCount).toBe(1);
        expect(trace.injectedBytes).toBeGreaterThan(0);
        expect(trace.model).toBe('deepseek-v3');
        expect(trace.contextWindow).toBe(65536);
        expect(trace.startedAt).toBe(new Date(T0).toISOString());
        expect(trace.endedAt).toBe(new Date(T0 + 12).toISOString());
      },
    );
  });
});
