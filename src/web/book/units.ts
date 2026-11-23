import { createElement, type CSSProperties } from 'react';
import type { TextStyle } from '@shared/book';
import { fontStack } from '@shared/themes';
import { LOW_DPI } from '@shared/print';

/*
 * Every length on a page, spread or cover is a number of millimetres taken from print.ts geometry.
 * In print mode a length is written as real `mm`, so headless Chromium lays the PDF out at true size.
 * On screen it is `calc(var(--mm) * n)`, where `--mm` is set on the root to the editor's zoom,
 * so the whole page scales as one piece and stays proportionally identical to the PDF.
 */

export type RenderMode = 'screen' | 'print';
export type PhotoSize = 'thumb' | 'preview' | 'original';
export type PhotoUrl = (photoId: string, size: PhotoSize) => string;

/** On-screen pixels per millimetre when the caller doesn't choose a zoom (an 8.25 in page is ~420 px). */
export const DEFAULT_SCREEN_SCALE = 2;
export const PT_MM = 25.4 / 72;

const fmt = (n: number): string => String(Math.round(n * 1000) / 1000);

export type Mm = (n: number) => string;

const printMm: Mm = (n) => `${fmt(n)}mm`;
const screenMm: Mm = (n) => `calc(var(--mm) * ${fmt(n)})`;

/** Stable per mode, so it can sit in effect dependencies. */
export function mmFn(mode: RenderMode): Mm {
  return mode === 'print' ? printMm : screenMm;
}

/** The `--mm` custom property for a render root. */
export function mmVar(mode: RenderMode, scale = DEFAULT_SCREEN_SCALE): CSSProperties {
  return { '--mm': mode === 'print' ? '1mm' : `${fmt(scale)}px` } as CSSProperties;
}

/** Which image variant a mode draws: originals for print, thumbnails on screen. */
export function sizeFor(mode: RenderMode): PhotoSize {
  return mode === 'print' ? 'original' : 'thumb';
}

const CASE: Record<TextStyle['textCase'], CSSProperties['textTransform']> = {
  none: 'none', upper: 'uppercase', title: 'capitalize',
};

/** CSS for a text style, except font-size (shrink-to-fit owns that). */
export function textCss(s: TextStyle, mm: Mm): CSSProperties {
  const css: CSSProperties = {
    fontFamily: fontStack(s.font),
    fontWeight: s.weight,
    fontStyle: s.italic ? 'italic' : 'normal',
    fontSynthesis: 'none',
    letterSpacing: `${s.letterSpacingEm}em`,
    lineHeight: s.lineHeight,
    textTransform: CASE[s.textCase],
    color: s.color,
    textAlign: s.align,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'break-word',
    fontKerning: 'normal',
    textRendering: 'optimizeLegibility',
  };
  if (s.shadow) css.filter = softShadow(mm, [[0, 1.6, 0.38], [0.25, 0.7, 0.32]]);
  if (s.outline) {
    css.WebkitTextStroke = `${mm(s.outline.widthPt * PT_MM)} ${s.outline.color}`;
    css.paintOrder = 'stroke fill';
  }
  return css;
}

/**
 * Soft shadows as `filter: drop-shadow()`, never blurred `text-shadow`/`box-shadow`: Chromium writes those
 * into the PDF as luminosity soft masks that macOS Preview (Quartz) draws as solid grey boxes whenever
 * the shadow sits inside a clipped box. drop-shadow comes out right in every viewer.
 * Each shadow is [y offset mm, blur radius mm, opacity]; the radius converts to drop-shadow's deviation.
 */
export function softShadow(mm: Mm, shadows: [number, number, number][]): string {
  return shadows.map(([y, r, a]) => `drop-shadow(0 ${mm(y)} ${mm(r * BLUR_RADIUS_TO_SIGMA)} rgba(0,0,0,${a}))`).join(' ');
}
const BLUR_RADIUS_TO_SIGMA = 0.57735;

/** `#RRGGBB` + opacity -> rgba(). */
export function withOpacity(hex: string, opacity: number): string {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return `rgba(${r},${g},${b},${opacity})`;
}

/**
 * Editor-only warning on a slot that will print soft. Rendered only on screen; never in the PDF.
 * Chrome styling (Tailwind) is fine here: it is not page geometry.
 */
export function DpiBadge({ dpi, style }: { dpi: number; style?: CSSProperties }) {
  if (dpi >= LOW_DPI) return null;
  return createElement(
    'span',
    {
      'data-testid': 'dpi-badge',
      title: `Prints at about ${Math.round(dpi)} DPI. Below ${LOW_DPI} it may look soft: use a larger photo, a smaller slot or less zoom.`,
      className:
        'pointer-events-auto absolute z-20 inline-flex items-center gap-1 rounded-full bg-amber-100/95 px-2 py-0.5 text-[11px] font-medium text-amber-900 shadow-sm ring-1 ring-amber-700/20',
      style,
    },
    createElement('span', { 'aria-hidden': true, className: 'size-1.5 rounded-full bg-amber-600' }),
    `${Math.round(dpi)} DPI`,
  );
}
