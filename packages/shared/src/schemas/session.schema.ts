import { z } from 'zod';
import { TerminalEnum } from './knowledge-asset.schema.js';

export const SessionMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  content: z.string(),
  timestamp: z.string().datetime(),
  toolName: z.string().optional(),
  toolInput: z.unknown().optional(),
  toolOutput: z.unknown().optional(),
});
export type SessionMessage = z.infer<typeof SessionMessageSchema>;

/**
 * One merged dsh tool invocation: `tool/call` paired with its `tool/result`
 * by callId. Sizes are UTF-8 byte counts (DSH emits no token usage events,
 * so bytes are the proxy metric). Never contains argument/result payloads.
 */
export const DshToolCallTraceSchema = z.object({
  name: z.string(),
  turn: z.number().int().nonnegative(),
  step: z.number().int().nonnegative(),
  argsBytes: z.number().int().nonnegative(),
  resultBytes: z.number().int().nonnegative(),
  /** ISO timestamp of the tool/call event. */
  t: z.string().datetime(),
});
export type DshToolCallTrace = z.infer<typeof DshToolCallTraceSchema>;

/**
 * Structured execution trace of one deepseek-harness v4 session, extracted
 * by `parseDshJsonl`. Additive optional field on SessionRecord — used to
 * measure kmind recall usage vs raw explore churn.
 */
export const DshSessionTraceSchema = z.object({
  /** Count of `turn/end` events. */
  turns: z.number().int().nonnegative(),
  /** Count of `step/end` events. */
  steps: z.number().int().nonnegative(),
  toolCalls: z.array(DshToolCallTraceSchema),
  /** user/message events whose source.kind !== 'user' (injected context). */
  injectedCount: z.number().int().nonnegative(),
  injectedBytes: z.number().int().nonnegative(),
  /** toolCalls subset whose name contains "kmind" (case-insensitive). */
  kmindCalls: z.array(DshToolCallTraceSchema),
  model: z.string().optional(),
  contextWindow: z.number().nonnegative().optional(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime(),
});
export type DshSessionTrace = z.infer<typeof DshSessionTraceSchema>;

export const SessionRecordSchema = z.object({
  terminal: TerminalEnum,
  sessionId: z.string(),
  startedAt: z.string().datetime(),
  endedAt: z.string().datetime().optional(),
  project: z.string().optional(),
  messages: z.array(SessionMessageSchema),
  metadata: z.record(z.unknown()).default({}),
  /** DSH-only structured trace; absent for other platforms/formats. */
  trace: DshSessionTraceSchema.optional(),
});
export type SessionRecord = z.infer<typeof SessionRecordSchema>;
