import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Eye, EyeOff, Loader2, Plus, Sparkles, X } from 'lucide-react';
import type { Book, Cover, Crop, PhotoMeta, TextLayer, TextStyle } from '@shared/book';
import { addTextLayer, removeTextLayer, setCover, updateTextLayer } from '@shared/bookOps';
import { COVER_TEMPLATE_IDS, coverTemplate, type CoverTemplateId } from '@shared/layouts';
import { THEMES } from '@shared/themes';
import { coverSheet, spineTextVisible, type Rect } from '@shared/print';
import { artUrlFor, photoUrlFor, suggestTitles, thumbUrl } from '@/api';
import CoverView from '@/book/CoverView';
import type { ApplyOptions } from '@/book/useBook';
import { Button } from '@/components/ui/button';
import { Section } from '@/editor/PageInspector';
import { cn } from '@/lib/utils';
import BackgroundPanel from './BackgroundPanel';
import TextLayerPanel, { ROLE_LABEL, Segmented } from './TextLayerPanel';
import {
  cellAt, gridAverages, imageFractionAt, keepTextLayers, pickDistinct, snapMove, templateContext, type SnapGuide,
} from './coverDesign';

export interface CoverDesignerProps {
  book: Book;
  apply: (op: (b: Book) => Book, opts?: ApplyOptions) => boolean;
  /** The project's photos by id (for the photo and collage pickers). */
  photos: Record<string, PhotoMeta>;
  /** The AI artwork panel, dropped into the Background section (Task 15). */
  artPanel?: ReactNode;
}

const TEMPLATE_LABEL: Record<CoverTemplateId, string> = {
  'cover-fullbleed': 'Full-bleed photo',
  'cover-framed': 'Framed',
  'cover-typographic': 'Typographic',
  'cover-collage': 'Collage',
};

/** Keyboard nudges, in millimetres. */
const NUDGE_MM = 0.5;
const NUDGE_SHIFT_MM = 5;
/** Movement (px) before a press becomes a drag. */
const DRAG_THRESHOLD = 2;
/** Narrowest a layer may be resized to, in mm. */
const MIN_LAYER_MM = 16;
/** Px around the canvas inside the stage. */
const STAGE_PAD = 40;

type Sheet = ReturnType<typeof coverSheet>;

interface Drag {
  pointer: number;
  id: string;
  kind: 'move' | 'resize';
  sx: number; sy: number;
  start: Pick<TextLayer, 'x' | 'y' | 'w'>;
  hMm: number;
  moved: boolean;
  patch: Partial<TextLayer> | null;
}

/** Sets a layer's words. A new title carries on to the spine when the spine showed the old title. */
function withTitle(b: Book, layerId: string, text: string): Book {
  const layer = b.cover.textLayers.find((l) => l.id === layerId);
  let n = updateTextLayer(b, layerId, { text });
  const spine = b.cover.textLayers.find((l) => l.role === 'spine');
  if (layer?.role === 'title' && spine && spine.text === layer.text) n = updateTextLayer(n, spine.id, { text });
  return n;
}

function layerName(l: TextLayer, all: TextLayer[]): string {
  if (l.role !== 'custom') return ROLE_LABEL[l.role];
  const customs = all.filter((x) => x.role === 'custom');
  return `Text ${customs.indexOf(l) + 1}`;
}

/** Colours sampled from an image: 3×3 cell averages, and the 5 most distinct of them. */
interface Samples { url: string; cells: string[]; palette: string[]; aspect: number }

function useSamples(url: string | null): Samples | null {
  const [samples, setSamples] = useState<Samples | null>(null);
  useEffect(() => {
    if (!url) { setSamples(null); return; }
    let live = true;
    // Same-origin thumbnail, so the canvas stays readable.
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (!live) return;
      try {
        const size = 48;
        const canvas = document.createElement('canvas');
        canvas.width = size; canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;
        ctx.drawImage(img, 0, 0, size, size);
        const cells = gridAverages(ctx.getImageData(0, 0, size, size).data, size, size, 3);
        setSamples({ url, cells, palette: pickDistinct(cells, 5), aspect: img.naturalWidth / (img.naturalHeight || 1) });
      } catch { /* a tainted or failed canvas only loses the suggestions */ }
    };
    img.src = url;
    return () => { live = false; };
  }, [url]);
  return samples?.url === url ? samples : null;
}

/**
 * The cover designer: the whole wrap (or just the front) as large as the window allows, with every text layer
 * selectable, draggable and resizable on the canvas, a template picker and background controls on the left,
 * and the selected layer's settings on the right. Every change is one `apply`, so undo, redo and autosave
 * behave as in the page editor; a drag or resize is one step, committed on release.
 */
export default function CoverDesigner({ book, apply, photos, artPanel }: CoverDesignerProps) {
  const sheet = coverSheet(book.pages.length, book.print);
  const colors = { ...THEMES[book.themeId].colors, ...book.themeOverrides };
  const layers = book.cover.textLayers;
  const [selectedId, setSelectedId] = useState<string>(() => layers.find((l) => l.role === 'title')?.id ?? layers[0]?.id ?? '');
  const selected = layers.find((l) => l.id === selectedId) ?? layers.find((l) => l.role === 'title') ?? layers[0];
  const [part, setPart] = useState<'sheet' | 'front'>('sheet');
  const [guides, setGuides] = useState(false);
  const [draft, setDraft] = useState<{ id: string; patch: Partial<TextLayer> } | null>(null);
  const [snap, setSnap] = useState<{ panel: Rect; guides: SnapGuide[] } | null>(null);
  const [cropPreview, setCropPreview] = useState<Crop | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<CoverTemplateId | null>(null);
  const photoUrl = useMemo(() => photoUrlFor(book.id), [book.id]);
  const artUrl = useMemo(() => artUrlFor(book.id), [book.id]);
  const photoList = useMemo(() => Object.values(photos), [photos]);

  // What the canvas shows: the book plus any drag or crop in progress (neither is an undo step yet).
  const viewBook = useMemo(() => {
    let b = book;
    if (draft && b.cover.textLayers.some((l) => l.id === draft.id)) b = updateTextLayer(b, draft.id, draft.patch);
    if (cropPreview && b.cover.background.kind === 'photo') b = setCover(b, { background: { ...b.cover.background, crop: cropPreview } });
    return b;
  }, [book, draft, cropPreview]);

  // ---- colour sampling and contrast ------------------------------------------------

  const bg = book.cover.background;
  const sampleId = bg.kind === 'photo' ? bg.photoId : bg.kind === 'collage' ? bg.photoIds[0] : null;
  // Artwork is sampled from its same-origin preview, so the canvas stays readable.
  const sampleUrl = bg.kind === 'art' ? artUrl(bg.artId, 'preview') : sampleId ? thumbUrl(book.id, sampleId) : null;
  const samples = useSamples(sampleUrl);

  const [heights, setHeights] = useState<Record<string, number>>({});
  const canvasRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(2);

  /** The colour behind a layer's middle, where we can tell; null when we can't. */
  const groundUnder = (l: TextLayer): string | null => {
    const { background } = viewBook.cover;
    if (l.panel !== 'front') return background.kind === 'color' ? background.color : colors.paper;
    if (background.kind === 'color') return background.color;
    if (!samples) return null;
    const area = { w: sheet.w - sheet.front.x, h: sheet.h };
    const px = (l.x + l.w / 2) * sheet.front.w;
    const py = sheet.front.y + l.y * sheet.front.h + (heights[l.id] ?? 0) / scale / 2;
    const { u, v } = background.kind === 'photo' || background.kind === 'art'
      ? imageFractionAt(px, py, area, samples.aspect, background.kind === 'photo' ? background.crop : { focalX: 0.5, focalY: 0.5, zoom: 1 })
      : { u: px / area.w, v: py / area.h };
    return samples.cells[cellAt(u, v)] ?? null;
  };

  // ---- edits ------------------------------------------------------------------------

  const patchLayer = (id: string, patch: Partial<TextLayer>, merge?: string) => {
    if (patch.text !== undefined && Object.keys(patch).length === 1) {
      apply((b) => withTitle(b, id, patch.text!), { merge });
    } else {
      apply((b) => updateTextLayer(b, id, patch), { merge });
    }
  };
  const patchStyle = (id: string, patch: Partial<TextStyle>, merge?: string) =>
    apply((b) => {
      const l = b.cover.textLayers.find((x) => x.id === id);
      if (!l) throw new Error('That text layer no longer exists');
      return updateTextLayer(b, id, { style: { ...l.style, ...patch } });
    }, { merge });

  const addText = () => {
    const base = layers.find((l) => l.role === 'subtitle') ?? layers.find((l) => l.panel === 'front');
    const id = `custom-${crypto.randomUUID().slice(0, 8)}`;
    const layer: TextLayer = {
      id, role: 'custom', panel: 'front', text: 'Your words here', x: 0.2, y: 0.4, w: 0.6, visible: true,
      style: base ? { ...structuredClone(base.style), sizePt: Math.max(base.style.sizePt, 14), align: 'center', band: null }
        : {
          font: THEMES[book.themeId].bodyFont, sizePt: 14, weight: 400, italic: false, letterSpacingEm: 0, lineHeight: 1.3,
          textCase: 'none', color: colors.ink, align: 'center', shadow: false, outline: null, band: null,
        },
    };
    if (apply((b) => addTextLayer(b, layer))) setSelectedId(id);
  };

  /** Built-in layers are only ever hidden; added layers are removed. */
  const removeLayer = (l: TextLayer) => {
    if (l.role === 'custom') {
      if (apply((b) => removeTextLayer(b, l.id))) setSelectedId(layers.find((x) => x.role === 'title')?.id ?? '');
    } else {
      apply((b) => updateTextLayer(b, l.id, { visible: false }));
    }
  };

  const applyTemplate = (id: CoverTemplateId, keep: boolean) => {
    setPendingTemplate(null);
    apply((b) => {
      const t = coverTemplate(id, templateContext(b));
      const patch: Partial<Cover> = {
        templateId: t.templateId, background: t.background, inset: t.inset,
        textLayers: keep ? keepTextLayers(b.cover.textLayers, t.textLayers) : t.textLayers,
      };
      return setCover(b, patch);
    });
  };
  const pickTemplate = (id: CoverTemplateId) => {
    if (book.cover.userEdited) setPendingTemplate(id);
    else applyTemplate(id, false);
  };

  // ---- canvas geometry ------------------------------------------------------------------

  const stageRef = useRef<HTMLElement>(null);
  const dims = part === 'sheet' ? { w: sheet.w, h: sheet.h } : { w: sheet.front.w, h: sheet.front.h };
  const origin = part === 'sheet' ? { x: 0, y: 0 } : { x: -sheet.front.x, y: -sheet.front.y };
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth - STAGE_PAD * 2; const h = el.clientHeight - STAGE_PAD * 2 - 28;
      if (w > 0 && h > 0) setScale(Math.max(0.6, Math.min(w / dims.w, h / dims.h)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [dims.w, dims.h]);

  // Overlay boxes take their height from the rendered text (shrink-to-fit decides it).
  useLayoutEffect(() => {
    const root = canvasRef.current;
    if (!root) return;
    const read = () => {
      const next: Record<string, number> = {};
      root.querySelectorAll<HTMLElement>('[data-testid^="layer-"]').forEach((el) => {
        next[el.dataset.testid!.slice('layer-'.length)] = el.offsetHeight;
      });
      setHeights((h) => (JSON.stringify(h) === JSON.stringify(next) ? h : next));
    };
    read();
    let live = true;
    void document.fonts?.ready.then(() => { if (live) read(); });
    return () => { live = false; };
  });

  const panelRect = (l: Pick<TextLayer, 'panel'>): Rect => sheet[l.panel];

  // ---- direct manipulation ------------------------------------------------------------

  const drag = useRef<Drag | null>(null);

  const startDrag = (e: PointerEvent<HTMLElement>, l: TextLayer, kind: Drag['kind']) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedId(l.id);
    canvasRef.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {
      pointer: e.pointerId, id: l.id, kind, sx: e.clientX, sy: e.clientY,
      start: { x: l.x, y: l.y, w: l.w }, hMm: (heights[l.id] ?? 0) / scale, moved: false, patch: null,
    };
  };

  const moveDrag = (e: PointerEvent<HTMLElement>, l: TextLayer) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.sx; const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    d.moved = true;
    const p = panelRect(l);
    const free = e.altKey;
    if (d.kind === 'move') {
      const s = snapMove(
        { x: d.start.x + dx / scale / p.w, y: d.start.y + dy / scale / p.h }, { w: d.start.w, hMm: d.hMm },
        p, book.print.safeMm, free,
      );
      d.patch = { x: s.x, y: s.y };
      setSnap({ panel: p, guides: s.guides });
    } else {
      // Resize from the right edge: snap that edge to the safe line or the centre line.
      let right = (d.start.x + d.start.w) * p.w + dx / scale;
      const guidesHit: SnapGuide[] = [];
      if (!free) {
        for (const line of [p.w - book.print.safeMm, p.w / 2]) {
          if (Math.abs(right - line) <= 2) { right = line; guidesHit.push({ axis: 'x', mm: line }); break; }
        }
      }
      const w = Math.min(1 - d.start.x, Math.max(MIN_LAYER_MM / p.w, right / p.w - d.start.x));
      d.patch = { w };
      setSnap({ panel: p, guides: guidesHit });
    }
    setDraft({ id: d.id, patch: d.patch });
  };

  const endDrag = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.pointer !== e.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved && d.patch) apply((b) => updateTextLayer(b, d.id, d.patch!));
    setDraft(null);
    setSnap(null);
  };
  const cancelDrag = () => { drag.current = null; setDraft(null); setSnap(null); };

  const onCanvasKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable="true"]')) return;
    const l = selected;
    if (!l) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removeLayer(l);
      return;
    }
    const dir: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const v = dir[e.key];
    if (!v || l.panel === 'spine' || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const step = e.shiftKey ? NUDGE_SHIFT_MM : NUDGE_MM;
    const p = panelRect(l);
    const s = snapMove({ x: l.x + (v[0] * step) / p.w, y: l.y + (v[1] * step) / p.h }, { w: l.w, hMm: 0 }, p, book.print.safeMm, true);
    apply((b) => updateTextLayer(b, l.id, { x: s.x, y: s.y }), { merge: `nudge:${l.id}` });
  };

  // ---- suggestions --------------------------------------------------------------------

  const [ideas, setIdeas] = useState<{ title: string; subtitle: string }[] | null>(null);
  const [ideasBusy, setIdeasBusy] = useState(false);
  const [ideasError, setIdeasError] = useState<string | null>(null);
  const askIdeas = async () => {
    setIdeasBusy(true);
    setIdeasError(null);
    try {
      const r = await suggestTitles(book.id);
      setIdeas(r.suggestions.slice(0, 5));
    } catch (e) {
      setIdeasError(e instanceof Error ? e.message : 'Could not suggest titles');
    } finally {
      setIdeasBusy(false);
    }
  };
  const chooseIdea = (idea: { title: string; subtitle: string }) => apply((b) => {
    let n = b;
    const title = n.cover.textLayers.find((l) => l.role === 'title');
    const sub = n.cover.textLayers.find((l) => l.role === 'subtitle');
    if (title) n = withTitle(n, title.id, idea.title);
    if (sub) n = updateTextLayer(n, sub.id, { text: idea.subtitle, visible: sub.visible || !!idea.subtitle });
    return n;
  });

  // ---- render ----------------------------------------------------------------------------

  const spineOk = spineTextVisible(sheet.spine.w);
  const overlayLayers = viewBook.cover.textLayers.filter((l) => l.visible && l.text.trim() && (part === 'sheet' ? true : l.panel === 'front'));
  const px = (mm: number) => mm * scale;

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[17rem_minmax(0,1fr)_20rem]">
      {/* Left: template and background */}
      <aside aria-label="Cover layout" className="flex min-h-0 flex-col overflow-y-auto border-r border-border/70 bg-card/60">
        <Section title="Template">
          <TemplatePicker book={book} photoUrl={photoUrl} onPick={pickTemplate} />
          {pendingTemplate && (
            <div role="group" aria-label="Keep my text?" className="space-y-2 rounded-md bg-accent/60 p-3 text-xs ring-1 ring-border">
              <p className="font-medium text-foreground">Keep my text?</p>
              <p className="leading-relaxed text-muted-foreground">
                Keep your words and type styling in the {TEMPLATE_LABEL[pendingTemplate].toLowerCase()} layout, or start from the template's styling.
              </p>
              <div className="flex flex-wrap gap-1.5">
                <Button size="xs" autoFocus onClick={() => applyTemplate(pendingTemplate, true)}>Keep my text</Button>
                <Button size="xs" variant="outline" onClick={() => applyTemplate(pendingTemplate, false)}>Use the template's</Button>
                <Button size="xs" variant="ghost" onClick={() => setPendingTemplate(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </Section>
        <Section title="Background">
          <BackgroundPanel
            book={book}
            photos={photoList}
            thumb={(pid) => thumbUrl(book.id, pid)}
            cropPreview={cropPreview}
            onCropPreview={setCropPreview}
            onSet={(background) => apply((b) => setCover(b, { background }))}
            artPanel={artPanel}
          />
        </Section>
      </aside>

      {/* Centre: the canvas */}
      <main
        ref={stageRef}
        data-testid="cover-stage"
        className="relative flex min-h-0 min-w-0 flex-col items-center justify-center gap-3 overflow-auto bg-[radial-gradient(ellipse_at_center,oklch(0.935_0.02_80),oklch(0.9_0.022_75))] p-6"
      >
        <div className="flex items-center gap-2">
          <Segmented
            label="View"
            value={part}
            onChange={setPart}
            options={[{ value: 'sheet', label: 'Whole cover' }, { value: 'front', label: 'Front only' }]}
            className="w-56 bg-card/70"
          />
          <Button
            variant="ghost" size="xs" aria-pressed={guides} onClick={() => setGuides((g) => !g)}
            className={cn('h-8', guides && 'bg-card/70 text-foreground')}
            title="Trim and wrap, safe area and spine folds"
          >
            {guides ? <Eye /> : <EyeOff />} Guides
          </Button>
        </div>
        <div
          ref={canvasRef}
          data-testid="cover-canvas"
          tabIndex={0}
          aria-label="Cover canvas. Arrow keys nudge the selected text; Delete hides or removes it."
          onKeyDown={onCanvasKey}
          onPointerDown={(e) => { if (e.target === e.currentTarget) canvasRef.current?.focus(); }}
          className="relative flex-none rounded-[2px] shadow-[0_2px_4px_rgba(60,40,20,0.08),0_18px_40px_-12px_rgba(60,40,20,0.35)] outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-4"
        >
          <CoverView book={viewBook} mode="screen" part={part} scale={scale} photoUrl={photoUrl} artUrl={artUrl} overlays={guides} />
          <div className="absolute inset-0">
            {overlayLayers.map((l) => {
              const p = panelRect(l);
              const isSel = l.id === selected?.id;
              const name = layerName(l, viewBook.cover.textLayers);
              if (l.panel === 'spine') {
                if (!spineOk) return null;
                return (
                  <button
                    key={l.id}
                    type="button"
                    aria-label={`${name} layer`}
                    onClick={() => { setSelectedId(l.id); canvasRef.current?.focus({ preventScroll: true }); }}
                    className={cn('absolute rounded-[1px] outline-none hover:ring-1 hover:ring-primary/60', isSel && 'ring-2 ring-primary')}
                    style={{ left: px(origin.x + p.x), top: px(origin.y + p.y), width: px(p.w), height: px(p.h) }}
                  />
                );
              }
              const h = Math.max(heights[l.id] ?? 0, 18);
              return (
                <div
                  key={l.id}
                  role="button"
                  tabIndex={-1}
                  aria-label={`${name} layer`}
                  aria-pressed={isSel}
                  onPointerDown={(e) => startDrag(e, l, 'move')}
                  onPointerMove={(e) => moveDrag(e, l)}
                  onPointerUp={endDrag}
                  onPointerCancel={cancelDrag}
                  className={cn(
                    'group absolute cursor-move touch-none rounded-[2px] outline-none',
                    isSel ? 'ring-[1.5px] ring-primary' : 'hover:ring-1 hover:ring-primary/50',
                  )}
                  style={{ left: px(origin.x + p.x + l.x * p.w), top: px(origin.y + p.y + l.y * p.h), width: px(l.w * p.w), height: h }}
                >
                  {isSel && (
                    <div
                      role="presentation"
                      title="Drag to change the width"
                      onPointerDown={(e) => startDrag(e, l, 'resize')}
                      onPointerMove={(e) => moveDrag(e, l)}
                      onPointerUp={endDrag}
                      onPointerCancel={cancelDrag}
                      data-testid="resize-handle"
                      className="absolute -right-[5px] top-1/2 h-6 w-2.5 -translate-y-1/2 cursor-ew-resize rounded-full border border-primary bg-card shadow-sm"
                    />
                  )}
                </div>
              );
            })}
            {snap?.guides.map((g) => (
              <div
                key={`${g.axis}${g.mm}`}
                aria-hidden
                className="pointer-events-none absolute bg-fuchsia-500"
                style={g.axis === 'x'
                  ? { left: px(origin.x + snap.panel.x + g.mm), top: px(origin.y + snap.panel.y), width: 1, height: px(snap.panel.h) }
                  : { top: px(origin.y + snap.panel.y + g.mm), left: px(origin.x + snap.panel.x), height: 1, width: px(snap.panel.w) }}
              />
            ))}
          </div>
        </div>
        {guides && (
          <ul aria-label="Guide colours" className="flex flex-none flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
            <li className="flex items-center gap-1.5"><span className="h-2 w-3 rounded-[1px] bg-[rgba(214,69,65,0.35)]" /> Wraps round the board</li>
            <li className="flex items-center gap-1.5"><span className="h-0 w-3 border-t border-dashed border-blue-600" /> Keep text inside</li>
            <li className="flex items-center gap-1.5"><span className="h-0 w-3 border-t border-dashed border-orange-600" /> Spine folds</li>
          </ul>
        )}
      </main>

      {/* Right: words, layers, selected layer */}
      <aside aria-label="Cover text" className="flex min-h-0 flex-col overflow-y-auto border-l border-border/70 bg-card/60">
        <Section title="Title ideas">
          <Button variant="outline" size="sm" className="w-full" disabled={ideasBusy} onClick={() => void askIdeas()}>
            {ideasBusy ? <Loader2 className="animate-spin" /> : <Sparkles />} Suggest titles
          </Button>
          {ideasError && <p role="alert" className="text-xs text-destructive">{ideasError}</p>}
          {ideas && (
            <div className="flex flex-wrap gap-1.5">
              {ideas.map((idea, i) => (
                <button
                  key={`${idea.title}${i}`}
                  type="button"
                  onClick={() => chooseIdea(idea)}
                  className="max-w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-left transition-colors outline-none hover:border-primary/60 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="block text-sm leading-tight text-foreground">{idea.title}</span>
                  {idea.subtitle && <span className="block text-[11px] leading-tight text-muted-foreground">{idea.subtitle}</span>}
                </button>
              ))}
              <button type="button" aria-label="Close suggestions" onClick={() => setIdeas(null)} className="rounded p-1 text-muted-foreground hover:text-foreground">
                <X className="size-3.5" />
              </button>
            </div>
          )}
        </Section>

        <Section title="Text on the cover">
          <ul className="-mx-2 space-y-0.5">
            {layers.map((l) => {
              const name = layerName(l, layers);
              if (l.panel === 'spine' && !spineOk) {
                return (
                  <li key={l.id} className="px-2 py-1.5 text-xs text-muted-foreground">
                    <span className="text-foreground/80">Spine</span>
                    <span className="block">Spine too narrow for text at {book.pages.length} pages</span>
                  </li>
                );
              }
              const isSel = l.id === selected?.id;
              return (
                <li key={l.id} className={cn('flex items-center rounded-md', isSel ? 'bg-accent' : 'hover:bg-accent/50')}>
                  <button
                    type="button"
                    aria-current={isSel || undefined}
                    onClick={() => setSelectedId(l.id)}
                    className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={cn('w-[4.5rem] flex-none text-xs', isSel ? 'text-foreground' : 'text-muted-foreground')}>{name}</span>
                    <span className={cn('min-w-0 truncate text-sm', !l.visible && 'text-muted-foreground line-through decoration-muted-foreground/50')}>
                      {l.text.trim() || <span className="italic text-muted-foreground">empty</span>}
                    </span>
                  </button>
                  <Button
                    variant="ghost" size="icon-xs" className="mr-1 text-muted-foreground"
                    aria-label={`${l.visible ? 'Hide' : 'Show'} ${name}`} title={l.visible ? 'Hide' : 'Show'}
                    onClick={() => patchLayer(l.id, { visible: !l.visible })}
                  >
                    {l.visible ? <Eye /> : <EyeOff />}
                  </Button>
                </li>
              );
            })}
          </ul>
          <Button variant="outline" size="sm" className="w-full" onClick={addText}><Plus /> Add text</Button>
        </Section>

        {selected && !(selected.panel === 'spine' && !spineOk) && (
          <div className="border-t border-border/70">
            <TextLayerPanel
              key={selected.id}
              layer={selected}
              name={layerName(selected, layers)}
              colors={colors}
              sampled={samples?.palette ?? []}
              ground={groundUnder(viewBook.cover.textLayers.find((l) => l.id === selected.id) ?? selected)}
              onChange={(patch, merge) => patchLayer(selected.id, patch, merge)}
              onStyle={(patch, merge) => patchStyle(selected.id, patch, merge)}
              onDelete={() => removeLayer(selected)}
            />
          </div>
        )}
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------------------

/** The four templates, each previewed with this book's words and photos. */
function TemplatePicker({
  book, photoUrl, onPick,
}: { book: Book; photoUrl: (id: string, size: 'thumb' | 'preview' | 'original') => string; onPick: (id: CoverTemplateId) => void }) {
  const ctxKey = JSON.stringify(templateContext(book));
  const previews = useMemo(() => {
    const ctx = templateContext(book);
    return COVER_TEMPLATE_IDS.map((id) => {
      const t = coverTemplate(id, ctx);
      return { id, book: { ...book, cover: { ...book.cover, ...t } } as Book };
    });
    // Rebuilt only when the words, photos or theme feeding the templates change.
  }, [ctxKey, book.pages.length, book.print, book.themeOverrides]);
  const sheet = coverSheet(book.pages.length, book.print);
  const size = 112;
  return (
    <div className="grid grid-cols-2 gap-2.5">
      {previews.map((p) => {
        const on = book.cover.templateId === p.id;
        return (
          <button
            key={p.id}
            type="button"
            aria-label={TEMPLATE_LABEL[p.id]}
            aria-pressed={on}
            onClick={() => onPick(p.id)}
            className="group flex flex-col items-center gap-1.5 rounded-md p-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span
              aria-hidden
              className={cn(
                'pointer-events-none block overflow-hidden rounded-[2px] shadow-[0_1px_3px_rgba(60,40,20,0.25)] ring-offset-2 ring-offset-card transition-shadow',
                on ? 'ring-2 ring-primary' : 'group-hover:ring-1 group-hover:ring-primary/50',
              )}
            >
              <CoverView book={p.book} mode="screen" part="front" scale={size / sheet.front.w} photoUrl={photoUrl} />
            </span>
            <span className={cn('text-xs', on ? 'text-foreground' : 'text-muted-foreground')}>{TEMPLATE_LABEL[p.id]}</span>
          </button>
        );
      })}
    </div>
  );
}
