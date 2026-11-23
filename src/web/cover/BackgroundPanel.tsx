import { useEffect, useState, type ReactNode } from 'react';
import { Check, Sparkles } from 'lucide-react';
import type { Book, CoverBackground, Crop, PhotoMeta } from '@shared/book';
import { THEMES } from '@shared/themes';
import { coverSheet } from '@shared/print';
import CroppedPhoto from '@/book/CroppedPhoto';
import { COLLAGE_MAX } from '@/book/CoverView';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import CropDrag, { MAX_ZOOM, MIN_ZOOM } from '@/editor/CropDrag';
import { cn } from '@/lib/utils';
import { Segmented, Swatches } from './TextLayerPanel';

export type BackgroundKind = CoverBackground['kind'];

const TABS: { kind: BackgroundKind; label: string }[] = [
  { kind: 'photo', label: 'Photo' },
  { kind: 'art', label: 'AI artwork' },
  { kind: 'color', label: 'Colour' },
  { kind: 'collage', label: 'Collage' },
];

export const COLLAGE_MIN = 3;
const CENTER: Crop = { focalX: 0.5, focalY: 0.5, zoom: 1 };

export interface BackgroundPanelProps {
  book: Book;
  /** Every photo in the project, in upload order. */
  photos: PhotoMeta[];
  thumb: (photoId: string) => string;
  /** The live crop while dragging the cover photo (null when done). */
  cropPreview: Crop | null;
  onCropPreview: (crop: Crop | null) => void;
  /** One undo step. */
  onSet: (bg: CoverBackground) => void;
  /** The AI artwork panel (Task 15). Without it the tab shows a placeholder. */
  artPanel?: ReactNode;
}

/** The cover's ground: a photo (with crop), AI artwork, a colour or cloth, or a collage of 3–6 photos. */
export default function BackgroundPanel({ book, photos, thumb, cropPreview, onCropPreview, onSet, artPanel }: BackgroundPanelProps) {
  const bg = book.cover.background;
  const [tab, setTab] = useState<BackgroundKind>(bg.kind);
  // A template switch (or undo) that changes the kind brings its tab forward.
  useEffect(() => { setTab(bg.kind); }, [bg.kind]);

  return (
    <div className="space-y-3">
      <div role="tablist" aria-label="Background" className="flex gap-0.5 rounded-md bg-muted p-0.5">
        {TABS.map((t) => (
          <button
            key={t.kind}
            type="button"
            role="tab"
            id={`bg-tab-${t.kind}`}
            aria-selected={tab === t.kind}
            aria-controls={`bg-panel-${t.kind}`}
            onClick={() => setTab(t.kind)}
            className={cn(
              'relative h-7 flex-auto whitespace-nowrap rounded-[5px] px-1.5 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
              tab === t.kind ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {t.label}
            {bg.kind === t.kind && <span aria-hidden className="absolute right-1 top-1 size-1 rounded-full bg-primary" />}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`bg-panel-${tab}`} aria-labelledby={`bg-tab-${tab}`}>
        {tab === 'photo' && (
          <PhotoTab book={book} photos={photos} thumb={thumb} cropPreview={cropPreview} onCropPreview={onCropPreview} onSet={onSet} />
        )}
        {tab === 'art' && (artPanel ?? <ArtPlaceholder />)}
        {tab === 'color' && <ColourTab book={book} onSet={onSet} />}
        {tab === 'collage' && <CollageTab book={book} photos={photos} thumb={thumb} onSet={onSet} />}
      </div>
    </div>
  );
}

function ArtPlaceholder() {
  return (
    <div className="flex items-start gap-2.5 rounded-md border border-dashed border-border p-3 text-xs leading-relaxed text-muted-foreground">
      <Sparkles className="mt-0.5 size-4 flex-none text-primary" />
      <p>AI artwork — coming in the next step.</p>
    </div>
  );
}

function PhotoGrid({
  photos, thumb, isOn, onToggle, role, label, order,
}: {
  photos: PhotoMeta[]; thumb: (id: string) => string; isOn: (id: string) => boolean; onToggle: (id: string) => void;
  role: 'radio' | 'checkbox'; label: (p: PhotoMeta) => string; order?: (id: string) => number;
}) {
  if (!photos.length) return <p className="text-xs text-muted-foreground">No photos in this book yet.</p>;
  return (
    <div role={role === 'radio' ? 'radiogroup' : 'group'} className="grid max-h-56 grid-cols-4 gap-1.5 overflow-y-auto pr-0.5">
      {photos.map((p) => {
        const on = isOn(p.id);
        const n = order?.(p.id) ?? -1;
        return (
          <button
            key={p.id}
            type="button"
            role={role}
            aria-checked={on}
            aria-label={label(p)}
            onClick={() => onToggle(p.id)}
            className={cn(
              'relative aspect-square overflow-hidden rounded-[4px] bg-muted outline-none ring-offset-1 ring-offset-card focus-visible:ring-2 focus-visible:ring-ring',
              on && 'ring-2 ring-primary',
            )}
          >
            <img src={thumb(p.id)} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
            {on && (
              <span className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] font-medium text-primary-foreground">
                {n >= 0 ? n + 1 : <Check className="size-3" />}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function PhotoTab({
  book, photos, thumb, cropPreview, onCropPreview, onSet,
}: Pick<BackgroundPanelProps, 'book' | 'photos' | 'thumb' | 'cropPreview' | 'onCropPreview' | 'onSet'>) {
  const bg = book.cover.background;
  const current = bg.kind === 'photo' ? bg : null;
  const crop = cropPreview ?? current?.crop ?? CENTER;
  const meta = current ? photos.find((p) => p.id === current.photoId) : undefined;
  // The photo runs over the front panel and its wrap (CoverView), so frame it at that shape.
  const sheet = coverSheet(book.pages.length, book.print);
  const area = { w: sheet.w - sheet.front.x, h: sheet.h };

  return (
    <div className="space-y-3">
      {current && (
        <div className="space-y-2">
          <div className="relative w-full overflow-hidden rounded-[4px] bg-muted" style={{ aspectRatio: `${area.w} / ${area.h}` }}>
            <CroppedPhoto src={thumb(current.photoId)} crop={crop} />
            <CropDrag
              crop={current.crop}
              aspect={meta ? meta.width / meta.height : null}
              label="Reframe the cover photo"
              onPreview={onCropPreview}
              onCommit={(c) => onSet({ ...current, crop: c })}
              onClick={() => {}}
            />
          </div>
          <div className="flex items-center gap-3">
            <span className="w-10 text-xs text-muted-foreground">Zoom</span>
            <Slider
              aria-label="Cover photo zoom" min={MIN_ZOOM} max={MAX_ZOOM} step={0.01} value={[crop.zoom]}
              onValueChange={([z]) => onCropPreview({ ...current.crop, zoom: z })}
              onValueCommit={([z]) => { onSet({ ...current, crop: { ...current.crop, zoom: z } }); onCropPreview(null); }}
            />
            <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{crop.zoom.toFixed(1)}×</span>
          </div>
          <p className="text-xs text-muted-foreground">Drag to reframe; scroll to zoom.</p>
        </div>
      )}
      <PhotoGrid
        photos={photos}
        thumb={thumb}
        role="radio"
        label={(p) => `Cover photo ${p.fileName}`}
        isOn={(id) => current?.photoId === id}
        onToggle={(id) => { if (current?.photoId !== id) onSet({ kind: 'photo', photoId: id, crop: { ...CENTER } }); }}
      />
    </div>
  );
}

function ColourTab({ book, onSet }: Pick<BackgroundPanelProps, 'book' | 'onSet'>) {
  const bg = book.cover.background;
  const theme = { ...THEMES[book.themeId].colors, ...book.themeOverrides };
  const current = bg.kind === 'color' ? bg : null;
  const color = current?.color ?? theme.paper;
  const texture = current ? current.texture : 'linen';
  const set = (patch: Partial<{ color: string; texture: 'linen' | 'cloth' | null }>) =>
    onSet({ kind: 'color', color, texture, ...patch });
  // A few deep book-cloth tones alongside the theme's own colours.
  const cloth = ['#1F3A4D', '#3D4A2F', '#5B2A2A', '#2E2A26', '#C9B48F'];

  return (
    <div className="space-y-3">
      <Swatches
        value={color}
        groups={[{ label: 'Theme', colors: [...new Set([theme.paper, theme.ink, theme.accent, theme.muted].map((c) => c.toUpperCase()))] }, { label: 'Cloth', colors: cloth }]}
        pickerLabel="Background colour"
        onPick={(c) => set({ color: c })}
      />
      <div className="flex items-center gap-3">
        <span className="w-14 flex-none text-[11px] text-muted-foreground">Texture</span>
        <Segmented
          label="Texture"
          className="flex-1"
          value={current ? (texture ?? 'none') : null}
          onChange={(v) => set({ texture: v === 'none' ? null : v })}
          options={[{ value: 'none', label: 'Plain' }, { value: 'linen', label: 'Linen' }, { value: 'cloth', label: 'Cloth' }]}
        />
      </div>
      {!current && <p className="text-xs text-muted-foreground">Pick a colour or texture to use a plain cover.</p>}
    </div>
  );
}

function CollageTab({ book, photos, thumb, onSet }: Pick<BackgroundPanelProps, 'book' | 'photos' | 'thumb' | 'onSet'>) {
  const bg = book.cover.background;
  const ids = bg.kind === 'collage' ? bg.photoIds.slice(0, COLLAGE_MAX) : null;
  const [note, setNote] = useState<string | null>(null);

  const start = () => {
    // Begin with the photo already on the cover, then the next few.
    const first = bg.kind === 'photo' ? [bg.photoId] : [];
    const pick = [...new Set([...first, ...photos.map((p) => p.id)])].slice(0, 4);
    onSet({ kind: 'collage', photoIds: pick });
  };

  if (!ids) {
    return (
      <div className="space-y-2">
        <p className="text-xs leading-relaxed text-muted-foreground">Tile {COLLAGE_MIN}–{COLLAGE_MAX} photos across the front.</p>
        <Button variant="outline" size="sm" className="w-full" disabled={photos.length < COLLAGE_MIN} onClick={start}>
          Use a collage
        </Button>
        {photos.length < COLLAGE_MIN && <p className="text-xs text-muted-foreground">A collage needs at least {COLLAGE_MIN} photos.</p>}
      </div>
    );
  }

  const toggle = (id: string) => {
    if (ids.includes(id)) {
      if (ids.length <= COLLAGE_MIN) { setNote(`A collage needs at least ${COLLAGE_MIN} photos.`); return; }
      onSet({ kind: 'collage', photoIds: ids.filter((x) => x !== id) });
    } else {
      if (ids.length >= COLLAGE_MAX) { setNote(`A collage holds up to ${COLLAGE_MAX} photos. Remove one first.`); return; }
      onSet({ kind: 'collage', photoIds: [...ids, id] });
    }
    setNote(null);
  };

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        {ids.length} of {COLLAGE_MAX} photos. Pick {COLLAGE_MIN}–{COLLAGE_MAX}; they fill in the order you pick them.
      </p>
      <PhotoGrid
        photos={photos} thumb={thumb} role="checkbox" label={(p) => `Collage photo ${p.fileName}`}
        isOn={(id) => ids.includes(id)} order={(id) => ids.indexOf(id)} onToggle={toggle}
      />
      {note && <p role="status" className="text-xs text-amber-800">{note}</p>}
    </div>
  );
}
