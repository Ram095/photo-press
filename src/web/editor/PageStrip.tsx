import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { Book } from '@shared/book';
import { spreads } from '@shared/bookOps';
import PageView from '@/book/PageView';
import type { PhotoUrl } from '@/book/units';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DND_MIME, carriesPayload, readPayload, type DragPayload } from './dnd';

/** Screen px per mm for strip thumbnails (an 8.25 in page is ~50 px). */
const STRIP_SCALE = 0.24;

export interface PageStripProps {
  book: Book;
  photoUrl: PhotoUrl;
  selectedPageId: string | null;
  onSelect: (pageId: string) => void;
  /** Drop page `from` at `to` (movePage indices). */
  onMove: (from: number, to: number) => void;
  /** Keyboard alternative to dragging: shift the selected page one place. */
  onNudge: (dir: -1 | 1) => void;
}

/** Every page, in printed spreads. Drag a page to reorder; or select one and use the arrows. */
export default function PageStrip({ book, photoUrl, selectedPageId, onSelect, onMove, onNudge }: PageStripProps) {
  const [over, setOver] = useState<number | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const index = book.pages.findIndex((p) => p.id === selectedPageId);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [selectedPageId]);

  const start = (e: DragEvent, i: number) => {
    const payload: DragPayload = { kind: 'page', index: i };
    e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };
  const drop = (e: DragEvent, to: number) => {
    e.preventDefault();
    setOver(null);
    const p = readPayload(e.dataTransfer);
    if (p?.kind === 'page' && p.index !== to) onMove(p.index, to);
  };

  return (
    <nav aria-label="Pages" className="flex items-center gap-3 border-t border-border/70 bg-background/70 px-4 py-2.5 backdrop-blur">
      <div className="flex flex-none flex-col items-center gap-0.5">
        <span className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Move</span>
        <div className="flex">
          <Button variant="ghost" size="icon-sm" aria-label="Move page left" disabled={index <= 0} onClick={() => onNudge(-1)}>
            <ChevronLeft />
          </Button>
          <Button
            variant="ghost" size="icon-sm" aria-label="Move page right"
            disabled={index < 0 || index >= book.pages.length - 1} onClick={() => onNudge(1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      <ol className="flex min-w-0 flex-1 items-end gap-3 overflow-x-auto pb-1 pt-1">
        {spreads(book).map((pair, s) => (
          <li key={s} className="flex flex-none flex-col items-center gap-1">
            <div className="flex shadow-[0_1px_3px_rgba(60,40,20,0.18)]">
              {pair.map((page, k) => {
                if (!page) return <div key={k} aria-hidden className="bg-card/50" style={{ width: book.print.trimMm * STRIP_SCALE, height: book.print.trimMm * STRIP_SCALE }} />;
                const i = book.pages.indexOf(page);
                const on = page.id === selectedPageId;
                return (
                  <button
                    key={page.id}
                    ref={on ? selectedRef : undefined}
                    type="button"
                    data-testid="strip-page"
                    draggable
                    onDragStart={(e) => start(e, i)}
                    onDragOver={(e) => { if (carriesPayload(e.dataTransfer)) { e.preventDefault(); setOver(i); } }}
                    onDragLeave={() => setOver((o) => (o === i ? null : o))}
                    onDrop={(e) => drop(e, i)}
                    onClick={() => onSelect(page.id)}
                    aria-label={`Page ${i + 1}`}
                    aria-current={on ? 'page' : undefined}
                    className={cn(
                      'relative block outline-none transition after:pointer-events-none after:absolute after:inset-0 after:ring-inset',
                      on ? 'z-10 after:ring-2 after:ring-primary' : 'hover:brightness-95',
                      over === i && 'after:ring-2 after:ring-foreground/50',
                      'focus-visible:after:ring-2 focus-visible:after:ring-ring',
                    )}
                  >
                    <div className="pointer-events-none">
                      <PageView book={book} page={page} side={k === 0 ? 'left' : 'right'} mode="screen" scale={STRIP_SCALE} photoUrl={photoUrl} />
                    </div>
                  </button>
                );
              })}
            </div>
            <span className="text-[10px] tabular-nums text-muted-foreground">
              {pair.filter(Boolean).map((p) => book.pages.indexOf(p!) + 1).join('–')}
            </span>
          </li>
        ))}
      </ol>
    </nav>
  );
}
