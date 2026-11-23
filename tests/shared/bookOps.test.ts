import { describe, test, expect } from 'vitest';
import {
  setSlotPhoto, setCrop, setLayout, setPageText, movePage, insertPages, deletePageSpread, giveOwnPage,
  setTheme, setCover, updateTextLayer, addTextLayer, removeTextLayer, spreads, emptySlots,
} from '../../src/shared/bookOps';
import { BookSchema, type Page } from '../../src/shared/book';
import { makeBook, makePage } from '../helpers/makeBook';

const page = (b: ReturnType<typeof makeBook>, id: string) => b.pages.find((p) => p.id === id)!;

describe('spreads / emptySlots', () => {
  test('20 pages give 11 spreads, first and last half-empty', () => {
    const b = makeBook();
    const s = spreads(b);
    expect(s).toHaveLength(11);
    expect(s[0]).toEqual([null, b.pages[0]]);
    expect(s[1]).toEqual([b.pages[1], b.pages[2]]);
    expect(s[10]).toEqual([b.pages[19], null]);
  });
  test('emptySlots lists null slots', () => {
    const b = makeBook();
    b.pages[2].slots[1].photoId = null;
    expect(emptySlots(b)).toEqual([{ pageId: 'pg3', slotIndex: 1 }]);
  });
});

describe('setSlotPhoto', () => {
  test('unused photo replaces the slot photo; displaced goes to unused', () => {
    const b = makeBook({ unused: ['u1'] });
    const n = setSlotPhoto(b, 'pg1', 0, 'u1');
    expect(n.pages[0].slots[0].photoId).toBe('u1');
    expect(n.unused).toEqual(['p1-0']);
    expect(n.pages[0].userEdited).toBe(true);
  });
  test('swapping two placed photos exchanges them', () => {
    const b = makeBook();
    const n = setSlotPhoto(b, 'pg1', 0, 'p2-1');
    expect(n.pages[0].slots[0].photoId).toBe('p2-1');
    expect(n.pages[1].slots[1].photoId).toBe('p1-0');
    expect(n.pages[1].userEdited).toBe(true);
    expect(n.unused).toEqual([]);
  });
  test('null clears the slot and sends the photo to unused', () => {
    const n = setSlotPhoto(makeBook(), 'pg1', 0, null);
    expect(n.pages[0].slots[0].photoId).toBeNull();
    expect(n.unused).toEqual(['p1-0']);
  });
  test('swapping two slots on the same page exchanges them and leaves unused alone', () => {
    const n = setSlotPhoto(makeBook({ unused: ['u9'] }), 'pg1', 1, 'p1-0');
    expect(n.pages[0].slots.map((s) => s.photoId)).toEqual(['p1-1', 'p1-0', 'p1-2', 'p1-3']);
    expect(n.unused).toEqual(['u9']);
    expect(n.pages[0].userEdited).toBe(true);
  });
  test('panorama halves are updated together from either side', () => {
    const b = makePanoBook();
    const n = setSlotPhoto(b, 'pg5', 0, 'u1');
    expect(n.pages[3].slots[0].photoId).toBe('u1');
    expect(n.pages[4].slots[0].photoId).toBe('u1');
    expect(n.unused).toEqual(['pano']);
    expect(n.pages[3].userEdited && n.pages[4].userEdited).toBe(true);
  });
});

function makePanoBook() {
  const b = makeBook({ unused: ['u1'] });
  b.pages[3] = { ...makePage(3, 'panorama'), slots: [{ photoId: 'pano', crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } }] };
  b.pages[4] = { ...makePage(4, 'panorama'), slots: [{ photoId: 'pano', crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } }], text: { continuation: 'true' } };
  return b;
}

describe('setCrop', () => {
  test('sets crop and flags page; panorama mirrors', () => {
    const crop = { focalX: 0.2, focalY: 0.8, zoom: 1.5 };
    const n = setCrop(makePanoBook(), 'pg4', 0, crop);
    expect(n.pages[3].slots[0].crop).toEqual(crop);
    expect(n.pages[4].slots[0].crop).toEqual(crop);
    expect(n.pages[3].slots[0].crop).not.toBe(n.pages[4].slots[0].crop);
    expect(setCrop(makeBook(), 'pg1', 1, crop).pages[0].userEdited).toBe(true);
  });
});

describe('setLayout', () => {
  test('four-grid to two-portrait sends 2 photos to unused', () => {
    const n = setLayout(makeBook(), 'pg1', 'two-portrait');
    expect(n.pages[0].layout).toBe('two-portrait');
    expect(n.pages[0].slots.map((s) => s.photoId)).toEqual(['p1-0', 'p1-1']);
    expect(n.unused).toEqual(['p1-2', 'p1-3']);
    expect(n.pages[0].userEdited).toBe(true);
  });
  test('more slots than photos leaves nulls', () => {
    const n = setLayout(makeBook({ layouts: ['full-bleed'] }), 'pg1', 'three-asym');
    expect(n.pages[0].slots.map((s) => s.photoId)).toEqual(['p1-0', null, null]);
  });
  test('quote layout drops all photos', () => {
    const n = setLayout(makeBook({ layouts: ['full-bleed'] }), 'pg1', 'quote');
    expect(n.pages[0].slots).toEqual([]);
    expect(n.unused).toEqual(['p1-0']);
  });
  test('panorama on page 3 (right-hand) moves to page 4 with continuation on page 5', () => {
    const b = makeBook({ layouts: ['full-bleed', 'full-bleed', 'full-bleed'] });
    const n = setLayout(b, 'pg3', 'panorama');
    expect(n.pages[3].id).toBe('pg3');
    expect(n.pages[3].layout).toBe('panorama');
    expect(n.pages[3].text.continuation).toBeUndefined();
    expect(n.pages[3].slots[0].photoId).toBe('p3-0');
    expect(n.pages[2].id).toBe('pg4');
    const right = n.pages[4];
    expect(right.layout).toBe('panorama');
    expect(right.text.continuation).toBe('true');
    expect(right.slots[0].photoId).toBe('p3-0');
    expect(n.pages).toHaveLength(20);
    expect(n.unused).toContain('p5-0');
    expect(BookSchema.safeParse(n).success).toBe(true);
  });
  test('panorama on a left page reuses the next page as continuation', () => {
    const n = setLayout(makeBook({ layouts: ['full-bleed', 'full-bleed'] }), 'pg2', 'panorama');
    expect(n.pages[1].layout).toBe('panorama');
    expect(n.pages[2].text.continuation).toBe('true');
    expect(n.pages[2].id).toBe('pg3');
  });
  test('leaving panorama turns the continuation into an empty quote page', () => {
    const n = setLayout(makePanoBook(), 'pg4', 'full-bleed');
    expect(n.pages[3].layout).toBe('full-bleed');
    expect(n.pages[4].layout).toBe('quote');
    expect(n.pages[4].slots).toEqual([]);
    expect(n.pages[4].text.continuation).toBeUndefined();
    expect(n.unused).toEqual(['u1']);
  });
});

describe('setPageText', () => {
  test('sets the field and flags the page', () => {
    const n = setPageText(makeBook(), 'pg2', 'caption', 'hi');
    expect(n.pages[1].text.caption).toBe('hi');
    expect(n.pages[1].userEdited).toBe(true);
  });
});

describe('movePage', () => {
  test('moves a single page and flags it', () => {
    const n = movePage(makeBook(), 0, 5);
    expect(n.pages[5].id).toBe('pg1');
    expect(n.pages[0].id).toBe('pg2');
    expect(n.pages[5].userEdited).toBe(true);
  });
  test('a panorama pair moves together, left on an odd 0-based index', () => {
    const n = movePage(makePanoBook(), 3, 9);
    const i = n.pages.findIndex((p) => p.id === 'pg4');
    expect(i).toBe(9);
    expect(n.pages[i + 1].id).toBe('pg5');
    expect(n.pages[i + 1].text.continuation).toBe('true');
  });
  test('moving the right half moves the pair; even target snaps to a left slot', () => {
    const n = movePage(makePanoBook(), 4, 8);
    const i = n.pages.findIndex((p) => p.id === 'pg4');
    expect(i % 2).toBe(1);
    expect(n.pages[i + 1].id).toBe('pg5');
  });
  test('a single page never lands inside a pair', () => {
    const n = movePage(makePanoBook(), 0, 3);
    const i = n.pages.findIndex((p) => p.id === 'pg4');
    expect(i % 2).toBe(1);
    expect(n.pages[i + 1].id).toBe('pg5');
  });
});

describe('insertPages', () => {
  test('odd count throws', () => {
    expect(() => insertPages(makeBook(), 2, [makePage(30)])).toThrow();
  });
  test('inserts and flags pages', () => {
    const n = insertPages(makeBook(), 2, [makePage(30), makePage(31)]);
    expect(n.pages).toHaveLength(22);
    expect(n.pages[2].id).toBe('pg31');
    expect(n.pages[3].userEdited).toBe(true);
  });
  test('refuses above 60', () => {
    expect(() => insertPages(makeBook({ pages: 60 }), 2, [makePage(30), makePage(31)])).toThrow(/maximum 60/);
  });
});

describe('deletePageSpread', () => {
  test('at 20 pages throws minimum 20', () => {
    expect(() => deletePageSpread(makeBook(), 'pg2')).toThrow(/minimum 20/);
  });
  test('removes the spread partner and returns photos to unused', () => {
    const n = deletePageSpread(makeBook({ pages: 22, layouts: ['full-bleed', 'full-bleed', 'full-bleed'] }), 'pg3');
    expect(n.pages).toHaveLength(20);
    expect(n.pages.map((p) => p.id)).not.toContain('pg2');
    expect(n.pages.map((p) => p.id)).not.toContain('pg3');
    expect(n.unused).toEqual(['p2-0', 'p3-0']);
  });
  test('page 1 pairs with page 2', () => {
    const n = deletePageSpread(makeBook({ pages: 22 }), 'pg1');
    expect(n.pages[0].id).toBe('pg3');
  });
  test('last page pairs with the one before it', () => {
    const n = deletePageSpread(makeBook({ pages: 22 }), 'pg22');
    expect(n.pages.at(-1)!.id).toBe('pg20');
  });
  test('either panorama half removes both, photo listed once', () => {
    const b = makePanoBook();
    b.pages.push(makePage(20), makePage(21));
    for (const id of ['pg4', 'pg5']) {
      const n = deletePageSpread(b, id);
      expect(n.pages).toHaveLength(20);
      expect(n.unused.filter((x) => x === 'pano')).toHaveLength(1);
    }
  });
});

describe('giveOwnPage', () => {
  test('adds a full-bleed page plus a margin-caption page filled from unused', () => {
    const b = makeBook({ unused: ['u1', 'u2'] });
    const n = giveOwnPage(b, 'u1', 'pg2');
    expect(n.pages).toHaveLength(22);
    expect(n.pages[3].layout).toBe('full-bleed');
    expect(n.pages[3].slots[0].photoId).toBe('u1');
    expect(n.pages[4].layout).toBe('margin-caption');
    expect(n.pages[4].slots[0].photoId).toBe('u2');
    expect(n.unused).toEqual([]);
    expect(n.pages[3].id).not.toBe(n.pages[4].id);
    expect(n.pages[3].userEdited && n.pages[4].userEdited).toBe(true);
    expect(emptySlots(n)).toEqual([]);
  });
  test('the new full-bleed page is the left page of its own spread', () => {
    for (const after of ['pg2', 'pg3']) {
      const n = giveOwnPage(makeBook({ unused: ['u1'] }), 'u1', after);
      const id = n.pages.find((p) => p.layout === 'full-bleed')!.id;
      const sp = spreads(n).find(([l]) => l?.id === id);
      expect(sp).toBeDefined();
      expect(sp![1]!.layout).toBe('quote');
    }
  });
  test('without another unused photo the facing page is an empty quote page', () => {
    const n = giveOwnPage(makeBook({ unused: ['u1'] }), 'u1', 'pg2');
    expect(n.pages[4].layout).toBe('quote');
    expect(n.pages[4].slots).toEqual([]);
    expect(n.pages[4].text.quote).toBe('');
    expect(n.unused).toEqual([]);
  });
  test('a placed photo is taken from its old slot and the slot is refilled from unused', () => {
    const n = giveOwnPage(makeBook({ unused: ['u1', 'u2'] }), 'p10-0', 'pg2');
    expect(n.pages[3].slots[0].photoId).toBe('p10-0');
    expect(n.pages[4].slots[0].photoId).toBe('u1'); // facing page takes the first unused
    expect(n.pages.find((p) => p.id === 'pg10')!.slots[0].photoId).toBe('u2');
    expect(n.unused).toEqual([]);
  });
  test('the vacated page is flagged userEdited, both halves for a panorama', () => {
    const n = giveOwnPage(makeBook({ unused: ['u1', 'u2'] }), 'p10-0', 'pg2');
    expect(n.pages.find((p) => p.id === 'pg10')!.userEdited).toBe(true);
    const m = giveOwnPage(makePanoBook(), 'pano', 'pg2');
    expect(m.pages.find((p) => p.id === 'pg4')!.userEdited).toBe(true);
    expect(m.pages.find((p) => p.id === 'pg5')!.userEdited).toBe(true);
  });
  test('the vacated slot stays null when no unused photo is left', () => {
    const n = giveOwnPage(makeBook({ unused: ['u1'] }), 'p10-0', 'pg2');
    expect(n.pages[4].slots[0].photoId).toBe('u1');
    expect(n.pages.find((p) => p.id === 'pg10')!.slots[0].photoId).toBeNull();
    const m = giveOwnPage(makeBook(), 'p10-0', 'pg2');
    expect(m.pages[4].layout).toBe('quote');
    expect(m.pages.find((p) => p.id === 'pg10')!.slots[0].photoId).toBeNull();
  });
  test('at 60 pages throws maximum 60', () => {
    expect(() => giveOwnPage(makeBook({ pages: 60, unused: ['u'] }), 'u', 'pg2')).toThrow(/maximum 60/);
  });
  test('never inserts inside a panorama pair', () => {
    const n = giveOwnPage(makePanoBook(), 'u1', 'pg4');
    expect(n.pages[4].id).toBe('pg5');
    expect(n.pages[5].layout).toBe('full-bleed');
  });
});

describe('theme and cover ops', () => {
  test('setTheme', () => {
    expect(setTheme(makeBook(), 'modern').themeId).toBe('modern');
  });
  test('setCover patches and flags', () => {
    const n = setCover(makeBook(), { backPhotoId: 'x' });
    expect(n.cover.backPhotoId).toBe('x');
    expect(n.cover.userEdited).toBe(true);
  });
  test('text layer ops', () => {
    const b = makeBook();
    const first = b.cover.textLayers[0];
    const u = updateTextLayer(b, first.id, { text: 'New' });
    expect(u.cover.textLayers[0].text).toBe('New');
    expect(u.cover.userEdited).toBe(true);
    const a = addTextLayer(b, { ...first, id: 'extra', role: 'custom' });
    expect(a.cover.textLayers.at(-1)!.id).toBe('extra');
    expect(a.cover.userEdited).toBe(true);
    const r = removeTextLayer(a, 'extra');
    expect(r.cover.textLayers.map((l) => l.id)).not.toContain('extra');
    expect(r.cover.userEdited).toBe(true);
  });
});

describe('purity', () => {
  test('no op mutates its input', () => {
    const mk = () => makePanoBook();
    const crop = { focalX: 0.1, focalY: 0.1, zoom: 2 };
    const ops: Array<(b: ReturnType<typeof mk>) => unknown> = [
      (b) => setSlotPhoto(b, 'pg1', 0, 'u1'),
      (b) => setSlotPhoto(b, 'pg1', 0, 'p2-1'),
      (b) => setCrop(b, 'pg4', 0, crop),
      (b) => setLayout(b, 'pg1', 'two-portrait'),
      (b) => setLayout(b, 'pg1', 'panorama'),
      (b) => setLayout(b, 'pg4', 'full-bleed'),
      (b) => setPageText(b, 'pg1', 'caption', 'x'),
      (b) => movePage(b, 3, 9),
      (b) => insertPages(b, 2, [makePage(30), makePage(31)]),
      (b) => deletePageSpread({ ...b, pages: [...b.pages, makePage(40), makePage(41)] }, 'pg4'),
      (b) => giveOwnPage(b, 'u1', 'pg2'),
      (b) => setTheme(b, 'modern'),
      (b) => setCover(b, { backPhotoId: 'x' }),
      (b) => updateTextLayer(b, b.cover.textLayers[0].id, { text: 'z' }),
      (b) => addTextLayer(b, { ...b.cover.textLayers[0], id: 'e' }),
      (b) => removeTextLayer(b, b.cover.textLayers[0].id),
    ];
    for (const op of ops) {
      const b = mk();
      const snap = structuredClone(b);
      op(b);
      expect(b).toEqual(snap);
    }
  });
  test('slot crops are not shared between pages after setLayout', () => {
    const n = setLayout(makeBook(), 'pg1', 'two-portrait');
    n.pages[0].slots[0].crop.zoom = 3;
    expect(n.pages[0].slots[1].crop.zoom).toBe(1);
  });
});

describe('panorama alignment', () => {
  const aligned = (pages: Page[]) =>
    pages.every((p, i) => !(p.layout === 'panorama' && p.text.continuation !== 'true') ||
      (i % 2 === 1 && pages[i + 1]?.text.continuation === 'true'));
  const pairCount = (pages: Page[]) => pages.filter((p) => p.text.continuation === 'true').length;

  test('moving a single page from after a pair to before it keeps the pair aligned', () => {
    const n = movePage(makePanoBook(), 6, 1);
    expect(aligned(n.pages)).toBe(true);
    expect(pairCount(n.pages)).toBe(1);
  });
  test('inserting 2 pages before a pair keeps it aligned', () => {
    const n = insertPages(makePanoBook(), 1, [makePage(30), makePage(31)]);
    expect(aligned(n.pages)).toBe(true);
    const m = insertPages(makePanoBook(), 2, [makePage(30), makePage(31)]);
    expect(aligned(m.pages)).toBe(true);
  });
  test('50 seeded random moves never misalign two panoramas', () => {
    let seed = 12345;
    const rnd = (k: number) => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % k;
    };
    let b = makePanoBook();
    b.pages[9] = { ...makePage(9, 'panorama'), text: {} };
    b.pages[10] = { ...makePage(10, 'panorama'), text: { continuation: 'true' } };
    b.pages[9].slots = [{ photoId: 'pano2', crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } }];
    b.pages[10].slots = [{ photoId: 'pano2', crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } }];
    for (let k = 0; k < 50; k++) {
      b = movePage(b, rnd(20), rnd(20));
      expect(b.pages).toHaveLength(20);
      expect(aligned(b.pages)).toBe(true);
      expect(pairCount(b.pages)).toBe(2);
    }
  });
});
