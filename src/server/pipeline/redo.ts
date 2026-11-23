import { z } from 'zod';
import { LayoutIdSchema, type Book, type ModelChoice, type Page, type PageId, type PhotoAnalysis, type PhotoId, type PhotoMeta } from '../../shared/book';
import { LAYOUTS } from '../../shared/layouts';
import { dpiOk } from '../../shared/validatePlan';
import { AiError, generateValidated } from '../ai/json';
import { getAdapter } from '../ai/registry';
import { SCHEMA_PAGE_REDO, SCHEMA_TITLE_SUGGESTIONS } from '../ai/types';
import { HttpError } from '../httpError';
import {
  CLICHE, cleanLine, cleanPageText, datelineFor, photoRows, tidyText, type DraftPage,
} from './plan';
import {
  REDO_SYSTEM, TITLES_SYSTEM, capText, redoUser, titlesUser, tripGeography, type RedoNeighbour,
} from './prompts';

const NEIGHBOURS = 2;
const MAX_UNUSED = 20;
const REDO_MAX_TOKENS = 1_500;
const TITLES_MAX_TOKENS = 1_500;
const TITLE_MAX = 40;
const SUBTITLE_MAX = 70;
const SUGGESTIONS = 5;
const SAMPLE_PHOTOS = 12;
const MAX_PLACES = 12;
const ZOOM_1 = { focalX: 0.5, focalY: 0.5, zoom: 1 };

const RedoSchema = z.object({
  layout: LayoutIdSchema.exclude(['panorama']),
  photoIds: z.array(z.string()),
  text: z.record(z.string(), z.string()),
  chapterTitle: z.string().nullable(),
});
type RedoDraft = z.infer<typeof RedoSchema>;
const { $schema: _r, ...REDO_JSON_SCHEMA } = z.toJSONSchema(RedoSchema) as Record<string, unknown>;

const TitlesSchema = z.object({ titles: z.array(z.object({ title: z.string(), subtitle: z.string() })) });
const { $schema: _t, ...TITLES_JSON_SCHEMA } = z.toJSONSchema(TitlesSchema) as Record<string, unknown>;

export interface RedoContext {
  photos: PhotoMeta[];
  analyses: PhotoAnalysis[];
  /** Redo a userEdited page anyway; the user has handed it back to the AI. */
  force?: boolean;
}

const PANORAMA_MSG = "Panoramas can't be redone — change the layout instead";
export const REDO_FAILED_MSG = "The AI couldn't redesign this page — try again or pick a layout yourself";

const pagePhotos = (p: Page): PhotoId[] => p.slots.flatMap((s) => (s.photoId === null ? [] : [s.photoId]));
const time = (p: PhotoMeta | undefined) => {
  const t = p?.takenAt ? Date.parse(p.takenAt) : NaN;
  return Number.isFinite(t) ? t : null;
};

/** Throws the HttpError a redo of this page would get, or returns its index. */
function checkRedoable(book: Book, pageId: PageId, force: boolean): number {
  const i = book.pages.findIndex((p) => p.id === pageId);
  if (i < 0) throw new HttpError(404, 'Page not found');
  const page = book.pages[i];
  if (page.layout === 'panorama') throw new HttpError(400, PANORAMA_MSG);
  if (page.userEdited && !force) throw new HttpError(409, 'page was edited by you');
  return i;
}

/**
 * Asks the model for one replacement page. The page keeps its id and is not userEdited, even when `force`
 * overrode an edited page. The book is not touched; apply the result with `applyRedo`. Throws a 502
 * HttpError when the model never produces a valid page.
 */
export async function redoPage(book: Book, pageId: PageId, ctx: RedoContext, choice: ModelChoice): Promise<Page> {
  const index = checkRedoable(book, pageId, ctx.force === true);
  const old = book.pages[index];
  const byMeta = new Map(ctx.photos.map((p) => [p.id, p]));
  const byAnalysis = new Map(ctx.analyses.map((a) => [a.photoId, a]));

  const current = pagePhotos(old).filter((id) => byMeta.has(id));
  const around = book.pages.slice(Math.max(0, index - NEIGHBOURS), index + NEIGHBOURS + 1).filter((p) => p !== old);
  const nearTimes = around.flatMap(pagePhotos).map((id) => time(byMeta.get(id))).filter((t): t is number => t !== null);
  const distance = (id: PhotoId) => {
    const t = time(byMeta.get(id));
    return t === null || !nearTimes.length ? Infinity : Math.min(...nearTimes.map((n) => Math.abs(n - t)));
  };
  const hero = (id: PhotoId) => byAnalysis.get(id)?.heroScore ?? 0;
  const candidates = book.unused
    .filter((id) => byMeta.has(id) && !current.includes(id) && byAnalysis.get(id)?.duplicateOf == null)
    .sort((a, b) => hero(b) - hero(a) || distance(a) - distance(b))
    .slice(0, MAX_UNUSED);

  // Short aliases (p1, p2, ...) in the prompt, as in planBook.
  const listed = [...current, ...candidates].map((id) => byMeta.get(id)!);
  const toAlias = new Map(listed.map((p, i) => [p.id, `p${i + 1}`]));
  const toReal = new Map(listed.map((p, i) => [`p${i + 1}`, p.id]));
  const rows = photoRows(listed, byAnalysis, book.print, (p) => toAlias.get(p.id)!);

  const neighbours: RedoNeighbour[] = [];
  for (let k = Math.max(0, index - NEIGHBOURS); k <= Math.min(book.pages.length - 1, index + NEIGHBOURS); k++) {
    if (k === index) continue;
    const p = book.pages[k];
    neighbours.push({
      offset: k - index, layout: p.layout, chapterTitle: p.chapterTitle,
      captions: Object.entries(p.text).filter(([f, v]) => f !== 'continuation' && v).map(([, v]) => v),
      descriptions: pagePhotos(p).slice(0, 2).map((id) => byAnalysis.get(id)?.description ?? '').filter(Boolean),
    });
  }

  const check = (d: RedoDraft): string[] => {
    const errors: string[] = [];
    const want = LAYOUTS[d.layout].slots.length;
    if (d.photoIds.length !== want) errors.push(`layout ${d.layout} needs ${want} photo${want === 1 ? '' : 's'}, got ${d.photoIds.length}`);
    const seen = new Set<string>();
    for (const id of d.photoIds) {
      const real = toReal.get(id);
      if (!real) errors.push(`unknown photo id "${id}"; use only ids from the photo tables`);
      else if (seen.has(id)) errors.push(`photo "${id}" is used more than once`);
      else if (d.photoIds.length === want && id === d.photoIds[0] && !dpiOk(byMeta.get(real), d.layout, book.print)) {
        errors.push(`photo "${id}" is under 200 DPI and cannot go in ${d.layout}; use margin-caption or a smaller layout for it`);
      }
      seen.add(id);
    }
    return errors;
  };

  let draft: RedoDraft;
  try {
    draft = await generateValidated(
      getAdapter(choice.provider), choice.model,
      {
        system: REDO_SYSTEM,
        user: redoUser({
          name: book.name, note: book.note, layout: old.layout, chapterTitle: old.chapterTitle, text: old.text,
          neighbours, current: rows.slice(0, current.length), candidates: rows.slice(current.length),
        }),
        maxTokens: REDO_MAX_TOKENS,
        json: { name: SCHEMA_PAGE_REDO, schema: REDO_JSON_SCHEMA },
      },
      RedoSchema,
      { extraCheck: check },
    );
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    console.warn(`Page redo (${choice.provider}/${choice.model}) gave no valid page: ${e.lastErrors.slice(0, 5).join('; ')}`);
    throw new HttpError(502, REDO_FAILED_MSG);
  }

  const cleaned = cleanPageText(draft as DraftPage);
  const text = { ...cleaned.text };
  if (draft.layout === 'chapter-opener' && cleaned.chapterTitle !== null && text.title === undefined) text.title = cleaned.chapterTitle;
  return {
    id: old.id,
    layout: draft.layout,
    slots: draft.photoIds.map((alias) => {
      const id = toReal.get(alias)!;
      const f = byAnalysis.get(id)?.focal;
      return { photoId: id, crop: { ...ZOOM_1, focalX: f?.x ?? 0.5, focalY: f?.y ?? 0.5 } };
    }),
    text,
    chapterTitle: cleaned.chapterTitle,
    userEdited: false,
  };
}

/**
 * Puts a redone page into the book in place of the page with the same id. Photos that left the page go to
 * `unused`; photos it took from `unused` are removed from it. Re-checks the page under the caller's lock.
 */
export function applyRedo(book: Book, page: Page, force = false): Book {
  const i = checkRedoable(book, page.id, force);
  const next = structuredClone(book);
  const had = pagePhotos(book.pages[i]);
  const has = pagePhotos(page);
  // The model ran outside the lock: every photo it chose must still be free (unused or already on this page).
  const elsewhere = new Set(book.pages.flatMap((p, k) => (k === i ? [] : pagePhotos(p))));
  if (has.some((id) => elsewhere.has(id) || (!book.unused.includes(id) && !had.includes(id)))) {
    throw new HttpError(409, 'The book changed while redoing this page — try again');
  }
  next.pages[i] = page;
  const onPages = new Set(next.pages.flatMap(pagePhotos));
  next.unused = [...next.unused.filter((id) => !has.includes(id)), ...had.filter((id) => !onPages.has(id) && !next.unused.includes(id))];
  return next;
}

// ---------------------------------------------------------------------------
// Title suggestions
// ---------------------------------------------------------------------------

/** A cleaned suggestion, or null when it is empty or a cliché. */
function cleanSuggestion(s: { title: string; subtitle: string }): { title: string; subtitle: string } | null {
  const title = tidyText(s.title);
  if (!title || CLICHE.test(title)) return null;
  return { title, subtitle: cleanLine(s.subtitle) };
}

/** Exactly 5 distinct (case-insensitive) title/subtitle pairs, grounded in the note, places and dates. */
export async function suggestTitles(
  book: Book, ctx: Omit<RedoContext, 'force'>, choice: ModelChoice,
): Promise<{ title: string; subtitle: string }[]> {
  const byAnalysis = new Map(ctx.analyses.map((a) => [a.photoId, a]));
  const rows = photoRows(ctx.photos, byAnalysis, book.print, (p) => p.id);
  const counts = new Map<string, number>();
  for (const r of rows) if (r.place) counts.set(r.place, (counts.get(r.place) ?? 0) + 1);
  const places = [...counts].sort((a, b) => b[1] - a[1]).slice(0, MAX_PLACES).map(([p]) => capText(p, 30));
  const sample = [...rows].filter((r) => r.description).sort((a, b) => b.heroScore - a.heroScore)
    .slice(0, SAMPLE_PHOTOS).map((r) => capText(r.description, 80));

  const check = (v: z.infer<typeof TitlesSchema>): string[] => {
    const errors: string[] = [];
    const ok = new Set<string>();
    for (const s of v.titles) {
      const c = cleanSuggestion(s);
      if (!c) continue;
      if (c.title.length > TITLE_MAX) errors.push(`title "${c.title}" is ${c.title.length} characters; the maximum is ${TITLE_MAX}`);
      else if (c.subtitle.length > SUBTITLE_MAX) errors.push(`subtitle "${c.subtitle}" is ${c.subtitle.length} characters; the maximum is ${SUBTITLE_MAX}`);
      else ok.add(c.title.toLowerCase());
    }
    if (ok.size < SUGGESTIONS) errors.push(`need ${SUGGESTIONS} different, valid suggestions; got ${ok.size}`);
    return errors;
  };

  let res: z.infer<typeof TitlesSchema>;
  try {
    res = await generateValidated(
      getAdapter(choice.provider), choice.model,
      {
        system: TITLES_SYSTEM,
        user: titlesUser({ name: book.name, note: book.note, dateline: datelineFor(ctx.photos), geography: tripGeography(rows), places, sample }),
        maxTokens: TITLES_MAX_TOKENS,
        json: { name: SCHEMA_TITLE_SUGGESTIONS, schema: TITLES_JSON_SCHEMA },
      },
      TitlesSchema,
      { extraCheck: check },
    );
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    console.warn(`Title suggestions (${choice.provider}/${choice.model}) failed: ${e.lastErrors.slice(0, 5).join('; ')}`);
    throw new HttpError(502, "The AI couldn't suggest titles — try again");
  }

  // Valid entries only (the check ran on this same data), de-duplicated case-insensitively, first five.
  const out: { title: string; subtitle: string }[] = [];
  const seen = new Set<string>();
  for (const s of res.titles) {
    const c = cleanSuggestion(s);
    if (!c || c.title.length > TITLE_MAX || c.subtitle.length > SUBTITLE_MAX || seen.has(c.title.toLowerCase())) continue;
    seen.add(c.title.toLowerCase());
    out.push(c);
  }
  return out.slice(0, SUGGESTIONS);
}
