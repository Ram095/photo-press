import type { Rect } from './print';
import type { Cover, CoverBackground, CoverInset, PhotoId, TextLayer, TextStyle } from './book';
import { THEMES, groundFor, legibleOn, type Theme, type ThemeId } from './themes';

// ---------------------------------------------------------------------------
// Interior page layouts
// ---------------------------------------------------------------------------

export const LAYOUT_IDS = [
  'full-bleed', 'hero-caption', 'two-portrait', 'two-landscape', 'three-asym', 'four-grid',
  'one-big-two-small', 'margin-caption', 'chapter-opener', 'quote', 'end-page', 'panorama',
] as const;
export type LayoutId = (typeof LAYOUT_IDS)[number];

export type TextField = 'caption' | 'title' | 'quote';

export interface SlotDef {
  /**
   * Fractions of the trim box (of the whole two-page spread when `spread` is true), drawn for a
   * right-hand page; the renderer mirrors x on left-hand pages so the white space sits on the outside.
   * With `bleed: true`, every side that touches 0 or 1 extends out to the bleed edge.
   */
  rect: Rect;
  bleed: boolean;
  prefer: 'portrait' | 'landscape' | 'any';
}

export interface LayoutDef {
  id: LayoutId;
  label: string;
  slots: SlotDef[];
  textFields: TextField[];
  /** Where each text field sits, in the same coordinates as slot rects (top-left origin). */
  textRects: Partial<Record<TextField, Rect>>;
  /** panorama: one photo across a left+right page pair. */
  spread: boolean;
  /** The page is given to a single photo (the "give this its own page" layouts). */
  fullPage: boolean;
}

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const slot = (rect: Rect, prefer: SlotDef['prefer'] = 'any', bleed = false): SlotDef => ({ rect, bleed, prefer });

/*
 * Rhythm: a ~7% outer margin (about 15 mm on 8.25 in, well inside the 6 mm safe zone), a ~4% inner
 * gap, and every multi-photo layout breaks the grid somewhere: staggered baselines, unequal columns,
 * or a single photo running off the edge. Captions get their own quiet corner instead of a centred strip.
 */
export const LAYOUTS: Record<LayoutId, LayoutDef> = {
  'full-bleed': {
    id: 'full-bleed', label: 'Full bleed',
    slots: [slot(r(0, 0, 1, 1), 'any', true)],
    textFields: [], textRects: {}, spread: false, fullPage: true,
  },
  'hero-caption': {
    id: 'hero-caption', label: 'Hero with caption',
    // Photo bleeds off top and sides; the caption sits low and left in a deep paper band.
    slots: [slot(r(0, 0, 1, 0.76), 'landscape', true)],
    textFields: ['caption'], textRects: { caption: r(0.08, 0.83, 0.56, 0.1) }, spread: false, fullPage: false,
  },
  'two-portrait': {
    id: 'two-portrait', label: 'Two portraits',
    // Staggered pair: the second drops by 14% so the eye steps down the page.
    slots: [slot(r(0.07, 0.09, 0.41, 0.62), 'portrait'), slot(r(0.52, 0.23, 0.41, 0.62), 'portrait')],
    textFields: ['caption'], textRects: { caption: r(0.07, 0.76, 0.34, 0.12) }, spread: false, fullPage: false,
  },
  'two-landscape': {
    id: 'two-landscape', label: 'Two landscapes',
    // Stacked and offset, left then right; the caption hangs under the second photo's left edge.
    slots: [slot(r(0.07, 0.07, 0.76, 0.4), 'landscape'), slot(r(0.17, 0.51, 0.76, 0.36), 'landscape')],
    textFields: ['caption'], textRects: { caption: r(0.17, 0.89, 0.5, 0.06) }, spread: false, fullPage: false,
  },
  'three-asym': {
    id: 'three-asym', label: 'Three, asymmetric',
    // Tall lead photo; two smaller ones of unequal height; caption closes the right column.
    slots: [
      slot(r(0.07, 0.07, 0.5, 0.86), 'portrait'),
      slot(r(0.61, 0.07, 0.32, 0.44), 'portrait'),
      slot(r(0.61, 0.55, 0.32, 0.24), 'landscape'),
    ],
    textFields: ['caption'], textRects: { caption: r(0.61, 0.83, 0.32, 0.1) }, spread: false, fullPage: false,
  },
  'four-grid': {
    id: 'four-grid', label: 'Four, pinwheel',
    // A pinwheel, not a 2x2: wide/narrow on top, narrow/wide below, so no gutter runs straight through.
    slots: [
      slot(r(0.07, 0.07, 0.5, 0.4), 'landscape'),
      slot(r(0.61, 0.07, 0.32, 0.4), 'portrait'),
      slot(r(0.07, 0.51, 0.32, 0.42), 'portrait'),
      slot(r(0.43, 0.51, 0.5, 0.42), 'landscape'),
    ],
    textFields: [], textRects: {}, spread: false, fullPage: false,
  },
  'one-big-two-small': {
    id: 'one-big-two-small', label: 'One big, two small',
    // Big photo bleeds off the top; two small squares sit below, leaving the caption room to breathe.
    slots: [
      slot(r(0, 0, 1, 0.6), 'landscape', true),
      slot(r(0.07, 0.65, 0.28, 0.28), 'any'),
      slot(r(0.39, 0.65, 0.28, 0.28), 'any'),
    ],
    textFields: ['caption'], textRects: { caption: r(0.72, 0.65, 0.21, 0.28) }, spread: false, fullPage: false,
  },
  'margin-caption': {
    id: 'margin-caption', label: 'Photo with margin',
    // Gallery-mat feel: wide margins, photo set slightly high, caption hanging under its left edge.
    slots: [slot(r(0.12, 0.1, 0.76, 0.66), 'any')],
    textFields: ['caption'], textRects: { caption: r(0.12, 0.81, 0.5, 0.09) }, spread: false, fullPage: true,
  },
  'chapter-opener': {
    id: 'chapter-opener', label: 'Chapter opener',
    // Tall photo bleeds off the outer edge; the chapter title hangs in the open paper on the inside.
    slots: [slot(r(0.44, 0, 0.56, 1), 'portrait', true)],
    textFields: ['title', 'caption'],
    textRects: { title: r(0.08, 0.56, 0.32, 0.22), caption: r(0.08, 0.8, 0.3, 0.1) },
    spread: false, fullPage: false,
  },
  quote: {
    id: 'quote', label: 'Quote',
    // Set left and a little below centre: a pause, not a poster.
    slots: [],
    textFields: ['quote'], textRects: { quote: r(0.14, 0.34, 0.62, 0.4) }, spread: false, fullPage: false,
  },
  'end-page': {
    id: 'end-page', label: 'End page',
    // One small photo floating in white space, a closing line beneath it.
    slots: [slot(r(0.34, 0.26, 0.32, 0.32), 'any')],
    textFields: ['caption'], textRects: { caption: r(0.25, 0.64, 0.5, 0.1) }, spread: false, fullPage: false,
  },
  panorama: {
    id: 'panorama', label: 'Panorama spread',
    // Fractions of the spread: a 3.3:1 band bleeding off both outer edges, with paper above and below.
    slots: [slot(r(0, 0.2, 1, 0.6), 'landscape', true)],
    textFields: ['caption'], textRects: { caption: r(0.54, 0.84, 0.3, 0.08) }, spread: true, fullPage: false,
  },
};

// ---------------------------------------------------------------------------
// Cover templates
// ---------------------------------------------------------------------------

export const COVER_TEMPLATE_IDS = ['cover-fullbleed', 'cover-framed', 'cover-typographic', 'cover-collage'] as const;
export type CoverTemplateId = (typeof COVER_TEMPLATE_IDS)[number];

export interface CoverTemplateContext {
  title: string;
  subtitle: string;
  dateline: string | null;
  photoIds: PhotoId[];
  themeId: ThemeId;
}

const CENTER_CROP = { focalX: 0.5, focalY: 0.5, zoom: 1 } as const;
/** A fresh centre crop per use, so no two covers share (and later mutate) one object. */
const centerCrop = () => ({ ...CENTER_CROP });
/** Small type (12pt subtitles, 9pt datelines) needs at least 4.5:1; aim a touch above. */
const SMALL_TEXT_CONTRAST = 4.6;

function style(font: string, color: string, over: Partial<TextStyle> = {}): TextStyle {
  return {
    font, sizePt: 12, weight: 400, italic: false, letterSpacingEm: 0, lineHeight: 1.2, textCase: 'none',
    color, align: 'left', shadow: false, outline: null, band: null, ...over,
  };
}

/** Per-theme title voice, layered under each template's size and placement. */
export function titleVoice(t: Theme): Partial<TextStyle> {
  switch (t.id) {
    case 'film': return { weight: 400, letterSpacingEm: -0.015, lineHeight: 1.0 };
    case 'modern': return { weight: 600, letterSpacingEm: -0.035, lineHeight: 0.95 };
    case 'adventure': return { weight: 400, letterSpacingEm: 0.03, lineHeight: 0.9, textCase: 'upper' };
    case 'family': return { weight: 500, italic: true, letterSpacingEm: -0.01, lineHeight: 1.05 };
  }
}

const datelineVoice: Partial<TextStyle> = { sizePt: 9, weight: 500, letterSpacingEm: 0.22, textCase: 'upper' };

function layer(
  id: string, role: TextLayer['role'], panel: TextLayer['panel'], text: string,
  x: number, y: number, w: number, s: TextStyle, visible = true,
): TextLayer {
  return { id, role, panel, text, x, y, w, style: s, visible };
}

/**
 * A starting arrangement of layers for the cover designer. Positions are fractions of the panel,
 * top-left of each text box. A title in the lower half of its panel sits on the layer below it and grows
 * upward to its `y` (CoverView), so long titles never collide with the subtitle. Per template:
 *  - cover-fullbleed: photo over the front panel and its wrap, light type with shadow; back and spine on paper linen.
 *  - cover-framed: cloth ground in the theme accent (deepened for contrast), a large inset photo, type centred beneath it.
 *  - cover-typographic: paper-coloured linen, type-first, a small inset photo low on the right.
 *  - cover-collage: photos tiled over the front panel, title on a paper band; back and spine on paper linen.
 * Templates that need a photo fall back to a plain colour ground when there are none.
 */
export function coverTemplate(
  id: CoverTemplateId, ctx: CoverTemplateContext,
): Pick<Cover, 'templateId' | 'background' | 'inset' | 'textLayers'> {
  const t = THEMES[ctx.themeId];
  const { paper, ink, accent } = t.colors;
  // Small type on paper must stay readable: deepen the accent and muted tones only where they fall short.
  const accentText = legibleOn(accent, paper, SMALL_TEXT_CONTRAST);
  const muted = legibleOn(t.colors.muted, paper, SMALL_TEXT_CONTRAST);
  const hasPhoto = ctx.photoIds.length > 0;
  const plain: CoverBackground = { kind: 'color', color: paper, texture: 'linen' };
  const voice = titleVoice(t);
  const dateText = ctx.dateline ?? '';
  const dateVisible = ctx.dateline !== null && ctx.dateline !== '';

  let background: CoverBackground;
  let inset: CoverInset | null = null;
  let front: TextLayer[];
  let spineColor: string;
  let backColor: string;

  // Without a photo, every template degrades to the typographic arrangement on paper.
  const effective: CoverTemplateId = hasPhoto ? id : 'cover-typographic';

  switch (effective) {
    case 'cover-fullbleed': {
      background = { kind: 'photo', photoId: ctx.photoIds[0], crop: centerCrop() };
      const light = '#FFFFFF';
      front = [
        // The title's box reaches from 0.5 down to the subtitle; it sits on the subtitle and grows upward.
        layer('title', 'title', 'front', ctx.title, 0.08, 0.5, 0.84,
          style(t.displayFont, light, { sizePt: 56, ...voice, shadow: true })),
        layer('subtitle', 'subtitle', 'front', ctx.subtitle, 0.08, 0.85, 0.7,
          style(t.bodyFont, light, { sizePt: 14, lineHeight: 1.3, shadow: true })),
        layer('dateline', 'dateline', 'front', dateText, 0.08, 0.07, 0.84,
          style(t.bodyFont, light, { ...datelineVoice, shadow: true }), dateVisible),
      ];
      // Back and spine are the paper-linen ground (see CoverView), so they take the ink.
      spineColor = ink;
      backColor = muted;
      break;
    }
    case 'cover-framed': {
      // The cloth is deepened where needed so paper-coloured small type on it reads at 4.5:1 or better.
      background = { kind: 'color', color: groundFor(paper, accent, SMALL_TEXT_CONTRAST), texture: 'cloth' };
      // A large framed photo fills the upper panel; type is centred beneath it on the cloth.
      inset = { photoId: ctx.photoIds[0], crop: centerCrop(), rect: r(0.12, 0.1, 0.76, 0.58) };
      front = [
        layer('title', 'title', 'front', ctx.title, 0.1, 0.71, 0.8,
          style(t.displayFont, paper, { sizePt: 40, ...voice, align: 'center' })),
        layer('subtitle', 'subtitle', 'front', ctx.subtitle, 0.15, 0.87, 0.7,
          style(t.bodyFont, paper, { sizePt: 12, lineHeight: 1.3, align: 'center' })),
        layer('dateline', 'dateline', 'front', dateText, 0.15, 0.05, 0.7,
          style(t.bodyFont, paper, { ...datelineVoice, align: 'center' }), dateVisible),
      ];
      spineColor = paper;
      backColor = paper;
      break;
    }
    case 'cover-typographic': {
      background = plain;
      // Big type set high and left, a small photo low on the right, the dateline pinned near the foot.
      if (hasPhoto) inset = { photoId: ctx.photoIds[0], crop: centerCrop(), rect: r(0.6, 0.64, 0.3, 0.2) };
      front = [
        layer('title', 'title', 'front', ctx.title, 0.1, 0.22, 0.78,
          style(t.displayFont, ink, { sizePt: 72, ...voice })),
        layer('subtitle', 'subtitle', 'front', ctx.subtitle, 0.1, 0.56, 0.46,
          style(t.bodyFont, accentText, { sizePt: 15, lineHeight: 1.3, italic: t.captionStyle === 'italic-serif' })),
        layer('dateline', 'dateline', 'front', dateText, 0.1, 0.88, 0.8,
          style(t.bodyFont, muted, datelineVoice), dateVisible),
      ];
      spineColor = ink;
      backColor = muted;
      break;
    }
    case 'cover-collage': {
      background = { kind: 'collage', photoIds: ctx.photoIds.slice(0, 5) };
      const band = { color: paper, opacity: 0.94 };
      front = [
        // Title sits on the subtitle (both on paper bands) so the two read as one label over the tiles.
        layer('title', 'title', 'front', ctx.title, 0.12, 0.45, 0.76,
          style(t.displayFont, ink, { sizePt: 44, ...voice, align: 'center', band })),
        layer('subtitle', 'subtitle', 'front', ctx.subtitle, 0.2, 0.62, 0.6,
          style(t.bodyFont, ink, { sizePt: 12, lineHeight: 1.3, align: 'center', band })),
        layer('dateline', 'dateline', 'front', dateText, 0.2, 0.9, 0.6,
          style(t.bodyFont, ink, { ...datelineVoice, align: 'center', band }), dateVisible),
      ];
      spineColor = ink;
      backColor = muted;
      break;
    }
  }

  const spine = layer('spine', 'spine', 'spine', ctx.title, 0, 0.5, 1,
    style(t.displayFont, spineColor, {
      sizePt: 11, weight: voice.weight ?? 400, letterSpacingEm: 0.08, textCase: voice.textCase ?? 'none',
      align: 'center', shadow: false,
    }));
  const back = layer('back', 'back', 'back', '', 0.12, 0.8, 0.76,
    style(t.bodyFont, backColor, { sizePt: 9, lineHeight: 1.45 }));

  return { templateId: id, background, inset, textLayers: [...front, spine, back] };
}
