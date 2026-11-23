import type { DragEvent } from 'react';
import { ImagePlus } from 'lucide-react';
import type { PhotoMeta } from '@shared/book';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import { DND_MIME, type DragPayload } from './dnd';

export interface TrayProps {
  unused: string[];
  photos: Record<string, PhotoMeta>;
  thumb: (photoId: string) => string;
  /** The photo picked for keyboard (or click) placement; the next slot chosen receives it. */
  selected: string | null;
  onSelect: (photoId: string | null) => void;
  onOwnPage: (photoId: string) => void;
}

/** Photos not in the book. Drag one onto a slot, or pick it and then click (or press Enter on) a slot. */
export default function Tray({ unused, photos, thumb, selected, onSelect, onOwnPage }: TrayProps) {
  const start = (e: DragEvent, photoId: string) => {
    const payload: DragPayload = { kind: 'photo', photoId };
    e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <section aria-label="Unused photos" className="flex min-h-0 flex-col">
      <header className="flex items-baseline justify-between px-4 pb-2 pt-4">
        <h2 className="font-sans text-[11px] font-medium uppercase tracking-[0.18em] text-muted-foreground">Unused</h2>
        <span className="text-xs tabular-nums text-muted-foreground">{unused.length}</span>
      </header>
      {selected && (
        <p className="mx-3 mb-2 rounded-md bg-primary/10 px-2.5 py-1.5 text-xs leading-snug text-foreground" aria-live="polite">
          Now click a slot, or focus one and press Enter.
        </p>
      )}
      {unused.length === 0 ? (
        <p className="px-4 text-xs leading-relaxed text-muted-foreground">Every photo is in the book.</p>
      ) : (
        <ul className="grid min-h-0 grid-cols-2 content-start gap-2 overflow-y-auto px-3 pb-4">
          {unused.map((id) => {
            const m = photos[id];
            const on = selected === id;
            return (
              <li key={id}>
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <button
                      type="button"
                      draggable
                      onDragStart={(e) => start(e, id)}
                      onClick={() => onSelect(on ? null : id)}
                      aria-pressed={on}
                      aria-label={`Unused photo ${m?.fileName.replace(/\.[^.]+$/, '') ?? id}`}
                      className={cn(
                        'group relative block aspect-square w-full overflow-hidden rounded-[3px] bg-muted outline-none ring-offset-2 ring-offset-background transition',
                        'focus-visible:ring-2 focus-visible:ring-ring',
                        on ? 'ring-2 ring-primary' : 'hover:opacity-90',
                      )}
                    >
                      <img src={thumb(id)} alt="" draggable={false} loading="lazy" className="size-full object-cover" />
                    </button>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    <ContextMenuItem onSelect={() => onOwnPage(id)}>
                      <ImagePlus /> Give this its own page
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
