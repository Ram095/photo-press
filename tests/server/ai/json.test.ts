import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { AiError, extractJson, generateValidated } from '../../../src/server/ai/json';
import type { ProviderAdapter, TextRequest } from '../../../src/server/ai/types';

describe('extractJson', () => {
  it('handles a fenced block', () => {
    expect(extractJson('Here:\n```json\n{"a": 1}\n```\nbye')).toEqual({ a: 1 });
  });
  it('handles prose followed by an object, with braces in strings', () => {
    expect(extractJson('Sure! {"a": "x}y", "b": {"c": 2}} thanks {')).toEqual({ a: 'x}y', b: { c: 2 } });
  });
  it('handles a top-level array', () => {
    expect(extractJson('result: [1, {"a": 2}]')).toEqual([1, { a: 2 }]);
  });
  it('throws when there is no JSON', () => {
    expect(() => extractJson('nothing here')).toThrow();
  });
});

const schema = z.object({ n: z.number() });
const req: TextRequest = { system: 's', user: 'ask', maxTokens: 10 };
const stub = (replies: (string | Error | object)[]) => {
  const calls: TextRequest[] = [];
  const adapter: ProviderAdapter = {
    name: 'fake',
    async text(_m, r) {
      calls.push(r);
      const next = replies[Math.min(calls.length - 1, replies.length - 1)];
      if (typeof next === 'string') return next;
      throw next;
    },
  };
  return { adapter, calls };
};
const sleep = vi.fn(async () => {});

describe('generateValidated', () => {
  it('re-asks with the errors and resolves on the third call', async () => {
    const { adapter, calls } = stub(['not json at all', '{"n": "x"}', '{"n": 3}']);
    await expect(generateValidated(adapter, 'm', req, schema)).resolves.toEqual({ n: 3 });
    expect(calls).toHaveLength(3);
    expect(calls[1].user).toContain('ask');
    expect(calls[1].user).toMatch(/not valid JSON/);
    expect(calls[2].user).toMatch(/n: /);
  });

  it('throws AiError after 3 calls when always failing', async () => {
    const { adapter, calls } = stub(['{"n": "x"}']);
    const err = await generateValidated(adapter, 'm', req, schema).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err).toMatchObject({ provider: 'fake', model: 'm' });
    expect(err.lastErrors.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(3);
  });

  it('runs extraCheck and feeds its errors back', async () => {
    const { adapter, calls } = stub(['{"n": 1}', '{"n": 2}']);
    const v = await generateValidated(adapter, 'm', req, schema, { extraCheck: (x) => (x.n < 2 ? ['n must be >= 2'] : []) });
    expect(v.n).toBe(2);
    expect(calls[1].user).toContain('n must be >= 2');
  });

  it('retries a 429 with 2s then 8s backoff (fake timers)', async () => {
    vi.useFakeTimers();
    try {
      const { adapter, calls } = stub([{ status: 429 }, { status: 503 }, '{"n": 1}']);
      const p = generateValidated(adapter, 'm', req, schema);
      await vi.advanceTimersByTimeAsync(1999);
      expect(calls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(7999);
      expect(calls).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      await expect(p).resolves.toEqual({ n: 1 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('retries timeout-named errors via injected sleep, and does not retry a 400', async () => {
    sleep.mockClear();
    const a = stub([Object.assign(new Error('t'), { name: 'TimeoutError' }), '{"n": 1}']);
    await expect(generateValidated(a.adapter, 'm', req, schema, { sleep })).resolves.toEqual({ n: 1 });
    expect(sleep).toHaveBeenCalledWith(2000);
    const b = stub([{ status: 400 }]);
    await expect(generateValidated(b.adapter, 'm', req, schema, { sleep })).rejects.toEqual({ status: 400 });
    expect(b.calls).toHaveLength(1);
  });

  it('wraps persistent 429 into AiError', async () => {
    const { adapter, calls } = stub([{ status: 429 }]);
    await expect(generateValidated(adapter, 'm', req, schema, { sleep })).rejects.toBeInstanceOf(AiError);
    expect(calls).toHaveLength(3);
  });
});
