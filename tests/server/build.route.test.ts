import fs from 'node:fs/promises';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Job, ModelChoice, PhotoMeta } from '../../src/shared/book';
import { useTempProjectsDir } from './setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../src/server/projects');
let registry: typeof import('../../src/server/ai/registry');
let app: import('express').Express;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  process.env.AI_FAKE = '1';
  projects = await import('../../src/server/projects');
  registry = await import('../../src/server/ai/registry');
  app = (await import('../../src/server/app')).createApp();
});
afterAll(() => cleanup());

const FAKE: Record<Job, ModelChoice> = {
  understand: { provider: 'fake', model: 'fake-1' },
  plan: { provider: 'fake', model: 'fake-1' },
  art: { provider: 'fake', model: 'fake-image-1' },
};

async function newProject(n: number): Promise<string> {
  const { id } = (await request(app).post('/api/projects').send({ name: 'Hampi', note: '' }).expect(200)).body;
  const photos: PhotoMeta[] = Array.from({ length: n }, (_, i) => ({
    id: crypto.randomUUID(), fileName: `IMG_${i}.jpg`, width: 4000, height: 3000,
    takenAt: new Date(Date.UTC(2024, 0, 1, 8, i)).toISOString(), gps: null,
    dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0'),
  }));
  await projects.savePhotos(id, photos);
  for (const p of photos) await fs.writeFile(projects.projectPath(id, 'thumbs', `${p.id}.jpg`), Buffer.from([0xff, 0xd8, 0xff]));
  return id;
}

async function pollJob(id: string): Promise<any> {
  for (let i = 0; i < 500; i++) {
    const job = (await request(app).get(`/api/projects/${id}/job`).expect(200)).body;
    if (job && (job.phase === 'done' || job.phase === 'error')) return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('job did not finish');
}

describe('build routes', () => {
  it('POST build returns 202, the job finishes, and the project has pages', async () => {
    const id = await newProject(30);
    expect((await request(app).get(`/api/projects/${id}/job`).expect(200)).body).toBeNull();
    const res = await request(app).post(`/api/projects/${id}/build`).send({ adjust: 0, models: FAKE }).expect(202);
    expect(res.body.kind).toBe('build');
    const job = await pollJob(id);
    expect(job.phase).toBe('done');
    const book = (await request(app).get(`/api/projects/${id}`).expect(200)).body;
    expect(book.pages.length).toBe(20);
    expect(book.provenance.plan.provider).toBe('fake');
  });

  it('returns 409 while a build is already running', async () => {
    const id = await newProject(20);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    registry.registerAdapter({
      name: 'openai',
      async text() { await gate; throw new Error('stopped'); },
    });
    const slow = { ...FAKE, understand: { provider: 'openai', model: 'x' } as ModelChoice };
    await request(app).post(`/api/projects/${id}/build`).send({ adjust: 0, models: slow }).expect(202);
    const again = await request(app).post(`/api/projects/${id}/build`).send({ adjust: 0, models: FAKE }).expect(409);
    expect(again.body.error).toMatch(/already running/);
    const before = (await request(app).get(`/api/projects/${id}`)).body;
    const warn = console.warn;
    console.warn = () => {};
    release();
    const job = await pollJob(id);
    console.warn = warn;
    expect(job.phase).toBe('error');
    expect(job.error).toMatch(/Photo analysis failed/);
    expect((await request(app).get(`/api/projects/${id}`)).body).toEqual(before);
  });

  it('rejects a bad body and a project without photos', async () => {
    const id = await newProject(5);
    await request(app).post(`/api/projects/${id}/build`).send({ adjust: 9 }).expect(400);
    const { id: empty } = (await request(app).post('/api/projects').send({ name: 'E', note: '' })).body;
    await request(app).post(`/api/projects/${empty}/build`).send({ adjust: 0 }).expect(400);
  });

  it('estimates cost from the photo count and the chosen (or saved) model', async () => {
    const id = await newProject(10);
    const q = (s: string) => request(app).get(`/api/projects/${id}/estimate?${s}`);
    const understand = (await q('job=understand&provider=claude&model=claude-sonnet-5-5').expect(200)).body;
    expect(understand.usd).toBeCloseTo(
      registry.estimateCostUsd({ provider: 'claude', model: 'claude-sonnet-5-5' }, 'understand', { inTok: 12_000, outTok: 1_500 }), 6,
    );
    expect(understand.usd).toBeGreaterThan(0);
    // Falls back to book.models (claude-sonnet-5-5 by default).
    const fallback = (await q('job=understand').expect(200)).body;
    expect(fallback.usd).toBeCloseTo(understand.usd, 6);
    const planned = (await q('job=plan').expect(200)).body;
    expect(planned.usd).toBeGreaterThan(0);
    await q('job=art').expect(400);
    await q('job=understand&provider=nope').expect(400);
  });
});
