import type { CSSProperties, ReactNode } from 'react';
import type { Book, Page, PhotoMeta } from '@shared/book';
import { LAYOUTS, type TextField } from '@shared/layouts';
import { THEMES } from '@shared/themes';
import type { Rect } from '@shared/print';
import { effectiveDpi, interiorPageSizeMm } from '@shared/print';
import { slotSizeMm } from '@shared/validatePlan';
import CroppedPhoto from './CroppedPhoto';
import FitText from './FitText';
import { pageTextStyle } from './pageType';
import { DpiBadge, PT_MM, mmFn, mmVar, sizeFor, textCss, type Mm, type PhotoSize, type RenderMode } from './units';

export type Side = 'left' | 'right';

export interface PageViewProps {
  book: Book;
  page: Page;
  side: Side;
  mode: RenderMode;
  /** Screen pixels per millimetre (screen mode only). */
  scale?: number;
  photoUrl: (photoId: string, size: PhotoSize) => string;
  /** Overrides the image variant (the preview export uses 'preview'). */
  imageSize?: PhotoSize;
  /** Show bleed, safe-zone and gutter guides (screen mode only). */
  overlays?: boolean;
  /** Photo metadata by id, for the low-DPI badge (screen mode only). */
  photos?: Record<string, PhotoMeta>;
  /** Editor-only layer drawn over each slot (crop drag, drop target). Screen mode only; never affects geometry. */
  slotOverlay?: (page: Page, slotIndex: number) => ReactNode;
}

/** The ~7% outer margin the layout rects are drawn with. */
const LAYOUT_MARGIN = 0.07;

/**
 * Applies the theme's margin scale: interior coordinates move towards (or away from) the page centre so
 * the outer margin becomes `LAYOUT_MARGIN * marginScale`. Edges at 0 or 1 (bleeds) stay put.
 */
function remap(v: number, marginScale: number): number {
  if (v <= 0 || v >= 1) return v;
  const k = (0.5 - LAYOUT_MARGIN * marginScale) / (0.5 - LAYOUT_MARGIN);
  return 0.5 + (v - 0.5) * k;
}

interface Box { left: number; top: number; width: number; height: number }

/**
 * A layout rect (trim fractions, drawn for a right-hand page; spread fractions for panoramas) as a box
 * in mm from the top-left of this page's bleed box.
 */
function placeRect(
  rect: Rect, opts: { bleed: boolean; spread: boolean; half: Side; side: Side; trim: number; bleedMm: number; marginScale: number },
): Box {
  const { trim: T, bleedMm: B } = opts;
  const y0 = remap(rect.y, opts.marginScale);
  const y1 = remap(rect.y + rect.h, opts.marginScale);
  let x0: number; let x1: number; let offset: number; let span: number;
  if (opts.spread) {
    // Spread coordinates: this page shows its half of a 2T-wide band.
    x0 = rect.x; x1 = rect.x + rect.w; span = 2 * T; offset = opts.half === 'right' ? T : 0;
  } else {
    x0 = remap(rect.x, opts.marginScale); x1 = remap(rect.x + rect.w, opts.marginScale); span = T; offset = 0;
    if (opts.side === 'left') [x0, x1] = [1 - x1, 1 - x0]; // white space on the outside edge
  }
  let left = B + x0 * span - offset;
  let width = (x1 - x0) * span;
  let top = B + y0 * T;
  let height = (y1 - y0) * T;
  if (opts.bleed) {
    if (x0 <= 0) { left -= B; width += B; }
    if (x1 >= 1) width += B;
    if (y0 <= 0) { top -= B; height += B; }
    if (y1 >= 1) height += B;
  }
  return { left, top, width, height };
}

/**
 * Text aligns to the edge it shares with the photos: left on right-hand pages, right on mirrored
 * left-hand pages. The end page is a centred composition. Quotes always read from the left.
 */
function alignFor(layout: Page['layout'], field: TextField, mirrored: boolean): 'left' | 'right' | 'center' {
  if (layout === 'end-page') return 'center';
  if (field === 'quote') return 'left';
  return mirrored ? 'right' : 'left';
}

const isContinuation =(p: Page | undefined) => !!p && p.layout === 'panorama' && p.text.continuation === 'true';

function boxCss(b: Box, mm: Mm): CSSProperties {
  return { position: 'absolute', left: mm(b.left), top: mm(b.top), width: mm(b.width), height: mm(b.height) };
}

export default function PageView({
  book, page, side, mode, scale, photoUrl, imageSize, overlays = false, photos, slotOverlay,
}: PageViewProps) {
  const mm = mmFn(mode);
  const print = book.print;
  const T = print.trimMm;
  const B = print.bleedMm;
  const theme = THEMES[book.themeId];
  const colors = { ...theme.colors, ...book.themeOverrides };
  const layout = LAYOUTS[page.layout];
  const size = imageSize ?? sizeFor(mode);
  const screen = mode === 'screen';
  const guides = screen && overlays;
  const mirrored = !layout.spread && side === 'left';

  // A panorama's right half carries `continuation`; its caption lives on the left half.
  const half: Side = layout.spread ? (isContinuation(page) ? 'right' : 'left') : side;
  const index = book.pages.findIndex((p) => p.id === page.id);
  const textSource = layout.spread && half === 'right' ? (book.pages[index - 1] ?? page) : page;
  const place = (rect: Rect, bleed: boolean) =>
    placeRect(rect, { bleed, spread: layout.spread, half, side, trim: T, bleedMm: B, marginScale: theme.marginScale });

  const slots = layout.slots.map((def, i) => {
    const slot = page.slots[i];
    const box = place(def.rect, def.bleed);
    const meta = slot?.photoId ? photos?.[slot.photoId] : undefined;
    // A panorama is badged once, on its left half (the right half's box starts a whole trim off-page).
    const badged = screen && meta && slot && !(layout.spread && half === 'right');
    const dpi = badged ? effectiveDpi(meta, slotSizeMm(page.layout, i, print), slot.crop) : null;
    // Keep the badge inside the trim even when the slot runs into the bleed.
    const inset = (edge: boolean) => mm((edge ? B : 0) + 2.5);
    return (
      <div
        key={i}
        data-testid={`slot-${i}`}
        data-half={layout.spread ? half : undefined}
        style={{ ...boxCss(box, mm), overflow: layout.spread ? 'visible' : 'hidden', backgroundColor: slot?.photoId ? undefined : emptyTone(screen) }}
      >
        {slot?.photoId && <CroppedPhoto src={photoUrl(slot.photoId, size)} crop={slot.crop} />}
        {screen && slotOverlay?.(page, i)}
        {dpi !== null && (
          <DpiBadge dpi={dpi} style={{ left: inset(box.left <= 0), bottom: inset(box.top + box.height >= T + 2 * B - 0.001) }} />
        )}
      </div>
    );
  });

  const fields = (Object.keys(layout.textRects) as TextField[]).flatMap((field) => {
    const rect = layout.textRects[field]!;
    // On a panorama, each text box belongs to the half it starts in.
    if (layout.spread && (rect.x >= 0.5 ? 'right' : 'left') !== half) return [];
    const text = field === 'title'
      ? (textSource.text.title ?? textSource.chapterTitle ?? '')
      : (textSource.text[field] ?? '');
    if (!text.trim()) return [];
    const s = { ...pageTextStyle(field, theme, colors), align: alignFor(page.layout, field, mirrored) };
    const box = place(rect, false);
    // Titles sit on the bottom of their box (so they meet the caption); quotes and captions hang from the top.
    const ruled = field === 'title' || field === 'quote';
    return [(
      <FitText
        key={field}
        testId={`text-${field}`}
        mm={mm}
        sizeMm={s.sizePt * PT_MM}
        fitKey={`${text}|${s.font}|${box.width}`}
        bottom={field === 'title'}
        style={{ ...boxCss(box, mm), ...textCss(s, mm) }}
      >
        <div style={{ display: 'flex', flexDirection: 'column' }}>
          {ruled && (
            <span
              aria-hidden
              style={{
                display: 'block', width: mm(9), height: mm(0.45), background: colors.accent, flex: 'none',
                marginBottom: mm(field === 'title' ? 4.5 : 6), alignSelf: s.align === 'right' ? 'flex-end' : s.align === 'center' ? 'center' : 'flex-start',
              }}
            />
          )}
          <span>{text}</span>
        </div>
      </FitText>
    )];
  });

  const bleedBox = interiorPageSizeMm(print).w;
  const content = (
    <div style={{ position: 'absolute', inset: 0, backgroundColor: colors.paper }}>
      {slots}
      {fields}
    </div>
  );

  if (!screen) {
    return (
      <div
        data-testid="page-root"
        data-page-id={page.id}
        style={{ ...mmVar(mode), position: 'relative', width: mm(bleedBox), height: mm(bleedBox), overflow: 'hidden', backgroundColor: colors.paper }}
      >
        {content}
      </div>
    );
  }

  // Screen: a trim-sized window onto the bleed box. With guides on, the outer bleed shows past the trim.
  const gutterEdge: Side = side === 'left' ? 'right' : 'left';
  const out = mm(-B);
  const clip = guides
    ? `inset(${out} ${gutterEdge === 'right' ? '0' : out} ${out} ${gutterEdge === 'left' ? '0' : out})`
    : 'inset(0)';
  return (
    <div
      data-testid="page-root"
      data-page-id={page.id}
      style={{ ...mmVar(mode, scale), position: 'relative', width: mm(T), height: mm(T), clipPath: clip, flex: 'none' }}
    >
      <div style={{ position: 'absolute', left: out, top: out, width: mm(bleedBox), height: mm(bleedBox) }}>{content}</div>
      {guides && (
        <div aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
          {/* Bleed: everything past the trim is cut off. */}
          <div data-testid="bleed-guide" style={{ position: 'absolute', inset: 0, outline: `${mm(B)} solid rgba(214, 69, 65, 0.28)` }} />
          <div
            data-testid="safe-guide"
            style={{ position: 'absolute', inset: mm(print.safeMm), border: '1px dashed rgba(37, 99, 235, 0.65)' }}
          />
          <div
            data-testid="gutter-guide"
            data-edge={gutterEdge}
            style={{
              position: 'absolute', top: 0, bottom: 0, width: mm(print.gutterMm), [gutterEdge]: 0,
              background: 'repeating-linear-gradient(135deg, rgba(234,88,12,0.16) 0 4px, rgba(234,88,12,0.04) 4px 8px)',
              [gutterEdge === 'left' ? 'borderRight' : 'borderLeft']: '1px dashed rgba(234, 88, 12, 0.6)',
            }}
          />
        </div>
      )}
    </div>
  );
}

const emptyTone = (screen: boolean) => (screen ? 'rgba(120, 110, 95, 0.12)' : undefined);
