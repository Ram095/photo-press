import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PhotoMeta } from '../../../src/shared/book';
import type { ProviderAdapter } from '../../../src/server/ai/types';
import { useTempProjectsDir } from '../setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../../src/server/projects');
let registry: typeof import('../../../src/server/ai/registry');
let analyze: typeof import('../../../src/server/pipeline/analyze');
let jobs: typeof import('../../../src/server/jobs');
let projectId: string;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  projects = await import('../../../src/server/projects');
  registry = await import('../../../src/server/ai/registry');
  analyze = await import('../../../src/server/pipeline/analyze');
  jobs = await import('../../../src/server/jobs');
  projectId = (await projects.createProject('T', '')).id;
});
afterAll(() => cleanup());

const meta = (i: number, over: Partial<PhotoMeta> = {}): PhotoMeta => ({
  id: `p${i}`, fileName: `IMG_${i}.jpg`, width: 1000, height: 800,
  takenAt: new Date(Date.UTC(2024, 0, 1, 0, i)).toISOString(), gps: { lat: 12.123456, lon: 77.987654 },
  dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0'), ...over,
});

async function writeThumbs(photos: PhotoMeta[]) {
  for (const p of photos) await fs.writeFile(projects.projectPath(projectId, 'thumbs', `${p.id}.jpg`), Buffer.from([0xff, 0xd8, 0xff]));
}
const noProgress = () => {};

// Registered under the real provider name 'openai' because getAdapter('fake') returns the built-in fake.
const stubChoice = { provider: 'openai', model: 'm' } as const;
function install(opts: { fail?: boolean; mutate?: (a: any) => void } = {}) {
  const st = { calls: 0, active: 0, maxActive: 0, sent: [] as string[][], users: [] as string[], reqs: [] as any[] };
  registry.registerAdapter({
    name: 'openai',
    async text(_m, req) {
      st.calls++; st.active++; st.maxActive = Math.max(st.maxActive, st.active);
      st.users.push(req.user); st.reqs.push(req);
      st.sent.push((req.images ?? []).map((i) => i.label.replace('photo:', '')));
      await new Promise((r) => setTimeout(r, 15));
      st.active--;
      if (opts.fail) throw new Error('boom');
      const photos = (req.images ?? []).map((i) => ({
        photoId: i.label.replace('photo:', ''), description: 'x', place: null, peopleCount: 1, mood: ['calm'],
        quality: { sharpness: 0.6, exposure: 0.6, composition: 0.6 }, focal: { x: 0.4, y: 0.4 }, heroScore: 0.5, duplicateOf: null,
      }));
      opts.mutate?.(photos);
      return JSON.stringify({ photos });
    },
  });
  return st;
}
const make = (n: number) => Array.from({ length: n }, (_, i) => meta(i));

describe('analyzePhotos', () => {
  it('batches 30 photos into 3 calls with concurrency <= 3 and reaches done == total', async () => {
    const photos = make(30).map((p, i) => ({ ...p, dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0') }));
    await writeThumbs(photos);
    const st = install();
    const events: any[] = [];
    const out = await analyze.analyzePhotos(projectId, photos, stubChoice, (p) => events.push(p));
    expect(st.calls).toBe(3);
    expect(st.maxActive).toBeLessThanOrEqual(3);
    expect(st.maxActive).toBeGreaterThan(1);
    expect(out).toHaveLength(30);
    const last = events.at(-1);
    expect(last.done).toBe(last.total);
    expect(last.total).toBe(30);
    expect(JSON.parse(await fs.readFile(projects.projectPath(projectId, 'analysis.json'), 'utf8'))).toHaveLength(30);
  });

  it('sends only one of a dhash-duplicate pair and marks the other', async () => {
    const photos = make(4).map((p, i) => ({ ...p, dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0') }));
    photos[3] = { ...photos[3], dhash: photos[0].dhash, width: 4000, height: 3000 }; // bigger duplicate of p0
    await writeThumbs(photos);
    const st = install();
    const out = await analyze.analyzePhotos(projectId, photos, stubChoice, noProgress);
    const sent = st.sent.flat();
    expect(sent).toHaveLength(3);
    expect(sent).toContain('p3');
    expect(sent).not.toContain('p0');
    const p0 = out.find((a) => a.photoId === 'p0')!;
    expect(p0.duplicateOf).toBe('p3');
    expect(p0.description).toBe('x');
    expect(out).toHaveLength(4);
  });

  it('gives default analyses when a batch always fails, and still resolves', async () => {
    const photos = make(30).map((p, i) => ({ ...p, dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0') }));
    await writeThumbs(photos);
    install({ fail: true });
    const events: any[] = [];
    const out = await analyze.analyzePhotos(projectId, photos, stubChoice, (p) => events.push(p));
    expect(out).toHaveLength(30);
    expect(out.every((a) => a.isDefault && a.heroScore === 0.3 && a.description === '')).toBe(true);
    expect(events.at(-1).done).toBe(30);
  });

  it('clamps slightly out-of-range numbers, drops bad in-batch duplicateOf, and hides filenames and precise gps', async () => {
    const photos = make(3).map((p, i) => ({ ...p, fileName: `Priya_${i}.jpg`, dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0') }));
    await writeThumbs(photos);
    const st = install({
      mutate: (ph) => {
        ph[0].heroScore = 1.02; ph[0].focal.x = -0.01; ph[0].duplicateOf = 'elsewhere'; ph[1].duplicateOf = ph[2].photoId;
      },
    });
    const out = await analyze.analyzePhotos(projectId, photos, stubChoice, noProgress);
    expect(st.calls).toBe(1);
    expect(out.some((a) => a.isDefault)).toBe(false);
    const byId = Object.fromEntries(out.map((a) => [a.photoId, a]));
    const sentIds = st.sent[0];
    expect(byId[sentIds[0]].heroScore).toBe(1);
    expect(byId[sentIds[0]].focal.x).toBe(0);
    expect(byId[sentIds[0]].duplicateOf).toBeNull();
    expect(byId[sentIds[1]].duplicateOf).toBe(sentIds[2]);
    expect(st.users[0]).not.toContain('Priya');
    expect(st.users[0]).toContain('12.123,77.988');
    expect(st.reqs[0].json.name).toBe('photo_analysis');
    expect(st.reqs[0].json.schema.$schema).toBeUndefined();
  });
});

describe('orderPhotos / localDedupe', () => {
  const ph = (id: string, fileName: string, takenAt: string | null): PhotoMeta => ({ ...meta(0), id, fileName, takenAt });
  it('places undated photos after the preceding dated one in filename order', () => {
    const out = analyze.orderPhotos([
      ph('d', 'IMG_0004.jpg', '2024-01-02T10:00:00Z'),
      ph('u', 'IMG_0003.jpg', null),
      ph('a', 'IMG_0002.jpg', '2024-01-01T10:00:00Z'),
      ph('lead', 'IMG_0001.jpg', null),
    ]);
    expect(out.map((p) => p.id)).toEqual(['lead', 'a', 'u', 'd']);
  });
  it('sorts all-undated sets naturally', () => {
    const out = analyze.orderPhotos([ph('x', 'IMG_10.jpg', null), ph('y', 'IMG_2.jpg', null)]);
    expect(out.map((p) => p.fileName)).toEqual(['IMG_2.jpg', 'IMG_10.jpg']);
  });
  it('treats distance <= 6 as duplicate and keeps the larger image', () => {
    const a = { ...ph('a', 'a.jpg', null), dhash: '0000000000000000' };
    const b = { ...ph('b', 'b.jpg', null), dhash: '000000000000003f', width: 2000 }; // distance 6
    const c = { ...ph('c', 'c.jpg', null), dhash: 'ffffffffffffffff' }; // far from both
    expect([...analyze.localDedupe([a, b, c])]).toEqual([['a', 'b']]);
  });
});

describe('jobs', () => {
  it('refuses a second running job and records errors', async () => {
    let release!: () => void;
    jobs.startJob('proj', 'build', () => new Promise<void>((r) => { release = r; }));
    expect(() => jobs.startJob('proj', 'art', async () => {})).toThrow('A build job is already running');
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(jobs.getJob('proj')?.phase).toBe('done');
    jobs.startJob('proj', 'art', async () => { throw new Error('nope'); });
    await new Promise((r) => setTimeout(r, 5));
    expect(jobs.getJob('proj')).toMatchObject({ phase: 'error', error: 'nope' });
    expect(jobs.getJob('other')).toBeNull();
  });
});
