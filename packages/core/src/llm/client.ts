import { KMindError, type LlmProvider } from '@kmind/shared';
import type {
  LlmChatOptions,
  LlmClient,
  LlmMessage,
  ResolvedLlmConfig,
} from './types.js';

type FetchLike = typeof fetch;

/**
 * Create a chat client for the resolved provider.
 * Supports Ollama, OpenAI-compatible, Anthropic, and Azure OpenAI.
 */
export function createLlmClient(
  config: ResolvedLlmConfig,
  fetchImpl: FetchLike = fetch,
): LlmClient {
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    chat: async (messages, options = {}) =>
      chatOnce(config, messages, options, fetchImpl),
  };
}

async function chatOnce(
  config: ResolvedLlmConfig,
  messages: LlmMessage[],
  options: LlmChatOptions,
  fetchImpl: FetchLike,
): Promise<string> {
  const url = endpointFor(config);
  const timeoutMs = options.timeoutMs ?? config.timeoutMs;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: headersFor(config),
      body: JSON.stringify(bodyFor(config, messages, options)),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    const timedOut =
      cause instanceof Error &&
      (cause.name === 'TimeoutError' || cause.name === 'AbortError');
    throw new KMindError(
      timedOut
        ? `LLM 请求超时（${timeoutMs}ms）`
        : `LLM 请求失败：${cause instanceof Error ? cause.message : String(cause)}`,
      {
        category: 'ADAPTER_ERROR',
        severity: 'high',
        retryable: true,
        suggestion: `检查 provider=${config.provider} baseUrl=${config.baseUrl} 与网络/代理`,
        cause,
      },
    );
  }

  if (!response.ok) {
    const detail = await safeText(response);
    const retryable = response.status === 429 || response.status >= 500;
    throw new KMindError(
      `LLM HTTP ${response.status}${detail ? `: ${detail.slice(0, 300)}` : ''}`,
      {
        category: 'ADAPTER_ERROR',
        severity: 'high',
        retryable,
        suggestion: httpErrorSuggestion(config, response.status),
      },
    );
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (cause) {
    throw new KMindError('LLM 返回非 JSON 响应', {
      category: 'ADAPTER_ERROR',
      severity: 'high',
      retryable: true,
      suggestion: '确认 baseUrl 指向兼容的 chat completions 接口',
      cause,
    });
  }

  const extracted = extractText(config.provider, body);
  const text = extracted.text.trim();
  // Prefer message.content always; reasoning fallback must look like JSON for json chats.
  if (
    text &&
    (extracted.source !== 'reasoning' ||
      !options.json ||
      looksLikeJsonPayload(text))
  ) {
    return text;
  }

  // Some openai-compatible gateways (DeepSeek flash / 推理模型) return empty
  // `content` under response_format=json_object. Retry once without it.
  if (
    options.json &&
    config.jsonMode &&
    !options.skipResponseFormat &&
    (config.provider === 'openai' ||
      config.provider === 'openai-compatible' ||
      config.provider === 'azure-openai')
  ) {
    return chatOnce(
      config,
      messages,
      { ...options, skipResponseFormat: true },
      fetchImpl,
    );
  }

  const hint = emptyBodyHint(body);
  throw new KMindError('LLM 返回空内容', {
    category: 'ADAPTER_ERROR',
    severity: 'medium',
    retryable: true,
    suggestion:
      '先 kmind llm test；openai-compatible 可试 kmind llm set --json-mode false；或换模型' +
      (hint ? `（响应线索：${hint}）` : ''),
  });
}

function endpointFor(config: ResolvedLlmConfig): string {
  const base = config.baseUrl.replace(/\/+$/, '');
  switch (config.provider) {
    case 'ollama':
      return `${base}/api/chat`;
    case 'anthropic':
      return base.endsWith('/v1')
        ? `${base}/messages`
        : `${base}/v1/messages`;
    case 'azure-openai': {
      const deployment = encodeURIComponent(
        config.azureDeployment || config.model,
      );
      const version = encodeURIComponent(config.azureApiVersion);
      return `${base}/openai/deployments/${deployment}/chat/completions?api-version=${version}`;
    }
    case 'openai':
    case 'openai-compatible':
    default:
      // Accept both a base (`…/v1`) and a full `…/chat/completions` URL.
      return base.endsWith('/chat/completions')
        ? base
        : `${base}/chat/completions`;
  }
}

function headersFor(config: ResolvedLlmConfig): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (config.provider === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
    if (config.apiKey) headers['x-api-key'] = config.apiKey;
  } else if (config.provider === 'azure-openai') {
    if (config.apiKey) headers['api-key'] = config.apiKey;
  } else if (config.provider !== 'ollama' && config.apiKey) {
    headers.authorization = `Bearer ${config.apiKey}`;
  }
  return headers;
}

/** Anthropic Messages API requires max_tokens; used only when unset. */
const ANTHROPIC_FALLBACK_MAX_TOKENS = 16_384;

function bodyFor(
  config: ResolvedLlmConfig,
  messages: LlmMessage[],
  options: LlmChatOptions,
): Record<string, unknown> {
  const temperature = options.temperature ?? config.temperature;
  const maxTokens = options.maxTokens ?? config.maxTokens;

  if (config.provider === 'anthropic') {
    const system = messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const rest = messages.filter((m) => m.role !== 'system');
    return {
      model: config.model,
      max_tokens: maxTokens ?? ANTHROPIC_FALLBACK_MAX_TOKENS,
      temperature,
      ...(system ? { system } : {}),
      messages: rest.map((m) => ({ role: m.role, content: m.content })),
    };
  }

  const body: Record<string, unknown> = {
    model: config.model,
    messages,
    temperature,
    stream: false,
  };
  // Omit max_tokens when unset → provider default (不限制).
  if (maxTokens !== undefined) body.max_tokens = maxTokens;
  if (options.json && !options.skipResponseFormat) {
    if (config.provider === 'ollama') body.format = 'json';
    else if (config.jsonMode) body.response_format = { type: 'json_object' };
  }
  return body;
}

function httpErrorSuggestion(
  config: ResolvedLlmConfig,
  status: number,
): string {
  if (status === 401 || status === 403) {
    return `检查 ${config.apiKeyEnv}（或 provider 默认环境变量）是否有效`;
  }
  if (status === 400 || status === 404 || status === 422) {
    return (
      `检查 baseUrl（OpenAI 格式应为 <base>/v1 或完整 …/chat/completions）与 model；` +
      '若网关不支持 response_format=json_object，运行 `kmind llm set --json-mode false`'
    );
  }
  return '稍后重试；持续失败时检查 baseUrl / model / 配额';
}

type ExtractedText = {
  text: string;
  source: 'content' | 'reasoning' | 'none';
};

function extractText(provider: LlmProvider, body: unknown): ExtractedText {
  if (!body || typeof body !== 'object') {
    return { text: '', source: 'none' };
  }
  const obj = body as Record<string, unknown>;

  if (provider === 'anthropic') {
    const text = normalizeContentParts(obj.content);
    return { text, source: text ? 'content' : 'none' };
  }

  if (provider === 'ollama') {
    const message = obj.message as Record<string, unknown> | undefined;
    const fromMessage = normalizeContentParts(message?.content);
    if (fromMessage) return { text: fromMessage, source: 'content' };
    if (typeof obj.response === 'string' && obj.response.trim()) {
      return { text: obj.response, source: 'content' };
    }
    return { text: '', source: 'none' };
  }

  const choices = obj.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { text: '', source: 'none' };
  }
  const first = choices[0] as Record<string, unknown> | undefined;
  if (!first) return { text: '', source: 'none' };

  const message = first.message as Record<string, unknown> | undefined;
  const fromContent = normalizeContentParts(message?.content);
  if (fromContent) return { text: fromContent, source: 'content' };

  // DeepSeek / 部分网关：content 为空，正文在 reasoning_content
  for (const key of ['reasoning_content', 'reasoning'] as const) {
    const value = message?.[key];
    if (typeof value === 'string' && value.trim()) {
      return { text: value, source: 'reasoning' };
    }
  }

  if (typeof first.text === 'string' && first.text.trim()) {
    return { text: first.text, source: 'content' };
  }
  return { text: '', source: 'none' };
}

/** String, multipart array, or single {text} object → plain text. */
function normalizeContentParts(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const rec = part as { text?: unknown; content?: unknown };
          if (typeof rec.text === 'string') return rec.text;
          if (typeof rec.content === 'string') return rec.content;
        }
        return '';
      })
      .join('');
  }
  if (content && typeof content === 'object') {
    const text = (content as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

function looksLikeJsonPayload(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return true;
  return /```(?:json)?\s*[\s\S]*?[{[]/.test(trimmed);
}

/** Compact clue for empty-body errors (no secrets). */
function emptyBodyHint(body: unknown): string {
  if (!body || typeof body !== 'object') return 'non-object';
  const obj = body as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof obj.error === 'object' && obj.error) {
    const msg = (obj.error as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) {
      parts.push(`error=${msg.slice(0, 80)}`);
    }
  }
  const choices = obj.choices;
  if (Array.isArray(choices) && choices[0] && typeof choices[0] === 'object') {
    const first = choices[0] as Record<string, unknown>;
    if (typeof first.finish_reason === 'string') {
      parts.push(`finish_reason=${first.finish_reason}`);
    }
    const message = first.message as Record<string, unknown> | undefined;
    if (message) {
      const keys = Object.keys(message).filter(
        (k) => message[k] != null && message[k] !== '',
      );
      if (keys.length) parts.push(`message_keys=${keys.slice(0, 6).join(',')}`);
    }
  } else {
    parts.push(`keys=${Object.keys(obj).slice(0, 8).join(',')}`);
  }
  return parts.join(' ');
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return '';
  }
}
