import { z } from 'zod';

export const THEME_IDS = ['film', 'modern', 'adventure', 'family'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export interface ThemeColors { paper: string; ink: string; accent: string; muted: string }
export const ThemeColorsSchema = z.object({ paper: z.string(), ink: z.string(), accent: z.string(), muted: z.string() });

export type CaptionStyle = 'italic-serif' | 'small-caps' | 'bold-sans' | 'handwritten';

export interface Theme {
  id: ThemeId;
  label: string;
  colors: ThemeColors;
  displayFont: string;
  bodyFont: string;
  /** Multiplies the print safe margin for page whitespace: >1 airier, <1 tighter. */
  marginScale: number;
  captionStyle: CaptionStyle;
}

export const THEMES: Record<ThemeId, Theme> = {
  // Warm film: cream stock, soft-contrast optical serif, sienna like a faded print border.
  film: {
    id: 'film',
    label: 'Warm film',
    colors: { paper: '#F4EEE2', ink: '#2B2620', accent: '#A4572F', muted: '#8E8273' },
    displayFont: 'Fraunces',
    bodyFont: 'Newsreader',
    marginScale: 1.15,
    captionStyle: 'italic-serif',
  },
  // Clean modern: gallery white, tight grotesk, a single vermilion accent used sparingly.
  modern: {
    id: 'modern',
    label: 'Clean modern',
    colors: { paper: '#FFFFFF', ink: '#121212', accent: '#E0482B', muted: '#8C8C8C' },
    displayFont: 'Inter Tight',
    bodyFont: 'Inter',
    marginScale: 1,
    captionStyle: 'small-caps',
  },
  // Bold adventure: condensed poster caps on bone paper with charcoal accents; tighter margins.
  adventure: {
    id: 'adventure',
    label: 'Bold adventure',
    colors: { paper: '#EFECE6', ink: '#1C1D1B', accent: '#33363A', muted: '#77746C' },
    displayFont: 'Bebas Neue',
    bodyFont: 'Work Sans',
    marginScale: 0.85,
    captionStyle: 'bold-sans',
  },
  // Soft family: blush paper, high-contrast didone titles, rounded body, handwritten captions.
  family: {
    id: 'family',
    label: 'Soft family',
    colors: { paper: '#FBF0EC', ink: '#3B2F2F', accent: '#C2766F', muted: '#A69491' },
    displayFont: 'Playfair Display',
    bodyFont: 'Nunito',
    marginScale: 1.1,
    captionStyle: 'handwritten',
  },
};

/** Handwritten face used for the 'handwritten' caption style. */
export const HANDWRITTEN_FONT = 'Caveat';

/**
 * Every font the UI may offer. Each has an `@fontsource/<kebab-name>` package installed,
 * so screen and PDF render identically with no CDN.
 */
export const BUNDLED_FONTS: string[] = [
  // display / text serifs
  'Fraunces', 'Playfair Display', 'DM Serif Display', 'Cormorant Garamond', 'Libre Baskerville', 'Newsreader',
  // sans
  'Inter', 'Inter Tight', 'Work Sans', 'Nunito', 'Syne',
  // poster
  'Bebas Neue',
  // handwritten
  HANDWRITTEN_FONT,
];

/** Fallbacks bundled for non-Latin titles and emoji; appended to every stack. */
export const FALLBACK_FONTS = ['Noto Sans Devanagari', 'Noto Color Emoji'] as const;

export function fontStack(font: string): string {
  return `'${font}', 'Noto Sans Devanagari', 'Noto Color Emoji', sans-serif`;
}
