import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { BookOpen, ChevronLeft, LayoutGrid, ChevronRight, Download, Eye, Loader2, Redo2, Ruler, Settings, Undo2 } from 'lucide-react';
import type { Book, Crop, Page, PhotoMeta } from '@shared/book';
import type { JobProgress } from '@shared/api';
import {
  giveOwnPage, movePage, setCrop, setLayout, setPageText, setSlotPhoto, setTheme, spreads, deletePageSpread,
} from '@shared/bookOps';
import { THEMES, THEME_IDS, type ThemeId } from '@shared/themes';
import { LAYOUTS } from '@shared/layouts';
import { ApiError, getJob, listPhotos, photoUrlFor, redoPage, startBuild, thumbUrl, type ExportKind } from '@/api';
import { useBook, type SaveState } from '@/book/useBook';
import SpreadView from '@/book/SpreadView';
import { BuildProgress } from '@/components/BuildProgress';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Toaster as AppToaster } from '@/components/ui/sonner';
import { cn } from '@/lib/utils';
import PageInspector from '@/editor/PageInspector';
import PageStrip from '@/editor/PageStrip';
import SlotLayer from '@/editor/SlotLayer';
import Tray from '@/editor/Tray';
import CoverArtPanel from '@/cover/CoverArtPanel';
import CoverDesigner from '@/cover/CoverDesigner';
import SettingsPanel, { keepOpenForDirtyField } from '@/settings/SettingsPanel';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { mergeRedo } from '@/editor/mergeRedo';
import ExportDialog, { useExport } from '@/editor/ExportDialog';
import type { DragPayload } from '@/editor/dnd';

const CENTER: Crop = { focalX: 0.5, focalY: 0.5, zoom: 1 };
const isContinuation = (p: Page | undefined) => !!p && p.layout === 'panorama' && p.text.continuation === 'true';
/** Spread index of 0-based page i: (–,p0), (p1,p2), (p3,p4), … */
const spreadOf = (i: number) => Math.ceil(i / 2);

/** How far a slot's box runs past the trim on each side (mirrors PageView's placement). */
function slotBleed(page: Page, index: number, slot: number, B: number) {
  const def = LAYOUTS[page.layout];
  const s = def.slots[slot];
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  if (!s?.bleed) return none;
  const { x, y, w, h } = s.rect;
  const top = y <= 0 ? B : 0;
  const bottom = y + h >= 1 ? B : 0;
  if (def.spread) {
    // Each half shows part of one wide box; only its outer edge meets this page's bleed.
    return isContinuation(page) ? { top, bottom, left: 0, right: x + w >= 1 ? B : 0 } : { top, bottom, right: 0, left: x <= 0 ? B : 0 };
  }
  const leftPage = index % 2 === 1; // page 1 (index 0) is a right-hand page
  const [l, r] = leftPage ? [x + w >= 1, x <= 0] : [x <= 0, x + w >= 1];
  return { top, bottom, left: l ? B : 0, right: r ? B : 0 };
}

interface Selection { pageId: string; slotIndex: number | null }
interface Preview { pageId: string; slotIndex: number; crop: Crop }

export default function Editor() {
  const { id = '' } = useParams();
  // The cover designer is a full-height view of the same editor (same book state, undo history and autosave).
  const coverView = useMatch('/book/:id/cover') !== null;
  const { book, error, apply, undo, redo, canUndo, canRedo, saving, replace, flush, reload } = useBook(id);
  const [photos, setPhotos] = useState<Record<string, PhotoMeta>>({});
  const [selection, setSelection] = useState<Selection | null>(null);
  const [trayPick, setTrayPick] = useState<string | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [redoing, setRedoing] = useState<string | null>(null);
  const [confirmRedo, setConfirmRedo] = useState<string | null>(null);
  const [guides, setGuides] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const exporter = useExport(id, flush);
  const navigate = useNavigate();
  // The open page lives in the URL (?page=N, 1-based) so a refresh comes back to the same spread.
  const [params, setParams] = useSearchParams();
  const lastIndex = useRef(Math.max(0, Number(params.get('page') ?? 1) - 1) || 0);
  const bookRef = useRef<Book | null>(book);
  bookRef.current = book;

  useEffect(() => {
    let live = true;
    listPhotos(id).then(
      (list) => { if (live) setPhotos(Object.fromEntries(list.map((p) => [p.id, p]))); },
      () => {},
    );
    return () => { live = false; };
  }, [id]);

  const photoUrl = useMemo(() => photoUrlFor(id), [id]);

  // The selected page, falling back to the page that now sits where the last selection was.
  const pageIndex = useMemo(() => {
    if (!book?.pages.length) return -1;
    const i = selection ? book.pages.findIndex((p) => p.id === selection.pageId) : -1;
    return i >= 0 ? i : Math.min(lastIndex.current, book.pages.length - 1);
  }, [book, selection]);
  if (pageIndex >= 0) lastIndex.current = pageIndex;
  const page = book && pageIndex >= 0 ? book.pages[pageIndex] : null;
  const slotIndex = page && selection?.pageId === page.id && selection.slotIndex !== null && selection.slotIndex < page.slots.length
    ? selection.slotIndex : null;
  const allSpreads = useMemo(() => (book ? spreads(book) : []), [book]);
  const spreadIndex = pageIndex >= 0 ? spreadOf(pageIndex) : 0;

  useEffect(() => {
    if (pageIndex < 0 || params.get('page') === String(pageIndex + 1)) return;
    setParams((prev) => { const n = new URLSearchParams(prev); n.set('page', String(pageIndex + 1)); return n; }, { replace: true });
  }, [pageIndex, params, setParams]);

  /** A panorama is one unit: redoing either half locks both. */
  const isRedoing = useCallback((pageId: string) => {
    if (!redoing || !book) return false;
    if (pageId === redoing) return true;
    const i = book.pages.findIndex((p) => p.id === pageId);
    const r = book.pages.findIndex((p) => p.id === redoing);
    return (isContinuation(book.pages[i]) && i - 1 === r) || (isContinuation(book.pages[r]) && r - 1 === i);
  }, [redoing, book]);

  const viewBook = useMemo(() => {
    if (!book || !preview) return book;
    try { return setCrop(book, preview.pageId, preview.slotIndex, preview.crop); } catch { return book; }
  }, [book, preview]);

  const selectPage = (pageId: string, slot: number | null = null) => setSelection({ pageId, slotIndex: slot });
  const goSpread = (s: number) => {
    const target = allSpreads[s];
    const p = target?.[0] ?? target?.[1];
    if (p) selectPage(p.id);
  };

  // ---- edits -------------------------------------------------------------

  const ownPage = (photoId: string, afterPageId: string) => {
    let created: string | undefined;
    const ok = apply((b) => {
      const n = giveOwnPage(b, photoId, afterPageId);
      created = n.pages.find((p) => !b.pages.some((q) => q.id === p.id) && p.slots[0]?.photoId === photoId)?.id;
      return n;
    });
    if (ok && created) selectPage(created);
    setTrayPick(null);
  };

  const place = (pageId: string, slot: number, photoId: string) => {
    apply((b) => setSlotPhoto(b, pageId, slot, photoId));
    selectPage(pageId, slot);
  };

  const onDropPayload = (pageId: string, slot: number, p: DragPayload) => {
    if (p.kind === 'photo') {
      place(pageId, slot, p.photoId);
      setTrayPick(null);
    } else if (p.kind === 'slot' && !(p.pageId === pageId && p.slotIndex === slot)) {
      place(pageId, slot, p.photoId); // setSlotPhoto swaps with the photo's old slot
    }
  };

  const nudge = (dir: -1 | 1) => {
    if (!book || !page) return;
    const pair = page.layout === 'panorama';
    const left = isContinuation(page) ? pageIndex - 1 : pageIndex;
    const to = left + dir * (pair ? 2 : 1);
    if (to < 0 || to >= book.pages.length) return;
    apply((b) => movePage(b, left, to));
  };

  const runRedo = async (pageId: string, force: boolean) => {
    setConfirmRedo(null);
    setRedoing(pageId);
    try {
      await flush(); // the server redoes from what it has: send our edits first
      const server = await redoPage(id, pageId, force);
      const local = bookRef.current;
      replace(local ? mergeRedo(local, server, pageId) : server);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /edited/i.test(e.message) && !force) setConfirmRedo(pageId);
      else toast.error(e instanceof Error ? e.message : 'Could not redo this page');
    } finally {
      setRedoing(null);
    }
  };

  // ---- keyboard -------------------------------------------------------------

  const keys = useRef({ undo, redo, goSpread, spreadIndex, coverView });
  keys.current = { undo, redo, goSpread, spreadIndex, coverView };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="menu"]')) return;
      const k = keys.current;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) k.redo(); else k.undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        k.redo();
      } else if (e.key === 'Escape') {
        setTrayPick(null);
      } else if (!k.coverView && !e.metaKey && !e.ctrlKey && !t?.closest('[role="button"], button') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        k.goSpread(k.spreadIndex + (e.key === 'ArrowLeft' ? -1 : 1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---- render ------------------------------------------------------------------

  if (error) {
    return (
      <Shell>
        <div className="m-auto max-w-sm text-center">
          <h1 className="text-2xl">Couldn't open this book</h1>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          <Link to="/" className="mt-5 inline-block text-sm text-primary underline underline-offset-4">Back to your books</Link>
        </div>
      </Shell>
    );
  }
  if (!book || !viewBook) {
    return <Shell><Loader2 className="m-auto size-6 animate-spin text-muted-foreground" aria-label="Loading" /></Shell>;
  }
  if (!book.pages.length || !page) {
    return <Shell><EmptyBook book={book} onBuilt={reload} /></Shell>;
  }

  const textPage = isContinuation(page) ? book.pages[pageIndex - 1] : page;
  const pageBusy = isRedoing(page.id);
  const spread = allSpreads[spreadIndex];
  const T = book.print.trimMm;
  const spreadLabel = spread.filter(Boolean).map((p) => book.pages.indexOf(p!) + 1).join('–');

  const slotOverlay = (p: Page, i: number) => {
    const slot = p.slots[i];
    if (!slot) return null;
    const m = slot.photoId ? photos[slot.photoId] : undefined;
    const n = book.pages.findIndex((q) => q.id === p.id) + 1;
    const live = book.pages[n - 1]; // the real page (viewBook may carry a preview crop)
    return (
      <SlotLayer
        pageId={p.id}
        pageNumber={n}
        slotIndex={i}
        slot={live?.slots[i] ?? slot}
        aspect={m ? m.width / m.height : null}
        bleed={slotBleed(p, n - 1, i, book.print.bleedMm)}
        selected={p.id === page.id && i === slotIndex}
        disabled={isRedoing(p.id)}
        placing={trayPick !== null}
        onSelect={() => selectPage(p.id, i)}
        onPlace={() => { if (trayPick) place(p.id, i, trayPick); setTrayPick(null); }}
        onDropPayload={(payload) => onDropPayload(p.id, i, payload)}
        onCropPreview={(crop) => {
          setPreview(crop ? { pageId: p.id, slotIndex: i, crop } : null);
          if (crop) selectPage(p.id, i);
        }}
        onCropCommit={(crop) => apply((b) => setCrop(b, p.id, i, crop))}
        onOwnPage={(photoId) => ownPage(photoId, p.id)}
        onRemove={() => apply((b) => setSlotPhoto(b, p.id, i, null))}
        onResetCrop={() => apply((b) => setCrop(b, p.id, i, CENTER))}
      />
    );
  };

  // A click on a page outside any slot selects that page.
  const pickPage = (e: MouseEvent) => {
    const el = e.target as Element;
    if (el.closest('[data-testid^="slot-"]')) return;
    const root = el.closest<HTMLElement>('[data-page-id]');
    if (root?.dataset.pageId) selectPage(root.dataset.pageId);
  };

  const topBar = (
    <TopBar
      book={book}
      cover={coverView}
      pageNumber={pageIndex + 1}
      saving={saving}
      spreadLabel={spreadLabel}
      canPrev={spreadIndex > 0}
      canNext={spreadIndex < allSpreads.length - 1}
      onPrev={() => goSpread(spreadIndex - 1)}
      onNext={() => goSpread(spreadIndex + 1)}
      onTheme={(t) => apply((b) => setTheme(b, t))}
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={undo}
      onRedo={redo}
      guides={guides}
      onGuides={() => setGuides((g) => !g)}
      onSettings={() => setSettingsOpen(true)}
      exporting={exporter.running}
      onExport={(k) => void exporter.start(k)}
    />
  );
  const exportDialog = (
    <ExportDialog
      bookId={id}
      kind={exporter.kind}
      state={exporter.state}
      onClose={exporter.close}
      onGoToPage={(n) => {
        const target = book.pages[n - 1];
        if (coverView) navigate(`/book/${id}?page=${n}`);
        else if (target) selectPage(target.id);
      }}
    />
  );
  const settings = (
    <Sheet open={settingsOpen} onOpenChange={setSettingsOpen}>
      <SheetContent onEscapeKeyDown={keepOpenForDirtyField}>
        <SheetTitle>Settings</SheetTitle>
        <SheetDescription>AI models and print settings for this book. Your pages and cover are never changed here.</SheetDescription>
        <SettingsPanel book={book} apply={apply} />
      </SheetContent>
    </Sheet>
  );

  if (coverView) {
    return (
      <Shell>
        {topBar}
        {settings}
        {exportDialog}
        <CoverDesigner book={book} apply={apply} photos={photos} artPanel={<CoverArtPanel book={book} apply={apply} photos={photos} />} />
      </Shell>
    );
  }

  return (
    <Shell>
      {topBar}
      {settings}
      {exportDialog}
      <div className="grid min-h-0 flex-1 grid-cols-[11rem_minmax(0,1fr)_18.5rem]">
        <div className="flex min-h-0 flex-col border-r border-border/70 bg-background/40">
          <Tray
            unused={book.unused}
            photos={photos}
            thumb={(pid) => thumbUrl(id, pid)}
            selected={trayPick}
            onSelect={setTrayPick}
            onOwnPage={(pid) => ownPage(pid, page.id)}
          />
        </div>
        <Stage trim={T}>
          {(scale) => (
            <div className="relative" onClick={pickPage}>
              <SpreadView
                book={viewBook}
                spread={spread}
                mode="screen"
                scale={scale}
                photoUrl={photoUrl}
                photos={photos}
                overlays={guides}
                slotOverlay={slotOverlay}
              />
              {spread.map((p, k) => p && (
                <div
                  key={p.id}
                  aria-hidden={!isRedoing(p.id)}
                  className={cn(
                    'pointer-events-none absolute top-0 h-full w-1/2 transition-shadow',
                    k === 0 ? 'left-0' : 'left-1/2',
                    p.id === page.id && slotIndex === null && 'shadow-[0_0_0_2px_var(--primary)]',
                  )}
                >
                  {isRedoing(p.id) && (
                    <div className="pointer-events-auto absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-background/60 backdrop-blur-[2px]">
                      <Loader2 className="size-6 animate-spin text-primary" />
                      <span className="text-sm text-foreground/80">Redoing this page…</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </Stage>
        <div className="flex min-h-0 flex-col border-l border-border/70 bg-card/60">
          <PageInspector
            page={page}
            textPage={textPage}
            pageNumber={pageIndex + 1}
            print={book.print}
            photos={photos}
            slotIndex={slotIndex}
            previewCrop={preview && preview.pageId === page.id && preview.slotIndex === slotIndex ? preview.crop : null}
            redoing={pageBusy}
            confirmingRedo={confirmRedo === page.id}
            onLayout={(l) => { apply((b) => setLayout(b, page.id, l)); selectPage(page.id); }}
            onText={(f, v) => apply((b) => setPageText(b, textPage.id, f, v), { merge: `text:${textPage.id}:${f}` })}
            onZoomPreview={(z) => slotIndex !== null && setPreview({ pageId: page.id, slotIndex, crop: { ...page.slots[slotIndex].crop, zoom: z } })}
            onZoomCommit={(z) => {
              if (slotIndex === null) return;
              apply((b) => setCrop(b, page.id, slotIndex, { ...page.slots[slotIndex].crop, zoom: z }));
              setPreview(null);
            }}
            onResetCrop={() => slotIndex !== null && apply((b) => setCrop(b, page.id, slotIndex, CENTER))}
            onRemovePhoto={() => slotIndex !== null && apply((b) => setSlotPhoto(b, page.id, slotIndex, null))}
            onOwnPage={(pid) => ownPage(pid, page.id)}
            onRedo={(force) => void runRedo(page.id, force)}
            onAskRedoAnyway={() => setConfirmRedo(page.id)}
            onCancelRedo={() => setConfirmRedo(null)}
            onDeleteSpread={() => apply((b) => deletePageSpread(b, page.id))}
          />
        </div>
      </div>
      <PageStrip
        book={book}
        photoUrl={photoUrl}
        selectedPageId={page.id}
        onSelect={(pid) => selectPage(pid)}
        onMove={(from, to) => apply((b) => movePage(b, from, to))}
        onNudge={nudge}
      />
    </Shell>
  );
}

// ---------------------------------------------------------------------------

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      {children}
      <AppToaster position="bottom-center" />
    </div>
  );
}

/** The spread's working area: sized to fit, so the spread is always as large as the window allows. */
function Stage({ trim, children }: { trim: number; children: (scale: number) => React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const PAD_X = 36;
  const PAD_Y = 44;
  const scale = box && box.w > 0 && box.h > 0
    ? Math.max(0.6, Math.min((box.w - PAD_X * 2) / (2 * trim), (box.h - PAD_Y * 2) / trim))
    : 2;
  return (
    <main
      ref={ref}
      data-testid="editor-stage"
      className="relative flex min-h-0 min-w-0 items-center justify-center overflow-auto bg-[radial-gradient(ellipse_at_center,oklch(0.935_0.02_80),oklch(0.9_0.022_75))]"
    >
      <div className="shadow-[0_2px_4px_rgba(60,40,20,0.08),0_18px_40px_-12px_rgba(60,40,20,0.35)]">{children(scale)}</div>
    </main>
  );
}

const SAVE_TEXT: Record<SaveState, string> = {
  idle: 'All changes saved', saving: 'Saving…', saved: 'Saved', error: "Couldn't save — retrying",
};

function SaveIndicator({ state }: { state: SaveState }) {
  return (
    <span
      role="status"
      className={cn('flex items-center gap-1.5 text-xs tabular-nums', state === 'error' ? 'text-destructive' : 'text-muted-foreground')}
    >
      <span
        aria-hidden
        className={cn(
          'size-1.5 rounded-full',
          state === 'error' ? 'bg-destructive' : state === 'saving' ? 'animate-pulse bg-amber-500' : 'bg-sage',
        )}
      />
      {SAVE_TEXT[state]}
    </span>
  );
}

interface TopBarProps {
  book: Book;
  /** In the cover designer: the page navigation gives way to a way back to the pages. */
  cover: boolean;
  pageNumber: number;
  saving: SaveState;
  spreadLabel: string;
  canPrev: boolean;
  canNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  onTheme: (t: ThemeId) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  guides: boolean;
  onGuides: () => void;
  onSettings: () => void;
  exporting: boolean;
  onExport: (kind: ExportKind) => void;
}

function TopBar(p: TopBarProps) {
  return (
    <header className="grid grid-cols-[1fr_auto_1fr] items-center gap-4 border-b border-border/70 bg-background/80 px-4 py-2 backdrop-blur">
      <div className="flex min-w-0 items-center gap-3">
        <Link to="/" className="font-display text-lg font-semibold tracking-tight" aria-label="Keepsake home">
          K<span className="text-primary">.</span>
        </Link>
        <h1 className="min-w-0 truncate font-display text-base font-medium" title={p.book.name}>{p.book.name}</h1>
        <span className="h-4 w-px flex-none bg-border" aria-hidden />
        <Select value={p.book.themeId} onValueChange={(v) => p.onTheme(v as ThemeId)}>
          <SelectTrigger size="sm" aria-label="Theme" className="w-auto border-transparent bg-transparent shadow-none hover:bg-accent">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {THEME_IDS.map((t) => <SelectItem key={t} value={t}>{THEMES[t].label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button asChild variant="ghost" size="sm" className={cn(p.cover && 'bg-accent text-foreground')}>
          {p.cover
            ? <Link to={`/book/${p.book.id}?page=${p.pageNumber}`}><LayoutGrid /> Pages</Link>
            : <Link to={`/book/${p.book.id}/cover?page=${p.pageNumber}`}><BookOpen /> Cover</Link>}
        </Button>
      </div>

      {p.cover ? (
        <h2 className="text-center text-base font-medium">Cover</h2>
      ) : (
        <nav aria-label="Spreads" className="flex items-center gap-1">
          <Button variant="ghost" size="icon-sm" aria-label="Previous spread" disabled={!p.canPrev} onClick={p.onPrev}><ChevronLeft /></Button>
          <span className="min-w-36 text-center text-sm tabular-nums">
            {p.spreadLabel.includes('–') ? 'Pages' : 'Page'} {p.spreadLabel} <span className="text-muted-foreground">of {p.book.pages.length}</span>
          </span>
          <Button variant="ghost" size="icon-sm" aria-label="Next spread" disabled={!p.canNext} onClick={p.onNext}><ChevronRight /></Button>
        </nav>
      )}

      <div className="flex items-center justify-end gap-1">
        <SaveIndicator state={p.saving} />
        <span className="mx-2 h-4 w-px bg-border" aria-hidden />
        <Button variant="ghost" size="icon-sm" aria-label="Undo" title="Undo (⌘Z)" disabled={!p.canUndo} onClick={p.onUndo}><Undo2 /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Redo" title="Redo (⇧⌘Z)" disabled={!p.canRedo} onClick={p.onRedo}><Redo2 /></Button>
        {!p.cover && <Button
          variant="ghost" size="icon-sm" aria-label="Print guides" aria-pressed={p.guides} title="Show bleed, safe area and gutter"
          onClick={p.onGuides} className={cn(p.guides && 'bg-accent text-foreground')}
        >
          <Ruler />
        </Button>}
        <Button variant="ghost" size="icon-sm" aria-label="Settings" title="AI models and print settings" onClick={p.onSettings}><Settings /></Button>
        <Button
          variant="ghost" size="sm" className="ml-1" disabled={p.exporting} title="A lighter PDF of the cover and spreads, to look through or share"
          onClick={() => p.onExport('preview')}
        >
          <Eye /> Export preview PDF
        </Button>
        <Button
          size="sm" className="ml-1" disabled={p.exporting} title="interior.pdf, cover.pdf and print notes for your print shop"
          onClick={() => p.onExport('print')}
        >
          <Download /> Export for print
        </Button>
      </div>
    </header>
  );
}

/** A book with no pages: the build never ran or failed. Offer to run it here. */
function EmptyBook({ book, onBuilt }: { book: Book; onBuilt: () => Promise<void> }) {
  const [job, setJob] = useState<JobProgress | null>(null);
  const [building, setBuilding] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!building) return;
    let live = true;
    const timer = setInterval(async () => {
      try {
        const j = await getJob(book.id);
        if (!live || !j) return;
        setJob(j);
        if (j.phase === 'done') { clearInterval(timer); await onBuilt(); }
        if (j.phase === 'error') clearInterval(timer);
      } catch { /* keep polling */ }
    }, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [building, book.id, onBuilt]);

  const build = async () => {
    setErr(null);
    try {
      await startBuild(book.id, 0, book.models);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) { // 409: a build is already running; follow it
        setErr(e instanceof Error ? e.message : 'Could not start the build');
        return;
      }
    }
    setJob(null);
    setBuilding(true);
  };

  if (building) {
    return <div className="m-auto w-full max-w-lg px-6"><BuildProgress job={job} onRetry={() => { setBuilding(false); void build(); }} /></div>;
  }
  return (
    <div className="m-auto max-w-md px-6 text-center">
      <h1 className="text-3xl">{book.name}</h1>
      <p className="mt-3 text-muted-foreground">This book has no pages yet. The build may not have run, or it stopped partway.</p>
      {err && <p role="alert" className="mt-3 text-sm text-destructive">{err}</p>}
      <div className="mt-6 flex items-center justify-center gap-4">
        <Button onClick={() => void build()}>Build my book</Button>
        <Link to="/new" className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">Start a new book</Link>
      </div>
    </div>
  );
}
