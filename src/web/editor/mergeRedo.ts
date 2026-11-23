import type { Book, Page } from '@shared/book';

const photosOf = (p: Page) => p.slots.flatMap((s) => (s.photoId ? [s.photoId] : []));

/**
 * Folds the server's redone page into the local book, so edits made elsewhere while the AI was working
 * survive. Mirrors the server's applyRedo bookkeeping for `unused`. If a photo the AI chose has since been
 * placed elsewhere locally, the server's book wins (no photo may appear twice).
 */
export function mergeRedo(local: Book, server: Book, pageId: string): Book {
  const i = local.pages.findIndex((p) => p.id === pageId);
  const redone = server.pages.find((p) => p.id === pageId);
  if (i < 0 || !redone) return server;
  const had = photosOf(local.pages[i]);
  const has = photosOf(redone);
  const elsewhere = new Set(local.pages.flatMap((p, k) => (k === i ? [] : photosOf(p))));
  if (has.some((id) => elsewhere.has(id))) return server;
  const next = structuredClone(local);
  next.pages[i] = structuredClone(redone);
  const placed = new Set(next.pages.flatMap(photosOf));
  next.unused = [
    ...next.unused.filter((id) => !has.includes(id)),
    ...had.filter((id) => !placed.has(id) && !next.unused.includes(id)),
  ];
  return next;
}
