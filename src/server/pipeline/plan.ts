import crypto from 'node:crypto';
import type {
  Book, Cover, Job, LayoutId, ModelChoice, Page, PhotoAnalysis, PhotoId, PhotoMeta, PrintSettings,
} from '../../shared/book';
import { normalizePanoramas } from '../../shared/bookOps';
import { LAYOUTS } from '../../shared/layouts';
import { pageTarget } from '../../shared/pageTarget';
import { LOW_DPI, effectiveDpi } from '../../shared/print';
import {
  PlanDraftSchema, draftToBook, planDraftJsonSchema, repairPlan, slotSizeMm, validatePlan,
  type PlanContext, type PlanDraft,
} from '../../shared/validatePlan';
import { AiError, generateValidated } from '../ai/json';
import { estimateCostUsd, getAdapter } from '../ai/registry';
import { SCHEMA_BOOK_PLAN } from '../ai/types';
import type { JobProgress } from '../jobs';
import { loadBook, loadPhotos, saveBook, withProjectLock } from '../projects';
import { analyzePhotos, orderPhotos } from './analyze';
import { PLAN_SYSTEM, planUser, type PlanPhotoRow } from './prompts';

const MIN_PAGES = 20;
const MIN_GOOD = 20;
const MIN_SHARPNESS = 0.35;
/** Half of the central 15 % band of a panorama: a subject inside it would sit in the binding gutter. */
const PANORAMA_CENTRE = 0.075;
const PLAN_MAX_TOKENS = 16_000;
/** How far off the target a failed draft's page count may be and still be repaired rather than replaced. */
const NEAR_MISS_PAGES = 4;
const ZOOM_1 = { focalX: 0.5, focalY: 0.5, zoom: 1 };

const { $schema: _omit, ...PLAN_JSON_SCHEMA } = planDraftJsonSchema as Record<string, unknown>;

export type DraftPage = PlanDraft['pages'][number];
const pageCount = (d: PlanDraft) => d.pages.reduce((n, p) => n + (p.layout === 'panorama' ? 2 : 1), 0);

export interface PlanInput {
  /** Photos to plan with, in story order. */
  photos: PhotoMeta[];
  analyses: PhotoAnalysis[];
  note: string;
  name: string;
  target: number;
  print: PrintSettings;
  /** Lowest page count the plan may have (default 20); a rebuild around kept pages plans fewer. */
  minPages?: number;
}

// ---------------------------------------------------------------------------
// Facts computed before the call
// ---------------------------------------------------------------------------

export function isLowRes(p: PhotoMeta, print: PrintSettings): boolean {
  return effectiveDpi(p, slotSizeMm('full-bleed', 0, print), ZOOM_1) < LOW_DPI;
}

/** Wide, sharp enough for the spread, and with the subject clear of the gutter. */
export function panoramaOk(p: PhotoMeta, a: PhotoAnalysis | undefined, print: PrintSettings): boolean {
  return !!a && p.width > p.height
    && Math.abs(a.focal.x - 0.5) > PANORAMA_CENTRE
    && effectiveDpi(p, slotSizeMm('panorama', 0, print), ZOOM_1) >= LOW_DPI;
}

const orientation = (p: PhotoMeta): PlanPhotoRow['orientation'] =>
  p.width > p.height * 1.1 ? 'L' : p.height > p.width * 1.1 ? 'P' : 'S';

/** Prompt rows for photos; `alias` supplies the short id shown to the model in place of the stored one. */
export function photoRows(
  photos: PhotoMeta[], analyses: Map<PhotoId, PhotoAnalysis>, print: PrintSettings, alias: (p: PhotoMeta) => string,
): PlanPhotoRow[] {
  return photos.map((p) => {
    const a = analyses.get(p.id);
    return {
      id: alias(p), takenAt: p.takenAt, gps: p.gps, place: a?.place ?? null, description: a?.description ?? '',
      mood: a?.mood ?? [], heroScore: a?.heroScore ?? 0, orientation: orientation(p),
      lowRes: isLowRes(p, print), panorama: panoramaOk(p, a, print),
    };
  });
}

/** "5 March 2024", "5–9 March 2024", "28 February – 3 March 2024", "30 December 2023 – 2 January 2024", or null. */
export function datelineFor(photos: PhotoMeta[]): string | null {
  const times = photos.map((p) => (p.takenAt ? Date.parse(p.takenAt) : NaN)).filter((t) => Number.isFinite(t));
  if (!times.length) return null;
  const a = new Date(Math.min(...times));
  const b = new Date(Math.max(...times));
  const month = (d: Date) => d.toLocaleString('en-GB', { month: 'long' });
  const sameYear = a.getFullYear() === b.getFullYear();
  const sameMonth = sameYear && a.getMonth() === b.getMonth();
  if (sameMonth && a.getDate() === b.getDate()) return `${a.getDate()} ${month(a)} ${a.getFullYear()}`;
  if (sameMonth) return `${a.getDate()}–${b.getDate()} ${month(a)} ${a.getFullYear()}`;
  if (sameYear) return `${a.getDate()} ${month(a)} – ${b.getDate()} ${month(b)} ${a.getFullYear()}`;
  return `${a.getDate()} ${month(a)} ${a.getFullYear()} – ${b.getDate()} ${month(b)} ${b.getFullYear()}`;
}

// ---------------------------------------------------------------------------
// Text hygiene
// ---------------------------------------------------------------------------

export const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}\u{1F3FB}-\u{1F3FF}]/gu;
export const CLICHE = /making memories|memories made|good times|wanderlust|adventure awaits|best life|unforgettable|squad goals/i;
export const tidyText = (s: string) => s.replace(EMOJI, '').replace(/\s+/g, ' ').trim();

/** Emoji out; a cliché line is dropped rather than half-kept. */
export function cleanLine(s: string): string {
  const t = tidyText(s);
  return CLICHE.test(t) ? '' : t;
}

/** Keeps only the text fields the page's layout can show, cleaned. */
export function cleanPageText(p: DraftPage): DraftPage {
  const fields: string[] = LAYOUTS[p.layout].textFields;
  const text: Record<string, string> = {};
  for (const [k, v] of Object.entries(p.text)) {
    if (!fields.includes(k)) continue;
    const c = cleanLine(v);
    if (c || k === 'quote') text[k] = c;
  }
  const chapterTitle = p.chapterTitle === null ? null : cleanLine(p.chapterTitle) || null;
  return { ...p, text, chapterTitle };
}

// ---------------------------------------------------------------------------
// planBook
// ---------------------------------------------------------------------------

const BY_COUNT: Record<number, LayoutId[]> = {
  1: ['margin-caption', 'hero-caption'],
  2: ['two-landscape'],
  3: ['three-asym', 'one-big-two-small'],
  4: ['four-grid'],
};

/**
 * The fallback when the model gave nothing usable: photos in order, spread evenly over the target with
 * layouts cycled so no layout runs more than twice, the best hero on the cover. repairPlan polishes it.
 */
function skeletalDraft(
  photos: PhotoMeta[], analyses: Map<PhotoId, PhotoAnalysis>, target: number, title: string, dateline: string | null,
): PlanDraft {
  const pages: DraftPage[] = [];
  const turn: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let k = 0;
  for (let left = target; left > 0 && k < photos.length; left--) {
    let want = Math.min(4, Math.max(1, Math.round((photos.length - k) / left)), photos.length - k);
    let layout: LayoutId;
    for (;;) {
      const alts = BY_COUNT[want];
      // Pairs follow orientation; other counts take turns through their layouts.
      layout = want === 2
        ? (photos.slice(k, k + 2).every((p) => orientation(p) === 'P') ? 'two-portrait' : 'two-landscape')
        : alts[turn[want]++ % alts.length];
      const last2 = pages.slice(-2).map((p) => p.layout);
      if (want === 1 || !(last2.length === 2 && last2.every((l) => l === layout))) break;
      want--; // a third page in a row of the same grid: take one photo fewer for variety
    }
    pages.push({ layout, photoIds: photos.slice(k, k + want).map((p) => p.id), text: {}, chapterTitle: null });
    k += want;
  }
  const cover = [...photos].sort((a, b) => (analyses.get(b.id)?.heroScore ?? 0) - (analyses.get(a.id)?.heroScore ?? 0))[0];
  return {
    title, subtitle: '', dateline, themeId: 'film', coverTemplateId: 'cover-fullbleed',
    coverPhotoId: cover?.id ?? '', backPhotoId: null, pages, unused: photos.slice(k).map((p) => p.id),
  };
}

/** Panoramas of photos that would put the subject in the gutter. */
function panoramaErrors(d: PlanDraft, allowed: Set<PhotoId>): string[] {
  return d.pages.flatMap((p, i) => (p.layout === 'panorama' && p.photoIds[0] !== undefined && !allowed.has(p.photoIds[0])
    ? [`entry ${i + 1}: photo "${p.photoIds[0]}" is not a panorama candidate; use another layout for it`]
    : []));
}

/**
 * Stage 2. Photo ids are swapped for short aliases (p1, p2, ...) in the prompt: fewer tokens, fewer
 * copying mistakes. The model is re-asked with the validator's errors. If it never produces a valid plan
 * (AiError), its last schema-valid draft is repaired when the page count was a near miss; otherwise a
 * skeletal draft is (keeping the model's title, theme and cover if it gave any). Either way the result is
 * a valid draft; only a non-AiError (an unusable provider) is rethrown.
 */
export async function planBook(input: PlanInput, choice: ModelChoice): Promise<PlanDraft> {
  const toAlias = new Map<PhotoId, string>();
  const toReal = new Map<string, PhotoId>();
  input.photos.forEach((p, i) => { toAlias.set(p.id, `p${i + 1}`); toReal.set(`p${i + 1}`, p.id); });
  const byReal = new Map(input.analyses.map((a) => [a.photoId, a]));
  const aliased = input.photos.map((p) => ({ ...p, id: toAlias.get(p.id)! }));
  const byAlias = new Map<string, PhotoAnalysis>();
  for (const p of input.photos) { const a = byReal.get(p.id); if (a) byAlias.set(toAlias.get(p.id)!, a); }
  const ctx: PlanContext = { photos: aliased, target: input.target, print: input.print, minPages: input.minPages };

  const rows = photoRows(input.photos, byReal, input.print, (p) => toAlias.get(p.id)!);
  const panoramas = new Set(rows.filter((r) => r.panorama).map((r) => r.id));
  const dateline = datelineFor(input.photos);

  const seen: { last?: PlanDraft } = {};
  let draft: PlanDraft;
  try {
    draft = await generateValidated(
      getAdapter(choice.provider), choice.model,
      {
        system: PLAN_SYSTEM,
        user: planUser({ name: input.name, note: input.note, target: input.target, dateline, photos: rows }),
        maxTokens: PLAN_MAX_TOKENS,
        json: { name: SCHEMA_BOOK_PLAN, schema: PLAN_JSON_SCHEMA },
      },
      PlanDraftSchema,
      { extraCheck: (d) => { seen.last = d; return [...validatePlan(d, ctx).errors, ...panoramaErrors(d, panoramas)]; } },
    );
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    const skeleton = skeletalDraft(aliased, byAlias, input.target, input.name, dateline);
    const last = seen.last;
    // A near miss keeps the model's pages; a wild page count keeps only its title, theme and cover choices.
    draft = !last ? skeleton
      : Math.abs(pageCount(last) - input.target) <= NEAR_MISS_PAGES ? last
      : { ...last, pages: skeleton.pages, unused: skeleton.unused };
    const used = draft === last ? 'repairing its last draft' : 'using a simple layout';
    console.warn(`Book planning (${choice.provider}/${choice.model}) gave no valid plan; ${used}. Last errors: ${e.lastErrors.slice(0, 5).join('; ')}`);
  }

  // A rejected panorama becomes a single page; repair then refits the page count and parity.
  const pre: PlanDraft = {
    ...draft,
    pages: draft.pages.map((p) => (p.layout === 'panorama' && !panoramas.has(p.photoIds[0] ?? '')
      ? { ...p, layout: 'hero-caption' as const, text: { ...p.text } }
      : p)),
  };
  const fixed = repairPlan(pre, ctx);
  const real = (id: string) => toReal.get(id) ?? id;
  return {
    ...fixed,
    title: tidyText(fixed.title) && !CLICHE.test(fixed.title) ? tidyText(fixed.title) : input.name,
    subtitle: cleanLine(fixed.subtitle),
    dateline, // facts, not model output: the EXIF range, or null without EXIF
    coverPhotoId: real(fixed.coverPhotoId),
    backPhotoId: fixed.backPhotoId === null ? null : real(fixed.backPhotoId),
    pages: fixed.pages.map((p) => cleanPageText({ ...p, photoIds: p.photoIds.map(real) })),
    unused: fixed.unused.map(real),
  };
}

// ---------------------------------------------------------------------------
// buildBook
// ---------------------------------------------------------------------------

const isContinuation = (p: Page | undefined) => !!p && p.layout === 'panorama' && p.text.continuation === 'true';
const pagePhotos = (p: Page): PhotoId[] => p.slots.flatMap((s) => (s.photoId === null ? [] : [s.photoId]));

/** userEdited pages with their indexes; a panorama half pulls in its partner so pairs stay whole. */
function keptPages(pages: Page[]): { index: number; page: Page }[] {
  const keep = new Set<number>();
  pages.forEach((p, i) => {
    if (!p.userEdited) return;
    keep.add(i);
    if (isContinuation(p) && pages[i - 1]?.layout === 'panorama') keep.add(i - 1);
    if (p.layout === 'panorama' && isContinuation(pages[i + 1])) keep.add(i + 1);
  });
  return [...keep].sort((a, b) => a - b).map((index) => ({ index, page: pages[index] }));
}

function coverPhotos(c: Cover): PhotoId[] {
  const bg = c.background;
  const ids = bg.kind === 'photo' ? [bg.photoId] : bg.kind === 'collage' ? bg.photoIds : [];
  return [...ids, ...(c.inset ? [c.inset.photoId] : []), ...(c.backPhotoId ? [c.backPhotoId] : [])];
}

/** Units of AI pages: a panorama's two halves travel together. */
function units(pages: Page[]): Page[][] {
  const out: Page[][] = [];
  for (let i = 0; i < pages.length; i++) {
    if (pages[i].layout === 'panorama' && isContinuation(pages[i + 1])) { out.push([pages[i], pages[i + 1]]); i++; }
    else out.push([pages[i]]);
  }
  return out;
}

/** Drops one single AI page (a quote first, else the last one-photo page) to restore an even total. */
function dropOne(pages: Page[]): Page[] {
  const singles = units(pages).filter((u) => u.length === 1).map((u) => u[0]);
  const pick = [...singles].reverse().find((p) => p.layout === 'quote')
    ?? [...singles].reverse().find((p) => p.slots.length <= 1 && p.layout !== 'chapter-opener')
    ?? singles.at(-1);
  return pick ? pages.filter((p) => p !== pick) : pages;
}

/**
 * Kept pages go back at their old indexes; AI pages fill the positions in between. A panorama pair is
 * not placed where it would straddle a kept page or start on a right-hand page while a single page can
 * go there instead; normalizePanoramas settles whatever is still misaligned.
 */
function splice(kept: { index: number; page: Page }[], ai: Page[]): Page[] {
  const queue = units(ai);
  const out: Page[] = [];
  let k = 0;
  while (k < kept.length || queue.length) {
    const pos = out.length;
    if (k < kept.length && (kept[k].index <= pos || !queue.length)) { out.push(kept[k++].page); continue; }
    let u = 0;
    if (queue[0].length === 2 && (pos % 2 === 0 || kept[k]?.index === pos + 1)) {
      const single = queue.findIndex((x) => x.length === 1);
      if (single >= 0) u = single;
    }
    out.push(...queue.splice(u, 1)[0]);
  }
  return normalizePanoramas(out);
}

/**
 * Stage 1 + stage 2 for a project, saved to book.json. On a rebuild, userEdited pages stay at their
 * indexes and a userEdited cover is kept; their photos are not planned again. Nothing is saved on failure.
 */
export async function buildBook(
  projectId: string,
  opts: { adjust: number; models: Record<Job, ModelChoice>; progress?: (p: JobProgress) => void },
): Promise<Book> {
  const progress = opts.progress ?? (() => {});
  const book = await loadBook(projectId);
  const photos = await loadPhotos(projectId);
  if (!photos.length) throw new Error('Add some photos before building the book');

  const analyses = await analyzePhotos(projectId, photos, opts.models.understand, progress);
  const understoodAt = new Date().toISOString();
  const byId = new Map(analyses.map((a) => [a.photoId, a]));
  const ordered = orderPhotos(photos);
  const strict = ordered.filter((p) => {
    const a = byId.get(p.id);
    return !!a && a.duplicateOf === null && a.quality.sharpness >= MIN_SHARPNESS && !a.isDefault;
  });
  // Too few pass: relax sharpness and isDefault, never the duplicate filter (repairPlan pads if still short).
  const good = strict.length >= MIN_GOOD ? strict : ordered.filter((p) => byId.get(p.id)?.duplicateOf == null);
  const target = pageTarget(good.length, opts.adjust);

  const kept = keptPages(book.pages);
  const coverKept = book.cover.userEdited;
  const themeKept = coverKept || kept.length > 0;
  const excluded = new Set([...kept.flatMap((k) => pagePhotos(k.page)), ...(coverKept ? coverPhotos(book.cover) : [])]);
  const planPhotos = good.filter((p) => !excluded.has(p.id));
  const goodAnalyses = good.map((p) => byId.get(p.id)!);

  // The AI fills only the positions around kept pages; an odd remainder is planned even, then trimmed.
  let need = Math.max(target, MIN_PAGES) - kept.length;
  if (need <= 0) need = kept.length % 2;
  const planTarget = need + (need % 2);

  progress({ kind: 'build', phase: 'plan', done: 0, total: 1, message: 'Designing your book' });
  const base = { id: book.id, name: book.name, note: book.note, print: book.print, models: opts.models };
  let fresh: Book | null = null;
  if (planTarget > 0) {
    const draft = await planBook({
      photos: planPhotos, analyses: goodAnalyses, note: book.note, name: book.name, target: planTarget,
      print: book.print, minPages: kept.length ? Math.min(MIN_PAGES, planTarget) : undefined,
    }, opts.models.plan);
    if (themeKept) draft.themeId = book.themeId; // so a new cover is drawn in the user's theme
    if (!photos.some((p) => p.id === draft.coverPhotoId)) draft.coverPhotoId = good[0].id;
    fresh = draftToBook(draft, base, goodAnalyses);
  }
  const plannedAt = new Date().toISOString();

  let aiPages = fresh?.pages ?? [];
  if (planTarget > need) aiPages = dropOne(aiPages);
  const keptIds = new Set(kept.map((k) => k.page.id));
  aiPages = aiPages.map((p) => (keptIds.has(p.id) ? { ...p, id: crypto.randomUUID() } : p));
  const pages = splice(kept, aiPages);

  const onPages = new Set(pages.flatMap(pagePhotos));
  const next: Book = {
    ...book,
    models: opts.models,
    themeId: themeKept || !fresh ? book.themeId : fresh.themeId,
    themeOverrides: themeKept ? book.themeOverrides : {},
    cover: coverKept || !fresh ? book.cover : fresh.cover,
    pages,
    unused: ordered.map((p) => p.id).filter((id) => !onPages.has(id)),
    provenance: {
      ...book.provenance,
      understand: { ...opts.models.understand, at: understoodAt },
      plan: { ...opts.models.plan, at: plannedAt },
    },
  };
  await withProjectLock(projectId, () => saveBook(next));
  progress({ kind: 'build', phase: 'done', done: 1, total: 1, message: 'Your book is ready' });
  return next;
}

// ---------------------------------------------------------------------------
// Cost estimate
// ---------------------------------------------------------------------------

/** Rough per-job token budgets: ~1,200 input tokens per thumbnail; the plan is text only. */
export function estimateJobUsd(job: Exclude<Job, 'art'>, photoCount: number, choice: ModelChoice): number {
  const units = job === 'understand'
    ? { inTok: 1_200 * photoCount, outTok: 150 * photoCount }
    : { inTok: 3_500 + 45 * photoCount, outTok: Math.min(PLAN_MAX_TOKENS, 1_500 + 25 * photoCount) };
  return estimateCostUsd(choice, job, units);
}
