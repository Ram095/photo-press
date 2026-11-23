import type { TextStyle } from '@shared/book';
import type { TextField } from '@shared/layouts';
import { titleVoice } from '@shared/layouts';
import { HANDWRITTEN_FONT, type Theme, type ThemeColors } from '@shared/themes';

/*
 * Interior typography. Captions follow the theme's caption style; chapter titles borrow the cover's
 * title voice at a page scale; quotes are set in the display face as a pause between photo pages.
 * Sizes are in points, as in print.
 */

const base = (font: string, color: string): TextStyle => ({
  font, sizePt: 9, weight: 400, italic: false, letterSpacingEm: 0, lineHeight: 1.4, textCase: 'none',
  color, align: 'left', shadow: false, outline: null, band: null,
});

/** Display faces that ship a true italic (the rest are set upright rather than slanted by the browser). */
const HAS_ITALIC = new Set(['Fraunces', 'Playfair Display', 'DM Serif Display', 'Cormorant Garamond', 'Libre Baskerville', 'Newsreader']);

export function captionStyle(t: Theme, c: ThemeColors): TextStyle {
  switch (t.captionStyle) {
    case 'italic-serif':
      return { ...base(t.bodyFont, c.ink), sizePt: 9.5, italic: true, lineHeight: 1.42 };
    case 'small-caps':
      // Inter has no true small caps: small tracked capitals at a lighter colour do the same job.
      return { ...base(t.bodyFont, c.ink), sizePt: 6.8, weight: 500, letterSpacingEm: 0.13, lineHeight: 1.75, textCase: 'upper' };
    case 'bold-sans':
      return { ...base(t.bodyFont, c.ink), sizePt: 8.2, weight: 600, letterSpacingEm: 0.01, lineHeight: 1.38 };
    case 'handwritten':
      return { ...base(HANDWRITTEN_FONT, c.ink), sizePt: 14, weight: 500, lineHeight: 1.12 };
  }
}

export function chapterTitleStyle(t: Theme, c: ThemeColors): TextStyle {
  const voice = titleVoice(t);
  const sizePt = t.id === 'adventure' ? 44 : t.id === 'modern' ? 30 : 32;
  return { ...base(t.displayFont, c.ink), ...voice, sizePt, lineHeight: (voice.lineHeight ?? 1) + 0.04 };
}

export function quoteStyle(t: Theme, c: ThemeColors): TextStyle {
  switch (t.id) {
    case 'adventure':
      return { ...base(t.displayFont, c.ink), sizePt: 34, lineHeight: 1.02, letterSpacingEm: 0.01, textCase: 'upper' };
    case 'modern':
      return { ...base(t.displayFont, c.ink), sizePt: 21, weight: 300, lineHeight: 1.22, letterSpacingEm: -0.02 };
    default:
      return {
        ...base(t.displayFont, c.ink), sizePt: t.id === 'family' ? 20 : 21, weight: t.id === 'film' ? 300 : 400,
        italic: HAS_ITALIC.has(t.displayFont), lineHeight: 1.3, letterSpacingEm: -0.005,
      };
  }
}

export function pageTextStyle(field: TextField, t: Theme, c: ThemeColors): TextStyle {
  if (field === 'title') return chapterTitleStyle(t, c);
  if (field === 'quote') return quoteStyle(t, c);
  return captionStyle(t, c);
}
