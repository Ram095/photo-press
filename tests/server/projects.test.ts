import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exifJpeg, plainJpeg, useTempProjectsDir } from './setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../src/server/projects');
let app: import('express').Express;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  projects = await import('../../src/server/projects');
  app = (await import('../../src/server/app')).createApp();
});
afterAll(() => cleanup());

describe('project store', () => {
  it('round-trips a book and rejects an invalid one', async () => {
    const book = await projects.createProject('Goa', 'trip');
    expect(book.pages).toHaveLength(0);
    book.name = 'Goa 2';
    await projects.saveBook(book);
    expect((await projects.loadBook(book.id)).name).toBe('Goa 2');
    await expect(projects.saveBook({ ...book, version: 2 } as never)).rejects.toThrow();
    expect((await projects.loadBook(book.id)).name).toBe('Goa 2');
  });

  it('projectPath rejects traversal', () => {
    expect(() => projects.projectPath('../x')).toThrow();
    const id = crypto.randomUUID();
    expect(() => projects.projectPath(id, '..', '..', 'x')).toThrow();
    expect(projects.projectPath(id, 'thumbs')).toContain(id);
  });
});

describe('API', () => {
  it('creates, lists, gets, and puts a project', async () => {
    const created = (await request(app).post('/api/projects').send({ name: 'Trip', note: 'n' }).expect(200)).body;
    const list = (await request(app).get('/api/projects').expect(200)).body;
    expect(list.some((p: { id: string }) => p.id === created.id)).toBe(true);
    const got = (await request(app).get(`/api/projects/${created.id}`).expect(200)).body;
    expect(got.name).toBe('Trip');
    got.name = 'Renamed';
    await request(app).put(`/api/projects/${created.id}`).send(got).expect(200);
    expect((await request(app).get(`/api/projects/${created.id}`)).body.name).toBe('Renamed');
    await request(app).put(`/api/projects/${created.id}`).send({ bad: true }).expect(400);
  });

  it('returns 400 for non-uuid ids and 404 for unknown projects', async () => {
    await request(app).get('/api/projects/..%2Fx').expect(400);
    await request(app).get('/api/projects/notauuid/photos').expect(400);
    await request(app).get(`/api/projects/${crypto.randomUUID()}`).expect(404);
  });

  it('uploads photos, skips unsupported files, and serves thumb and original', async () => {
    const { id } = (await request(app).post('/api/projects').send({ name: 'P', note: '' })).body;
    const res = await request(app).post(`/api/projects/${id}/photos`)
      .attach('photos', await exifJpeg(), 'one.jpg')
      .attach('photos', await plainJpeg(), 'two.jpg')
      .attach('photos', Buffer.from('hello'), 'notes.txt')
      .expect(200);
    expect(res.body.photos).toHaveLength(2);
    expect(res.body.skipped).toEqual([{ fileName: 'notes.txt', reason: expect.any(String) }]);
    const listed = (await request(app).get(`/api/projects/${id}/photos`).expect(200)).body;
    expect(listed).toHaveLength(2);
    const pid = listed[0].id;
    await request(app).get(`/api/projects/${id}/photos/${pid}/thumb`).expect(200).expect('Content-Type', /jpeg/);
    await request(app).get(`/api/projects/${id}/photos/${pid}/original`).expect(200);
    await request(app).get(`/api/projects/${id}/photos/${crypto.randomUUID()}/thumb`).expect(404);
    await request(app).get(`/api/projects/${id}/photos/bad/thumb`).expect(400);
  });

  it('keeps every photo when uploads to one project run concurrently', async () => {
    const { id } = (await request(app).post('/api/projects').send({ name: 'C', note: '' })).body;
    const send = async () => request(app).post(`/api/projects/${id}/photos`)
      .attach('photos', await exifJpeg(), 'a.jpg')
      .attach('photos', await plainJpeg(), 'b.jpg');
    const [r1, r2] = await Promise.all([send(), send()]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const listed = (await request(app).get(`/api/projects/${id}/photos`).expect(200)).body;
    expect(listed).toHaveLength(4);
    expect(new Set(listed.map((p: { id: string }) => p.id)).size).toBe(4);
  });
});
