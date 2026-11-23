import { ImagePlus, Loader2, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import type { Crop, LayoutId, Page, PhotoMeta, PrintSettings } from '@shared/book';
import { LAYOUTS, type TextField } from '@shared/layouts';
import { LOW_DPI, effectiveDpi } from '@shared/print';
import { slotSizeMm } from '@shared/validatePlan';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import LayoutPicker from './LayoutPicker';
import { MAX_ZOOM, MIN_ZOOM } from './CropDrag';

const FIELD_LABEL: Record<TextField, string> = { caption: 'Caption', title: 'Chapter title', quote: 'Quote' };

export interface PageInspectorProps {
  page: Page;
  /** The page as text is read from: the left half of a panorama for its right half. */
  textPage: Page;
  pageNumber: number;
  print: PrintSettings;
  photos: Record<string, PhotoMeta>;
  slotIndex: number | null;
  /** The crop being previewed for the selected slot, if any (live DPI). */
  previewCrop: Crop | null;
  redoing: boolean;
  confirmingRedo: boolean;
  onLayout: (id: LayoutId) => void;
  onText: (field: TextField, value: string) => void;
  onZoomPreview: (zoom: number) => void;
  onZoomCommit: (zoom: number) => void;
  onResetCrop: () => void;
  onRemovePhoto: () => void;
  onOwnPage: (photoId: string) => void;
  onRedo: (force: boolean) => void;
  onAskRedoAnyway: () => void;
  onCancelRedo: () => void;
  onDeleteSpread: () => void;
}

export const Section = ({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) => (
  <section className={cn('space-y-2.5 border-t border-border/70 px-5 py-4 first:border-t-0', className)}>
    <h3 className="font-sans text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">{title}</h3>
    {children}
  </section>
);

export default function PageInspector(p: PageInspectorProps) {
  const { page, textPage } = p;
  const layout = LAYOUTS[page.layout];
  const slot = p.slotIndex !== null ? page.slots[p.slotIndex] : undefined;
  const crop = p.previewCrop ?? slot?.crop;
  const meta = slot?.photoId ? p.photos[slot.photoId] : undefined;
  const dpi = meta && crop && p.slotIndex !== null ? Math.round(effectiveDpi(meta, slotSizeMm(page.layout, p.slotIndex, p.print), crop)) : null;
  const busy = p.redoing;

  return (
    <aside aria-label="Page" className="flex min-h-0 flex-col overflow-y-auto">
      <header className="flex items-baseline justify-between px-5 pb-1 pt-4">
        <h2 className="text-lg">Page {p.pageNumber}</h2>
        <span className="text-xs text-muted-foreground">{layout.label}{page.userEdited ? ' · edited' : ''}</span>
      </header>

      <Section title="Layout">
        <LayoutPicker value={page.layout} onChange={p.onLayout} disabled={busy} />
      </Section>

      {layout.textFields.length > 0 && (
        <Section title="Words">
          {layout.textFields.map((f) => {
            const id = `field-${f}`;
            const value = f === 'title' ? (textPage.text.title ?? textPage.chapterTitle ?? '') : (textPage.text[f] ?? '');
            return (
              <div key={f} className="space-y-1">
                <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">{FIELD_LABEL[f]}</Label>
                {f === 'title' ? (
                  <Input id={id} value={value} disabled={busy} onChange={(e) => p.onText(f, e.target.value)} />
                ) : (
                  <Textarea id={id} value={value} rows={f === 'quote' ? 4 : 2} disabled={busy} className="min-h-0 resize-none" onChange={(e) => p.onText(f, e.target.value)} />
                )}
              </div>
            );
          })}
        </Section>
      )}

      {slot && p.slotIndex !== null && (
        <Section title={`Photo ${p.slotIndex + 1}`}>
          {slot.photoId && crop ? (
            <>
              <div className="flex items-center gap-3">
                <Label htmlFor="zoom" className="w-10 text-xs font-normal text-muted-foreground">Zoom</Label>
                <Slider
                  id="zoom" aria-label="Zoom" min={MIN_ZOOM} max={MAX_ZOOM} step={0.01} value={[crop.zoom]} disabled={busy}
                  onValueChange={([z]) => p.onZoomPreview(z)} onValueCommit={([z]) => p.onZoomCommit(z)}
                />
                <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">{crop.zoom.toFixed(1)}×</span>
              </div>
              {dpi !== null && (
                <p className={cn('text-xs', dpi < LOW_DPI ? 'text-amber-800' : 'text-muted-foreground')}>
                  Prints at about <span className="tabular-nums">{dpi}</span> DPI{dpi < LOW_DPI ? ' — may look soft' : ''}.
                </p>
              )}
              <p className="text-xs leading-relaxed text-muted-foreground">Drag the photo to reframe it; scroll to zoom.</p>
              <div className="flex flex-wrap gap-1.5">
                <Button variant="outline" size="xs" onClick={p.onResetCrop} disabled={busy}><RotateCcw /> Reset</Button>
                <Button variant="outline" size="xs" onClick={() => p.onOwnPage(slot.photoId!)} disabled={busy}><ImagePlus /> Own page</Button>
                <Button variant="outline" size="xs" onClick={p.onRemovePhoto} disabled={busy}><X /> Remove</Button>
              </div>
            </>
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">Empty. Drag a photo here from Unused, or pick one there and press Enter on this slot.</p>
          )}
        </Section>
      )}

      <Section title="This page" className="mt-auto">
        {page.userEdited ? (
          <div className="space-y-2">
            <Button variant="outline" size="sm" className="w-full" disabled>
              <Sparkles /> Redo this page
            </Button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Off because you've edited this page, so the AI won't undo your work.{' '}
              {!p.confirmingRedo && (
                <button type="button" className="text-primary underline underline-offset-2 disabled:opacity-50" disabled={busy} onClick={p.onAskRedoAnyway}>
                  Redo anyway
                </button>
              )}
            </p>
          </div>
        ) : (
          <Button variant="outline" size="sm" className="w-full" disabled={busy} onClick={() => p.onRedo(false)}>
            {busy ? <Loader2 className="animate-spin" /> : <Sparkles />} {busy ? 'Redoing…' : 'Redo this page'}
          </Button>
        )}
        {p.confirmingRedo && (
          <div role="alert" className="space-y-2 rounded-md bg-amber-50 p-3 text-xs text-amber-950 ring-1 ring-amber-700/20">
            <p>Replace your edits on this page with a fresh AI layout? You can undo it afterwards.</p>
            <div className="flex gap-1.5">
              <Button size="xs" onClick={() => p.onRedo(true)}>Replace my edits</Button>
              <Button size="xs" variant="ghost" onClick={p.onCancelRedo}>Cancel</Button>
            </div>
          </div>
        )}
        <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground hover:text-destructive" disabled={busy} onClick={p.onDeleteSpread}>
          <Trash2 /> Delete spread
        </Button>
      </Section>
    </aside>
  );
}
