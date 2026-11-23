import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, PhotoMeta, TextLayer } from '@shared/book';
import { coverTemplate } from '@shared/layouts';
import { BUNDLED_FONTS } from '@shared/themes';
import { coverSheet } from '@shared/print';
import { makeBook } from '../helpers/makeBook';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, suggestTitles: vi.fn() };
});
import * as api from '@/api';
import CoverDesigner from '@/cover/CoverDesigner';
import CoverView from '@/book/CoverView';
import {
  FONT_FACES, gridAverages, keepTextLayers, pickDistinct, snapMove, faceFor,
} from '@/cover/coverDesign';

const PHOTOS = ['p1-0', 'p2-0', 'p3-0', 'p4-0', 'p5-0', 'p6-0'];
const meta = (id: string): PhotoMeta => ({ id, fileName: `${id}.jpg`, width: 4000, height: 3000, takenAt: null, gps: null, dhash: '0' });
const photos = Object.fromEntries(PHOTOS.map((id) => [id, meta(id)]));

function bookWith(over: (b: Book) => void = () => {}): Book {
  const b = makeBook({ pages: 40 });
  const cover = coverTemplate('cover-fullbleed', {
    title: 'Monsoon in Kerala', subtitle: 'Backwaters and tea hills', dateline: 'June 2026', photoIds: PHOTOS, themeId: 'film',
  });
  b.cover = { ...cover, backPhotoId: null, userEdited: false };
  over(b);
  return b;
}

/** The designer wired to a tiny in-memory `apply`, recording every committed book. */
function renderDesigner(initial: Book) {
  const commits: Book[] = [];
  function Harness() {
    const ref = useRef(initial);
    const [book, setBook] = useState(initial);
    const apply = (op: (b: Book) => Book) => {
      const n = op(ref.current);
      ref.current = n;
      commits.push(n);
      setBook(n);
      return true;
    };
    return <CoverDesigner book={book} apply={apply} photos={photos} />;
  }
  render(<Harness />);
  const latest = () => commits[commits.length - 1] ?? initial;
  const layer = (role: TextLayer['role']) => latest().cover.textLayers.find((l) => l.role === role)!;
  return { commits, latest, layer };
}

const canvas = () => screen.getByTestId('cover-canvas');
const selectLayer = (name: RegExp) => userEvent.click(screen.getByRole('button', { name }));

beforeEach(() => {
  vi.resetAllMocks();
});

describe('CoverDesigner', () => {
  it('changing the title font, size and case updates the rendered title', async () => {
    renderDesigner(bookWith());
    await selectLayer(/^title layer/i);
    await userEvent.click(screen.getByRole('combobox', { name: 'Font' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Playfair Display' }));
    const size = screen.getByLabelText('Size (pt)');
    await userEvent.clear(size);
    await userEvent.type(size, '48');
    await userEvent.click(screen.getByRole('radio', { name: 'Upper case' }));

    const title = within(canvas()).getByTestId('layer-title');
    const css = getComputedStyle(title);
    expect(css.fontFamily).toContain('Playfair Display');
    expect(css.textTransform).toBe('uppercase');
    expect(title.style.fontSize).toContain(String(Math.round(((48 * 25.4) / 72) * 1000) / 1000));
  });

  it('dragging the title by +20 px moves it right in one undo step', () => {
    const { commits, layer } = renderDesigner(bookWith());
    const before = layer('title').x;
    const box = screen.getByRole('button', { name: /^title layer/i });
    fireEvent.pointerDown(box, { pointerId: 1, button: 0, clientX: 100, clientY: 100 });
    for (let x = 104; x <= 120; x += 4) fireEvent.pointerMove(box, { pointerId: 1, clientX: x, clientY: 100 });
    expect(commits).toHaveLength(0);
    fireEvent.pointerUp(box, { pointerId: 1, clientX: 120, clientY: 100 });
    expect(commits).toHaveLength(1);
    expect(layer('title').x).toBeGreaterThan(before);
    expect(layer('title').y).toBe(bookWith().cover.textLayers[0].y);
    expect(commits[0].cover.userEdited).toBe(true);
  });

  it('a title suggestion chip sets the title and subtitle', async () => {
    vi.mocked(api.suggestTitles).mockResolvedValue({
      suggestions: [
        { title: 'Green Season', subtitle: 'Kerala in the rain' },
        { title: 'Backwater Days', subtitle: 'A week on the water' },
        { title: 'Tea and Thunder', subtitle: 'Munnar, June' },
        { title: 'Slow Boats', subtitle: 'Alleppey' },
        { title: 'Rain Diaries', subtitle: 'Kerala 2026' },
      ],
    });
    const { layer } = renderDesigner(bookWith());
    await userEvent.click(screen.getByRole('button', { name: /suggest titles/i }));
    await userEvent.click(await screen.findByRole('button', { name: /backwater days/i }));
    expect(within(canvas()).getByTestId('layer-title')).toHaveTextContent('Backwater Days');
    expect(layer('subtitle').text).toBe('A week on the water');
    // The spine was showing the title, so it follows.
    expect(layer('spine').text).toBe('Backwater Days');
  });

  it('"Add text" adds a custom layer and selects it', async () => {
    const { latest } = renderDesigner(bookWith());
    await userEvent.click(screen.getByRole('button', { name: 'Add text' }));
    const custom = latest().cover.textLayers.filter((l) => l.role === 'custom');
    expect(custom).toHaveLength(1);
    expect(within(canvas()).getByTestId(`layer-${custom[0].id}`)).toBeInTheDocument();
    expect(screen.getByLabelText('Text')).toHaveValue(custom[0].text);
  });

  it('switching the background to Colour with linen renders the linen texture', async () => {
    const { latest } = renderDesigner(bookWith());
    await userEvent.click(screen.getByRole('tab', { name: 'Colour' }));
    await userEvent.click(screen.getByRole('radio', { name: 'Linen' }));
    expect(latest().cover.background).toMatchObject({ kind: 'color', texture: 'linen' });
    expect(canvas().querySelector('.cover-texture-linen')).not.toBeNull();
  });

  describe('with simulated text layout', () => {
    // jsdom does no layout. Model a line of text as (characters × 0.7 em) long, so FitText can shrink it.
    const num = (v: string) => Number(/\*\s*([\d.]+)\)/.exec(v)?.[1] ?? /([\d.]+)mm/.exec(v)?.[1] ?? 0);
    let restore: () => void;
    beforeEach(() => {
      const oh = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!;
      const ch = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get(this: HTMLElement) {
          const box = this.parentElement;
          if (!box?.dataset.testid) return 0;
          const em = num(box.style.fontSize);
          const upper = box.style.textTransform === 'uppercase' ? 1.25 : 1;
          return (this.textContent ?? '').length * 0.7 * em * upper;
        },
      });
      Object.defineProperty(Element.prototype, 'clientHeight', {
        configurable: true,
        get(this: HTMLElement) { return num(this.style?.height || this.style?.maxHeight || ''); },
      });
      restore = () => {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', oh);
        Object.defineProperty(Element.prototype, 'clientHeight', ch);
      };
    });
    afterEach(() => restore());

    it('a 70-character title keeps the spine text inside the spine panel', async () => {
      const b = bookWith();
      renderDesigner(b);
      await selectLayer(/^title layer/i);
      const long = 'A Very Long Monsoon Journey Through the Backwaters and Hills of Kerala';
      expect(long).toHaveLength(70);
      const text = screen.getByLabelText('Text');
      await userEvent.clear(text);
      await userEvent.type(text, long);

      const sheet = coverSheet(b.pages.length, b.print);
      const spine = within(canvas()).getByTestId('spine-text');
      expect(spine).toHaveTextContent(long);
      const lane = spine.parentElement!;
      expect(num(lane.style.left)).toBeCloseTo(sheet.spine.x, 2);
      expect(num(lane.style.width)).toBeCloseTo(sheet.spine.w, 2);
      expect(spine.style.whiteSpace).toBe('nowrap');
      expect(spine.style.writingMode).toBe('vertical-rl');
      // Shrunk so the whole line fits between head and tail.
      const length = long.length * 0.7 * num(spine.style.fontSize) * 1;
      expect(length).toBeLessThanOrEqual(num(spine.style.height) + 1);
      expect(num(spine.style.fontSize)).toBeLessThanOrEqual(sheet.spine.w * 0.48);
    });

    it('CoverView refits when only the text case changes', () => {
      const b = bookWith((x) => {
        const t = x.cover.textLayers.find((l) => l.role === 'title')!;
        t.text = 'Monsoon';
        t.style.textCase = 'none';
      });
      const photoUrl = (id: string) => `/img/${id}`;
      const { rerender } = render(<CoverView book={b} mode="screen" part="front" photoUrl={photoUrl} />);
      const before = num(screen.getByTestId('layer-title').style.fontSize);
      const upper = structuredClone(b);
      const t = upper.cover.textLayers.find((l) => l.role === 'title')!;
      t.style.textCase = 'upper';
      rerender(<CoverView book={upper} mode="screen" part="front" photoUrl={photoUrl} />);
      const after = num(screen.getByTestId('layer-title').style.fontSize);
      expect(after).toBeLessThan(before);
    });
  });

  it('Arrow keys nudge the selected layer by 0.5 mm, Shift by 5 mm', async () => {
    const b = bookWith();
    const { layer } = renderDesigner(b);
    await selectLayer(/^subtitle layer/i);
    const x0 = layer('subtitle').x;
    const fw = coverSheet(b.pages.length, b.print).front.w;
    fireEvent.keyDown(canvas(), { key: 'ArrowRight' });
    expect(layer('subtitle').x).toBeCloseTo(x0 + 0.5 / fw, 6);
    fireEvent.keyDown(canvas(), { key: 'ArrowRight', shiftKey: true });
    expect(layer('subtitle').x).toBeCloseTo(x0 + 5.5 / fw, 6);
  });

  it('Delete hides a built-in layer but removes a custom one', async () => {
    const { latest, layer } = renderDesigner(bookWith());
    await selectLayer(/^subtitle layer/i);
    fireEvent.keyDown(canvas(), { key: 'Delete' });
    expect(layer('subtitle')).toBeDefined();
    expect(layer('subtitle').visible).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect(latest().cover.textLayers.some((l) => l.role === 'custom')).toBe(true);
    fireEvent.keyDown(canvas(), { key: 'Delete' });
    expect(latest().cover.textLayers.some((l) => l.role === 'custom')).toBe(false);
  });

  it('switching template after editing asks inline whether to keep the text, defaulting to keep', async () => {
    const { latest, layer } = renderDesigner(bookWith());
    await selectLayer(/^title layer/i);
    const text = screen.getByLabelText('Text');
    await userEvent.clear(text);
    await userEvent.type(text, 'My own words');
    await userEvent.click(screen.getByRole('radio', { name: 'Upper case' }));
    await userEvent.click(screen.getByRole('button', { name: /typographic/i }));
    expect(screen.getByText('Keep my text?')).toBeInTheDocument();
    const keep = screen.getByRole('button', { name: 'Keep my text' });
    expect(keep).toHaveFocus();
    await userEvent.click(keep);
    expect(latest().cover.templateId).toBe('cover-typographic');
    expect(layer('title').text).toBe('My own words');
    expect(layer('title').style.textCase).toBe('upper');
    // Positions come from the new template.
    const fresh = coverTemplate('cover-typographic', {
      title: 'x', subtitle: 'y', dateline: null, photoIds: PHOTOS, themeId: 'film',
    }).textLayers.find((l) => l.role === 'title')!;
    expect([layer('title').x, layer('title').y, layer('title').w]).toEqual([fresh.x, fresh.y, fresh.w]);
  });

  it('"Keep my text" from full-bleed to typographic keeps words, font and size but takes the new colour', async () => {
    const { layer } = renderDesigner(bookWith());
    expect(layer('title').style.color).toBe('#FFFFFF');
    await selectLayer(/^title layer/i);
    const text = screen.getByLabelText('Text');
    await userEvent.clear(text);
    await userEvent.type(text, 'Rain Diaries');
    await userEvent.click(screen.getByRole('combobox', { name: 'Font' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Cormorant Garamond' }));
    const size = screen.getByLabelText('Size (pt)');
    await userEvent.clear(size);
    await userEvent.type(size, '61');
    await userEvent.click(screen.getByRole('button', { name: 'Typographic' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep my text' }));
    const fresh = coverTemplate('cover-typographic', {
      title: 'x', subtitle: 'y', dateline: null, photoIds: PHOTOS, themeId: 'film',
    }).textLayers.find((l) => l.role === 'title')!;
    expect(layer('title').text).toBe('Rain Diaries');
    expect(layer('title').style.font).toBe('Cormorant Garamond');
    expect(layer('title').style.sizePt).toBe(61);
    expect(layer('title').style.color).toBe(fresh.style.color);
    expect(layer('title').style.shadow).toBe(false);
    expect(within(canvas()).getByTestId('layer-title').style.color).not.toBe('rgb(255, 255, 255)');
  });

  it('says the spine is too narrow instead of showing a dead spine layer', () => {
    const b = bookWith();
    b.pages = b.pages.slice(0, 20);
    renderDesigner(b);
    expect(screen.getByText('Spine too narrow for text at 20 pages')).toBeInTheDocument();
  });

  it('only offers the weights and italic a font has bundled', async () => {
    renderDesigner(bookWith());
    await selectLayer(/^title layer/i);
    await userEvent.click(screen.getByRole('combobox', { name: 'Font' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Bebas Neue' }));
    expect(screen.getByRole('radio', { name: 'Bold' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: 'Regular' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Italic' })).toBeDisabled();
  });

  it('collage picks keep between 3 and 6 photos', async () => {
    const { latest } = renderDesigner(bookWith());
    await userEvent.click(screen.getByRole('tab', { name: 'Collage' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use a collage' }));
    const bg = () => latest().cover.background as { kind: string; photoIds: string[] };
    expect(bg().kind).toBe('collage');
    const n = bg().photoIds.length;
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(6);
    for (const id of PHOTOS) {
      const tile = screen.getByRole('checkbox', { name: `Collage photo ${id}.jpg` });
      if (tile.getAttribute('aria-checked') === 'false') await userEvent.click(tile);
    }
    expect(bg().photoIds).toHaveLength(6);
    for (const id of PHOTOS.slice(0, 4)) await userEvent.click(screen.getByRole('checkbox', { name: `Collage photo ${id}.jpg` }));
    expect(bg().photoIds).toHaveLength(3);
  });

  it('warns, without blocking, when the layer colour is under 3:1 against what is behind it', async () => {
    const b = bookWith();
    b.cover = { ...b.cover, ...coverTemplate('cover-typographic', { title: 'T', subtitle: 'S', dateline: null, photoIds: [], themeId: 'film' }) };
    const { layer } = renderDesigner(b);
    await selectLayer(/^subtitle layer/i);
    expect(screen.queryByText(/low contrast/i)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Theme colour #FFFFFF' }));
    expect(layer('subtitle').style.color).toBe('#FFFFFF');
    expect(screen.getByText(/low contrast here/i)).toBeInTheDocument();
  });

  it('the AI artwork option opens a placeholder', async () => {
    renderDesigner(bookWith());
    await userEvent.click(screen.getByRole('tab', { name: 'AI artwork' }));
    expect(screen.getByText(/coming in the next step/i)).toBeInTheDocument();
  });
});

describe('coverDesign helpers', () => {
  it('FONT_FACES matches what fonts.css bundles, for every offered font', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/web/fonts.css'), 'utf8');
    const files = [...css.matchAll(/@fontsource\/([a-z-]+)\/(\d+)(-italic)?\.css/g)].map((m) => `${m[1]}/${m[2]}${m[3] ?? ''}`);
    for (const font of BUNDLED_FONTS) {
      const slug = font.toLowerCase().replace(/ /g, '-');
      const face = FONT_FACES[font];
      expect(face, font).toBeDefined();
      const upright = files.filter((f) => f.startsWith(`${slug}/`) && !f.endsWith('-italic')).map((f) => Number(f.split('/')[1]));
      expect(face.weights, font).toEqual(upright.sort());
      for (const w of face.weights) expect(files.includes(`${slug}/${w}-italic`), `${font} ${w} italic`).toBe(face.italic);
    }
  });

  it('faceFor moves to the nearest bundled weight and drops italic the font lacks', () => {
    expect(faceFor('Bebas Neue', 700, true)).toEqual({ weight: 400, italic: false });
    expect(faceFor('Playfair Display', 300, true)).toEqual({ weight: 400, italic: true });
    expect(faceFor('Inter', 600, false)).toEqual({ weight: 600, italic: false });
  });

  it('gridAverages averages a 3×3 grid and pickDistinct keeps the 5 most distinct', () => {
    // 6×6 image: left third red, middle third green, right third blue.
    const w = 6; const h = 6;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const c = x < 2 ? [255, 0, 0] : x < 4 ? [0, 255, 0] : [0, 0, 255];
      data.set([...c, 255], i);
    }
    const cells = gridAverages(data, w, h, 3);
    expect(cells).toHaveLength(9);
    expect(cells.slice(0, 3)).toEqual(['#FF0000', '#00FF00', '#0000FF']);
    const five = pickDistinct(['#FF0000', '#FE0101', '#00FF00', '#0000FF', '#FFFFFF', '#000000', '#FD0202'], 5);
    expect(five).toHaveLength(5);
    expect(new Set(five)).toEqual(new Set(['#FF0000', '#00FF00', '#0000FF', '#FFFFFF', '#000000'].filter((c) => five.includes(c))));
    expect(five.filter((c) => c.startsWith('#F') && c !== '#FFFFFF')).toHaveLength(1);
  });

  it('snapMove snaps to the centre line and safe edges within 2 mm, and never leaves the panel', () => {
    const panel = { w: 200, h: 200 };
    // A 100 mm wide box whose centre is 1.5 mm right of the panel centre snaps to it.
    const c = snapMove({ x: 51.5 / 200, y: 0.5 }, { w: 0.5, hMm: 20 }, panel, 6, false);
    expect(c.x).toBeCloseTo(0.25, 6);
    expect(c.guides.some((g) => g.axis === 'x' && g.mm === 100)).toBe(true);
    // 3 mm away: no snap.
    expect(snapMove({ x: 53 / 200, y: 0.5 }, { w: 0.5, hMm: 20 }, panel, 6, false).x).toBeCloseTo(53 / 200, 6);
    // Left edge near the safe line.
    expect(snapMove({ x: 7 / 200, y: 0.3 }, { w: 0.3, hMm: 20 }, panel, 6, false).x).toBeCloseTo(6 / 200, 6);
    // Alt (disabled) keeps the raw position.
    expect(snapMove({ x: 51.5 / 200, y: 0.5 }, { w: 0.5, hMm: 20 }, panel, 6, true).x).toBeCloseTo(51.5 / 200, 6);
    // Clamped inside the panel.
    const out = snapMove({ x: 0.9, y: -0.2 }, { w: 0.5, hMm: 20 }, panel, 6, true);
    expect(out.x).toBe(0.5);
    expect(out.y).toBe(0);
  });

  it('keepTextLayers keeps text and typography by role and takes colour, effects and positions from the new template', () => {
    const ctx = { title: 'T', subtitle: 'S', dateline: null, photoIds: PHOTOS, themeId: 'film' as const };
    const current = coverTemplate('cover-fullbleed', ctx).textLayers.map((l) => (l.role === 'title' ? { ...l, text: 'Mine', style: { ...l.style, sizePt: 99 } } : l));
    const custom: TextLayer = { ...current[0], id: 'c1', role: 'custom', text: 'Extra' };
    const fresh = coverTemplate('cover-framed', ctx).textLayers;
    const out = keepTextLayers([...current, custom], fresh);
    const title = out.find((l) => l.role === 'title')!;
    const freshTitle = fresh.find((l) => l.role === 'title')!;
    expect(title.text).toBe('Mine');
    expect(title.style.sizePt).toBe(99);
    // Background-dependent styling comes from the new template.
    expect(title.style.color).toBe(freshTitle.style.color);
    expect(title.style.shadow).toBe(freshTitle.style.shadow);
    expect([title.x, title.y, title.w]).toEqual([freshTitle.x, freshTitle.y, freshTitle.w]);
    expect(out.find((l) => l.id === 'c1')?.text).toBe('Extra');
  });
});
