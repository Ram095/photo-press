import { test, it, expect, describe } from 'vitest';
import { existsSync } from 'node:fs';
import { LAYOUTS, LAYOUT_IDS, COVER_TEMPLATE_IDS, coverTemplate, type LayoutId } from '../../src/shared/layouts';
import { THEMES, THEME_IDS, BUNDLED_FONTS, contrastRatio, fontStack } from '../../src/shared/themes';
import { CoverSchema, LayoutIdSchema, ThemeIdSchema } from '../../src/shared/book';

const ctx = {
  title: 'Ladakh, Slowly',
  subtitle: 'Ten days above the clouds',
  dateline: 'June 2026',
  photoIds: ['p1', 'p2', 'p3', 'p4'],
  themeId: 'film' as const,
};

describe('layouts', () => {
  test('LAYOUTS has exactly the 12 ids', () => {
    const ids: LayoutId[] = ['full-bleed', 'hero-caption', 'two-portrait', 'two-landscape', 'three-asym', 'four-grid',
      'one-big-two-small', 'margin-caption', 'chapter-opener', 'quote', 'end-page', 'panorama'];
    expect(Object.keys(LAYOUTS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(LAYOUTS[id].id).toBe(id);
  });

  test('book.ts schemas derive from the same id arrays', () => {
    expect(LayoutIdSchema.options).toEqual([...LAYOUT_IDS]);
    expect(ThemeIdSchema.options).toEqual([...THEME_IDS]);
  });

  test('every slot rect is within [0,1]', () => {
    for (const l of Object.values(LAYOUTS)) for (const s of l.slots) {
      const { x, y, w, h } = s.rect;
      expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0);
      expect(w).toBeGreaterThan(0); expect(h).toBeGreaterThan(0);
      expect(x + w).toBeLessThanOrEqual(1 + 1e-9); expect(y + h).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  test('full-bleed is one bleeding slot on a full page', () => {
    const l = LAYOUTS['full-bleed'];
    expect(l.slots).toHaveLength(1); expect(l.slots[0].bleed).toBe(true); expect(l.fullPage).toBe(true);
  });

  test('margin-caption is one non-bleeding slot with a caption', () => {
    const l = LAYOUTS['margin-caption'];
    expect(l.slots).toHaveLength(1); expect(l.slots[0].bleed).toBe(false); expect(l.textFields).toContain('caption');
  });

  test('panorama spans a spread with one slot', () => {
    expect(LAYOUTS.panorama.spread).toBe(true); expect(LAYOUTS.panorama.slots).toHaveLength(1);
  });

  test('slot counts', () => {
    expect(LAYOUTS['two-portrait'].slots).toHaveLength(2);
    expect(LAYOUTS['two-landscape'].slots).toHaveLength(2);
    expect(LAYOUTS['three-asym'].slots).toHaveLength(3);
    expect(LAYOUTS['four-grid'].slots).toHaveLength(4);
    expect(LAYOUTS['one-big-two-small'].slots).toHaveLength(3);
    expect(LAYOUTS.quote.slots).toHaveLength(0);
    expect(LAYOUTS['chapter-opener'].slots).toHaveLength(1);
    expect(LAYOUTS['end-page'].slots.length).toBeLessThanOrEqual(1);
  });
});

describe('cover templates', () => {
  test('typographic uses a colour background with the title on the front', () => {
    const c = coverTemplate('cover-typographic', ctx);
    expect(c.background.kind).toBe('color');
    expect(c.textLayers.find((l) => l.role === 'title')?.panel).toBe('front');
  });

  test('every template has a spine layer with the title, a back layer, and validates', () => {
    for (const id of COVER_TEMPLATE_IDS) for (const themeId of THEME_IDS) {
      const c = coverTemplate(id, { ...ctx, themeId });
      expect(c.templateId).toBe(id);
      const spine = c.textLayers.find((l) => l.panel === 'spine');
      expect(spine?.role).toBe('spine'); expect(spine?.text).toContain(ctx.title);
      expect(c.textLayers.filter((l) => l.panel === 'back' && l.role === 'back')).toHaveLength(1);
      for (const r of ['title', 'subtitle', 'dateline'] as const)
        expect(c.textLayers.find((l) => l.role === r)?.panel).toBe('front');
      expect(new Set(c.textLayers.map((l) => l.id)).size).toBe(c.textLayers.length);
      expect(() => CoverSchema.parse({ ...c, backPhotoId: null, userEdited: false })).not.toThrow();
    }
  });

  test('null dateline gives a hidden dateline layer; no photos falls back to colour', () => {
    for (const id of COVER_TEMPLATE_IDS) {
      const c = coverTemplate(id, { ...ctx, dateline: null, photoIds: [] });
      const d = c.textLayers.find((l) => l.role === 'dateline');
      expect(d?.visible).toBe(false);
      expect(c.background.kind).toBe('color');
    }
  });

  test('typographic and framed carry the first photo as an inset; fullbleed has none', () => {
    const typo = coverTemplate('cover-typographic', ctx);
    expect(typo.background.kind).toBe('color');
    expect(typo.inset?.photoId).toBe('p1');
    const framed = coverTemplate('cover-framed', ctx);
    expect(framed.background).toMatchObject({ kind: 'color', texture: 'cloth' });
    expect(framed.inset?.photoId).toBe('p1');
    expect(framed.inset!.rect.w * framed.inset!.rect.h).toBeGreaterThan(typo.inset!.rect.w * typo.inset!.rect.h);
    for (const c of [typo, framed]) {
      const { x, y, w, h } = c.inset!.rect;
      expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0);
      expect(x + w).toBeLessThanOrEqual(1); expect(y + h).toBeLessThanOrEqual(1);
    }
    expect(coverTemplate('cover-fullbleed', ctx).inset).toBeNull();
    expect(coverTemplate('cover-collage', ctx).inset).toBeNull();
    expect(coverTemplate('cover-framed', { ...ctx, photoIds: [] }).inset).toBeNull();
  });

  test('photo templates use the photos', () => {
    expect(coverTemplate('cover-fullbleed', ctx).background).toMatchObject({ kind: 'photo', photoId: 'p1' });
    expect(coverTemplate('cover-collage', ctx).background).toMatchObject({ kind: 'collage' });
  });
});

describe('themes and fonts', () => {
  test('fontStack appends Devanagari and emoji fallbacks', () => {
    const s = fontStack('Fraunces');
    expect(s).toContain('Noto Sans Devanagari');
    expect(s.endsWith("'Noto Sans Devanagari', 'Noto Color Emoji', sans-serif")).toBe(true);
    expect(s.startsWith("'Fraunces'")).toBe(true);
  });

  test("every theme's fonts are bundled", () => {
    for (const t of Object.values(THEMES)) {
      expect(BUNDLED_FONTS).toContain(t.displayFont);
      expect(BUNDLED_FONTS).toContain(t.bodyFont);
    }
  });

  test('every bundled font (and fallback) has an installed @fontsource package', () => {
    for (const f of [...BUNDLED_FONTS, 'Noto Sans Devanagari', 'Noto Color Emoji']) {
      const pkg = f.toLowerCase().replace(/ /g, '-');
      expect(existsSync(`node_modules/@fontsource/${pkg}/package.json`), pkg).toBe(true);
    }
    expect(BUNDLED_FONTS.length).toBeGreaterThanOrEqual(10);
  });

  test('THEMES has the 4 ids', () => {
    expect(Object.keys(THEMES).sort()).toEqual(['adventure', 'family', 'film', 'modern']);
  });
});

describe('cover template contrast', () => {
  it.each(THEME_IDS)('%s: small type on paper or cloth reads at 4.5:1 or better', (themeId) => {
    const ctx = { title: 'T', subtitle: 'S', dateline: 'D', photoIds: ['a'], themeId };
    const paper = THEMES[themeId].colors.paper;
    const framed = coverTemplate('cover-framed', ctx);
    const cloth = framed.background.kind === 'color' ? framed.background.color : '';
    for (const l of framed.textLayers.filter((x) => x.panel === 'front')) {
      expect(contrastRatio(l.style.color, cloth)).toBeGreaterThanOrEqual(4.5);
    }
    const typo = coverTemplate('cover-typographic', ctx);
    for (const l of typo.textLayers.filter((x) => x.role === 'subtitle' || x.role === 'dateline' || x.role === 'back')) {
      expect(contrastRatio(l.style.color, paper)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives every template its own crop object', () => {
    const ctx = { title: 'T', subtitle: '', dateline: null, photoIds: ['a'], themeId: 'film' as const };
    const a = coverTemplate('cover-fullbleed', ctx).background;
    const b = coverTemplate('cover-fullbleed', ctx).background;
    expect(a.kind === 'photo' && b.kind === 'photo' && a.crop !== b.crop).toBe(true);
  });
});
