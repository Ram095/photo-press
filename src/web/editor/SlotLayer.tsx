import { useState, type DragEvent, type KeyboardEvent } from 'react';
import { GripVertical, ImagePlus, Plus, RotateCcw, X } from 'lucide-react';
import type { Crop, Slot } from '@shared/book';
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from '@/components/ui/context-menu';
import { cn } from '@/lib/utils';
import CropDrag from './CropDrag';
import { DND_MIME, carriesPayload, readPayload, type DragPayload } from './dnd';

export interface SlotLayerProps {
  pageId: string;
  pageNumber: number;
  slotIndex: number;
  slot: Slot;
  aspect: number | null;
  /**
   * How far (mm) the slot runs past the trim on each side. The selection ring and swap handle are drawn
   * inside the trim, so they stay visible where the bleed is cut off on screen.
   */
  bleed: { top: number; right: number; bottom: number; left: number };
  selected: boolean;
  disabled: boolean;
  /** A tray photo is waiting to be placed. */
  placing: boolean;
  onSelect: () => void;
  onPlace: () => void;
  onDropPayload: (p: DragPayload) => void;
  onCropPreview: (crop: Crop | null) => void;
  onCropCommit: (crop: Crop) => void;
  onOwnPage: (photoId: string) => void;
  onRemove: () => void;
  onResetCrop: () => void;
}

/** The editor's layer over one slot: crop by dragging, drop target, swap handle, and the photo's context menu. */
export default function SlotLayer(p: SlotLayerProps) {
  const [over, setOver] = useState(false);
  const label = `Photo slot ${p.slotIndex + 1} on page ${p.pageNumber}${p.slot.photoId ? '' : ' (empty)'}`;

  const activate = () => (p.placing ? p.onPlace() : p.onSelect());
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      activate();
    }
  };
  const dropProps = p.disabled ? {} : {
    onDragOver: (e: DragEvent) => { if (carriesPayload(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(true); } },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      const payload = readPayload(e.dataTransfer);
      if (payload) p.onDropPayload(payload);
    },
  };
  const mm = (n: number) => `calc(var(--mm) * ${n})`;
  const trimBox = { top: mm(p.bleed.top), right: mm(p.bleed.right), bottom: mm(p.bleed.bottom), left: mm(p.bleed.left) };
  const ring = cn(
    'pointer-events-none absolute z-[11] transition-[box-shadow]',
    p.selected && 'shadow-[inset_0_0_0_2px_var(--primary)]',
    over && 'shadow-[inset_0_0_0_3px_var(--primary)] bg-primary/10',
    p.placing && !over && 'shadow-[inset_0_0_0_1.5px_color-mix(in_oklch,var(--primary)_70%,transparent)]',
  );

  if (!p.slot.photoId) {
    return (
      <div
        role="button"
        tabIndex={0}
        aria-label={label}
        aria-disabled={p.disabled || undefined}
        onClick={activate}
        onKeyDown={key}
        {...dropProps}
        className="group absolute inset-0 z-10 flex cursor-pointer items-center justify-center outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
      >
        <Plus className="size-5 text-foreground/30 transition group-hover:text-foreground/50" aria-hidden />
        <span className={ring} style={trimBox} />
      </div>
    );
  }

  const photoId = p.slot.photoId;
  const startSwap = (e: DragEvent) => {
    const payload: DragPayload = { kind: 'slot', pageId: p.pageId, slotIndex: p.slotIndex, photoId };
    e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild disabled={p.disabled}>
        <div className="group absolute inset-0 z-10" {...dropProps}>
          <CropDrag
            crop={p.slot.crop}
            aspect={p.aspect}
            disabled={p.disabled}
            label={label}
            onPreview={p.onCropPreview}
            onCommit={p.onCropCommit}
            onClick={activate}
            onKeyDown={key}
            className="focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
          />
          {!p.disabled && (
            <span
              draggable
              onDragStart={startSwap}
              onPointerDown={(e) => e.stopPropagation()}
              title="Drag onto another slot to swap"
              aria-hidden
              style={{ right: `calc(${trimBox.right} + 6px)`, top: `calc(${trimBox.top} + 6px)` }}
              className="absolute z-20 flex size-6 cursor-move items-center justify-center rounded-full bg-black/45 text-white opacity-0 backdrop-blur-sm transition group-hover:opacity-100"
            >
              <GripVertical className="size-3.5" />
            </span>
          )}
          <span className={ring} style={trimBox} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => p.onOwnPage(photoId)}><ImagePlus /> Give this its own page</ContextMenuItem>
        <ContextMenuItem onSelect={p.onResetCrop}><RotateCcw /> Reset crop</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={p.onRemove}><X /> Remove from page</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
