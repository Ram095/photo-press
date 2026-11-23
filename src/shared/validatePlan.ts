import { z } from 'zod';

import {
  CoverTemplateIdSchema, LayoutIdSchema, PhotoIdSchema, ThemeIdSchema,
  type Book, type Crop, type LayoutId, type Page, type PhotoAnalysis, type PhotoId, type PhotoMeta,
  type PrintSettings,
} from './book';
import { LAYOUTS, coverTemplate } from './layouts';
import { LOW_DPI, effectiveDpi } from './print';

// ---------------------------------------------------------------------------
// Draft shape
// ---------------------------------------------------------------------------

/**
 * What the planning model returns, before ids are assigned. A panorama is ONE entry (one photo) that
 * counts as two pages; `draftToBook` expands it into a left page plus a continuation right page.
 */
export const PlanDraftSchema = z.object({
  title: z.string(),
  subtitle: z.string(),
  dateline: z.string().nullable(),
  themeId: ThemeIdSchema,
  coverTemplateId: CoverTemplateIdSchema,
  coverPhotoId: PhotoIdSchema,
  backPhotoId: PhotoIdSchema.nullable(),
  pages: z.array(z.object({
    layout: LayoutIdSchema,
    photoIds: z.array(PhotoIdSchema),
    text: z.record(z.string(), z.string()),
    chapterTitle: z.string().nullable(),
  })),
  unused: z.array(PhotoIdSchema),
});
export type PlanDraft = z.infer<typeof PlanDraftSchema>;
type DraftPage = PlanDraft['pages'][number];

/** JSON Schema for providers' structured output (zod 4's built-in converter). */
export const planDraftJsonSchema = z.toJSONSchema(PlanDraftSchema);

export interface PlanContext {
  photos: PhotoMeta[];
  target: number;
  print: PrintSettings;
  /** Lowest allowed page count (default 20). A rebuild plans only the pages around kept ones, so it may be lower. */
  minPages?: number;
}

const MIN_PAGES = 20;
const MAX_PAGES = 60;
const MAX_RUN = 2;
const ZOOM_1: Crop = { focalX: 0.5, focalY: 0.5, zoom: 1 };
const DPI_CHECKED: ReadonlySet<LayoutId> = new Set<LayoutId>(['full-bleed', 'hero-caption', 'panorama']);

const pagesOf = (p: DraftPage): number => (p.layout === 'panorama' ? 2 : 1);
const totalPages = (pages: DraftPage[]): number => pages.reduce((n, p) => n + pagesOf(p), 0);
const slotCount = (l: LayoutId): number => LAYOUTS[l].slots.length;

/** 1-based page number each entry starts on. */
function startPages(pages: DraftPage[]): number[] {
  let at = 1;
  return pages.map((p) => { const s = at; at += pagesOf(p); return s; });
}

/** Printed size (mm) of a slot, bleed included on every side that touches the trim edge. */
export function slotSizeMm(layout: LayoutId, slotIndex: number, print: PrintSettings): { w: number; h: number } {
  const def = LAYOUTS[layout];
  const { rect, bleed } = def.slots[slotIndex];
  const b = bleed ? print.bleedMm : 0;
  const widthTrims = def.spread ? 2 : 1;
  const edges = (lo: number, len: number) => (lo <= 0 ? b : 0) + (lo + len >= 1 ? b : 0);
  return {
    w: rect.w * widthTrims * print.trimMm + edges(rect.x, rect.w),
    h: rect.h * print.trimMm + edges(rect.y, rect.h),
  };
}

function dpiIn(photo: PhotoMeta, layout: LayoutId, slotIndex: number, print: PrintSettings): number {
  return effectiveDpi(photo, slotSizeMm(layout, slotIndex, print), ZOOM_1);
}

/** Would this photo print sharply enough in the layout's checked slot(s)? Only some layouts are checked. */
export function dpiOk(photo: PhotoMeta | undefined, layout: LayoutId, print: PrintSettings): boolean {
  if (!photo || !DPI_CHECKED.has(layout)) return true;
  return dpiIn(photo, layout, 0, print) >= LOW_DPI;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

export function validatePlan(d: PlanDraft, ctx: PlanContext): { errors: string[] } {
  const errors: string[] = [];
  const byId = new Map(ctx.photos.map((p) => [p.id, p]));

  if (!byId.has(d.coverPhotoId)) errors.push(`coverPhotoId "${d.coverPhotoId}" is not a known photo id`);
  if (d.backPhotoId !== null && !byId.has(d.backPhotoId)) {
    errors.push(`backPhotoId "${d.backPhotoId}" is not a known photo id`);
  }

  const starts = startPages(d.pages);
  const uses = new Map<PhotoId, number>();
  d.pages.forEach((p, i) => {
    const n = starts[i];
    const want = slotCount(p.layout);
    if (p.photoIds.length !== want) {
      errors.push(`page ${n}: layout ${p.layout} needs ${want} photo${want === 1 ? '' : 's'}, got ${p.photoIds.length}`);
    }
    for (const id of p.photoIds) {
      uses.set(id, (uses.get(id) ?? 0) + 1);
      if (!byId.has(id)) errors.push(`page ${n}: unknown photo id "${id}"`);
    }
    if (DPI_CHECKED.has(p.layout) && p.photoIds.length === want) {
      const photo = byId.get(p.photoIds[0]);
      if (photo && !dpiOk(photo, p.layout, ctx.print)) {
        errors.push(
          `page ${n}: photo "${photo.id}" is only ${Math.round(dpiIn(photo, p.layout, 0, ctx.print))} DPI in ${p.layout}` +
          ` (minimum ${LOW_DPI}); use margin-caption or a smaller layout for it`,
        );
      }
    }
    if (p.layout === 'panorama' && n % 2 !== 0) {
      errors.push(`page ${n}: panorama must start on an even page (a left-hand page); it starts on page ${n}`);
    }
  });

  for (const [id, n] of uses) if (n > 1) errors.push(`photo "${id}" is used more than once (${n} times)`);
  const unused = new Set(d.unused);
  for (const id of unused) {
    if (!byId.has(id)) errors.push(`unused: unknown photo id "${id}"`);
    else if (uses.has(id)) errors.push(`photo "${id}" is both placed on a page and listed in unused`);
  }
  for (const p of ctx.photos) {
    if (!uses.has(p.id) && !unused.has(p.id)) errors.push(`photo "${p.id}" is neither placed on a page nor listed in unused`);
  }

  const total = totalPages(d.pages);
  if (total % 2 !== 0) errors.push(`page count ${total} is odd; it must be even (a panorama counts as 2 pages)`);
  const minPages = ctx.minPages ?? MIN_PAGES;
  if (total < minPages || total > MAX_PAGES) errors.push(`page count ${total} is outside ${minPages}-${MAX_PAGES}`);
  if (total !== ctx.target) errors.push(`page count is ${total} but the target is ${ctx.target} (a panorama counts as 2 pages)`);

  for (let i = 0; i < d.pages.length;) {
    let j = i;
    while (j + 1 < d.pages.length && d.pages[j + 1].layout === d.pages[i].layout) j++;
    const run = j - i + 1;
    if (run > MAX_RUN) {
      errors.push(`pages ${starts[i]}-${starts[j] + pagesOf(d.pages[j]) - 1}: layout ${d.pages[i].layout} repeats ${run} times in a row (max ${MAX_RUN})`);
    }
    i = j + 1;
  }
  return { errors };
}

// ---------------------------------------------------------------------------
// Repair
// ---------------------------------------------------------------------------

const ONE_PHOTO_ALTS: LayoutId[] = ['margin-caption', 'full-bleed', 'hero-caption', 'chapter-opener', 'end-page'];
const ALTS_BY_COUNT: Record<number, LayoutId[]> = {
  1: ONE_PHOTO_ALTS,
  2: ['two-landscape', 'two-portrait'],
  3: ['three-asym', 'one-big-two-small'],
  4: ['four-grid'],
};

const blank = (layout: LayoutId, photoIds: PhotoId[] = []): DraftPage => ({ layout, photoIds, text: {}, chapterTitle: null });

/** The layout for a page that ended up with `n` photos (n >= 1). */
function layoutForCount(n: number, photo: PhotoMeta | undefined, print: PrintSettings, avoid: LayoutId[] = []): LayoutId {
  const alts = ALTS_BY_COUNT[Math.min(n, 4)];
  return alts.find((l) => !avoid.includes(l) && dpiOk(photo, l, print)) ?? 'margin-caption';
}

export function repairPlan(d: PlanDraft, ctx: PlanContext): PlanDraft {
  const byId = new Map(ctx.photos.map((p) => [p.id, p]));
  const print = ctx.print;
  const target = Math.min(MAX_PAGES, Math.max(ctx.minPages ?? MIN_PAGES, ctx.target)) & ~1;

  const coverPhotoId = byId.has(d.coverPhotoId)
    ? d.coverPhotoId
    : ctx.photos[0]?.id ?? d.coverPhotoId;
  const backPhotoId = d.backPhotoId !== null && byId.has(d.backPhotoId) ? d.backPhotoId : null;

  // 1. Unknown ids out, duplicates out (first use wins), extras beyond the layout's slots out.
  const placed = new Set<PhotoId>();
  let pages: DraftPage[] = d.pages.map((p) => {
    const ids: PhotoId[] = [];
    for (const id of p.photoIds) {
      if (byId.has(id) && !placed.has(id) && ids.length < slotCount(p.layout)) { ids.push(id); placed.add(id); }
    }
    return { ...p, text: { ...p.text }, photoIds: ids };
  });
  const pool = (): PhotoId[] => ctx.photos.map((p) => p.id).filter((id) => !placed.has(id));

  // 2. Short pages: top up from unused photos, else shrink to a layout that fits what is left.
  pages = pages.flatMap((p) => {
    const want = slotCount(p.layout);
    while (p.photoIds.length < want) {
      const next = pool()[0];
      if (next === undefined) break;
      p.photoIds.push(next);
      placed.add(next);
    }
    if (p.photoIds.length === want) return [p];
    if (p.photoIds.length === 0) return []; // nothing to show; padding will add real pages back
    return [{ ...p, layout: layoutForCount(p.photoIds.length, byId.get(p.photoIds[0]), print) }];
  });

  // 3. Low-DPI photos out of the layouts that print them large.
  for (const p of pages) {
    if (DPI_CHECKED.has(p.layout) && !dpiOk(byId.get(p.photoIds[0]), p.layout, print)) {
      p.layout = 'margin-caption';
      delete p.text.continuation;
    }
  }

  // 4. Page count and panorama parity interact, so settle them together.
  for (let round = 0; round < 8; round++) {
    pages = fitToTarget(pages, target, placed, pool, byId, print);
    const changed = fixParity(pages);
    if (!changed && totalPages(pages) === target) break;
  }
  breakRuns(pages, byId, print);

  const stillPlaced = new Set(pages.flatMap((p) => p.photoIds));
  return {
    ...d,
    coverPhotoId,
    backPhotoId,
    pages,
    unused: ctx.photos.map((p) => p.id).filter((id) => !stillPlaced.has(id)),
  };
}

function fitToTarget(
  input: DraftPage[], target: number, placed: Set<PhotoId>, pool: () => PhotoId[],
  byId: Map<PhotoId, PhotoMeta>, print: PrintSettings,
): DraftPage[] {
  const pages = [...input];
  // Too long: drop quote pages first, then single-photo pages from the end, demoting photos to unused.
  while (totalPages(pages) > target) {
    const excess = totalPages(pages) - target;
    const ok = (p: DraftPage) => pagesOf(p) <= excess;
    const rev = [...pages].reverse();
    const pick = rev.find((p) => p.layout === 'quote' && ok(p))
      ?? rev.find((p) => p.layout !== 'chapter-opener' && p.photoIds.length <= 1 && ok(p))
      ?? rev.find(ok);
    if (!pick) { // only a panorama is left to trim by one page: turn it into a single page
      const pano = rev.find((p) => p.layout === 'panorama')!;
      pano.layout = 'margin-caption';
      delete pano.text.continuation;
      continue;
    }
    pages.splice(pages.indexOf(pick), 1);
    for (const id of pick.photoIds) placed.delete(id);
  }

  // Too short: unused photos on single-photo pages first.
  while (totalPages(pages) < target && pool().length > 0) {
    const id = pool()[0];
    const last = pages.slice(-MAX_RUN).map((p) => p.layout);
    const avoid = last.length === MAX_RUN && last[0] === last[1] ? [last[0]] : [];
    const photo = byId.get(id);
    const layout = (['margin-caption', 'full-bleed'] as LayoutId[])
      .filter((l) => !avoid.includes(l) && dpiOk(photo, l, print))[0] ?? 'margin-caption';
    pages.push(blank(layout, [id]));
    placed.add(id);
  }

  // Then chapter-openers (taking a photo from the fullest multi-photo page), then spaced-out quotes.
  while (totalPages(pages) < target) {
    const donor = [...pages].filter((p) => p.layout !== 'panorama' && p.photoIds.length >= 2)
      .sort((a, b) => b.photoIds.length - a.photoIds.length)[0];
    if (!donor) break;
    const id = donor.photoIds.pop()!;
    donor.layout = layoutForCount(donor.photoIds.length, byId.get(donor.photoIds[0]), print);
    pages.splice(pages.indexOf(donor) + 1, 0, blank('chapter-opener', [id]));
  }
  const quotes = target - totalPages(pages);
  if (quotes > 0) {
    const gaps = pages.length + 1;
    const at = Array.from({ length: quotes }, (_, k) => Math.round(((k + 1) * gaps) / (quotes + 1)));
    for (let k = quotes - 1; k >= 0; k--) pages.splice(Math.min(at[k], pages.length), 0, blank('quote'));
  }
  return pages;
}

/** Fixes at most one misplaced panorama per call by swapping with a neighbouring single page. */
function fixParity(pages: DraftPage[]): boolean {
  let changed = false;
  for (let guard = 0; guard < pages.length * 2 + 4; guard++) {
    const starts = startPages(pages);
    const i = pages.findIndex((p, k) => p.layout === 'panorama' && starts[k] % 2 !== 0);
    if (i < 0) return changed;
    changed = true;
    const single = (k: number) => k >= 0 && k < pages.length && pages[k].layout !== 'panorama';
    if (single(i + 1)) [pages[i], pages[i + 1]] = [pages[i + 1], pages[i]];
    else if (single(i - 1)) [pages[i], pages[i - 1]] = [pages[i - 1], pages[i]];
    else { pages[i].layout = 'margin-caption'; delete pages[i].text.continuation; }
  }
  return changed;
}

/** Breaks runs of more than MAX_RUN identical layouts: re-layout the offender, else swap it with a later page. */
function breakRuns(pages: DraftPage[], byId: Map<PhotoId, PhotoMeta>, print: PrintSettings): void {
  for (let guard = 0; guard < pages.length * 4; guard++) {
    const i = pages.findIndex((p, k) => k >= MAX_RUN && p.layout === pages[k - 1].layout && p.layout === pages[k - 2].layout);
    if (i < 0) return;
    const p = pages[i];
    const alts = p.layout === 'panorama' ? [] : ALTS_BY_COUNT[p.photoIds.length] ?? [];
    const neighbours = [pages[i - 1].layout, pages[i + 1]?.layout];
    const photo = byId.get(p.photoIds[0]);
    const usable = alts.filter((l) => l !== p.layout && l !== pages[i - 1].layout && dpiOk(photo, l, print));
    const alt = usable.find((l) => !neighbours.includes(l)) ?? usable[0];
    if (alt) { p.layout = alt; continue; }
    // Swap with whichever other single page leaves the fewest runs behind.
    if (p.layout === 'panorama') return;
    const before = runViolations(pages);
    const swapped = pages.map((_, j) => j).filter((j) => j !== i && pages[j].layout !== p.layout && pages[j].layout !== 'panorama')
      .map((j) => { const t = [...pages]; [t[i], t[j]] = [t[j], t[i]]; return { j, v: runViolations(t) }; })
      .find((c) => c.v < before);
    if (!swapped) return; // nothing to trade with; validatePlan will still report it
    [pages[i], pages[swapped.j]] = [pages[swapped.j], pages[i]];
  }
}

const runViolations = (pages: DraftPage[]): number =>
  pages.filter((p, k) => k >= MAX_RUN && p.layout === pages[k - 1].layout && p.layout === pages[k - 2].layout).length;

// ---------------------------------------------------------------------------
// Draft -> Book
// ---------------------------------------------------------------------------

export function draftToBook(
  d: PlanDraft,
  base: Pick<Book, 'id' | 'name' | 'note' | 'print' | 'models'>,
  analyses: PhotoAnalysis[],
): Book {
  const focal = new Map(analyses.map((a) => [a.photoId, a.focal]));
  const cropFor = (id: PhotoId | null): Crop => {
    const f = id === null ? undefined : focal.get(id);
    return { focalX: f?.x ?? 0.5, focalY: f?.y ?? 0.5, zoom: 1 };
  };

  const pages: Page[] = [];
  const nextId = () => `pg${pages.length + 1}`;
  for (const p of d.pages) {
    const slots = LAYOUTS[p.layout].slots.map((_, i) => {
      const photoId = p.photoIds[i] ?? null;
      return { photoId, crop: cropFor(photoId) };
    });
    const text = { ...p.text };
    delete text.continuation;
    if (p.layout === 'chapter-opener' && p.chapterTitle !== null && text.title === undefined) text.title = p.chapterTitle;
    pages.push({ id: nextId(), layout: p.layout, slots, text, chapterTitle: p.chapterTitle, userEdited: false });
    if (p.layout === 'panorama') {
      pages.push({
        id: nextId(), layout: 'panorama', slots: slots.map((s) => ({ ...s, crop: { ...s.crop } })),
        text: { continuation: 'true' }, chapterTitle: null, userEdited: false,
      });
    }
  }

  const heroes = [...analyses]
    .sort((a, b) => b.heroScore - a.heroScore)
    .map((a) => a.photoId)
    .filter((id) => id !== d.coverPhotoId)
    .slice(0, 5);
  const tpl = coverTemplate(d.coverTemplateId, {
    title: d.title, subtitle: d.subtitle, dateline: d.dateline,
    photoIds: [d.coverPhotoId, ...heroes], themeId: d.themeId,
  });
  const background = tpl.background.kind === 'photo'
    ? { ...tpl.background, crop: cropFor(tpl.background.photoId) }
    : tpl.background;
  const inset = tpl.inset ? { ...tpl.inset, crop: cropFor(tpl.inset.photoId) } : null;

  return {
    version: 1,
    id: base.id,
    name: base.name,
    note: base.note,
    themeId: d.themeId,
    themeOverrides: {},
    cover: {
      templateId: tpl.templateId, background, inset, backPhotoId: d.backPhotoId,
      textLayers: tpl.textLayers, userEdited: false,
    },
    pages,
    unused: [...d.unused],
    coverArts: [],
    print: base.print,
    models: base.models,
    provenance: {},
  };
}
