import { describe, expect, it } from 'vitest';
import { KMindError } from '@kmind/shared';
import { cosine } from './types.js';
import { NgramHashEmbedder, ngramHashEmbed } from './ngram-embedder.js';
import { OllamaEmbedder, OpenAiCompatibleEmbedder } from './http-embedders.js';
import { TransformersEmbedder } from './transformers-embedder.js';
import { createEmbedder } from './resolve.js';

function fakeFetch(
  respond: (url: string, body: Record<string, unknown>, headers: Record<string, string>) => unknown,
  status = 200,
): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const payload = respond(String(url), body, headers);
    return new Response(JSON.stringify(payload), { status });
  }) as typeof fetch;
}

describe('ngramHashEmbed', () => {
  it('given related Chinese texts when embedding then they are closer than unrelated text', () => {
    const a = ngramHashEmbed('sqlite 索引重建漏文件', 256);
    const b = ngramHashEmbed('索引重建时漏掉文件', 256);
    const c = ngramHashEmbed('发布验收 checklist 流程', 256);
    expect(cosine(a, b)).toBeGreaterThan(cosine(a, c));
    expect(Math.abs(cosine(a, c))).toBeLessThan(0.3);
  });

  it('given the same text twice when embedding then vectors are identical', async () => {
    const e = new NgramHashEmbedder(64);
    expect(Array.from(await e.embed('并发请求'))).toEqual(Array.from(await e.embed('并发请求')));
    expect(e.id).toBe('hash-ngram-v2:64');
  });
});

describe('OllamaEmbedder', () => {
  it('given a batch when embedding then /api/embed is called and vectors are normalized', async () => {
    const urls: string[] = [];
    const e = new OllamaEmbedder({
      model: 'bge-m3',
      baseUrl: 'http://ollama:11434/',
      dimension: 2,
      timeoutMs: 1000,
      batchSize: 8,
      documentPrefix: 'doc: ',
      fetchImpl: fakeFetch((url, body) => {
        urls.push(url);
        expect(body.input).toEqual(['doc: a', 'doc: b']);
        return { embeddings: [[3, 4], [0, 2]] };
      }),
    });
    const [v1, v2] = await e.embedBatch(['a', 'b']);
    expect(urls).toEqual(['http://ollama:11434/api/embed']);
    expect(v1![0]).toBeCloseTo(0.6);
    expect(v1![1]).toBeCloseTo(0.8);
    expect(Array.from(v2!)).toEqual([0, 1]);
    expect(e.id).toBe('ollama:bge-m3:2');
  });

  it('given a dimension mismatch when embedding then an adapter error tells how to fix config', async () => {
    const e = new OllamaEmbedder({
      model: 'm',
      baseUrl: '',
      dimension: 3,
      timeoutMs: 1000,
      batchSize: 8,
      fetchImpl: fakeFetch(() => ({ embeddings: [[1, 2]] })),
    });
    await expect(e.embed('x')).rejects.toBeInstanceOf(KMindError);
  });
});

describe('OpenAiCompatibleEmbedder', () => {
  it('given an api key and query prefix when embedding a query then bearer auth and prefix are sent', async () => {
    const e = new OpenAiCompatibleEmbedder({
      model: 'text-embedding-3-small',
      baseUrl: 'http://gw/v1',
      dimension: 2,
      timeoutMs: 1000,
      batchSize: 8,
      queryPrefix: 'query: ',
      apiKey: 'sk-test',
      fetchImpl: fakeFetch((url, body, headers) => {
        expect(url).toBe('http://gw/v1/embeddings');
        expect(headers.authorization).toBe('Bearer sk-test');
        expect(body.input).toEqual(['query: 召回']);
        return { data: [{ index: 0, embedding: [1, 0] }] };
      }),
    });
    expect(Array.from(await e.embedQuery('召回'))).toEqual([1, 0]);
  });

  it('given HTTP 500 when embedding then the error is an adapter error', async () => {
    const e = new OpenAiCompatibleEmbedder({
      model: 'm',
      baseUrl: 'http://gw/v1',
      dimension: 2,
      timeoutMs: 1000,
      batchSize: 8,
      fetchImpl: fakeFetch(() => ({ error: 'boom' }), 500),
    });
    await expect(e.embed('x')).rejects.toMatchObject({ category: 'ADAPTER_ERROR' });
  });

  it('given no baseUrl when embedding then a config hint is raised', async () => {
    const e = new OpenAiCompatibleEmbedder({
      model: 'm',
      baseUrl: '',
      dimension: 2,
      timeoutMs: 1000,
      batchSize: 8,
    });
    await expect(e.embed('x')).rejects.toThrow(/baseUrl/);
  });
});

describe('TransformersEmbedder', () => {
  it('given the optional package is missing when embedding then a config error explains the install', async () => {
    const e = new TransformersEmbedder('Xenova/bge-small-zh', 4, undefined, async () => {
      throw new Error('Cannot find module');
    });
    await expect(e.embed('x')).rejects.toMatchObject({ category: 'CONFIG_ERROR' });
  });

  it('given a loader with pipeline when embedding then rows are split per text', async () => {
    const e = new TransformersEmbedder('m', 2, undefined, async () => ({
      pipeline: async () => async (texts: string[]) => ({
        data: Float32Array.from(texts.flatMap(() => [3, 4])),
        dims: [texts.length, 2],
      }),
    }));
    const out = await e.embedBatch(['a', 'b']);
    expect(out).toHaveLength(2);
    expect(out[1]![0]).toBeCloseTo(0.6);
  });
});

describe('createEmbedder', () => {
  it('given default config when creating then the offline n-gram embedder is used', () => {
    expect(createEmbedder(undefined)?.id).toBe('hash-ngram-v2:384');
    expect(createEmbedder(undefined)?.minSimilarity).toBe(0.2);
  });

  it('given disabled embedding when creating then null is returned', () => {
    expect(createEmbedder({ enabled: false })).toBeNull();
  });

  it('given provider settings when creating then the matching embedder id is produced', () => {
    expect(createEmbedder({ provider: 'ollama', model: 'bge-m3', dimension: 1024 })?.id).toBe(
      'ollama:bge-m3:1024',
    );
    expect(
      createEmbedder(
        { provider: 'openai-compatible', model: 'e', dimension: 8, baseUrl: 'http://x/v1' },
        { KMIND_EMBEDDING_API_KEY: 'k' },
      )?.id,
    ).toBe('openai-compatible:e:8');
    expect(createEmbedder({ provider: 'transformers', model: 'x', dimension: 4 })?.id).toBe(
      'transformers:x:4',
    );
  });

  it('given a custom similarity floor when creating hash embedder then it is applied', () => {
    expect(createEmbedder({ minSimilarity: 0.3 })?.minSimilarity).toBe(0.3);
  });
});
