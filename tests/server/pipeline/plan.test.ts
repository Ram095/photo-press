import fs from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, Job, LayoutId, ModelChoice, PhotoAnalysis, PhotoMeta } from '../../../src/shared/book';
import { LAYOUTS } from '../../../src/shared/layouts';
import { pageTarget } from '../../../src/shared/pageTarget';
import { DEFAULT_PRINT } from '../../../src/shared/print';
import { validatePlan, type PlanDraft } from '../../../src/shared/validatePlan';
import { useTempProjectsDir } from '../setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../../src/server/projects');
let registry: typeof import('../../../src/server/ai/registry');
let plan: typeof import('../../../src/server/pipeline/plan');
let prompts: typeof import('../../../src/server/pipeline/prompts');

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  process.env.AI_FAKE = '1';
  projects = await import('../../../src/server/projects');
  registry = await import('../../../src/server/ai/registry');
  plan = await import('../../../src/server/pipeline/plan');
  prompts = await import('../../../src/server/pipeline/prompts');
});
afterAll(() => cleanup());

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  // Fallback paths log a warning by design; keep the test output clean.
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return () => warn.mockRestore();
});

const FAKE: Record<Job, ModelChoice> = {
  understand: { provider: 'fake', model: 'fake-1' },
  plan: { provider: 'fake', model: 'fake-1' },
  art: { provider: 'fake', model: 'fake-image-1' },
};
// Registered under a real provider name because getAdapter('fake') always returns the built-in fake.
const STUB: ModelChoice = { provider: 'openai', model: 'stub' };

const dhash = (i: number) => BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0');
const meta = (i: number, over: Partial<PhotoMeta> = {}): PhotoMeta => ({
  id: crypto.randomUUID(), fileName: `IMG_${i}.jpg`, width: 4000, height: 3000,
  takenAt: new Date(Date.UTC(2024, 2, 5 + Math.floor(i / 10), 9, i)).toISOString(), gps: null, dhash: dhash(i), ...over,
});
const analysis = (p: PhotoMeta, over: Partial<PhotoAnalysis> = {}): PhotoAnalysis => ({
  photoId: p.id, description: 'Two people walking along a harbour wall at dusk', place: 'harbour', peopleCount: 2,
  mood: ['calm'], quality: { sharpness: 0.7, exposure: 0.7, composition: 0.7 }, focal: { x: 0.5, y: 0.5 },
  heroScore: 0.5, duplicateOf: null, ...over,
});

async function newProject(n: number, over: (i: number) => Partial<PhotoMeta> = () => ({})) {
  const book = await projects.createProject('Goa', 'Aarav and Meera, a week by the sea');
  const photos = Array.from({ length: n }, (_, i) => meta(i, over(i)));
  await projects.savePhotos(book.id, photos);
  for (const p of photos) await fs.writeFile(projects.projectPath(book.id, 'thumbs', `${p.id}.jpg`), Buffer.from([0xff, 0xd8, 0xff]));
  return { id: book.id, photos };
}

const placed = (b: Book) => b.pages.flatMap((p) => p.slots.map((s) => s.photoId));

/** The invariants validatePlan checks, restated on the finished Book. */
function expectValidBook(b: Book, allIds: string[], target: number) {
  expect(b.pages.length).toBe(target);
  expect(b.pages.length % 2).toBe(0);
  for (const p of b.pages) {
    expect(p.slots).toHaveLength(LAYOUTS[p.layout].slots.length);
    for (const s of p.slots) expect(s.photoId).not.toBeNull();
  }
  // A panorama's two halves share one photo; count it once.
  const ids = b.pages.flatMap((p) => (p.text.continuation === 'true' ? [] : p.slots.map((s) => s.photoId!)));
  expect(new Set(ids).size).toBe(ids.length);
  expect(new Set([...ids, ...b.unused])).toEqual(new Set(allIds));
  expect(ids.filter((id) => b.unused.includes(id))).toEqual([]);
  b.pages.forEach((p, i) => {
    if (p.layout === 'panorama' && p.text.continuation !== 'true') expect(i % 2).toBe(1);
  });
}

describe('buildBook (fake provider)', () => {
  it('builds a valid 40-photo book at pageTarget(good) and records provenance', async () => {
    const { id, photos } = await newProject(40);
    const book = await plan.buildBook(id, { adjust: 0, models: FAKE });
    const analyses = await projects.loadAnalysis(id);
    const good = analyses.filter((a) => !a.duplicateOf && a.quality.sharpness >= 0.35 && !a.isDefault).length;
    const target = pageTarget(good >= 20 ? good : 40, 0);
    expectValidBook(book, photos.map((p) => p.id), target);
    expect(book.provenance.plan).toMatchObject({ provider: 'fake', model: 'fake-1' });
    expect(book.provenance.understand).toMatchObject({ provider: 'fake', model: 'fake-1' });
    expect(book.models).toEqual(FAKE);
    expect(book.name).toBe('Goa');
    expect(book.note).toBe('Aarav and Meera, a week by the sea');
    expect(await projects.loadBook(id)).toEqual(book);
  });

  it('gives 12 photos a 20-page book with no empty slots and never places a duplicate', async () => {
    // Photo 11 is a pixel-identical (same dhash), larger copy of photo 0, so photo 0 becomes its duplicate.
    const { id, photos } = await newProject(12, (i) => (i === 11 ? { dhash: dhash(0), width: 5000, height: 3750 } : {}));
    const book = await plan.buildBook(id, { adjust: 0, models: FAKE });
    expectValidBook(book, photos.map((p) => p.id), 20);
    const dups = (await projects.loadAnalysis(id)).filter((a) => a.duplicateOf !== null).map((a) => a.photoId);
    expect(dups).toEqual([photos[0].id]);
    expect(placed(book).filter((x) => x !== null && dups.includes(x))).toEqual([]);
    expect(book.unused).toContain(photos[0].id);
  });

  it('keeps a userEdited page identical at its index on rebuild, and does not reuse its photos', async () => {
    const { id, photos } = await newProject(40);
    const first = await plan.buildBook(id, { adjust: 0, models: FAKE });
    const edited = structuredClone(first);
    edited.pages[4] = { ...edited.pages[4], text: { caption: 'Hand-written by the user' }, userEdited: true };
    edited.themeId = 'adventure';
    await projects.saveBook(edited);

    const second = await plan.buildBook(id, { adjust: 1, models: FAKE });
    expect(second.pages[4]).toEqual(edited.pages[4]);
    expect(second.themeId).toBe('adventure');
    expectValidBook(second, photos.map((p) => p.id), pageTarget(40, 1));
    const keptIds = edited.pages[4].slots.map((s) => s.photoId);
    const elsewhere = second.pages.filter((_, i) => i !== 4).flatMap((p) => p.slots.map((s) => s.photoId));
    expect(elsewhere.filter((x) => keptIds.includes(x))).toEqual([]);
    expect(new Set(second.pages.map((p) => p.id)).size).toBe(second.pages.length);
  });

  it('keeps an odd number of kept pages and still lands on an even page count', async () => {
    const { id, photos } = await newProject(40);
    const first = await plan.buildBook(id, { adjust: 0, models: FAKE });
    const edited = structuredClone(first);
    for (const i of [0, 4, 9]) edited.pages[i].userEdited = true;
    edited.cover = { ...edited.cover, userEdited: true };
    await projects.saveBook(edited);
    const second = await plan.buildBook(id, { adjust: 0, models: FAKE });
    for (const i of [0, 4, 9]) expect(second.pages[i]).toEqual(edited.pages[i]);
    expect(second.cover).toEqual(edited.cover);
    expectValidBook(second, photos.map((p) => p.id), first.pages.length);
  });

  it('keeps a userEdited panorama pair whole and on a left-hand page', async () => {
    const { id, photos } = await newProject(40);
    const first = await plan.buildBook(id, { adjust: 0, models: FAKE });
    const edited = structuredClone(first);
    const photo = edited.pages[5].slots[0].photoId;
    const crop = { focalX: 0.2, focalY: 0.5, zoom: 1 };
    edited.pages[5] = { ...edited.pages[5], layout: 'panorama', slots: [{ photoId: photo, crop }], text: {}, userEdited: true };
    edited.pages[6] = { ...edited.pages[6], layout: 'panorama', slots: [{ photoId: photo, crop }], text: { continuation: 'true' }, userEdited: true };
    await projects.saveBook(edited);
    const second = await plan.buildBook(id, { adjust: 0, models: FAKE });
    expect(second.pages.slice(5, 7)).toEqual(edited.pages.slice(5, 7));
    expectValidBook(second, photos.map((p) => p.id), first.pages.length);
  });

  it('leaves the existing book untouched when understanding fails for every photo', async () => {
    const { id } = await newProject(20);
    const before = await projects.loadBook(id);
    registry.registerAdapter({ name: 'openai', async text() { throw new Error('bad key'); } });
    await expect(plan.buildBook(id, { adjust: 0, models: { ...FAKE, understand: STUB } })).rejects.toThrow(/Photo analysis failed/);
    expect(await projects.loadBook(id)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// planBook with stub providers
// ---------------------------------------------------------------------------

const idsIn = (text: string) => [...new Set([...text.matchAll(/photo:([A-Za-z0-9_-]+)/g)].map((m) => m[1]))];

/** A valid 20-page draft over the prompt's photo ids: margin-caption and two-landscape alternate. */
function validDraft(ids: string[]): PlanDraft {
  const pages: PlanDraft['pages'] = [];
  let k = 0;
  for (let i = 0; i < 20; i++) {
    const layout: LayoutId = i % 2 === 0 ? 'margin-caption' : 'two-landscape';
    const n = LAYOUTS[layout].slots.length;
    pages.push({ layout, photoIds: ids.slice(k, k + n), text: {}, chapterTitle: null });
    k += n;
  }
  return {
    title: 'Salt on the Harbour Wall', subtitle: 'A week by the sea', dateline: '5–8 March 2024', themeId: 'film',
    coverTemplateId: 'cover-framed', coverPhotoId: ids[0], backPhotoId: null, pages, unused: ids.slice(k),
  };
}

function stub(reply: (call: number, user: string) => string) {
  const st = { users: [] as string[], systems: [] as string[], reqs: [] as any[] };
  registry.registerAdapter({
    name: 'openai',
    async text(_m, req) {
      st.users.push(req.user); st.systems.push(req.system); st.reqs.push(req);
      return reply(st.users.length, req.user);
    },
  });
  return st;
}

const input = (photos: PhotoMeta[], over: Partial<Parameters<typeof plan.planBook>[0]> = {}) => ({
  photos, analyses: photos.map((p, i) => analysis(p, { heroScore: i === 7 ? 0.95 : 0.4 })),
  note: 'Aarav and Meera', name: 'Goa', target: 20, print: DEFAULT_PRINT, ...over,
});
const ctxOf = (photos: PhotoMeta[], target = 20) => ({ photos, target, print: DEFAULT_PRINT });

describe('planBook', () => {
  it('re-asks with the validator error lines, then returns the valid plan in real photo ids', async () => {
    const photos = Array.from({ length: 40 }, (_, i) => meta(i));
    const st = stub((call, user) => {
      const d = validDraft(idsIn(user));
      if (call === 1) d.pages = d.pages.slice(0, 4); // page count 4, photos neither placed nor unused
      return JSON.stringify(d);
    });
    const d = await plan.planBook(input(photos), STUB);
    expect(st.users).toHaveLength(2);
    expect(st.users[1]).toContain('Your previous reply was rejected');
    expect(st.users[1]).toContain('page count is 4 but the target is 20');
    expect(st.users[1]).toMatch(/is neither placed on a page nor listed in unused/);
    expect(validatePlan(d, ctxOf(photos)).errors).toEqual([]);
    expect(d.title).toBe('Salt on the Harbour Wall');
    expect(d.coverPhotoId).toBe(photos[0].id);
    expect(st.reqs[0].json.name).toBe('book_plan');
    expect(st.reqs[0].json.schema.$schema).toBeUndefined();
  });

  it('falls back to a skeletal plan with the best hero on the cover when every reply is malformed', async () => {
    const photos = Array.from({ length: 40 }, (_, i) => meta(i));
    stub(() => 'not json at all');
    const d = await plan.planBook(input(photos), STUB);
    expect(validatePlan(d, ctxOf(photos)).errors).toEqual([]);
    expect(d.coverPhotoId).toBe(photos[7].id);
    expect(d.title).toBe('Goa');
    expect(warn).toHaveBeenCalled();
  });

  it('repairs the last schema-valid reply when every reply fails validation', async () => {
    const photos = Array.from({ length: 40 }, (_, i) => meta(i));
    stub((_c, user) => {
      const d = validDraft(idsIn(user));
      d.pages = d.pages.slice(0, 6);
      return JSON.stringify(d);
    });
    const d = await plan.planBook(input(photos), STUB);
    expect(validatePlan(d, ctxOf(photos)).errors).toEqual([]);
    expect(d.title).toBe('Salt on the Harbour Wall');
  });

  it('rethrows errors that are not AiErrors (e.g. an unknown provider)', async () => {
    const photos = Array.from({ length: 30 }, (_, i) => meta(i));
    process.env.AI_FAKE = '0';
    try {
      await expect(plan.planBook(input(photos), FAKE.plan)).rejects.toThrow(/AI_FAKE/);
    } finally {
      process.env.AI_FAKE = '1';
    }
  });

  it('turns a panorama of a centred subject into a single page and strips emoji and clichés', async () => {
    const photos = Array.from({ length: 40 }, (_, i) => meta(i, { width: 6000, height: 2000 }));
    stub((_c, user) => {
      const ids = idsIn(user);
      const d = validDraft(ids);
      // Page 2 (a left-hand page) as a panorama of a centred subject: 21 pages, so it must be re-planned.
      d.pages[1] = { layout: 'panorama', photoIds: [ids[1]], text: { caption: 'Sunset 🌅 over the bay' }, chapterTitle: null };
      d.unused.push(ids[2]);
      d.pages[2].text = { caption: 'Making memories!' };
      d.title = 'Sea days ✨';
      return JSON.stringify(d);
    });
    const d = await plan.planBook(input(photos), STUB);
    expect(d.pages.some((p) => p.layout === 'panorama')).toBe(false);
    expect(validatePlan(d, ctxOf(photos)).errors).toEqual([]);
    const texts = d.pages.flatMap((p) => Object.values(p.text));
    expect(texts.join(' ')).not.toMatch(/\p{Extended_Pictographic}|making memories/iu);
    expect(texts).toContain('Sunset over the bay');
    expect(d.title).toBe('Sea days');
  });

  it('keeps a panorama of an off-centre subject', async () => {
    const photos = Array.from({ length: 40 }, (_, i) => meta(i, { width: 6000, height: 2000 }));
    const analyses = photos.map((p) => analysis(p, { focal: { x: 0.2, y: 0.5 } }));
    stub((_c, user) => {
      const ids = idsIn(user);
      const d = validDraft(ids);
      d.pages[2] = { layout: 'four-grid', photoIds: ids.slice(3, 7), text: {}, chapterTitle: null };
      d.pages[1] = { layout: 'panorama', photoIds: [ids[1]], text: {}, chapterTitle: null };
      d.pages.pop(); // 19 entries, the panorama counts 2 -> 20 pages
      const used = new Set(d.pages.flatMap((p) => p.photoIds));
      d.unused = ids.filter((x) => !used.has(x));
      return JSON.stringify(d);
    });
    const d = await plan.planBook(input(photos, { analyses }), STUB);
    expect(d.pages[1].layout).toBe('panorama');
    expect(validatePlan(d, ctxOf(photos)).errors).toEqual([]);
  });

  it('only uses the EXIF dateline, and null when there is no EXIF', async () => {
    const dated = Array.from({ length: 30 }, (_, i) => meta(i));
    stub((_c, user) => JSON.stringify({ ...validDraft(idsIn(user)), dateline: 'Summer 1999' }));
    const d1 = await plan.planBook(input(dated), STUB);
    expect(d1.dateline).not.toBe('Summer 1999');
    expect(d1.dateline).toMatch(/2024/);

    const undated = Array.from({ length: 30 }, (_, i) => meta(i, { takenAt: null }));
    const st = stub((_c, user) => JSON.stringify({ ...validDraft(idsIn(user)), dateline: 'Summer 1999' }));
    const d2 = await plan.planBook(input(undated), STUB);
    expect(d2.dateline).toBeNull();
    expect(st.users[0]).toMatch(/Dateline: none/);
  });
});

describe('trip geography', () => {
  it('adds a geography line and per-photo coordinates when photos have GPS, and none without', async () => {
    const goa = (i: number) => ({ gps: i < 20 ? { lat: 15.4989 + i * 0.001, lon: 73.8278 } : { lat: 15.2993, lon: 74.124 } });
    const located = Array.from({ length: 30 }, (_, i) => meta(i, goa(i)));
    let st = stub((_c, user) => JSON.stringify(validDraft(idsIn(user))));
    await plan.planBook(input(located), STUB);
    const line = st.users[0].split('\n').find((l) => l.startsWith('Trip geography'));
    expect(line).toBeDefined();
    expect(line).toMatch(/30 of 30 photos have GPS/);
    expect(line).toMatch(/15\.51,73\.83 \(20 photos, 2024-03-0\d\.\.2024-03-0\d\)/);
    expect(line).toMatch(/15\.30,74\.12 \(10 photos/);
    expect(st.users[0]).toMatch(/^photo:p1 \| [^|]+ \| 15\.50,73\.83 \|/m);
    expect(st.users[0]).not.toContain('IMG_');

    const nowhere = Array.from({ length: 30 }, (_, i) => meta(i));
    st = stub((_c, user) => JSON.stringify(validDraft(idsIn(user))));
    await plan.planBook(input(nowhere), STUB);
    expect(st.users[0]).not.toMatch(/Trip geography/);
    expect(st.users[0]).toMatch(/^photo:p1 \| [^|]+ \| - \|/m);
  });
});

describe('prompts', () => {
  it('PLAN_SYSTEM names every layout, theme and cover template and the key rules', () => {
    const s = prompts.PLAN_SYSTEM;
    for (const id of Object.keys(LAYOUTS)) expect(s).toContain(id);
    for (const id of ['film', 'modern', 'adventure', 'family', 'cover-fullbleed', 'cover-framed', 'cover-typographic', 'cover-collage']) {
      expect(s).toContain(id);
    }
    expect(s).toMatch(/more than 2 times in a row/);
    expect(s).toMatch(/every 4.6 pages/);
    expect(s).toMatch(/Making memories/);
    expect(s).toMatch(/counts as 2 pages/);
    expect(s).toMatch(/even page number/);
    expect(s).toMatch(/ONLY when you are confident/);
  });

  it('planUser is one compact line per photo, without file names, with the target and low-DPI ids', async () => {
    const photos = Array.from({ length: 300 }, (_, i) => meta(i, i === 3 ? { width: 1200, height: 900 } : {}));
    const st = stub((_c, user) => JSON.stringify(validDraft(idsIn(user))));
    const long = 'x'.repeat(400);
    await plan.planBook(input(photos, {
      target: 60, analyses: photos.map((p) => analysis(p, { description: long })),
    }), STUB);
    const user = st.users[0];
    expect(user).not.toContain('IMG_');
    expect(user).not.toContain(photos[0].id); // short aliases, not uuids
    expect(user).toMatch(/exactly 60 pages/);
    expect(user).toMatch(/Under 200 DPI at full page[^\n]*p4\b/);
    const rows = user.split('\n').filter((l) => l.startsWith('photo:'));
    expect(rows).toHaveLength(300);
    for (const r of rows) expect(r.length).toBeLessThan(160);
    expect(user.length + st.systems[0].length).toBeLessThan(60_000);
  });
});
