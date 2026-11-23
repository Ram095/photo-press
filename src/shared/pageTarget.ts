const MIN_PAGES = 20;
const MAX_PAGES = 60;

/**
 * Target interior page count: about one page per 2.5 good photos, nudged by the "more / fewer pages"
 * step (-3..+3, 4 pages each), clamped to [20, 60] and rounded to an even count.
 */
export function pageTarget(goodPhotoCount: number, adjust = 0): number {
  const raw = Math.round(goodPhotoCount / 2.5) + adjust * 4;
  const clamped = Math.min(MAX_PAGES, Math.max(MIN_PAGES, raw));
  return clamped % 2 === 0 ? clamped : clamped + 1 > MAX_PAGES ? clamped - 1 : clamped + 1;
}
