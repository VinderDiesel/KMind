import { describe, expect, it } from 'vitest';
import {
  parsePlainJsonl,
  parseAcpJsonl,
  parseClaudeJsonl,
  parseCodexJsonl,
  parseDshJsonl,
  parseCursorChatsJson,
} from './parsers.js';

describe('plain-jsonl parser', () => {
  it('given minimal role/content lines when parse then SessionRecord with manual terminal', async () => {
    const raw = [
      JSON.stringify({ role: 'user', content: 'hello', timestamp: '2026-12-14T02:00:00.000Z' }),
      JSON.stringify({ role: 'assistant', content: 'hi there', timestamp: '2026-12-14T02:00:01.000Z' }),
    ].join('\n');
    const rec = await parsePlainJsonl(raw, {
      sessionId: 'plain-1',
      platform: 'hermes',
    });
    expect(rec.terminal).toBe('manual');
    expect(rec.sessionId).toBe('plain-1');
    expect(rec.metadata.platform).toBe('hermes');
    expect(rec.messages).toHaveLength(2);
    expect(rec.messages[0]!.role).toBe('user');
    expect(rec.messages[1]!.content).toBe('hi there');
  });

  it('given missing fields when parse then falls back gracefully', async () => {
    const raw = [
      JSON.stringify({ content: 'no role or ts' }),
      'not json at all',
    ].join('\n');
    const rec = await parsePlainJsonl(raw, { sessionId: 'p2' });
    expect(rec.messages.length).toBeGreaterThanOrEqual(1);
    expect(rec.startedAt).toBeTruthy();
  });
});

describe('acp-jsonl parser', () => {
  it('given ACP message objects when parse then maps role/content/timestamp', async () => {
    const raw = [
      JSON.stringify({
        type: 'message',
        message: {
          role: 'user',
          content: [{ type: 'text', text: 'make a plan' }],
        },
        timestamp: '2026-12-14T02:00:00.000Z',
      }),
      JSON.stringify({
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'ok' }],
        },
        timestamp: '2026-12-14T02:00:05.000Z',
      }),
    ].join('\n');
    const rec = await parseAcpJsonl(raw, { sessionId: 'acp-1' });
    expect(rec.messages).toHaveLength(2);
    expect(rec.messages[0]!.content).toBe('make a plan');
    expect(rec.messages[1]!.role).toBe('assistant');
  });

  it('given plain string content when parse then wraps into text', async () => {
    const raw = JSON.stringify({
      type: 'message',
      message: { role: 'user', content: 'plain' },
      timestamp: '2026-12-14T02:00:00.000Z',
    });
    const rec = await parseAcpJsonl(raw, { sessionId: 'acp-2' });
    expect(rec.messages[0]!.content).toBe('plain');
  });

  it('given bad timestamp when parse then does not throw', async () => {
    const raw = JSON.stringify({
      type: 'message',
      message: { role: 'user', content: 'x' },
      timestamp: 'not-a-date',
    });
    const rec = await parseAcpJsonl(raw, { sessionId: 'acp-3' });
    expect(rec.messages[0]!.timestamp).toBeTruthy();
  });
});

describe('claude-jsonl parser (reuse adapter semantics)', () => {
  it('given claude transcript lines when parse then SessionRecord', async () => {
    const raw = [
      JSON.stringify({ type: 'user', message: { content: 'first' }, timestamp: '2026-12-14T02:00:00.000Z' }),
      JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'reply' }] }, timestamp: '2026-12-14T02:00:02.000Z' }),
    ].join('\n');
    const rec = await parseClaudeJsonl(raw, { sessionId: 'c1' });
    expect(rec.messages).toHaveLength(2);
    expect(rec.messages[1]!.content).toBe('reply');
  });
});

describe('codex-jsonl parser (reuse adapter semantics)', () => {
  it('given codex transcript lines when parse then SessionRecord', async () => {
    const raw = [
      JSON.stringify({ role: 'user', content: 'hi', timestamp: '2026-12-14T02:00:00.000Z' }),
      JSON.stringify({ role: 'assistant', text: 'done', timestamp: '2026-12-14T02:00:03.000Z' }),
    ].join('\n');
    const rec = await parseCodexJsonl(raw, { sessionId: 'x1' });
    expect(rec.messages).toHaveLength(2);
    expect(rec.messages[1]!.content).toBe('done');
  });
});

describe('dsh-jsonl parser (DeepSeek Harness v4 events)', () => {
  const events = [
    {
      type: 'session',
      id: 'session-abc',
      cwd: '/w/proj',
      createdAt: 1,
      version: 4,
    },
    {
      type: 'user/message',
      seq: 10,
      time: 1797217692920,
      data: {
        content: [{ type: 'text', text: 'real question' }],
        source: { kind: 'user' },
        role: 'user',
      },
    },
    {
      type: 'user/message',
      seq: 11,
      time: 1797217692921,
      data: {
        content: [{ type: 'text', text: '<system-reminder>injected</system-reminder>' }],
        source: { kind: 'runtime-context' },
      },
    },
    {
      type: 'assistant/message',
      seq: 20,
      time: 1797217699046,
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'internal thinking' },
            { type: 'text', text: 'the answer' },
          ],
        },
      },
    },
    {
      type: 'assistant/message',
      seq: 27,
      time: 1797217709909,
      data: {
        message: { role: 'assistant', content: [{ type: 'reasoning', text: 'only thoughts' }] },
      },
    },
    { type: 'session/title', seq: 19, time: 1797217696783, data: { title: 'Real title' } },
    { type: 'tool/call', seq: 21, time: 1797217699047, data: { name: 'read', arguments: '{}' } },
  ];

  it('given dsh events when parse then keeps only real user turns and assistant text', () => {
    const rec = parseDshJsonl(events.map((e) => JSON.stringify(e)).join('\n'), {
      sessionId: 'session-abc',
      platform: 'deepseek-harness',
    });
    expect(rec.messages).toHaveLength(2);
    expect(rec.messages[0]).toMatchObject({ role: 'user', content: 'real question' });
    expect(rec.messages[1]).toMatchObject({ role: 'assistant', content: 'the answer' });
    // epoch ms converted to ISO
    expect(rec.messages[0]!.timestamp).toBe(
      new Date(1797217692920).toISOString(),
    );
    expect(rec.metadata).toMatchObject({
      platform: 'deepseek-harness',
      title: 'Real title',
      cwd: '/w/proj',
      dshSessionId: 'session-abc',
    });
  });

  it('given zstd-only header event when parse then zero messages', () => {
    const rec = parseDshJsonl(
      JSON.stringify({ type: 'session', id: 's', cwd: '/x', version: 4 }),
      { sessionId: 's' },
    );
    expect(rec.messages).toHaveLength(0);
  });

  it('given full dsh event stream when parse then structured trace on record', () => {
    const T0 = 1797217692000;
    const events = [
      { type: 'session', id: 'session-tr', cwd: '/w/tr', version: 4 },
      {
        type: 'request/context',
        seq: 5,
        time: T0,
        data: { provider: 'deepseek', model: 'deepseek-v3', contextWindow: 128000 },
      },
      {
        type: 'user/message',
        seq: 10,
        time: T0 + 1,
        data: { content: [{ type: 'text', text: 'q1' }], source: { kind: 'user' } },
      },
      {
        type: 'user/message',
        seq: 11,
        time: T0 + 2,
        data: {
          content: [{ type: 'text', text: '注入上下文ABC' }],
          source: { kind: 'runtime-context' },
        },
      },
      {
        type: 'assistant/message',
        seq: 12,
        time: T0 + 3,
        data: { message: { role: 'assistant', content: [{ type: 'text', text: 'a1' }] } },
      },
      {
        type: 'tool/call',
        seq: 20,
        time: T0 + 4,
        data: { turn: 0, step: 1, callId: 'c1', name: 'read', arguments: '{"path":"x"}' },
      },
      {
        type: 'tool/result',
        seq: 21,
        time: T0 + 5,
        data: { turn: 0, step: 1, callId: 'c1', message: { content: [{ type: 'text', text: 'body123' }] } },
      },
      {
        type: 'tool/call',
        seq: 22,
        time: T0 + 6,
        data: { turn: 0, step: 2, callId: 'c2', name: 'kmind_pack', arguments: '{"q":"x"}' },
      },
      {
        type: 'tool/result',
        seq: 23,
        time: T0 + 7,
        data: { turn: 0, step: 2, callId: 'c2', message: { content: [{ type: 'text', text: 'pack' }] } },
      },
      {
        type: 'tool/call',
        seq: 24,
        time: T0 + 8,
        data: { turn: 1, step: 3, callId: 'c3', name: 'grep', arguments: '{}' },
      },
      { type: 'step/end', seq: 30, time: T0 + 9, data: { turn: 0, step: 1 } },
      { type: 'step/end', seq: 31, time: T0 + 10, data: { turn: 0, step: 2 } },
      { type: 'step/end', seq: 32, time: T0 + 11, data: { turn: 1, step: 3 } },
      { type: 'turn/end', seq: 40, time: T0 + 12, data: { turn: 0 } },
      { type: 'turn/end', seq: 41, time: T0 + 13, data: { turn: 1 } },
    ];
    const rec = parseDshJsonl(events.map((e) => JSON.stringify(e)).join('\n'), {
      sessionId: 'session-tr',
      platform: 'deepseek-harness',
    });
    const trace = rec.trace;
    expect(trace).toBeDefined();
    if (!trace) return;
    expect(trace.turns).toBe(2);
    expect(trace.steps).toBe(3);
    expect(trace.toolCalls).toHaveLength(3);
    expect(trace.toolCalls[0]).toEqual({
      name: 'read',
      turn: 0,
      step: 1,
      argsBytes: Buffer.byteLength('{"path":"x"}', 'utf8'),
      resultBytes: Buffer.byteLength('body123', 'utf8'),
      t: new Date(T0 + 4).toISOString(),
    });
    // c3 has no tool/result → resultBytes stays 0.
    expect(trace.toolCalls[2]).toMatchObject({ name: 'grep', resultBytes: 0 });
    expect(trace.injectedCount).toBe(1);
    expect(trace.injectedBytes).toBe(Buffer.byteLength('注入上下文ABC', 'utf8'));
    expect(trace.kmindCalls).toHaveLength(1);
    expect(trace.kmindCalls[0]).toMatchObject({
      name: 'kmind_pack',
      step: 2,
      resultBytes: Buffer.byteLength('pack', 'utf8'),
    });
    expect(trace.model).toBe('deepseek-v3');
    expect(trace.contextWindow).toBe(128000);
    expect(trace.startedAt).toBe(new Date(T0).toISOString());
    expect(trace.endedAt).toBe(new Date(T0 + 13).toISOString());
    // Injected block still excluded from conversation messages.
    expect(rec.messages).toHaveLength(2);
  });
});

describe('cursor-chats-json parser', () => {
  it('given whole-file JSON messages when parse then maps role/content/timestamp', () => {
    const raw = JSON.stringify({
      messages: [
        { role: 'user', content: 'hello', timestamp: '2026-12-14T02:00:00.000Z' },
        {
          role: 'assistant',
          text: 'fallback text field',
          timestamp: '2026-12-14T02:00:05.000Z',
          toolName: 'shell',
        },
        { content: 'no role defaults assistant' },
      ],
    });
    const rec = parseCursorChatsJson(raw, {
      sessionId: 'chat-1',
      platform: 'cursor',
    });
    expect(rec.sessionId).toBe('chat-1');
    expect(rec.messages).toHaveLength(3);
    expect(rec.messages[0]).toMatchObject({ role: 'user', content: 'hello' });
    expect(rec.messages[1]).toMatchObject({
      role: 'assistant',
      content: 'fallback text field',
      toolName: 'shell',
    });
    expect(rec.messages[2]!.role).toBe('assistant');
  });

  it('given unparseable JSON when parse then single truncated user message', () => {
    const rec = parseCursorChatsJson('not json {{', { sessionId: 'chat-2' });
    expect(rec.messages).toHaveLength(1);
    expect(rec.messages[0]!.role).toBe('user');
    expect(rec.messages[0]!.content).toBe('not json {{');
  });
});
