import { DEFAULT_PRINT } from '../../src/shared/print';
import { LAYOUTS, coverTemplate } from '../../src/shared/layouts';
import type { Book, LayoutId, Page } from '../../src/shared/book';

export interface MakeBookOpts {
  /** Interior page count (default 20). */
  pages?: number;
  /** Layout per page index (default 'four-grid' for all). Missing entries fall back to the default. */
  layouts?: LayoutId[];
  /** Photos left unplaced. */
  unused?: string[];
}

/** Page i (0-based) holds photos `p{i}-{slot}`; every slot is filled. */
export function makePage(i: number, layout: LayoutId = 'four-grid'): Page {
  return {
    id: `pg${i + 1}`,
    layout,
    slots: LAYOUTS[layout].slots.map((_, s) => ({
      photoId: `p${i + 1}-${s}`,
      crop: { focalX: 0.5, focalY: 0.5, zoom: 1 },
    })),
    text: {},
    chapterTitle: null,
    userEdited: false,
  };
}

export function makeBook(opts: MakeBookOpts = {}): Book {
  const n = opts.pages ?? 20;
  const pages = Array.from({ length: n }, (_, i) => makePage(i, opts.layouts?.[i]));
  const cover = coverTemplate('cover-typographic', {
    title: 'Test', subtitle: '', dateline: null, photoIds: [], themeId: 'film',
  });
  return {
    version: 1,
    id: 'book1',
    name: 'Test book',
    note: '',
    themeId: 'film',
    themeOverrides: {},
    cover: { ...cover, backPhotoId: null, userEdited: false },
    pages,
    unused: opts.unused ?? [],
    coverArts: [],
    print: { ...DEFAULT_PRINT },
    models: {
      understand: { provider: 'fake', model: 'fake' },
      plan: { provider: 'fake', model: 'fake' },
      art: { provider: 'fake', model: 'fake' },
    },
    provenance: {},
  };
}
