import { LAYOUTS, LAYOUT_IDS, type LayoutDef, type LayoutId } from '@shared/layouts';
import { cn } from '@/lib/utils';

/** Single-photo layouts first (the panorama last among them), then by photo count; text-only pages at the end. */
export const LAYOUT_ORDER: LayoutId[] = [...LAYOUT_IDS].sort((a, b) => rank(LAYOUTS[a]) - rank(LAYOUTS[b]));

function rank(l: LayoutDef): number {
  const n = l.slots.length;
  if (n === 0) return 100;
  return n * 10 + (l.spread ? 5 : 0) + LAYOUT_IDS.indexOf(l.id) / 100;
}

/** A tiny schematic of a layout: photo slots as filled blocks, text fields as hairlines. */
export function LayoutThumb({ layout, className }: { layout: LayoutId; className?: string }) {
  const def = LAYOUTS[layout];
  const W = def.spread ? 200 : 100;
  return (
    <svg viewBox={`0 0 ${W} 100`} className={className} aria-hidden>
      <rect x="0" y="0" width={W} height="100" className="fill-card" />
      {def.spread && <line x1="100" y1="0" x2="100" y2="100" className="stroke-border" strokeWidth="1" />}
      {def.slots.map((s, i) => (
        <rect key={i} x={s.rect.x * W} y={s.rect.y * 100} width={s.rect.w * W} height={s.rect.h * 100} className="fill-foreground/35" />
      ))}
      {Object.entries(def.textRects).map(([field, r]) => {
        const lines = field === 'caption' ? 2 : field === 'title' ? 1 : 3;
        const gap = Math.min(7, (r!.h * 100) / (lines + 1));
        return Array.from({ length: lines }, (_, k) => (
          <rect
            key={`${field}${k}`}
            x={r!.x * W}
            y={r!.y * 100 + k * gap + (field === 'title' ? r!.h * 60 : 2)}
            width={r!.w * W * (k === lines - 1 ? 0.6 : 1)}
            height={field === 'title' ? 5 : 2.4}
            className={field === 'caption' ? 'fill-foreground/30' : 'fill-primary/60'}
          />
        ));
      })}
    </svg>
  );
}

export default function LayoutPicker({
  value, onChange, disabled,
}: { value: LayoutId; onChange: (id: LayoutId) => void; disabled?: boolean }) {
  return (
    <div role="group" aria-label="Layout" className="grid grid-cols-5 gap-1.5">
      {LAYOUT_ORDER.map((id) => {
        const def = LAYOUTS[id];
        const active = id === value;
        return (
          <button
            key={id}
            type="button"
            aria-label={def.label}
            aria-pressed={active}
            title={def.label}
            disabled={disabled}
            onClick={() => onChange(id)}
            className={cn(
              'group flex items-center justify-center rounded-md p-1 ring-1 ring-border transition hover:ring-foreground/40 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40',
              def.spread && 'col-span-2',
              active && 'ring-2 ring-primary hover:ring-primary',
            )}
          >
            <LayoutThumb layout={id} className={cn('h-auto w-full rounded-[2px]', def.spread ? 'aspect-[2/1]' : 'aspect-square')} />
          </button>
        );
      })}
    </div>
  );
}
