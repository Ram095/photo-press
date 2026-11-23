import type { Crop, PrintSettings } from './book';

export type Rect = { x: number; y: number; w: number; h: number };

export const TRIM_8_25 = 209.55;
export const TRIM_10_25 = 260.35;

export const DEFAULT_PRINT: PrintSettings = {
  presetName: 'Local shop – 8.25 hardbound',
  trimMm: TRIM_8_25,
  bleedMm: 3,
  safeMm: 6,
  gutterMm: 10,
  wrapMm: 18,
  paperThicknessMm: 0.25,
  spineExtraMm: 3,
  spineOverrideMm: null,
  cropMarks: false,
};

/** Allowed [min, max] in mm for each editable print value (the Settings panel and the presets route share these). */
export const PRINT_LIMITS = {
  trimMm: [150, 330],
  bleedMm: [0, 10],
  safeMm: [0, 20],
  gutterMm: [0, 30],
  wrapMm: [0, 30],
  paperThicknessMm: [0.05, 1],
  spineExtraMm: [0, 10],
  spineOverrideMm: [0, 60],
} as const satisfies Record<string, readonly [number, number]>;

const MM_PER_INCH = 25.4;

/** Spine width: the override if set, else (pages / 2) leaves * paper thickness + extra. */
export function spineWidthMm(pageCount: number, p: PrintSettings): number {
  if (p.spineOverrideMm !== null) return p.spineOverrideMm;
  return (pageCount / 2) * p.paperThicknessMm + p.spineExtraMm;
}

/** Interior page size including bleed on all sides. */
export function interiorPageSizeMm(p: PrintSettings): { w: number; h: number } {
  const s = Math.round((p.trimMm + 2 * p.bleedMm) * 1e6) / 1e6;
  return { w: s, h: s };
}

/** Flat cover sheet (back | spine | front) with panel rects in mm from the sheet's top-left. */
export function coverSheet(
  pageCount: number,
  p: PrintSettings,
): { w: number; h: number; back: Rect; spine: Rect; front: Rect } {
  const spine = spineWidthMm(pageCount, p);
  const { wrapMm: wrap, trimMm: trim } = p;
  return {
    w: 2 * wrap + 2 * trim + spine,
    h: 2 * wrap + trim,
    back: { x: wrap, y: wrap, w: trim, h: trim },
    spine: { x: wrap + trim, y: wrap, w: spine, h: trim },
    front: { x: wrap + trim + spine, y: wrap, w: trim, h: trim },
  };
}

/** Effective DPI of a photo in a slot: cover-fit scale divided by crop zoom. */
export function effectiveDpi(
  photo: { width: number; height: number },
  slotMm: { w: number; h: number },
  crop: Crop,
): number {
  const mmPerPx = Math.max(slotMm.w / photo.width, slotMm.h / photo.height) * Math.max(crop.zoom, 1);
  // With zoom z, only 1/z of the cover-fitted image fills the slot, so px per mm drops by z.
  return MM_PER_INCH / mmPerPx;
}

export function spineTextVisible(spineMm: number): boolean {
  return spineMm >= 6;
}

/** Extra paper round each exported page when crop marks are on; the marks sit in it, clear of the bleed. */
export const CROP_MARGIN_MM = 10;

/** Photos below this effective DPI look soft in print. */
export const LOW_DPI = 200;
