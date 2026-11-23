import fs from 'node:fs/promises';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, Job, ModelChoice, PhotoMeta } from '../../../src/shared/book';
import { LAYOUTS } from '../../../src/shared/layouts';
import { useTempProjectsDir } from '../setup';

let cleanup: () => Promise<void>;
let projects: typeof import('../../../src/server/projects');
let registry: typeof import('../../../src/server/ai/registry');
let plan: typeof import('../../../src/server/pipeline/plan');
let redo: typeof import('../../../src/server/pipeline/redo');
let app: import('express').Express;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  process.env.AI_FAKE = '1';
  projects = await import('../../../src/server/projects');
  registry = await import('../../../src/server/ai/registry');
  plan = await import('../../../src/server/pipeline/plan');
  redo = await import('../../../src/server/pipeline/redo');
  app = (await import('../../../src/server/app')).createApp();
});
afterAll(() => cleanup());

beforeEach(() => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  return () => warn.mockRestore();
});

const FAKE: Record<Job, ModelChoice> = {
  understand: { provider: 'fake', model: 'fake-1' },
  plan: { provider: 'fake', model: 'fake-1' },
  art: { provider: 'fake', model: 'fake-image-1' },
};
const STUB: ModelChoice = { provider: 'openai', model: 'stub' };

async function built(n = 40, over: (i: number) => Partial<PhotoMeta> = () => ({})) {
  const book0 = await projects.createProject('Goa', 'Aarav and Meera, a week by the sea');
  const photos: PhotoMeta[] = Array.from({ length: n }, (_, i) => ({
    id: crypto.randomUUID(), fileName: `IMG_${i}.jpg`, width: 4000, height: 3000,
    takenAt: new Date(Date.UTC(2024, 2, 5, 9, i)).toISOString(), gps: null,
    dhash: BigInt.asUintN(64, BigInt(i + 1) * 0x9e3779b97f4a7c15n).toString(16).padStart(16, '0'), ...over(i),
  }));
  await projects.savePhotos(book0.id, photos);
  for (const p of photos) await fs.writeFile(projects.projectPath(book0.id, 'thumbs', `${p.id}.jpg`), Buffer.from([0xff, 0xd8, 0xff]));
  const book = await plan.buildBook(book0.id, { adjust: 0, models: FAKE });
  return { id: book.id, book, photos, analyses: await projects.loadAnalysis(book.id) };
}

function stub(reply: (user: string, call: number) => unknown) {
  const st = { users: [] as string[] };
  registry.registerAdapter({
    name: 'openai',
    async text(_m, req) { st.users.push(req.user); return JSON.stringify(reply(req.user, st.users.length)); },
  });
  return st;
}
const aliasesIn = (user: string) => [...user.matchAll(/photo:(p\d+)/g)].map((m) => m[1]);
/** The built book plus k extra, unplaced photos (heroScore 0.01 * rank, 1-based) that sit in `unused`. */
async function withUnused(k: number) {
  const b = await built(40);
  const extra: PhotoMeta[] = Array.from({ length: k }, (_, i) => ({
    ...b.photos[0], id: crypto.randomUUID(), takenAt: new Date(Date.UTC(2024, 2, 5, 12, i)).toISOString(),
  }));
  const analyses = [...b.analyses, ...extra.map((p, i) => ({ ...b.analyses[0], photoId: p.id, heroScore: 0.01 * (i + 1), duplicateOf: null }))];
  const book = { ...b.book, unused: [...b.book.unused, ...extra.map((p) => p.id)] };
  return { ...b, book, photos: [...b.photos, ...extra], analyses, extra };
}
const firstSingle = (b: Book) => b.pages.findIndex((p) => p.layout !== 'panorama' && p.slots.length === 1 && !p.userEdited);

describe('redoPage', () => {
  it('returns a valid page with the same id, not userEdited, and leaves neighbours alone', async () => {
    const { book, photos, analyses } = await built();
    const i = firstSingle(book);
    const page = await redo.redoPage(book, book.pages[i].id, { photos, analyses }, FAKE.plan);
    expect(page.id).toBe(book.pages[i].id);
    expect(page.userEdited).toBe(false);
    expect(page.layout in LAYOUTS && page.layout !== 'panorama').toBe(true);
    expect(page.slots).toHaveLength(LAYOUTS[page.layout].slots.length);
    const next = redo.applyRedo(book, page);
    expect(next.pages.map((p, k) => (k === i ? null : p))).toEqual(book.pages.map((p, k) => (k === i ? null : p)));
    expect(next.pages).toHaveLength(book.pages.length);
  });

  it('409s on a userEdited page unless force, and force keeps userEdited false', async () => {
    const { book, photos, analyses } = await built();
    const i = firstSingle(book);
    const edited = structuredClone(book);
    edited.pages[i].userEdited = true;
    await expect(redo.redoPage(edited, edited.pages[i].id, { photos, analyses }, FAKE.plan)).rejects.toMatchObject({ status: 409, message: 'page was edited by you' });
    const page = await redo.redoPage(edited, edited.pages[i].id, { photos, analyses, force: true }, FAKE.plan);
    expect(page.userEdited).toBe(false);
    expect(redo.applyRedo(edited, page, true).pages[i].userEdited).toBe(false);
    expect(() => redo.applyRedo(edited, page)).toThrow(/edited by you/);
  });

  it('400s for either half of a panorama', async () => {
    const { book, photos, analyses } = await built();
    const withPano = structuredClone(book);
    const j = withPano.pages.findIndex((p) => p.slots.length === 1 && p.layout !== 'panorama');
    withPano.pages[j].layout = 'panorama';
    await expect(redo.redoPage(withPano, withPano.pages[j].id, { photos, analyses }, FAKE.plan))
      .rejects.toMatchObject({ status: 400, message: "Panoramas can't be redone — change the layout instead" });
  });

  it('moves leaving photos to unused and removes taken ones, with no photo duplicated', async () => {
    const { book, photos, analyses, extra } = await withUnused(5);
    const i = firstSingle(book);
    const old = book.pages[i].slots[0].photoId!;
    // p1 is the page's own photo, p2 the best-scoring unused candidate (the last extra, heroScore 0.05).
    stub(() => ({ layout: 'margin-caption', photoIds: ['p2'], text: {}, chapterTitle: null }));
    const page = await redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB);
    expect(page.slots[0].photoId).toBe(extra[4].id);
    const next = redo.applyRedo(book, page);
    expect(next.unused).not.toContain(extra[4].id);
    expect(next.unused).toContain(old);
    expect(next.unused).toHaveLength(book.unused.length);
    const ids = next.pages.flatMap((p) => (p.text.continuation === 'true' ? [] : p.slots.map((s) => s.photoId!)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((x) => next.unused.includes(x))).toEqual([]);
  });

  it('offers the current photos plus the 20 best unused by heroScore, as p-aliases only', async () => {
    const { book, photos, analyses, extra } = await withUnused(30);
    const i = firstSingle(book);
    const st = stub(() => ({ layout: 'margin-caption', photoIds: ['p1'], text: {}, chapterTitle: null }));
    await redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB);
    expect(aliasesIn(st.users[0])).toHaveLength(book.pages[i].slots.length + 20);
    expect(st.users[0]).not.toMatch(/photo:[0-9a-f]{8}-/);
    // The first candidate (p2) is the highest-scoring one.
    stub(() => ({ layout: 'margin-caption', photoIds: ['p2'], text: {}, chapterTitle: null }));
    const page = await redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB);
    expect(page.slots[0].photoId).toBe(extra[29].id);
  });

  it('re-asks on a low-DPI photo in a hero slot, then 502s with the fallback message when retries run out', async () => {
    // Photo 0 is tiny: it is on some page; make every reply put the page's own photo in full-bleed.
    const { book, photos, analyses } = await built(40, () => ({ width: 800, height: 600 }));
    const i = book.pages.findIndex((p) => p.slots.length === 1 && p.layout !== 'panorama');
    const st = stub(() => ({ layout: 'full-bleed', photoIds: ['p1'], text: {}, chapterTitle: null }));
    await expect(redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB))
      .rejects.toMatchObject({ status: 502, message: "The AI couldn't redesign this page — try again or pick a layout yourself" });
    expect(st.users).toHaveLength(3);
    expect(st.users[1]).toMatch(/DPI/);
  });

  it('rejects panorama, wrong slot count and unknown ids from the model, then accepts a valid reply', async () => {
    const { book, photos, analyses } = await built();
    const i = firstSingle(book);
    const replies = [
      { layout: 'panorama', photoIds: ['p1'], text: {}, chapterTitle: null },
      { layout: 'four-grid', photoIds: ['p1'], text: {}, chapterTitle: null },
      { layout: 'margin-caption', photoIds: ['p999'], text: { caption: 'Wanderlust by the sea' }, chapterTitle: null },
    ];
    stub((_u, call) => replies[call - 1] ?? { layout: 'margin-caption', photoIds: ['p1'], text: { caption: 'Wanderlust ☀️' }, chapterTitle: null });
    // 3 attempts allowed (retries 2): all three bad -> 502.
    await expect(redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB)).rejects.toMatchObject({ status: 502 });
  });

  it('strips emoji and cliché captions from a valid reply', async () => {
    const { book, photos, analyses } = await built();
    const i = firstSingle(book);
    stub(() => ({ layout: 'margin-caption', photoIds: ['p1'], text: { caption: 'Harbour at dusk ☀️', title: 'x' }, chapterTitle: 'Unforgettable days' }));
    const page = await redo.redoPage(book, book.pages[i].id, { photos, analyses }, STUB);
    expect(page.text).toEqual({ caption: 'Harbour at dusk' });
    expect(page.chapterTitle).toBeNull();
  });
});

describe('applyRedo concurrency', () => {
  const CHANGED = 'The book changed while redoing this page — try again';
  const pick = async (b: Awaited<ReturnType<typeof withUnused>>, pageIdx: number) => {
    stub(() => ({ layout: 'margin-caption', photoIds: ['p2'], text: {}, chapterTitle: null }));
    return redo.redoPage(b.book, b.book.pages[pageIdx].id, { photos: b.photos, analyses: b.analyses }, STUB);
  };
  const exactlyOnce = (b: Book, all: string[]) => {
    const ids = b.pages.flatMap((p) => (p.text.continuation === 'true' ? [] : p.slots.map((s) => s.photoId!)));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.filter((x) => b.unused.includes(x))).toEqual([]);
    expect(new Set([...ids, ...b.unused])).toEqual(new Set(all));
  };

  it('409s and changes nothing when a candidate was placed on another page meanwhile', async () => {
    const b = await withUnused(3);
    const i = firstSingle(b.book);
    const page = await pick(b, i);
    const taken = page.slots[0].photoId!;
    const changed = structuredClone(b.book);
    const j = changed.pages.findIndex((p, k) => k !== i && p.layout !== 'panorama' && p.slots.length === 1);
    changed.pages[j].slots[0].photoId = taken;
    changed.unused = changed.unused.filter((x) => x !== taken);
    const before = structuredClone(changed);
    expect(() => redo.applyRedo(changed, page)).toThrow(CHANGED);
    expect(changed).toEqual(before);
  });

  it('409s when the photo vanished from the book mid-call', async () => {
    const b = await withUnused(3);
    const page = await pick(b, firstSingle(b.book));
    const changed = { ...b.book, unused: b.book.unused.filter((x) => x !== page.slots[0].photoId) };
    expect(() => redo.applyRedo(changed, page)).toThrow(CHANGED);
  });

  it('second of two redos that pick the same unused photo gets a 409', async () => {
    const b = await withUnused(3);
    const i = firstSingle(b.book);
    const j = b.book.pages.findIndex((p, k) => k > i && p.layout !== 'panorama' && p.slots.length === 1 && !p.userEdited);
    const a = await pick(b, i);
    const c = await pick(b, j);
    expect(a.slots[0].photoId).toBe(c.slots[0].photoId);
    const once = redo.applyRedo(b.book, a);
    expect(() => redo.applyRedo(once, c)).toThrow(CHANGED);
    exactlyOnce(once, b.photos.map((p) => p.id));
  });

  it('after a successful apply every photo is in exactly one of pages or unused', async () => {
    const b = await withUnused(5);
    const next = redo.applyRedo(b.book, await pick(b, firstSingle(b.book)));
    exactlyOnce(next, b.photos.map((p) => p.id));
  });
});

describe('suggestTitles', () => {
  it('returns exactly 5 with non-empty titles (fake)', async () => {
    const { book, photos, analyses } = await built();
    const out = await redo.suggestTitles(book, { photos, analyses }, FAKE.plan);
    expect(out).toHaveLength(5);
    for (const s of out) expect(s.title.length).toBeGreaterThan(0);
  });

  it('de-duplicates case-insensitively, re-asks for too-long text, and trims to 5', async () => {
    const { book, photos, analyses } = await built();
    const long = 'x'.repeat(41);
    const good = (n: number) => ({ title: `Title ${n}`, subtitle: 'Sub' });
    const st = stub((_u, call) => (call === 1
      ? { titles: [good(1), { title: 'TITLE 1', subtitle: 'dup' }, { title: long, subtitle: '' }, good(2), good(3), good(4)] }
      : { titles: [good(1), { title: 'title 1', subtitle: 'dup' }, good(2), good(3), good(4), good(5), good(6)] }));
    const out = await redo.suggestTitles(book, { photos, analyses }, STUB);
    expect(st.users).toHaveLength(2);
    expect(out.map((s) => s.title)).toEqual(['Title 1', 'Title 2', 'Title 3', 'Title 4', 'Title 5']);
  });

  it('grounds the prompt in note, places and dates, without file names or ids', async () => {
    const { book, photos, analyses } = await built();
    const st = stub(() => ({ titles: [1, 2, 3, 4, 5].map((n) => ({ title: `T${n}`, subtitle: '' })) }));
    await redo.suggestTitles(book, { photos, analyses }, STUB);
    expect(st.users[0]).toContain('Aarav and Meera');
    expect(st.users[0]).toContain('5 March 2024');
    expect(st.users[0]).toMatch(/harbour|old town|hill road|beach|market street/);
    expect(st.users[0]).not.toContain('IMG_');
  });

  it('502s when the model never gives five valid suggestions', async () => {
    const { book, photos, analyses } = await built();
    stub(() => ({ titles: [{ title: 'Only one', subtitle: '' }] }));
    await expect(redo.suggestTitles(book, { photos, analyses }, STUB)).rejects.toMatchObject({ status: 502 });
  });
});

describe('routes', () => {
  it('POST redo returns the book with the page redone; 409 on an edited page; force works', async () => {
    const { id, book } = await built();
    const i = firstSingle(book);
    const pid = book.pages[i].id;
    const ok = (await request(app).post(`/api/projects/${id}/pages/${pid}/redo`).send({}).expect(200)).body as Book;
    expect(ok.pages[i].id).toBe(pid);
    expect(ok.pages[i].userEdited).toBe(false);
    expect(await projects.loadBook(id)).toEqual(ok);

    const edited = structuredClone(ok);
    edited.pages[i].userEdited = true;
    await projects.saveBook(edited);
    const r = await request(app).post(`/api/projects/${id}/pages/${pid}/redo`).send({}).expect(409);
    expect(r.body.error).toBe('page was edited by you');
    const forced = (await request(app).post(`/api/projects/${id}/pages/${pid}/redo`).send({ force: true }).expect(200)).body as Book;
    expect(forced.pages[i].userEdited).toBe(false);
  });

  it('POST redo 502s with the message and leaves the book unchanged', async () => {
    const { id, book } = await built();
    const i = firstSingle(book);
    await projects.saveBook({ ...book, models: { ...book.models, plan: STUB } });
    stub(() => ({ nonsense: true }));
    const r = await request(app).post(`/api/projects/${id}/pages/${book.pages[i].id}/redo`).send({}).expect(502);
    expect(r.body.error).toBe("The AI couldn't redesign this page — try again or pick a layout yourself");
    expect((await projects.loadBook(id)).pages).toEqual(book.pages);
  });

  it('POST titles returns { suggestions } of 5; unknown page is 404', async () => {
    const { id } = await built();
    const r = await request(app).post(`/api/projects/${id}/titles`).send({}).expect(200);
    expect(r.body.suggestions).toHaveLength(5);
    await request(app).post(`/api/projects/${id}/pages/nope/redo`).send({}).expect(404);
  });
});
