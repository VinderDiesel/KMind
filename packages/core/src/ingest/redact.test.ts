import { describe, expect, it } from 'vitest';
import { redactSecrets, summarizeRedactions } from './redact.js';

describe('redactSecrets', () => {
  it('given sk- api key when redact then replaced with sk- marker', () => {
    const out = redactSecrets('key=sk-proj-abc123XYZ');
    expect(out.text).not.toContain('sk-proj-abc123XYZ');
    expect(out.text).toContain('<redacted:api-key>');
  });

  it('given github token when redact then replaced with ghp_ marker', () => {
    const out = redactSecrets(
      'token ghp_abcdef1234567890ABCDEF1234567890ABCDEF12',
    );
    expect(out.text).toContain('<redacted:github-token>');
    expect(out.text).not.toContain('ghp_abcdef');
  });

  it('given aws key when redact then replaced with aws marker', () => {
    const out = redactSecrets('AKIAIOSFODNN7EXAMPLE');
    expect(out.text).toContain('<redacted:aws-access-key>');
  });

  it('given jwt when redact then replaced with jwt marker', () => {
    const out = redactSecrets(
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.K7G3xQ_signature_value',
    );
    expect(out.text).toContain('<redacted:jwt>');
    expect(out.text).not.toContain('eyJhbGci');
  });

  it('given Authorization header when redact then replaced with auth header marker', () => {
    const out = redactSecrets('Authorization: Bearer secret-token-123');
    expect(out.text).toContain('<redacted:authorization>');
    expect(out.text).not.toContain('Bearer secret-token-123');
  });

  it('given clean text when redact then unchanged with zero counts', () => {
    const out = redactSecrets('hello world no secrets here');
    expect(out.text).toBe('hello world no secrets here');
    expect(summarizeRedactions(out.counts)).toBe('');
  });

  it('given multiple hits when redact then counts accumulate', () => {
    const out = redactSecrets(
      'a=sk-abcdefghijklmnop123 b=sk-ABCDEFGHIJKLMNOP456',
    );
    expect(out.counts['api-key']).toBe(2);
    const summary = summarizeRedactions(out.counts);
    expect(summary).toContain('api-key');
    expect(summary).toContain('2');
  });
});
