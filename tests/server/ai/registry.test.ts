import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTempProjectsDir } from '../setup';

const KEYS = ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'DEEPSEEK_API_KEY', 'AI_FAKE'];
let saved: Record<string, string | undefined>;
beforeEach(() => {
  saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
});
afterEach(() => {
  for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
});

describe('registry', () => {
  it('claude alone: art has a disabled claude entry and nothing enabled', async () => {
    process.env.ANTHROPIC_API_KEY = 'k1';
    const { jobOptions } = await import('../../../src/server/ai/registry');
    const opts = jobOptions('art');
    expect(opts).toHaveLength(1);
    expect(opts[0].provider).toBe('claude');
    expect(opts[0].models).toEqual([]);
    expect(opts[0].disabledReason).toMatch(/can't generate images/);
  });

  it('gemini key enables art', async () => {
    process.env.GEMINI_API_KEY = 'k2';
    const { jobOptions } = await import('../../../src/server/ai/registry');
    const g = jobOptions('art').find((o) => o.provider === 'gemini')!;
    expect(g.disabledReason).toBeUndefined();
    expect(g.models.every((m) => m.capabilities.imageGen)).toBe(true);
    expect(g.models.length).toBeGreaterThan(0);
  });

  it('deepseek (non-vision) is disabled for understand, enabled for plan', async () => {
    process.env.DEEPSEEK_API_KEY = 'k3';
    const { jobOptions } = await import('../../../src/server/ai/registry');
    expect(jobOptions('understand')[0].disabledReason).toMatch(/can't read images/);
    const plan = jobOptions('plan')[0];
    expect(plan.disabledReason).toBeUndefined();
    expect(plan.models.length).toBeGreaterThan(0);
  });

  it('text jobs never offer image-generation models', async () => {
    process.env.GEMINI_API_KEY = 'k2';
    process.env.OPENAI_API_KEY = 'k4';
    const { jobOptions } = await import('../../../src/server/ai/registry');
    for (const job of ['plan', 'understand'] as const) {
      const opts = jobOptions(job);
      expect(opts.map((o) => o.provider)).toEqual(['gemini', 'openai']);
      for (const o of opts) {
        expect(o.models.length).toBeGreaterThan(0);
        expect(o.models.some((m) => m.capabilities.imageGen)).toBe(false);
      }
    }
  });

  it('deepseek is enabled for plan', async () => {
    process.env.DEEPSEEK_API_KEY = 'k3';
    const { jobOptions } = await import('../../../src/server/ai/registry');
    const o = jobOptions('plan').find((x) => x.provider === 'deepseek')!;
    expect(o.disabledReason).toBeUndefined();
    expect(o.models.length).toBeGreaterThan(0);
  });

  it('fake only appears with AI_FAKE=1', async () => {
    const { jobOptions, getAdapter } = await import('../../../src/server/ai/registry');
    expect(jobOptions('plan').some((o) => o.provider === 'fake')).toBe(false);
    expect(() => getAdapter('fake')).toThrow();
    process.env.AI_FAKE = '1';
    for (const job of ['understand', 'plan', 'art'] as const) {
      expect(jobOptions(job).find((o) => o.provider === 'fake')?.models.length).toBeGreaterThan(0);
    }
    expect(getAdapter('fake').name).toBe('fake');
  });

  it('defaults are returned without keys', async () => {
    const { defaultModels } = await import('../../../src/server/ai/registry');
    const d = defaultModels();
    expect(d.understand).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5' });
    expect(d.plan).toEqual({ provider: 'claude', model: 'claude-sonnet-5-5' });
    expect(d.art.provider).toBe('gemini');
  });

  it('estimateCostUsd uses models.json and returns 0 when unknown', async () => {
    const { estimateCostUsd } = await import('../../../src/server/ai/registry');
    expect(estimateCostUsd({ provider: 'claude', model: 'claude-sonnet-5-5' }, 'plan', { inTok: 1e6, outTok: 1e6 })).toBe(18);
    expect(estimateCostUsd({ provider: 'claude', model: 'nope' }, 'plan', { inTok: 1e6 })).toBe(0);
    expect(estimateCostUsd({ provider: 'gemini', model: 'gemini-2.5-flash-image' }, 'art', { images: 2 })).toBeGreaterThan(0);
  });

  it('GET /api/providers never contains key values', async () => {
    const cleanup = await useTempProjectsDir();
    try {
      const vals = { ANTHROPIC_API_KEY: 'sk-ant-SECRET1', GEMINI_API_KEY: 'gem-SECRET2', OPENAI_API_KEY: 'sk-SECRET3', DEEPSEEK_API_KEY: 'ds-SECRET4' };
      Object.assign(process.env, vals);
      const { createApp } = await import('../../../src/server/app');
      const res = await request(createApp()).get('/api/providers').expect(200);
      const body = JSON.stringify(res.body);
      for (const v of Object.values(vals)) expect(body).not.toContain(v);
      expect(res.body.plan.map((o: { provider: string }) => o.provider)).toEqual(['claude', 'gemini', 'openai', 'deepseek']);
    } finally {
      await cleanup();
    }
  });
});

describe('fake provider', () => {
  it('is deterministic: analysis per photo label, plan from user text, png images', async () => {
    const { fakeAdapter } = await import('../../../src/server/ai/providers/fake');
    const { PlanDraftSchema } = await import('../../../src/shared/validatePlan');
    const { PhotoAnalysisSchema } = await import('../../../src/shared/book');
    const { SCHEMA_PHOTO_ANALYSIS, SCHEMA_BOOK_PLAN } = await import('../../../src/server/ai/types');
    const img = (id: string) => ({ mime: 'image/jpeg' as const, data: Buffer.alloc(0), label: `photo:${id}` });
    const req = { system: '', user: 'x', maxTokens: 1, images: [img('a'), img('b')], json: { name: SCHEMA_PHOTO_ANALYSIS, schema: {} } };
    const raw = await fakeAdapter.text('fake-1', req);
    expect(await fakeAdapter.text('fake-1', req)).toBe(raw);
    const { photos } = JSON.parse(raw);
    expect(photos.map((p: { photoId: string }) => p.photoId)).toEqual(['a', 'b']);
    photos.forEach((p: unknown) => PhotoAnalysisSchema.parse(p));
    const plan = JSON.parse(await fakeAdapter.text('fake-1', { system: '', user: 'photo:a photo:b photo:c', maxTokens: 1, json: { name: SCHEMA_BOOK_PLAN, schema: {} } }));
    expect(PlanDraftSchema.parse(plan).pages.map((p) => p.photoIds[0])).toEqual(['a', 'b', 'c']);
    const [png] = await fakeAdapter.images!('fake-1', { prompt: 'p', count: 1, size: '1024x1024' });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});
