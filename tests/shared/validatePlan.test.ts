import { describe, test, expect } from 'vitest';
import { pageTarget } from '../../src/shared/pageTarget';
import {
  validatePlan, repairPlan, draftToBook, PlanDraftSchema, planDraftJsonSchema, type PlanDraft,
} from '../../src/shared/validatePlan';
import { LAYOUTS } from '../../src/shared/layouts';
import { DEFAULT_PRINT } from '../../src/shared/print';
import { BookSchema, type LayoutId, type PhotoAnalysis, type PhotoMeta } from '../../src/shared/book';

const photo = (id: string, w = 4000, h = 3000): PhotoMeta => ({
  id, fileName: `${id}.jpg`, width: w, height: h, takenAt: null, gps: null, dhash: id,
});
const photos = (n: number): PhotoMeta[] => Array.from({ length: n }, (_, i) => photo(`p${i}`));
const entry = (layout: LayoutId, photoIds: string[]) => ({ layout, photoIds, text: {}, chapterTitle: null });
const draft = (pages: PlanDraft['pages'], over: Partial<PlanDraft> = {}): PlanDraft => ({
  title: 'T', subtitle: 'S', dateline: null, themeId: 'film', coverTemplateId: 'cover-fullbleed',
  coverPhotoId: 'p0', backPhotoId: null, pages, unused: [], ...over,
});
const ctx = (ps: PhotoMeta[], target = 20) => ({ photos: ps, target, print: DEFAULT_PRINT });
const pageCount = (d: PlanDraft) => d.pages.reduce((n, p) => n + (p.layout === 'panorama' ? 2 : 1), 0);

/** A valid 20-page draft over `ps`: single-photo margin-caption/full-bleed alternation. */
function cleanDraft(ps: PhotoMeta[]): PlanDraft {
  const layouts: LayoutId[] = ['margin-caption', 'full-bleed'];
  const pages = ps.slice(0, 20).map((p, i) => entry(layouts[i % 2], [p.id]));
  return draft(pages, { unused: ps.slice(20).map((p) => p.id) });
}

describe('pageTarget', () => {
  test('rule', () => {
    expect(pageTarget(12)).toBe(20);
    expect(pageTarget(100)).toBe(40);
    expect(pageTarget(300)).toBe(60);
    expect(pageTarget(100, 1)).toBe(44);
    for (let n = 0; n < 400; n += 7) for (let a = -3; a <= 3; a++) expect(pageTarget(n, a) % 2).toBe(0);
  });
});

describe('validatePlan', () => {
  const ps = photos(24);
  test('clean draft has no errors', () => {
    expect(validatePlan(cleanDraft(ps), ctx(ps)).errors).toEqual([]);
  });
  test('unknown id', () => {
    const d = cleanDraft(ps);
    d.pages[3].photoIds = ['nope'];
    expect(validatePlan(d, ctx(ps)).errors.join('\n')).toMatch(/page 4: unknown photo id "nope"/);
  });
  test('duplicate photo', () => {
    const d = cleanDraft(ps);
    d.pages[5].photoIds = ['p0'];
    expect(validatePlan(d, ctx(ps)).errors.join('\n')).toMatch(/photo "p0" is used more than once/);
  });
  test('wrong slot count', () => {
    const d = cleanDraft(ps);
    d.pages[6] = entry('four-grid', ['p6', 'p7', 'p8']);
    expect(validatePlan(d, ctx(ps)).errors).toContain('page 7: layout four-grid needs 4 photos, got 3');
  });
  test('odd page count and target mismatch', () => {
    const d = cleanDraft(ps);
    d.pages.pop();
    const e = validatePlan(d, ctx(ps)).errors.join('\n');
    expect(e).toMatch(/odd/);
  });
  test('low dpi in full-bleed', () => {
    const lo = [photo('lo', 1600, 1200), ...photos(24).slice(1)];
    const d = cleanDraft(lo);
    d.pages[1] = entry('full-bleed', ['lo']);
    d.pages[0] = entry('margin-caption', ['p1']);
    d.coverPhotoId = 'p2';
    expect(validatePlan(d, ctx(lo)).errors.join('\n')).toMatch(/page 2: photo "lo" is only \d+ DPI in full-bleed/);
  });
  test('three identical layouts in a row', () => {
    const d = cleanDraft(ps);
    for (const i of [2, 3, 4]) d.pages[i].layout = 'margin-caption';
    expect(validatePlan(d, ctx(ps)).errors.join('\n')).toMatch(/pages 3-5: layout margin-caption repeats 3 times/);
  });
  test('panorama parity, counted as two pages', () => {
    const d = cleanDraft(ps);
    d.pages.splice(0, 2, entry('panorama', ['p0'])); // starts on page 1: wrong
    expect(pageCount(d)).toBe(20);
    expect(validatePlan(d, ctx(ps)).errors.join('\n')).toMatch(/page 1: panorama must start on an even page/);
    const ok = cleanDraft(ps);
    ok.pages.splice(1, 2, entry('panorama', ['p1']));
    ok.unused = ['p2', 'p20', 'p21', 'p22', 'p23'];
    expect(validatePlan(ok, ctx(ps)).errors).toEqual([]);
  });
  test('unknown cover photo', () => {
    const d = cleanDraft(ps);
    d.coverPhotoId = 'zzz';
    expect(validatePlan(d, ctx(ps)).errors.join('\n')).toMatch(/coverPhotoId "zzz"/);
  });
});

describe('repairPlan', () => {
  test('messy draft becomes valid', () => {
    const lo = [photo('lo', 1600, 1200), ...photos(29).slice(1)];
    const ids = lo.map((p) => p.id);
    const d = draft([
      entry('four-grid', ['p1', 'p2', 'p3']),
      entry('full-bleed', ['lo']),
      entry('margin-caption', ['p4']),
      entry('margin-caption', ['p5']),
      entry('margin-caption', ['p6']),
      entry('margin-caption', ['p7']),
      entry('two-landscape', ['p8', 'ghost']),
      entry('panorama', ['p9']),
      entry('margin-caption', ['p1']),
      entry('full-bleed', ['p10']),
      entry('three-asym', ['p11', 'p12', 'p13', 'p14']),
    ], { coverPhotoId: 'ghost', unused: ['p15', 'phantom'] });
    expect(validatePlan(d, ctx(lo, 24)).errors.length).toBeGreaterThan(5);
    const r = repairPlan(d, ctx(lo, 24));
    expect(validatePlan(r, ctx(lo, 24)).errors).toEqual([]);
    expect(pageCount(r)).toBe(24);
    const seen = [...r.pages.flatMap((p) => p.photoIds), ...r.unused].sort();
    expect(seen).toEqual([...ids].sort());
  });

  test('12 photos on 8 pages pads to 20 with no empty slots', () => {
    const ps = photos(12);
    const d = draft([
      entry('four-grid', ['p0', 'p1', 'p2', 'p3']),
      entry('three-asym', ['p4', 'p5', 'p6']),
      entry('margin-caption', ['p7']),
      entry('two-landscape', ['p8', 'p9']),
      entry('margin-caption', ['p10']),
      entry('full-bleed', ['p11']),
      entry('quote', []),
      entry('quote', []),
    ]);
    const r = repairPlan(d, ctx(ps));
    expect(pageCount(r)).toBe(20);
    expect(validatePlan(r, ctx(ps)).errors).toEqual([]);
    for (const p of r.pages) expect(p.photoIds).toHaveLength(LAYOUTS[p.layout].slots.length);
    expect([...r.pages.flatMap((p) => p.photoIds), ...r.unused].sort()).toEqual(ps.map((p) => p.id).sort());
  });

  test('trims to target, demoting photos to unused', () => {
    const ps = photos(30);
    const d = draft(ps.map((p, i) => entry(i % 2 ? 'full-bleed' : 'margin-caption', [p.id])));
    const r = repairPlan(d, ctx(ps, 20));
    expect(pageCount(r)).toBe(20);
    expect(r.unused).toHaveLength(10);
    expect(validatePlan(r, ctx(ps, 20)).errors).toEqual([]);
  });

  test('pads from unused photos before using filler pages', () => {
    const ps = photos(30);
    const d = draft(ps.slice(0, 10).map((p) => entry('margin-caption', [p.id])), { unused: ps.slice(10).map((p) => p.id) });
    const r = repairPlan(d, ctx(ps, 20));
    expect(r.pages.some((p) => p.layout === 'quote')).toBe(false);
    expect(r.unused).toHaveLength(10);
    expect(validatePlan(r, ctx(ps, 20)).errors).toEqual([]);
  });

  test('fixes panorama parity by swapping with a neighbour', () => {
    const ps = photos(30);
    const d = cleanDraft(ps);
    d.pages.splice(0, 2, entry('panorama', ['p0']), entry('margin-caption', ['p1']));
    d.pages.pop();
    const r = repairPlan(d, ctx(ps));
    expect(validatePlan(r, ctx(ps)).errors).toEqual([]);
    expect(r.pages.some((p) => p.layout === 'panorama')).toBe(true);
  });

  test('is a no-op on a valid draft', () => {
    const ps = photos(24);
    const d = cleanDraft(ps);
    expect(repairPlan(d, ctx(ps)).pages).toEqual(d.pages);
  });
});

describe('draftToBook', () => {
  const ps = photos(24);
  const analyses: PhotoAnalysis[] = ps.map((p, i) => ({
    photoId: p.id, description: '', place: null, peopleCount: 0, mood: [],
    quality: { sharpness: 1, exposure: 1, composition: 1 }, focal: { x: 0.2 + i / 100, y: 0.7 },
    heroScore: i, duplicateOf: null,
  }));
  const base = {
    id: 'b1', name: 'Trip', note: 'n', print: DEFAULT_PRINT,
    models: {
      understand: { provider: 'fake' as const, model: 'm' }, plan: { provider: 'fake' as const, model: 'm' },
      art: { provider: 'fake' as const, model: 'm' },
    },
  };

  test('builds a valid book with focal crops and expanded panorama', () => {
    const d = cleanDraft(ps);
    d.pages.splice(1, 2, entry('panorama', ['p3']));
    d.pages[0].text = { caption: 'hi' };
    d.pages[4] = { ...entry('chapter-opener', ['p4']), chapterTitle: 'Day 1' };
    d.pages.push(entry('margin-caption', ['p20']));
    const b = draftToBook(d, base, analyses);
    expect(BookSchema.safeParse(b).success).toBe(true);
    expect(b.pages).toHaveLength(21);
    expect(b.pages.map((p) => p.id)).toEqual(b.pages.map((_, i) => `pg${i + 1}`));
    expect(b.pages[0].slots[0].crop).toEqual({ focalX: 0.2, focalY: 0.7, zoom: 1 });
    expect(b.pages[1].layout).toBe('panorama');
    expect(b.pages[2]).toMatchObject({ layout: 'panorama', text: { continuation: 'true' } });
    expect(b.pages[2].slots[0].photoId).toBe('p3');
    expect(b.pages[5].text.title).toBe('Day 1');
    expect(b.pages[5].chapterTitle).toBe('Day 1');
    expect(b.pages.every((p) => !p.userEdited)).toBe(true);
    expect(b.cover.userEdited).toBe(false);
    expect(b.cover.background).toMatchObject({ kind: 'photo', photoId: 'p0' });
    expect(b.provenance).toEqual({});
    expect(b.coverArts).toEqual([]);
    expect(b.note).toBe('n');
  });

  test('collage cover gets the cover photo first, then top hero photos', () => {
    const d = { ...cleanDraft(ps), coverTemplateId: 'cover-collage' as const };
    const b = draftToBook(d, base, analyses);
    expect(b.cover.background).toEqual({ kind: 'collage', photoIds: ['p0', 'p23', 'p22', 'p21', 'p20'] });
  });
});

describe('schema', () => {
  test('zod schema and JSON schema', () => {
    expect(PlanDraftSchema.safeParse(cleanDraft(photos(24))).success).toBe(true);
    expect(planDraftJsonSchema).toMatchObject({ type: 'object' });
  });
});

describe('minPages (rebuild around kept pages)', () => {
  test('validate and repair honour a lower minimum', () => {
    const ps = photos(10);
    const d = draft(ps.slice(0, 6).map((p, i) => entry(i % 2 ? 'full-bleed' : 'margin-caption', [p.id])), { unused: ps.slice(6).map((p) => p.id) });
    expect(validatePlan(d, ctx(ps, 6)).errors.join('\n')).toMatch(/outside 20-60/);
    expect(validatePlan(d, { ...ctx(ps, 6), minPages: 2 }).errors).toEqual([]);
    const fixed = repairPlan(draft([entry('four-grid', ps.slice(0, 4).map((p) => p.id))]), { ...ctx(ps, 4), minPages: 2 });
    expect(pageCount(fixed)).toBe(4);
    expect(validatePlan(fixed, { ...ctx(ps, 4), minPages: 2 }).errors).toEqual([]);
  });
});
