import type { CoverTemplateId, LayoutId, PhotoMeta, ThemeId } from '../../shared/book';
import { ART_STYLES } from '../../shared/art';
import { COVER_TEMPLATE_IDS, LAYOUTS, LAYOUT_IDS } from '../../shared/layouts';
import { THEMES, THEME_IDS } from '../../shared/themes';

export const ANALYZE_SYSTEM = `You are the photo editor for a printed travel photobook. You are shown a batch of photos, each labelled "photo:<id>", plus a table of metadata. Analyse every photo and return JSON only, in the exact shape requested: { "photos": [ ... ] } with exactly one entry per photo, using the id from the label as "photoId".

For each photo:
- description: one or two plain sentences saying what is visibly in the photo (subjects, setting, activity, light). Describe only what you can see. Do not invent backstory, events, or feelings. Never guess names of people, pets or businesses, and never name a specific place unless a sign or an unmistakable landmark in the image shows it.
- place: a short generic or visibly-supported place label ("beach", "old town street", "hotel breakfast table"), or null if you cannot tell. Use the GPS in the table only as a hint, never to state an address.
- peopleCount: the number of people clearly visible, as an integer (0 if none).
- mood: one to three lowercase single-word tags (for example calm, lively, golden, intimate, playful).
- quality: sharpness, exposure and composition, each from 0 to 1. Be honest and use the whole range: a blurry, backlit or badly framed photo should score low (0.2 to 0.4), an ordinary snapshot around 0.5 to 0.6, and only genuinely excellent pictures above 0.85. Do not give everything a high score.
- focal: the point of visual interest as fractions of the image, x from 0 (left) to 1 (right) and y from 0 (top) to 1 (bottom). Put it on the face(s) of the main person or people if present, otherwise on the main subject. For a group, use the centre of the group's faces. Use 0.5/0.5 only when the whole frame is the subject. This is used to crop the photo, so be accurate.
- heroScore: 0 to 1, how well this photo could carry a full page or the cover: striking subject, strong composition, good technical quality, clear emotion or sense of place. Most photos should be below 0.6. Reserve above 0.8 for the few best in the batch.
- duplicateOf: if this photo is a near-duplicate of another photo in THIS batch (same scene, burst frames, a slight reframe), set it to the id of the better one, and leave the better one's duplicateOf null. Otherwise null. Never reference a photo outside the batch and never point to itself.

All numbers must be within the stated ranges. Output JSON only, with no commentary or code fences.`;

const round3 = (n: number) => (Math.round(n * 1000) / 1000).toString();

/** The text table. Deliberately excludes original file names, which can contain personal names. */
export function analyzeUser(batch: PhotoMeta[]): string {
  const rows = batch.map((p) =>
    [p.id, p.takenAt ?? 'unknown', p.gps ? `${round3(p.gps.lat)},${round3(p.gps.lon)}` : 'none', `${p.width}x${p.height}`].join(' | '),
  );
  return `Analyse these ${batch.length} photos. The images are attached in this order, each labelled photo:<id>.\n\nid | takenAt | gps (lat,lon) | size\n${rows.join('\n')}`;
}

// ---------------------------------------------------------------------------
// Stage 2: book planning
// ---------------------------------------------------------------------------

/** When each layout earns its place. Keyed by LayoutId so a new layout cannot be left out of the prompt. */
const LAYOUT_USE: Record<LayoutId, string> = {
  'full-bleed': 'the few strongest single photos, edge to edge. The loudest page in the book.',
  'hero-caption': 'a strong landscape with a caption beneath: a scene-setter.',
  'two-portrait': 'two portraits from the same moment (two angles, a reaction, before/after).',
  'two-landscape': 'two related landscapes stacked: a view and its detail, or two steps of a walk.',
  'three-asym': 'a tall lead portrait with two supporting shots of the same scene.',
  'four-grid': 'a busy stretch told in four photos: a market, a meal, street details.',
  'one-big-two-small': 'a wide scene above two small close-ups from the same place.',
  'margin-caption': 'one photo framed by white space: quieter heroes, close-ups, and any low-resolution photo.',
  'chapter-opener': 'opens a chapter where the day or place changes: one portrait photo and the chapter title.',
  quote: 'a text-only pause. Only when the note gives you a real line to use, or to fill a page.',
  'end-page': 'the last page: one small photo floating in white space and an optional closing line.',
  panorama: 'one wide photo across a left+right spread. ONE entry with ONE photo that counts as 2 pages.',
};

const THEME_USE: Record<ThemeId, string> = {
  film: 'nostalgic, slow, warm light, heritage towns, quiet couples\' trips',
  modern: 'cities, architecture, design, crisp daylight, minimal',
  adventure: 'mountains, treks, road trips, wild landscapes, big skies',
  family: 'family holidays, children, grandparents, celebrations, tender moments',
};

const COVER_USE: Record<CoverTemplateId, string> = {
  'cover-fullbleed': 'one striking, uncluttered photo (calm sky, water or wall where the title can sit) across the whole cover. Never a low-resolution photo.',
  'cover-framed': 'a strong but busier photo framed on a cloth ground in the theme colour.',
  'cover-typographic': 'type-first, a small photo low on the right. When the title carries the book or no photo is cover-worthy.',
  'cover-collage': 'a montage of the five best photos. For trips of many different moments.',
};

const prefs = (l: LayoutId) => LAYOUTS[l].slots.map((s) => s.prefer).join(', ');
const CATALOGUE_LINES = LAYOUT_IDS.map((id): [LayoutId, string] => {
  const l = LAYOUTS[id];
  const n = l.slots.length;
  const photos = n === 0 ? 'no photos' : `${n} photo${n === 1 ? '' : 's'} [${prefs(id)}]`;
  const flags = [l.spread ? 'spread, counts as 2 pages' : '', l.fullPage ? 'full page' : ''].filter(Boolean);
  const text = l.textFields.length ? `text: ${l.textFields.join(', ')}` : 'no text';
  return [id, `- ${id}: ${photos}${flags.length ? `; ${flags.join('; ')}` : ''}; ${text}. ${LAYOUT_USE[id]}`];
});
const LAYOUT_CATALOGUE = CATALOGUE_LINES.map(([, l]) => l).join('\n');
const REDO_CATALOGUE = CATALOGUE_LINES.filter(([id]) => id !== 'panorama').map(([, l]) => l).join('\n');

const THEME_LIST = THEME_IDS.map((id) => `- ${id} (${THEMES[id].label}): ${THEME_USE[id]}`).join('\n');
const COVER_LIST = COVER_TEMPLATE_IDS.map((id) => `- ${id}: ${COVER_USE[id]}`).join('\n');

/** Caption, chapter-title and quote rules, shared by the book plan and single-page redo. */
export const CAPTION_RULES = `- Sparse: about one caption per three pages. Most pages have no caption. Never caption every photo.
- Specific and grounded: build each caption from the description, place and time in the table and from the user's note. Say what is particular about this moment: the light, the place, what people are doing.
- Never invent names, places, food, weather, events or feelings that are not in the table or the note. If you cannot say something specific, write nothing.
- Short: 3–12 words, plain sentence case. No exclamation marks, emoji or hashtags.
- No clichés: never "Making memories", "Good times", "Memories made", "Wanderlust", "Adventure awaits", "Living our best life", "Unforgettable", "Paradise", "Squad" or anything like them.
- Names: only names that appear in the user's note, and only at group level ("<names from the note> by the harbour" for a photo of the group). Never attach a name to one specific person in a photo. If you are unsure, leave names out.
- Chapter titles: 1–4 words naming the place, day or moment ("The old port", "Day three, inland"). On a chapter-opener, chapterTitle becomes its title.
- Quote pages: a short line taken from the user's note, or leave the quote empty (""). Never invent or attribute a famous quotation.
- end-page: an optional quiet closing line in the same grounded voice.`;

/** Title and subtitle rules, shared by the book plan and title suggestions. */
export const TITLE_RULES = `- title: short (1–5 words, ideally under 30 characters), evocative and specific to this trip: its place, its people or its defining moment. Prefer a concrete image over an abstraction. Never generic ("Our Trip", "Vacation 2024", "Memories", "Adventures", "Wanderlust", "Travel Diary"). Write in the language and script of the user's note.
- subtitle: one short line that adds who, where or what (shaped like "A week with the cousins on the coast"), grounded in the note and the photos, or "".`;

export const PLAN_SYSTEM = `You are the designer and editor of a printed photobook: the person who looked at every photo and understood the trip. You turn a table of analysed photos into the complete plan for the book. The result should feel like a story someone designed, not photos poured into a grid. Return JSON only, in the exact shape requested.

# The shape
- title, subtitle, dateline, themeId, coverTemplateId, coverPhotoId, backPhotoId (or null), pages, unused.
- pages: the interior pages in reading order. Each entry has:
  - layout: an id from the catalogue below.
  - photoIds: exactly as many ids as the layout has photo slots, in slot order.
  - text: only the layout's text fields (caption, title or quote). Leave a field out when it has nothing worth saying.
  - chapterTitle: on the first page of a chapter, the chapter's name; otherwise null.
- unused: every photo id you did not place on a page.
- Every photo id in the table appears exactly once: on one page or in unused. Never invent ids. The cover and back photos may also appear on a page.

# Page count and panoramas
- The interior must have EXACTLY the target page count given in the request.
- Count every entry as 1 page, except a panorama, which counts as 2 pages.
- A panorama is ONE entry with ONE photo. Do not add a second entry for its right half; the app creates it.
- Page 1 is a right-hand page; then the spreads are pages 2+3, 4+5, and so on. A panorama must therefore start on an even page number (a left-hand page). Count carefully, remembering that earlier panoramas count 2.
- Only photos flagged "pano" may be a panorama (wide, sharp enough, and with the subject away from the middle so no face falls into the binding). Use at most two. If no photo is flagged, use none.
- More photos than pages can hold: put the weakest or most repetitive in unused. Fewer: give good photos their own pages, add chapter-openers, and only then quote pages. Never leave a slot empty.

# Layout catalogue (slot orientation preferences in brackets)
${LAYOUT_CATALOGUE}

# Rhythm
- Never use the same layout more than 2 times in a row.
- A hero page (full-bleed, hero-caption, panorama, or margin-caption with a strong photo) roughly every 4–6 pages. Give the highest hero scores the biggest pages; put lower scores in the grids.
- Start a new chapter with a chapter-opener where the day changes or the place changes. Short trips may have 2–3 chapters, long ones up to about 8.
- Follow a busy grid page with a quiet one. Open strongly on page 1 (a chapter-opener or a hero) and close with end-page.
- Match orientation: P photos in portrait slots, L photos in landscape slots; S fits anywhere.
- Keep the photos in the given order, which is chronological. Small swaps within a chapter are fine when they make a better page.
- Photos flagged "low" are under 200 DPI at full page and would print blurry. Never put them in full-bleed, hero-caption or panorama; use margin-caption or a multi-photo layout.
- Put near-identical shots on the same page, or keep only the best one.

# Places
- The request gives a trip-geography line and rounded coordinates per photo where the camera recorded them. You may name a well-known place (a city, region, island, park or landmark) from coordinates ONLY when you are confident of it. Otherwise use the place labels in the table or names from the user's note, or stay general. Never give an address or a street, and never guess a small business or a home.
- Use clusters and day changes to find chapters: a new cluster or a new day is a natural chapter break.

# Captions
${CAPTION_RULES}

# Title and cover
${TITLE_RULES}
- dateline: copy the dateline given in the request exactly, or null when the request says there is none. Never make up dates.
- coverPhotoId: the photo that could stand for the whole trip: high hero score, a clear subject, suited to the cover template. backPhotoId: a quiet, simple photo, or null.
- coverTemplateId:
${COVER_LIST}
- themeId (fonts, colours and paper), chosen for the trip's mood:
${THEME_LIST}

Examples in these rules show the shape only; never reuse their wording.

Output JSON only, with no commentary or code fences.`;

export interface PlanPhotoRow {
  /** The short alias used in the prompt (p1, p2, ...), not the stored id. */
  id: string;
  takenAt: string | null;
  gps: { lat: number; lon: number } | null;
  place: string | null;
  description: string;
  mood: string[];
  heroScore: number;
  orientation: 'L' | 'P' | 'S';
  lowRes: boolean;
  panorama: boolean;
}

const DESC_MAX = 80;
const CLUSTER_KM = 25;
const MAX_CLUSTERS = 5;
const latLon = (g: { lat: number; lon: number }) => `${g.lat.toFixed(2)},${g.lon.toFixed(2)}`;

function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const x = (b.lon - a.lon) * r * Math.cos(((a.lat + b.lat) / 2) * r);
  const y = (b.lat - a.lat) * r;
  return Math.hypot(x, y) * 6371;
}

/**
 * "Trip geography: centre 15.49,73.83; clusters 15.50,73.82 (24 photos, 2024-03-05..2024-03-07); …", or null
 * without GPS. Greedy clustering in story order (within 25 km of a cluster's running centre); the largest
 * few clusters are listed, in the order the trip reached them.
 */
export function tripGeography(photos: PlanPhotoRow[]): string | null {
  const located = photos.filter((p): p is PlanPhotoRow & { gps: { lat: number; lon: number } } => p.gps !== null);
  if (!located.length) return null;
  type Cluster = { lat: number; lon: number; n: number; first: number; days: string[] };
  const clusters: Cluster[] = [];
  located.forEach((p, i) => {
    let c = clusters.find((x) => km(x, p.gps) <= CLUSTER_KM);
    if (!c) { c = { lat: p.gps.lat, lon: p.gps.lon, n: 0, first: i, days: [] }; clusters.push(c); }
    c.lat = (c.lat * c.n + p.gps.lat) / (c.n + 1);
    c.lon = (c.lon * c.n + p.gps.lon) / (c.n + 1);
    c.n++;
    const day = shortTime(p.takenAt).slice(0, 10);
    if (day !== '-') c.days.push(day);
  });
  const centre = {
    lat: located.reduce((s, p) => s + p.gps.lat, 0) / located.length,
    lon: located.reduce((s, p) => s + p.gps.lon, 0) / located.length,
  };
  const top = [...clusters].sort((a, b) => b.n - a.n).slice(0, MAX_CLUSTERS).sort((a, b) => a.first - b.first);
  const desc = top.map((c) => {
    const days = [...c.days].sort();
    const range = days.length ? `, ${days[0]}${days.at(-1) !== days[0] ? `..${days.at(-1)}` : ''}` : '';
    return `${latLon(c)} (${c.n} photo${c.n === 1 ? '' : 's'}${range})`;
  });
  return `Trip geography (${located.length} of ${photos.length} photos have GPS): centre ${latLon(centre)}; clusters ${desc.join('; ')}`;
}
const NOTE_MAX = 1500;
const clean = (s: string) => s.replace(/[|\n\r\t]+/g, ' ').replace(/\s+/g, ' ').trim();

export function capText(s: string, max: number): string {
  const t = clean(s);
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** Local wall-clock time, minutes only; the server runs on the user's machine. */
function shortTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** One compact table line per photo (shared by planning, redo and titles). */
export function photoLine(p: PlanPhotoRow): string {
  const flags = [p.lowRes ? 'low' : '', p.panorama ? 'pano' : ''].filter(Boolean).join(' ') || '-';
  return [
    `photo:${p.id}`, shortTime(p.takenAt), p.gps ? latLon(p.gps) : '-', p.place ? capText(p.place, 30) : '-',
    p.description ? capText(p.description, DESC_MAX) : '(not analysed)',
    p.mood.length ? p.mood.slice(0, 3).map((m) => capText(m, 15)).join(',') : '-',
    p.heroScore.toFixed(2), p.orientation, flags,
  ].join(' | ');
}

export const PHOTO_COLUMNS = 'id | taken (local time) | lat,lon | place | description | mood | hero score 0-1 | orientation (L landscape, P portrait, S square) | flags';

/**
 * The per-book request. One compact line per photo, with GPS rounded to 2 decimals (about 1 km) and a
 * single trip-geography line; no file names (they can contain personal names).
 */
export function planUser(i: {
  name: string; note: string; target: number; dateline: string | null; photos: PlanPhotoRow[];
}): string {
  const low = i.photos.filter((p) => p.lowRes).map((p) => p.id);
  const pano = i.photos.filter((p) => p.panorama).map((p) => p.id);
  const rows = i.photos.map(photoLine);
  const note = i.note.trim() ? capText(i.note, NOTE_MAX) : '(none)';
  const geo = tripGeography(i.photos);
  return [
    `Plan a book of exactly ${i.target} pages (a panorama counts as 2).`,
    `Working title from the user: ${capText(i.name, 120) || '(none)'}`,
    `User's note: ${note}`,
    `Dateline: ${i.dateline ?? 'none (use null)'}`,
    ...(geo ? [geo] : []),
    `Under 200 DPI at full page (never full-bleed, hero-caption or panorama): ${low.length ? low.join(', ') : 'none'}`,
    `Panorama candidates: ${pano.length ? pano.join(', ') : 'none'}`,
    '',
    `${i.photos.length} photos in chronological order. Columns: ${PHOTO_COLUMNS}`,
    ...rows,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Redo one page
// ---------------------------------------------------------------------------

export const REDO_SYSTEM = `You are the designer and editor of a printed photobook. One page is being redesigned. You are shown the pages around it, the photos currently on it and some unused photos that could replace or join them. Return ONE page as JSON only: { "layout", "photoIds", "text", "chapterTitle" }.

# The page
- layout: an id from the catalogue below. Never "panorama"; panoramas are not available here.
- photoIds: exactly as many ids as the layout has photo slots, in slot order, each used once. Choose only from the photo table. Prefer the photos currently on the page and bring in unused ones only when they make a clearly better page. A page with no photo slots has an empty list.
- text: only the layout's text fields (caption, title or quote). Leave a field out when it has nothing worth saying.
- chapterTitle: set only when this page opens a chapter (the current value is shown); otherwise null.

# Layout catalogue (slot orientation preferences in brackets)
${REDO_CATALOGUE}

# Fit
- Choose a layout that differs from the page's current one unless nothing else suits the photos, and that does not repeat the layouts of the two pages on either side.
- Match orientation: P photos in portrait slots, L photos in landscape slots; S fits anywhere.
- Photos flagged "low" are under 200 DPI at full page and would print blurry. Never put them in full-bleed or hero-caption; use margin-caption or a multi-photo layout.
- Do not repeat the caption or idea of the neighbouring pages.

# Captions
${CAPTION_RULES}

Output JSON only, with no commentary or code fences.`;

export interface RedoNeighbour {
  /** Offset from the page being redone: -2, -1, 1, 2. */
  offset: number;
  layout: LayoutId;
  chapterTitle: string | null;
  captions: string[];
  descriptions: string[];
}

export function redoUser(i: {
  name: string; note: string; layout: LayoutId; chapterTitle: string | null; text: Record<string, string>;
  neighbours: RedoNeighbour[]; current: PlanPhotoRow[]; candidates: PlanPhotoRow[];
}): string {
  const side = (n: RedoNeighbour) => `- ${n.offset < 0 ? `${-n.offset} before` : `${n.offset} after`}: ${n.layout}`
    + `${n.chapterTitle ? `; chapter "${capText(n.chapterTitle, 40)}"` : ''}`
    + `${n.captions.length ? `; text: ${n.captions.map((c) => `"${capText(c, 80)}"`).join(' / ')}` : ''}`
    + `${n.descriptions.length ? `; shows: ${n.descriptions.map((d) => capText(d, 50)).join(' / ')}` : ''}`;
  const texts = Object.values(i.text).filter(Boolean).map((t) => `"${capText(t, 80)}"`).join(' / ');
  return [
    `Redesign one page of the book "${capText(i.name, 120) || '(untitled)'}".`,
    `User's note: ${i.note.trim() ? capText(i.note, NOTE_MAX) : '(none)'}`,
    `Current page: layout ${i.layout}; chapterTitle ${i.chapterTitle ? `"${capText(i.chapterTitle, 40)}"` : 'null'}${texts ? `; text ${texts}` : ''}`,
    'Neighbouring pages (do not reuse their photos):',
    ...(i.neighbours.length ? i.neighbours.map(side) : ['- none']),
    '',
    `Photos currently on the page (${i.current.length}):`,
    ...(i.current.length ? i.current.map(photoLine) : ['(none)']),
    '',
    `Unused candidates (${i.candidates.length}):`,
    ...(i.candidates.length ? i.candidates.map(photoLine) : ['(none)']),
    '',
    `Columns: ${PHOTO_COLUMNS}`,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Title suggestions
// ---------------------------------------------------------------------------

export const TITLES_SYSTEM = `You write the title and subtitle for the cover of a printed travel photobook. You are given the user's note, the trip's dates and places, and a sample of what the photos show. Return JSON only: { "titles": [ { "title", "subtitle" } ] } with exactly 5 different suggestions, each with its own angle (a place, a moment, the people, a mood, a phrase from the note).

# Rules
${TITLE_RULES}
- title: at most 40 characters. subtitle: at most 70 characters.
- Ground every suggestion in the note, the places and the dates given. Never invent places, events or names.
- Names: only names that appear in the user's note, and only at group level ("a week with <names from the note>"). Never attach a name to one specific person in a photo.
- No emoji or hashtags, and no clichés: never "Making memories", "Good times", "Memories made", "Wanderlust", "Adventure awaits", "Living our best life", "Unforgettable", "Paradise", "Squad" or anything like them.

Output JSON only, with no commentary or code fences.`;

export function titlesUser(i: {
  name: string; note: string; dateline: string | null; geography: string | null; places: string[]; sample: string[];
}): string {
  return [
    'Suggest 5 cover titles with subtitles.',
    `Working title from the user: ${capText(i.name, 120) || '(none)'}`,
    `User's note: ${i.note.trim() ? capText(i.note, NOTE_MAX) : '(none)'}`,
    `Dates: ${i.dateline ?? 'unknown'}`,
    ...(i.geography ? [i.geography] : []),
    `Places seen in the photos: ${i.places.length ? i.places.join(', ') : 'none labelled'}`,
    'A sample of what the photos show:',
    ...(i.sample.length ? i.sample.map((d) => `- ${d}`) : ['- (not analysed)']),
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Cover artwork
// ---------------------------------------------------------------------------

export { ART_STYLES };

/** Every art prompt carries this clause, so the user's own typography stays in control of the cover. */
export const NO_TEXT_CLAUSE = 'no text, no lettering';

export const ART_PROMPT_SYSTEM = `You write the image prompt for the cover artwork of a printed travel photobook. An image model will paint it, square, to sit behind the book's title. Return JSON only: { "prompt": "..." }.

# Rules
- One vivid paragraph of 50–110 words, in plain English, written as a direct instruction to an image model.
- Place-specific: build the scene from the places, light and moods you are given, and describe concrete things the photos show (harbour boats, shuttered houses, a hill road, market awnings). Never invent a named landmark, city or country that is not in the information given.
- Name the requested art style once and describe its look in a few words (paper grain, brush edges, flat ink layers).
- Leave quiet composition space for a title: keep the upper or lower third calm and uncluttered, with the detail towards the middle and edges.
- The prompt must include the exact phrase "${NO_TEXT_CLAUSE}" (no signs, captions, logos or watermarks either), because the book's title is set separately.
- No people's faces or portraits, and never any names. Silhouettes and small distant figures are fine.
- Warm, calm, printable colours; avoid harsh neon.

Output JSON only, with no commentary or code fences.`;

export function artPromptUser(i: {
  mode: 'fromPhoto' | 'fromTrip'; style: string; places: string[]; moods: string[]; sample: string[];
  source: { place: string | null; description: string } | null;
}): string {
  const lines = [
    `Art style: ${capText(i.style, 60)}`,
    `Places seen in the photos: ${i.places.length ? i.places.join(', ') : 'none labelled'}`,
    `Moods: ${i.moods.length ? i.moods.join(', ') : 'unknown'}`,
    'A sample of what the photos show:',
    ...(i.sample.length ? i.sample.map((d) => `- ${d}`) : ['- (not analysed)']),
  ];
  if (i.mode === 'fromPhoto' && i.source) {
    lines.push(
      '',
      'The image model will be given one of the trip photos and asked to restyle it, so write the prompt as a restyling instruction. Keep the scene recognisable: the same subject, setting, viewpoint and composition, repainted in the style above.',
      `The photo shows: ${capText(i.source.description, 200) || '(no description)'}${i.source.place ? ` Place: ${capText(i.source.place, 40)}.` : ''}`,
    );
  } else {
    lines.push('', 'Paint one original illustration that distils the whole trip, from the places and moods above. No photo is supplied.');
  }
  return lines.join('\n');
}
