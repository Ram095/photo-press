import type { Book, Cover, Crop, LayoutId, Page, PageId, PhotoId, Slot, TextLayer, ThemeId } from './book';
import { LAYOUTS } from './layouts';

/*
 * Pure editing operations. Every op deep-clones its input and returns a new Book; nothing is mutated.
 * Ops flag the page (or cover) they touch with `userEdited: true`, so AI redo never overwrites it.
 *
 * A panorama spans a left + right page pair. The right half is a `panorama` page with
 * `text.continuation === 'true'` whose slot holds the same photo as the left half. Ops that address
 * either half act on both.
 */

export const MIN_PAGES = 20;
export const MAX_PAGES = 60;

const newCrop = (): Crop => ({ focalX: 0.5, focalY: 0.5, zoom: 1 });

const isContinuation = (p: Page | undefined): boolean =>
  !!p && p.layout === 'panorama' && p.text.continuation === 'true';

function indexOf(b: Book, pageId: PageId): number {
  const i = b.pages.findIndex((p) => p.id === pageId);
  if (i < 0) throw new Error(`No page with id ${pageId}`);
  return i;
}

/** Indices of the page and its panorama partner (if any), ascending. */
function pairIndices(pages: Page[], i: number): number[] {
  if (isContinuation(pages[i])) return [i - 1, i];
  if (pages[i].layout === 'panorama' && isContinuation(pages[i + 1])) return [i, i + 1];
  return [i];
}

/**
 * Keeps every panorama pair's left half on an odd 0-based index (a left-hand page). A misaligned pair is
 * fixed by moving the single page just after it to just before it, or failing that the single page just
 * before it to just after it. Repeats until stable. Mutates and returns `pages`.
 */
export function normalizePanoramas(pages: Page[]): Page[] {
  const single = (p: Page | undefined): p is Page => !!p && p.layout !== 'panorama';
  for (let guard = 0; guard < pages.length * pages.length + 1; guard++) {
    let changed = false;
    for (let i = 0; i + 1 < pages.length; i += 2) {
      // A left half at an even index is misaligned.
      if (pages[i].layout !== 'panorama' || !isContinuation(pages[i + 1])) continue;
      if (single(pages[i + 2])) {
        const [moved] = pages.splice(i + 2, 1);
        pages.splice(i, 0, moved);
        changed = true;
        break;
      }
      if (i > 0 && single(pages[i - 1])) {
        const [moved] = pages.splice(i - 1, 1);
        pages.splice(i + 1, 0, moved);
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return pages;
}

function pushUnused(b: Book, ...ids: (PhotoId | null)[]): void {
  for (const id of ids) if (id !== null && !b.unused.includes(id)) b.unused.push(id);
}

function pagePhotos(p: Page): PhotoId[] {
  return p.slots.flatMap((s) => (s.photoId === null ? [] : [s.photoId]));
}

/** Writes a photo into a slot, mirroring onto the panorama partner and flagging every page touched. */
function putPhoto(b: Book, i: number, slotIndex: number, photoId: PhotoId | null): void {
  for (const j of pairIndices(b.pages, i)) {
    b.pages[j].slots[slotIndex].photoId = photoId;
    b.pages[j].userEdited = true;
  }
}

export function setSlotPhoto(b: Book, pageId: PageId, slotIndex: number, photoId: PhotoId | null): Book {
  const n = structuredClone(b);
  const i = indexOf(n, pageId);
  const [left] = pairIndices(n.pages, i);
  const slot = n.pages[left].slots[slotIndex];
  if (!slot) throw new Error(`Page ${pageId} has no slot ${slotIndex}`);
  const old = slot.photoId;
  if (photoId !== old) {
    const group = pairIndices(n.pages, left);
    let swapped = false;
    if (photoId !== null) {
      // Taken from another placed slot: that slot receives the displaced photo.
      outer: for (let pi = 0; pi < n.pages.length; pi++) {
        for (let si = 0; si < n.pages[pi].slots.length; si++) {
          if (group.includes(pi) && si === slotIndex) continue; // the target slot itself (and its panorama mirror)
          if (n.pages[pi].slots[si].photoId === photoId) {
            putPhoto(n, pi, si, old);
            swapped = true;
            break outer;
          }
        }
      }
      if (!swapped) n.unused = n.unused.filter((u) => u !== photoId);
    }
    if (!swapped) pushUnused(n, old);
    putPhoto(n, left, slotIndex, photoId);
  }
  for (const j of pairIndices(n.pages, left)) n.pages[j].userEdited = true;
  return n;
}

export function setCrop(b: Book, pageId: PageId, slotIndex: number, crop: Crop): Book {
  const n = structuredClone(b);
  const i = indexOf(n, pageId);
  for (const j of pairIndices(n.pages, i)) {
    const slot = n.pages[j].slots[slotIndex];
    if (!slot) throw new Error(`Page ${pageId} has no slot ${slotIndex}`);
    slot.crop = { ...crop };
    n.pages[j].userEdited = true;
  }
  return n;
}

/** The right half of a panorama that is no longer wanted becomes an empty quote page (0 slots). */
function releaseContinuation(p: Page): void {
  p.layout = 'quote';
  p.slots = [];
  p.text = { quote: '' };
  p.userEdited = true;
}

export function setLayout(b: Book, pageId: PageId, layoutId: LayoutId): Book {
  const n = structuredClone(b);
  let i = pairIndices(n.pages, indexOf(n, pageId))[0];
  const page = n.pages[i];
  if (page.layout === layoutId) {
    for (const j of pairIndices(n.pages, i)) n.pages[j].userEdited = true;
    return n;
  }

  if (page.layout === 'panorama' && isContinuation(n.pages[i + 1])) releaseContinuation(n.pages[i + 1]);

  const photos = pagePhotos(page);
  const count = LAYOUTS[layoutId].slots.length;
  const slots: Slot[] = Array.from({ length: count }, (_, k) => ({ photoId: photos[k] ?? null, crop: newCrop() }));
  pushUnused(n, ...photos.slice(count));
  page.layout = layoutId;
  page.slots = slots;
  delete page.text.continuation;
  page.userEdited = true;

  if (layoutId === 'panorama') {
    // A panorama starts on a left page: 0-based odd index (page 2, 4, ...).
    if (i % 2 === 0) {
      const neighbour = n.pages[i + 1];
      if (!neighbour) throw new Error('A panorama needs a left page followed by a right page');
      if (neighbour.layout === 'panorama') throw new Error('Cannot move a panorama next to another panorama');
      n.pages[i] = neighbour;
      n.pages[i + 1] = page;
      i += 1;
    }
    const partner = n.pages[i + 1];
    if (!partner) throw new Error('A panorama needs a left page followed by a right page');
    pushUnused(n, ...pagePhotos(partner));
    partner.layout = 'panorama';
    partner.slots = [{ photoId: slots[0].photoId, crop: { ...slots[0].crop } }];
    partner.text = { continuation: 'true' };
    partner.userEdited = true;
  }
  normalizePanoramas(n.pages);
  return n;
}

export function setPageText(b: Book, pageId: PageId, field: string, text: string): Book {
  const n = structuredClone(b);
  const p = n.pages[indexOf(n, pageId)];
  p.text[field] = text;
  p.userEdited = true;
  return n;
}

export function movePage(b: Book, fromIndex: number, toIndex: number): Book {
  const N = b.pages.length;
  if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= N) throw new RangeError(`Bad fromIndex ${fromIndex}`);
  if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= N) throw new RangeError(`Bad toIndex ${toIndex}`);
  const n = structuredClone(b);
  const group = pairIndices(n.pages, fromIndex);
  const moved = n.pages.splice(group[0], group.length);
  moved.forEach((p) => { p.userEdited = true; });
  let at = Math.min(toIndex, n.pages.length);
  if (moved.length === 2) {
    // `toIndex` is where the left half ends up; left halves sit on odd 0-based indices.
    if (at % 2 === 0) at = at + 1 <= n.pages.length - 1 ? at + 1 : at - 1;
    at = Math.max(at, 1);
  } else if (isContinuation(n.pages[at])) {
    at += 1; // never land between the halves of a panorama
  }
  n.pages.splice(at, 0, ...moved);
  normalizePanoramas(n.pages);
  return n;
}

export function insertPages(b: Book, atIndex: number, pages: Page[]): Book {
  if (pages.length % 2 !== 0) throw new Error('insertPages needs an even number of pages');
  if (b.pages.length + pages.length > MAX_PAGES) throw new Error(`A book can have at most ${MAX_PAGES} pages (maximum 60)`);
  if (!Number.isInteger(atIndex) || atIndex < 0 || atIndex > b.pages.length) throw new RangeError(`Bad atIndex ${atIndex}`);
  if (isContinuation(b.pages[atIndex])) throw new Error('Cannot insert between the halves of a panorama');
  const n = structuredClone(b);
  const added = structuredClone(pages);
  added.forEach((p) => { p.userEdited = true; });
  n.pages.splice(atIndex, 0, ...added);
  normalizePanoramas(n.pages);
  return n;
}

export function deletePageSpread(b: Book, pageId: PageId): Book {
  const i = indexOf(b, pageId);
  const N = b.pages.length;
  let doomed: number[];
  const pair = pairIndices(b.pages, i);
  if (pair.length === 2) doomed = pair;
  else if (i % 2 === 1) doomed = i + 1 < N ? [i, i + 1] : [i - 1, i]; // left page: facing right page
  else doomed = i > 0 ? [i - 1, i] : [0, 1]; // right page: facing left page; page 1 has none, so take page 2
  if (doomed.some((j) => j >= N || b.pages[j].layout === 'panorama') && pair.length === 1) {
    throw new Error('Cannot delete a spread that splits a panorama; delete the panorama instead');
  }
  if (N - doomed.length < MIN_PAGES) throw new Error(`A book needs at least ${MIN_PAGES} pages (minimum 20)`);
  const n = structuredClone(b);
  const removed = n.pages.filter((_, j) => doomed.includes(j));
  n.pages = n.pages.filter((_, j) => !doomed.includes(j));
  pushUnused(n, ...removed.flatMap(pagePhotos));
  normalizePanoramas(n.pages);
  return n;
}

export function giveOwnPage(b: Book, photoId: PhotoId, afterPageId: PageId): Book {
  if (b.pages.length + 2 > MAX_PAGES) throw new Error(`A book can have at most ${MAX_PAGES} pages (maximum 60)`);
  const n = structuredClone(b);
  const after = indexOf(n, afterPageId);

  // Take the photo from wherever it is now.
  n.unused = n.unused.filter((u) => u !== photoId);
  const vacated: Slot[] = [];
  for (const p of n.pages) {
    for (const s of p.slots) if (s.photoId === photoId) { s.photoId = null; vacated.push(s); p.userEdited = true; }
  }

  const facingPhoto = n.unused.find((u) => u !== photoId) ?? null;
  const own: Page = {
    id: crypto.randomUUID(), layout: 'full-bleed', slots: [{ photoId, crop: newCrop() }],
    text: {}, chapterTitle: null, userEdited: true,
  };
  let facing: Page;
  if (facingPhoto !== null) {
    n.unused = n.unused.filter((u) => u !== facingPhoto);
    facing = {
      id: crypto.randomUUID(), layout: 'margin-caption', slots: [{ photoId: facingPhoto, crop: newCrop() }],
      text: { caption: '' }, chapterTitle: null, userEdited: true,
    };
  } else {
    facing = {
      id: crypto.randomUUID(), layout: 'quote', slots: [], text: { quote: '' }, chapterTitle: null, userEdited: true,
    };
  }
  // A slot the photo left is refilled from what remains unused, so no slot is left empty if avoidable.
  const refill = n.unused[0];
  if (vacated.length > 0 && refill !== undefined) {
    n.unused = n.unused.slice(1);
    for (const s of vacated) s.photoId = refill;
  }
  // After the spread holding `afterPageId` (its right-hand page), so the new pair starts a spread of its own.
  const at = after % 2 === 0 ? after + 1 : Math.min(after + 2, n.pages.length);
  n.pages.splice(at, 0, own, facing);
  normalizePanoramas(n.pages);
  return n;
}

export function setTheme(b: Book, themeId: ThemeId): Book {
  const n = structuredClone(b);
  n.themeId = themeId;
  return n;
}

export function setCover(b: Book, patch: Partial<Cover>): Book {
  const n = structuredClone(b);
  n.cover = { ...n.cover, ...structuredClone(patch), userEdited: true };
  return n;
}

export function updateTextLayer(b: Book, layerId: string, patch: Partial<TextLayer>): Book {
  const n = structuredClone(b);
  const layer = n.cover.textLayers.find((l) => l.id === layerId);
  if (!layer) throw new Error(`No text layer with id ${layerId}`);
  Object.assign(layer, structuredClone(patch));
  n.cover.userEdited = true;
  return n;
}

export function addTextLayer(b: Book, layer: TextLayer): Book {
  const n = structuredClone(b);
  n.cover.textLayers.push(structuredClone(layer));
  n.cover.userEdited = true;
  return n;
}

export function removeTextLayer(b: Book, id: string): Book {
  const n = structuredClone(b);
  n.cover.textLayers = n.cover.textLayers.filter((l) => l.id !== id);
  n.cover.userEdited = true;
  return n;
}

/** Spreads as printed: (–,p1), (p2,p3), ... , (pN,–). */
export function spreads(b: Book): Array<[Page | null, Page | null]> {
  const out: Array<[Page | null, Page | null]> = [[null, b.pages[0] ?? null]];
  for (let i = 1; i < b.pages.length; i += 2) out.push([b.pages[i], b.pages[i + 1] ?? null]);
  return out;
}

export function emptySlots(b: Book): { pageId: PageId; slotIndex: number }[] {
  return b.pages.flatMap((p) =>
    p.slots.flatMap((s, slotIndex) => (s.photoId === null ? [{ pageId: p.id, slotIndex }] : [])));
}
