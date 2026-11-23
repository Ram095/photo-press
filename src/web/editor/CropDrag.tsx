import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import type { Crop } from '@shared/book';
import { cn } from '@/lib/utils';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;
/** Movement (px) before a press becomes a drag rather than a click. */
const DRAG_THRESHOLD = 3;
/** Wheel zoom commits as one undo step once the wheel has been still this long. */
const WHEEL_SETTLE_MS = 250;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const clampZoom = (z: number) => clamp(z, MIN_ZOOM, MAX_ZOOM);

/**
 * How far the focal point moves per pixel dragged. The photo is drawn `object-fit: cover` and scaled by the
 * zoom, so its slack along an axis is (drawn size × zoom − box size); dragging across the whole slack moves
 * the focal point from 0 to 1. The photo follows the pointer: dragging right reveals more of its left side.
 */
export function dragCrop(start: Crop, dx: number, dy: number, box: { w: number; h: number }, aspect: number | null): Crop {
  const a = aspect ?? box.w / box.h;
  const cover = Math.max(box.w / a, box.h); // drawn height at zoom 1 (width = cover * a)
  const slackX = cover * a * start.zoom - box.w;
  const slackY = cover * start.zoom - box.h;
  // An axis with no slack (the photo exactly fills it) has nothing to reveal: leave its focal alone.
  return {
    ...start,
    focalX: slackX >= 1 ? clamp(start.focalX - dx / slackX, 0, 1) : start.focalX,
    focalY: slackY >= 1 ? clamp(start.focalY - dy / slackY, 0, 1) : start.focalY,
  };
}

export interface CropDragProps {
  crop: Crop;
  /** width / height of the photo, when known. */
  aspect: number | null;
  disabled?: boolean;
  /** Live crop while dragging or wheeling (not an undo step). */
  onPreview: (crop: Crop | null) => void;
  /** One undo step: on pointerup after a drag, or when the wheel settles. */
  onCommit: (crop: Crop) => void;
  /** A press without a drag. */
  onClick: () => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  className?: string;
  label: string;
  children?: ReactNode;
}

/**
 * The interactive layer over a filled slot: drag to move the focal point, wheel to zoom (1–3).
 * Pointer capture keeps the drag alive outside the slot; the book only changes on release.
 */
export default function CropDrag({
  crop, aspect, disabled, onPreview, onCommit, onClick, onKeyDown, className, label, children,
}: CropDragProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; x: number; y: number; box: { w: number; h: number }; moved: boolean; last: Crop } | null>(null);
  const wheel = useRef<{ crop: Crop; timer: ReturnType<typeof setTimeout> } | null>(null);
  const latest = useRef({ crop, onPreview, onCommit, disabled });
  latest.current = { crop, onPreview, onCommit, disabled };

  // React's onWheel is passive; zooming must stop the page from scrolling, so listen natively.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      const { disabled: off, crop: c, onPreview: preview, onCommit: commit } = latest.current;
      if (off) return;
      e.preventDefault();
      const base = wheel.current?.crop ?? c;
      const next = { ...base, zoom: clampZoom(base.zoom * Math.exp(-e.deltaY * 0.001)) };
      if (wheel.current) clearTimeout(wheel.current.timer);
      const timer = setTimeout(() => {
        wheel.current = null;
        commit(next);
        preview(null);
      }, WHEEL_SETTLE_MS);
      wheel.current = { crop: next, timer };
      preview(next);
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => {
      el.removeEventListener('wheel', handler);
      if (wheel.current) clearTimeout(wheel.current.timer);
    };
  }, []);

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || disabled) return;
    const r = e.currentTarget.getBoundingClientRect();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, box: { w: r.width || 1, h: r.height || 1 }, moved: false, last: crop };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    d.moved = true;
    d.last = dragCrop(crop, dx, dy, d.box, aspect);
    onPreview(d.last);
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    if (d.moved) {
      onCommit(d.last);
      onPreview(null);
    } else {
      onClick();
    }
  };
  const cancel = () => {
    if (!drag.current) return;
    drag.current = null;
    onPreview(null);
  };

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={cancel}
      onKeyDown={onKeyDown}
      className={cn('absolute inset-0 z-10 touch-none outline-none', disabled ? 'cursor-default' : 'cursor-grab active:cursor-grabbing', className)}
    >
      {children}
    </div>
  );
}
