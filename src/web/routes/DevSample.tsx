import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Book, LayoutId, Page, PhotoMeta } from '@shared/book';
import { COVER_TEMPLATE_IDS, LAYOUTS, coverTemplate, type CoverTemplateId } from '@shared/layouts';
import { THEME_IDS, type ThemeId } from '@shared/themes';
import { DEFAULT_PRINT } from '@shared/print';
import { spreads } from '@shared/bookOps';
import { getBook, listPhotos, photoUrlFor } from '@/api';
import SpreadView from '@/book/SpreadView';
import CoverView from '@/book/CoverView';
import type { PhotoSize } from '@/book/units';

/*
 * Dev-only visual check for the page, spread and cover renderers (registered only under `import.meta.env.DEV`).
 *   /dev/sample                       hand-built book of every layout on generated placeholder photos
 *   /dev/sample?project=<id>          the same layout gallery using that project's photos
 *   /dev/sample?project=<id>&as=built the project's book exactly as the planner built it
 */

const TITLES = {
  short: 'Monsoon Hills',
  long: 'The slow road through the mountains, and everything we found along the way',
  hindi: 'लद्दाख की यादें',
} as const;

const GALLERY: { layout: LayoutId; text?: Record<string, string>; chapterTitle?: string }[] = [
  { layout: 'chapter-opener', chapterTitle: 'The road north', text: { caption: 'Day one. We left before the tea stalls opened.' } },
  { layout: 'two-portrait', text: { caption: 'Mist on the switchbacks, and then none at all.' } },
  { layout: 'three-asym', text: { caption: 'The village above the river.' } },
  { layout: 'quote', text: { quote: 'Nobody remembers the drive. Everybody remembers the stop.' } },
  { layout: 'full-bleed' },
  { layout: 'panorama', text: { caption: 'The whole valley from the last bend before the pass.' } },
  { layout: 'panorama', text: { continuation: 'true' } },
  { layout: 'four-grid' },
  { layout: 'one-big-two-small', text: { caption: 'Lunch, twice, because the first one was too good.' } },
  { layout: 'two-landscape', text: { caption: 'Two rivers meet just below the bridge.' } },
  { layout: 'margin-caption', text: { caption: 'The quiet hour after rain.' } },
  { layout: 'hero-caption', text: { caption: 'Our last evening, everyone on the same wall.' } },
  { layout: 'end-page', text: { caption: 'Until the next one.' } },
  { layout: 'full-bleed' },
];

/** Generated stand-ins when no project is given: soft gradients in mixed orientations. */
function placeholderPhotos(): PhotoMeta[] {
  return Array.from({ length: 40 }, (_, i) => ({
    id: `ph${i}`, fileName: `ph${i}.svg`, width: i % 3 === 0 ? 4000 : 3000, height: i % 3 === 0 ? 3000 : 4000,
    takenAt: null, gps: null, dhash: '0',
  }));
}
function placeholderUrl(id: string): string {
  const n = Number(id.slice(2));
  const hue = (n * 47) % 360;
  const [w, h] = n % 3 === 0 ? [400, 300] : [300, 400];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},35%,62%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},30%,28%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.62}" cy="${h * 0.38}" r="${Math.min(w, h) * 0.12}" fill="hsla(${hue},60%,90%,0.7)"/></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function galleryBook(photos: PhotoMeta[], themeId: ThemeId): Book {
  const portraits = photos.filter((p) => p.height >= p.width).map((p) => p.id);
  const landscapes = photos.filter((p) => p.width > p.height).map((p) => p.id);
  const all = photos.map((p) => p.id);
  let k = 0;
  const take = (prefer: string): string => {
    const pool = prefer === 'landscape' && landscapes.length ? landscapes : prefer === 'portrait' && portraits.length ? portraits : all;
    return pool[k++ % pool.length];
  };
  const pages: Page[] = [];
  GALLERY.forEach((g, i) => {
    const def = LAYOUTS[g.layout];
    const continuation = g.text?.continuation === 'true';
    const slots = continuation
      ? [{ ...pages[i - 1].slots[0] }]
      : def.slots.map((s) => ({ photoId: take(s.prefer), crop: { focalX: 0.5, focalY: 0.5, zoom: 1 } }));
    pages.push({ id: `g${i}`, layout: g.layout, slots, text: g.text ?? {}, chapterTitle: g.chapterTitle ?? null, userEdited: false });
  });
  return {
    version: 1, id: 'sample', name: 'Sample', note: '', themeId, themeOverrides: {},
    cover: { ...coverTemplate('cover-fullbleed', { title: '', subtitle: '', dateline: null, photoIds: [], themeId }), backPhotoId: null, userEdited: false },
    pages, unused: [], coverArts: [], print: { ...DEFAULT_PRINT },
    models: { understand: { provider: 'fake', model: 'fake' }, plan: { provider: 'fake', model: 'fake' }, art: { provider: 'fake', model: 'fake' } },
    provenance: {},
  };
}

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly T[]; onChange: (v: T) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <select className="rounded-md border bg-card px-2 py-1" value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </label>
  );
}

export default function DevSample() {
  const [params] = useSearchParams();
  const project = params.get('project');
  const asBuilt = params.get('as') === 'built';
  const [photos, setPhotos] = useState<PhotoMeta[] | null>(project ? null : placeholderPhotos());
  const [built, setBuilt] = useState<Book | null>(null);
  const [themeId, setThemeId] = useState<ThemeId>('film');
  const [template, setTemplate] = useState<CoverTemplateId>('cover-fullbleed');
  const [title, setTitle] = useState<keyof typeof TITLES>('short');
  const [pageCount, setPageCount] = useState<'20' | '40' | '60'>('40');
  const [overlays, setOverlays] = useState(false);
  const [scale, setScale] = useState<'1.6' | '2.2' | '3'>('2.2');

  useEffect(() => {
    if (!project) return;
    void listPhotos(project).then(setPhotos);
    if (asBuilt) void getBook(project).then(setBuilt);
  }, [project, asBuilt]);

  const url = useMemo(
    () => (project ? photoUrlFor(project) : (id: string, _s: PhotoSize) => placeholderUrl(id)),
    [project],
  );
  const byId = useMemo(() => Object.fromEntries((photos ?? []).map((p) => [p.id, p])), [photos]);

  const book = useMemo(() => {
    if (!photos) return null;
    const base = asBuilt && built ? { ...built, themeId } : galleryBook(photos, themeId);
    const ids = photos.map((p) => p.id);
    const cover = coverTemplate(template, {
      title: TITLES[title], subtitle: 'A week in the hills with the cousins', dateline: 'August 2026', photoIds: ids.slice(0, 5), themeId,
    });
    return { ...base, cover: { ...cover, backPhotoId: ids[ids.length - 1] ?? null, userEdited: false } };
  }, [photos, built, asBuilt, themeId, template, title]);

  if (!book) return <main className="p-10 text-muted-foreground">Loading photos…</main>;

  // The spine depends on the page count: pad (for the cover only) with copies of the last page.
  const n = Number(pageCount);
  const coverBook = { ...book, pages: Array.from({ length: n }, (_, i) => book.pages[i] ?? book.pages[book.pages.length - 1]) };
  const s = Number(scale);

  return (
    <main className="mx-auto max-w-[1600px] px-6 py-8">
      <div className="sticky top-0 z-30 mb-8 flex flex-wrap items-center gap-4 rounded-xl border bg-card/95 px-4 py-3 shadow-sm backdrop-blur">
        <Select label="Theme" value={themeId} options={THEME_IDS} onChange={setThemeId} />
        <Select label="Cover" value={template} options={COVER_TEMPLATE_IDS} onChange={setTemplate} />
        <Select label="Title" value={title} options={Object.keys(TITLES) as (keyof typeof TITLES)[]} onChange={setTitle} />
        <Select label="Pages" value={pageCount} options={['20', '40', '60'] as const} onChange={setPageCount} />
        <Select label="Zoom" value={scale} options={['1.6', '2.2', '3'] as const} onChange={setScale} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={overlays} onChange={(e) => setOverlays(e.target.checked)} /> Guides
        </label>
      </div>

      <section className="mb-12 space-y-6">
        <div className="overflow-x-auto pb-4"><CoverView book={coverBook} mode="screen" part="sheet" scale={s * 0.7} overlays={overlays} photoUrl={url} /></div>
        <div className="w-max shadow-xl"><CoverView book={coverBook} mode="screen" part="front" scale={s} overlays={overlays} photoUrl={url} /></div>
      </section>

      <section className="space-y-12">
        {spreads(book).map((sp, i) => (
          <div key={i} className="w-max shadow-[0_18px_40px_-20px_rgba(60,40,20,0.45)]">
            <SpreadView book={book} spread={sp} mode="screen" scale={s} overlays={overlays} photoUrl={url} photos={byId} />
          </div>
        ))}
      </section>
    </main>
  );
}
