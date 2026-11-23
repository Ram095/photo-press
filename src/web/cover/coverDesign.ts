import type { Book, Crop, PhotoId, TextLayer } from '@shared/book';
import type { CoverTemplateContext } from '@shared/layouts';

/*
 * Pure helpers for the cover designer: which font faces are bundled, snapping, colour sampling maths,
 * and how a template switch keeps the user's words.
 */

// ---------------------------------------------------------------------------
// Bundled faces (mirrors fonts.css; a test keeps the two in step)
// ---------------------------------------------------------------------------

export interface FontFaces { weights: number[]; italic: boolean }

const ALL = [300, 400, 500, 600, 700];
const FROM_400 = [400, 500, 600, 700];

/** Upright weights per family, and whether a true italic ships for each of them. */
export const FONT_FACES: Record<string, FontFaces> = {
  Fraunces: { weights: ALL, italic: true },
  'Playfair Display': { weights: FROM_400, italic: true },
  'DM Serif Display': { weights: [400], italic: true },
  'Cormorant Garamond': { weights: ALL, italic: true },
  'Libre Baskerville': { weights: FROM_400, italic: true },
  Newsreader: { weights: ALL, italic: true },
  Inter: { weights: ALL, italic: true },
  'Inter Tight': { weights: ALL, italic: true },
  'Work Sans': { weights: ALL, italic: true },
  Nunito: { weights: ALL, italic: true },
  Syne: { weights: FROM_400, italic: false },
  'Bebas Neue': { weights: [400], italic: false },
  Caveat: { weights: FROM_400, italic: false },
};

export const WEIGHT_NAMES: Record<number, string> = { 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semibold', 700: 'Bold' };

const facesOf = (font: string): FontFaces => FONT_FACES[font] ?? { weights: [400], italic: false };

/** The closest face the font really has, so the PDF never needs a synthesized weight or slant. */
export function faceFor(font: string, weight: number, italic: boolean): { weight: number; italic: boolean } {
  const f = facesOf(font);
  const w = f.weights.reduce((best, c) => (Math.abs(c - weight) < Math.abs(best - weight) ? c : best), f.weights[0]);
  return { weight: w, italic: italic && f.italic };
}

export const hasWeight = (font: string, w: number) => facesOf(font).weights.includes(w);
export const hasItalic = (font: string) => facesOf(font).italic;

// ---------------------------------------------------------------------------
// Snapping
// ---------------------------------------------------------------------------

/** Pull distance, in millimetres. */
export const SNAP_MM = 2;

export interface SnapGuide { axis: 'x' | 'y'; mm: number }

/**
 * Snaps a layer's box (top-left `pos`, as panel fractions) to the panel's centre lines and safe-zone edges:
 * any of its left/centre/right edges to any of those lines within SNAP_MM, likewise vertically when its
 * height is known. Always clamps the box inside the panel, so it can never be dragged onto the spine.
 */
export function snapMove(
  pos: { x: number; y: number },
  size: { w: number; hMm: number },
  panel: { w: number; h: number },
  safeMm: number,
  disabled: boolean,
): { x: number; y: number; guides: SnapGuide[] } {
  const hFrac = Math.min(1, Math.max(size.hMm, 0) / panel.h);
  let x = Math.min(Math.max(pos.x, 0), Math.max(0, 1 - size.w));
  let y = Math.min(Math.max(pos.y, 0), Math.max(0, 1 - hFrac));
  const guides: SnapGuide[] = [];
  if (!disabled) {
    const axis = (start: number, len: number, extent: number, a: 'x' | 'y'): number => {
      const lines = [safeMm, extent / 2, extent - safeMm];
      const edges = len > 0 ? [0, len / 2, len] : [0];
      let best: { d: number; to: number; line: number } | null = null;
      for (const e of edges) {
        for (const line of lines) {
          const d = Math.abs(start + e - line);
          if (d <= SNAP_MM && (!best || d < best.d)) best = { d, to: line - e, line };
        }
      }
      if (!best) return start;
      guides.push({ axis: a, mm: best.line });
      return best.to;
    };
    const wMm = size.w * panel.w;
    x = axis(x * panel.w, wMm, panel.w, 'x') / panel.w;
    y = axis(y * panel.h, size.hMm, panel.h, 'y') / panel.h;
  }
  return { x, y, guides };
}

// ---------------------------------------------------------------------------
// Colour sampling
// ---------------------------------------------------------------------------

const hex = (r: number, g: number, b: number) =>
  `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase()}`;

const rgbOf = (h: string): [number, number, number] => {
  const s = h.replace('#', '');
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)) as [number, number, number];
};

/** Average colour of each cell of an n×n grid over RGBA pixels, row by row. */
export function gridAverages(data: Uint8ClampedArray, w: number, h: number, n = 3): string[] {
  const out: string[] = [];
  for (let gy = 0; gy < n; gy++) {
    for (let gx = 0; gx < n; gx++) {
      const x0 = Math.floor((gx * w) / n); const x1 = Math.floor(((gx + 1) * w) / n);
      const y0 = Math.floor((gy * h) / n); const y1 = Math.floor(((gy + 1) * h) / n);
      let r = 0; let g = 0; let b = 0; let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * w + x) * 4;
          r += data[i]; g += data[i + 1]; b += data[i + 2]; count++;
        }
      }
      out.push(count ? hex(r / count, g / count, b / count) : '#000000');
    }
  }
  return out;
}

/** Perceptual-ish distance ("redmean"), good enough to tell swatches apart. */
function distance(a: string, b: string): number {
  const [r1, g1, b1] = rgbOf(a); const [r2, g2, b2] = rgbOf(b);
  const rm = (r1 + r2) / 2;
  return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2);
}

/**
 * The `k` most distinct colours: start from the one furthest from the average, then repeatedly add the
 * colour furthest from everything already chosen.
 */
export function pickDistinct(colors: string[], k = 5): string[] {
  const pool = [...new Set(colors.map((c) => c.toUpperCase()))];
  if (pool.length <= k) return pool;
  const mean = pool.map(rgbOf).reduce((s, c) => s.map((v, i) => v + c[i] / pool.length) as [number, number, number], [0, 0, 0]);
  const m = hex(...mean);
  const chosen = [pool.reduce((best, c) => (distance(c, m) > distance(best, m) ? c : best), pool[0])];
  while (chosen.length < k) {
    let best = ''; let bestD = -1;
    for (const c of pool) {
      if (chosen.includes(c)) continue;
      const d = Math.min(...chosen.map((x) => distance(c, x)));
      if (d > bestD) { bestD = d; best = c; }
    }
    chosen.push(best);
  }
  return chosen;
}

/**
 * Where a point of a box falls on a photo drawn there by CroppedPhoto (object-fit cover on the focal point,
 * then scaled by the zoom about that same point), as fractions of the image.
 */
export function imageFractionAt(
  px: number, py: number, box: { w: number; h: number }, aspect: number, crop: Crop,
): { u: number; v: number } {
  const scale = Math.max(box.w / aspect, box.h);
  const dw = scale * aspect; const dh = scale;
  const ox = (box.w - dw) * crop.focalX; const oy = (box.h - dh) * crop.focalY;
  const cx = box.w * crop.focalX; const cy = box.h * crop.focalY;
  const qx = cx + (px - cx) / crop.zoom; const qy = cy + (py - cy) / crop.zoom;
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  return { u: clamp((qx - ox) / dw), v: clamp((qy - oy) / dh) };
}

/** The 3×3 cell under an image fraction. */
export const cellAt = (u: number, v: number, n = 3) => Math.min(n - 1, Math.floor(v * n)) * n + Math.min(n - 1, Math.floor(u * n));

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** What a template is filled with: the words now on the cover, and the photos it already uses first. */
export function templateContext(book: Book): CoverTemplateContext {
  const text = (role: TextLayer['role']) => book.cover.textLayers.find((l) => l.role === role)?.text ?? '';
  const bg = book.cover.background;
  const coverPhotos: PhotoId[] = [
    ...(bg.kind === 'photo' ? [bg.photoId] : bg.kind === 'collage' ? bg.photoIds : []),
    ...(book.cover.inset ? [book.cover.inset.photoId] : []),
  ];
  const pagePhotos = book.pages.flatMap((p) => p.slots.flatMap((s) => (s.photoId ? [s.photoId] : [])));
  const dateline = text('dateline');
  return {
    title: text('title') || book.name,
    subtitle: text('subtitle'),
    dateline: dateline || null,
    photoIds: [...new Set([...coverPhotos, ...pagePhotos, ...book.unused])],
    themeId: book.themeId,
  };
}

/**
 * "Keep my text": each new template layer keeps the current layer of the same role's id, words, visibility
 * and typography (font, weight, italic, size, letter spacing, line height, case). Everything that depends on
 * the background (colour, band, shadow, outline) and the position and width come from the new template, so
 * light type made for a photo never lands on paper. Added (custom) layers stay as they are.
 */
export function keepTextLayers(current: TextLayer[], fresh: TextLayer[]): TextLayer[] {
  const kept = fresh.map((f): TextLayer => {
    const c = current.find((l) => l.role === f.role);
    if (!c) return f;
    const { font, weight, italic, sizePt, letterSpacingEm, lineHeight, textCase } = c.style;
    return {
      ...f, id: c.id, text: c.text, visible: c.visible,
      style: { ...f.style, font, weight, italic, sizePt, letterSpacingEm, lineHeight, textCase },
    };
  });
  return [...kept, ...current.filter((l) => l.role === 'custom')];
}
