import fs from 'node:fs/promises';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelChoice, PhotoAnalysis } from '../../../src/shared/book';
import type { ImageRequest, ProviderAdapter } from '../../../src/server/ai/types';
import { useTempProjectsDir } from '../setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../../src/server/projects');
let registry: typeof import('../../../src/server/ai/registry');
let art: typeof import('../../../src/server/pipeline/coverArt');
let app: import('express').Express;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  process.env.AI_FAKE = '1';
  projects = await import('../../../src/server/projects');
  registry = await import('../../../src/server/ai/registry');
  art = await import('../../../src/server/pipeline/coverArt');
  app = (await import('../../../src/server/app')).createApp();
});
afterAll(() => cleanup());
beforeEach(() => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return () => warn.mockRestore();
});

const FAKE_IMG: ModelChoice = { provider: 'fake', model: 'fake-image-1' };
const PNG = () => sharp({ create: { width: 32, height: 20, channels: 3, background: '#468' } }).png().toBuffer();

async function project() {
  const book = await projects.createProject('Goa trip', 'Aarav and Meera');
  const photoId = '11111111-1111-4111-8111-111111111111';
  await fs.writeFile(projects.projectPath(book.id, 'thumbs', `${photoId}.jpg`), await sharp({ create: { width: 1024, height: 768, channels: 3, background: '#a52' } }).jpeg().toBuffer());
  return { id: book.id, photoId };
}

const req = (over = {}) => ({ mode: 'fromTrip' as const, style: 'watercolour', prompt: 'a harbour, no text', sourcePhotoId: null, count: 3 as const, ...over });

describe('generateCoverArt', () => {
  it('makes count artworks with originals and 300 DPI print files, and appends them to the book', async () => {
    const { id } = await project();
    const made = await art.generateCoverArt(id, req(), FAKE_IMG);
    expect(made).toHaveLength(3);
    const book = await projects.loadBook(id);
    expect(book.coverArts.map((a) => a.id)).toEqual(made.map((a) => a.id));
    expect(book.provenance.art).toMatchObject(FAKE_IMG);
    const want = Math.ceil((209.55 + 36) / 25.4 * 300);
    expect(want).toBe(2901);
    for (const a of made) {
      await fs.access(projects.projectPath(id, a.file));
      const m = await sharp(projects.projectPath(id, a.upscaledFile!)).metadata();
      expect(m).toMatchObject({ width: want, height: want, format: 'jpeg' });
    }
  }, 30_000);

  it('keeps all generations: twice gives six', async () => {
    const { id } = await project();
    await art.generateCoverArt(id, req(), FAKE_IMG);
    await art.generateCoverArt(id, req({ count: 3 }), FAKE_IMG);
    expect((await projects.loadBook(id)).coverArts).toHaveLength(6);
  }, 30_000);

  it('centre-crops a non-square result', async () => {
    const { id } = await project();
    const stub: ProviderAdapter = { name: 'openai', text: async () => '', images: async () => [await PNG()] };
    registry.registerAdapter(stub);
    const [a] = await art.generateCoverArt(id, req({ count: 2 }), { provider: 'openai', model: 'gpt-image-1' });
    expect(a).toMatchObject({ width: 32, height: 20 });
    const m = await sharp(projects.projectPath(id, a.upscaledFile!)).metadata();
    expect([m.width, m.height]).toEqual([2901, 2901]);
  }, 30_000);

  it('sends the thumbnail, never the original, for fromPhoto', async () => {
    const { id, photoId } = await project();
    await fs.writeFile(projects.projectPath(id, 'originals', `${photoId}.jpg`), Buffer.from('HUGE ORIGINAL'));
    const seen: ImageRequest[] = [];
    registry.registerAdapter({ name: 'openai', text: async () => '', images: async (_m, r) => { seen.push(r); return [await PNG(), await PNG()]; } });
    await art.generateCoverArt(id, req({ mode: 'fromPhoto', sourcePhotoId: photoId, count: 2 }), { provider: 'openai', model: 'gpt-image-1' });
    const src = seen[0].source!;
    const m = await sharp(src.data).metadata();
    expect(Math.max(m.width!, m.height!)).toBeLessThanOrEqual(1024);
    expect(src.data.toString()).not.toContain('HUGE');
    expect(src.mime).toBe('image/jpeg');
  }, 30_000);

  it('refuses fromPhoto for a model without imageEdit and writes nothing', async () => {
    const { id, photoId } = await project();
    const model = registry.loadModels().openai.find((m) => m.id === 'gpt-image-1')!;
    model.capabilities.imageEdit = false;
    try {
      await expect(art.generateCoverArt(id, req({ mode: 'fromPhoto', sourcePhotoId: photoId }), { provider: 'openai', model: 'gpt-image-1' }))
        .rejects.toThrow("This model can't restyle a photo — pick another or use From the trip");
    } finally { model.capabilities.imageEdit = true; }
    expect((await projects.loadBook(id)).coverArts).toEqual([]);
  });

  it('writes nothing to the book when generation throws', async () => {
    const { id } = await project();
    registry.registerAdapter({ name: 'openai', text: async () => '', images: async () => { throw new Error('quota'); } });
    await expect(art.generateCoverArt(id, req(), { provider: 'openai', model: 'gpt-image-1' })).rejects.toThrow('quota');
    const book = await projects.loadBook(id);
    expect(book.coverArts).toEqual([]);
    expect(book.provenance.art).toBeUndefined();
  });

  it('merges into the latest book, keeping edits made while it ran', async () => {
    const { id } = await project();
    registry.registerAdapter({
      name: 'openai', text: async () => '',
      images: async () => {
        const b = await projects.loadBook(id);
        await projects.saveBook({ ...b, name: 'Renamed meanwhile' });
        return [await PNG(), await PNG()];
      },
    });
    await art.generateCoverArt(id, req({ count: 2 }), { provider: 'openai', model: 'gpt-image-1' });
    const book = await projects.loadBook(id);
    expect(book.name).toBe('Renamed meanwhile');
    expect(book.coverArts).toHaveLength(2);
  });
});

describe('suggestArtPrompt', () => {
  const analyses = [
    { photoId: 'a', description: 'Fishing boats at a harbour at dusk', place: 'harbour', peopleCount: 0, mood: ['golden', 'calm'], quality: { sharpness: 1, exposure: 1, composition: 1 }, focal: { x: 0.5, y: 0.5 }, heroScore: 0.9, duplicateOf: null },
    { photoId: 'b', description: 'A hill road', place: 'hill road', peopleCount: 1, mood: ['quiet'], quality: { sharpness: 1, exposure: 1, composition: 1 }, focal: { x: 0.5, y: 0.5 }, heroScore: 0.5, duplicateOf: null },
  ] as PhotoAnalysis[];
  const stubText = (reply: object) => {
    const calls: { system: string; user: string }[] = [];
    registry.registerAdapter({ name: 'claude', text: async (_m, r) => { calls.push(r); return JSON.stringify(reply); } });
    return calls;
  };

  it('is grounded in places and moods, leaves out the note, and always carries the no-text clause', async () => {
    const { id } = await project();
    const calls = stubText({ prompt: 'A watercolour harbour at dusk with boats.' });
    const book = await projects.loadBook(id);
    const p = await art.suggestArtPrompt(book, analyses, 'fromTrip', 'watercolour', null, { provider: 'claude', model: 'x' });
    expect(p).toContain('no text, no lettering');
    expect(calls[0].system).toMatch(/composition space for a title/);
    expect(calls[0].system).toContain('no text, no lettering');
    expect(calls[0].user).toContain('harbour');
    expect(calls[0].user).toContain('golden');
    expect(calls[0].user).not.toMatch(/Aarav|Meera|Goa/);
  });

  it('tells the model to keep the scene recognisable for fromPhoto', async () => {
    const { id, photoId } = await project();
    const calls = stubText({ prompt: 'Restyle in gouache, no text, no lettering.' });
    const book = await projects.loadBook(id);
    const p = await art.suggestArtPrompt(book, [{ ...analyses[0], photoId }], 'fromPhoto', 'gouache painting', photoId, { provider: 'claude', model: 'x' });
    expect(calls[0].user).toMatch(/recognisable/);
    expect(calls[0].user).toContain('Fishing boats');
    expect(p).toBe('Restyle in gouache, no text, no lettering.');
  });
});

describe('art routes', () => {
  it('prompts, generates through a job, serves preview and print, and 404s unknown ids', async () => {
    const { id } = await project();
    const pr = await request(app).post(`/api/projects/${id}/art/prompt`).send({ mode: 'fromTrip', style: 'watercolour' }).expect(200);
    expect(pr.body.prompt).toContain('no text, no lettering');
    const book = await projects.loadBook(id);
    await projects.saveBook({ ...book, models: { ...book.models, art: FAKE_IMG, plan: { provider: 'fake', model: 'fake-1' } } });
    await request(app).post(`/api/projects/${id}/art`).send({ ...req(), count: 5 }).expect(400);
    await request(app).post(`/api/projects/${id}/art`).send(req({ count: 2 })).expect(202);
    await request(app).post(`/api/projects/${id}/art`).send(req({ count: 2 })).expect(409);
    for (let i = 0; i < 200; i++) {
      const j = (await request(app).get(`/api/projects/${id}/job?kind=art`)).body;
      if (j?.phase === 'done') break;
      if (j?.phase === 'error') throw new Error(j.error);
      await new Promise((r) => setTimeout(r, 50));
    }
    const { coverArts } = await projects.loadBook(id);
    expect(coverArts).toHaveLength(2);
    const preview = await request(app).get(`/api/projects/${id}/art/${coverArts[0].id}?size=preview`).expect(200);
    expect(preview.headers['content-type']).toMatch(/png/);
    const print = await request(app).get(`/api/projects/${id}/art/${coverArts[0].id}?size=print`).expect(200);
    expect(print.headers['content-type']).toMatch(/jpeg/);
    await request(app).get(`/api/projects/${id}/art/22222222-2222-4222-8222-222222222222`).expect(404);
    await request(app).get(`/api/projects/${id}/art/not-a-uuid`).expect(400);
  }, 30_000);

  it('rejects a provider without a key', async () => {
    const { id } = await project(); // default art model is gemini, with no key in tests
    const saved = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const r = await request(app).post(`/api/projects/${id}/art`).send(req()).expect(400);
      expect(r.body.error).toContain('Add a Gemini or OpenAI key');
    } finally { if (saved) process.env.GEMINI_API_KEY = saved; }
  });
});

describe('PUT keeps server-made artwork', () => {
  it('does not drop coverArts a stale editor copy lacks', async () => {
    const { id } = await project();
    const stale = await projects.loadBook(id);
    await art.generateCoverArt(id, req({ count: 2 }), FAKE_IMG);
    await request(app).put(`/api/projects/${id}`).send({ ...stale, name: 'Edited' }).expect(200);
    const book = await projects.loadBook(id);
    expect(book.name).toBe('Edited');
    expect(book.coverArts).toHaveLength(2);
  });
});

describe('fix round 1', () => {
  it('a stale PUT after generation keeps the generated provenance.art', async () => {
    const { id } = await project();
    const stale = await projects.loadBook(id);
    await art.generateCoverArt(id, req({ count: 2 }), FAKE_IMG);
    const generated = (await projects.loadBook(id)).provenance.art;
    expect(generated).toBeDefined();
    await request(app).put(`/api/projects/${id}`).send({ ...stale, name: 'Edited' }).expect(200);
    expect((await projects.loadBook(id)).provenance.art).toEqual(generated);
  });

  it('a corrupt image in the batch leaves the book unchanged, the job in error and no orphan art files', async () => {
    const { id } = await project();
    const good = await PNG();
    registry.registerAdapter({ name: 'openai', text: async () => '', images: async () => [good, Buffer.from('not an image')] });
    const book = await projects.loadBook(id);
    await projects.saveBook({ ...book, models: { ...book.models, art: { provider: 'openai', model: 'gpt-image-1' } } });
    const saved = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = 'test';
    try {
      await request(app).post(`/api/projects/${id}/art`).send(req({ count: 2 })).expect(202);
      let j;
      for (let i = 0; i < 100; i++) {
        j = (await request(app).get(`/api/projects/${id}/job?kind=art`)).body;
        if (j?.phase === 'error' || j?.phase === 'done') break;
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(j.phase).toBe('error');
    } finally { saved === undefined ? delete process.env.OPENAI_API_KEY : (process.env.OPENAI_API_KEY = saved); }
    const after = await projects.loadBook(id);
    expect(after.coverArts).toEqual([]);
    expect(after.provenance.art).toBeUndefined();
    expect(await fs.readdir(projects.projectPath(id, 'art'))).toEqual([]);
  }, 30_000);
});
