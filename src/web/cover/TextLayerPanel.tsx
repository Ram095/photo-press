import { useEffect, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Eye, EyeOff, Italic, Trash2, TriangleAlert } from 'lucide-react';
import type { TextLayer, TextStyle } from '@shared/book';
import { BUNDLED_FONTS, contrastRatio, fontStack, type ThemeColors } from '@shared/themes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { Section } from '@/editor/PageInspector';
import { cn } from '@/lib/utils';
import { WEIGHT_NAMES, faceFor, hasItalic, hasWeight } from './coverDesign';

/** Below this the panel warns (never blocks): large display type is still legible at 3:1. */
export const LOW_CONTRAST = 3;

export const ROLE_LABEL: Record<TextLayer['role'], string> = {
  title: 'Title', subtitle: 'Subtitle', dateline: 'Date line', spine: 'Spine', back: 'Back cover', custom: 'Text',
};

// ---------------------------------------------------------------------------
// Small shared controls
// ---------------------------------------------------------------------------

export interface SegmentOption<T extends string> { value: T; label: string; icon?: ReactNode; disabled?: boolean }

/** A row of mutually exclusive choices (a radio group drawn as one pill). */
export function Segmented<T extends string>({
  value, options, onChange, label, className,
}: { value: T | null; options: SegmentOption<T>[]; onChange: (v: T) => void; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('flex w-full rounded-md bg-muted p-0.5', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          aria-label={o.icon ? o.label : undefined}
          title={o.label}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'flex h-7 min-w-0 flex-1 items-center justify-center whitespace-nowrap rounded-[5px] px-1.5 text-xs transition-colors outline-none',
            'focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-35 [&_svg]:size-3.5',
            value === o.value ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.icon ?? o.label}
        </button>
      ))}
    </div>
  );
}

export interface SwatchGroup { label: string; colors: string[] }

/** Colour dots in labelled rows, plus the system picker. */
export function Swatches({
  value, groups, onPick, pickerLabel,
}: { value: string; groups: SwatchGroup[]; onPick: (c: string) => void; pickerLabel: string }) {
  return (
    <div className="space-y-2">
      {groups.filter((g) => g.colors.length > 0).map((g) => (
        <div key={g.label} className="flex items-center gap-2">
          <span className="w-14 flex-none text-[11px] text-muted-foreground">{g.label}</span>
          <div className="flex flex-wrap gap-1.5">
            {g.colors.map((c, i) => (
              <button
                key={`${c}${i}`}
                type="button"
                aria-label={`${g.label} colour ${c}`}
                aria-pressed={value.toUpperCase() === c.toUpperCase()}
                title={c}
                onClick={() => onPick(c)}
                className={cn(
                  'size-5 rounded-full ring-1 ring-black/15 transition-transform outline-none hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring',
                  value.toUpperCase() === c.toUpperCase() && 'ring-2 ring-foreground ring-offset-2 ring-offset-card',
                )}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>
      ))}
      <label className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <span className="w-14 flex-none">Any</span>
        <input
          type="color"
          aria-label={pickerLabel}
          value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}
          onChange={(e) => onPick(e.target.value.toUpperCase())}
          className="h-6 w-10 cursor-pointer rounded border border-input bg-transparent p-0.5"
        />
        <span className="font-mono text-[11px] tabular-nums">{value.toUpperCase()}</span>
      </label>
    </div>
  );
}

/** A number box that lets the user clear it mid-typing; only valid values reach the book. */
function NumberField({
  id, value, min, max, onValue,
}: { id: string; value: number; min: number; max: number; onValue: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => { setDraft((d) => (Number(d) === value ? d : String(value))); }, [value]);
  return (
    <Input
      id={id}
      type="number"
      inputMode="decimal"
      min={min}
      max={max}
      step={0.5}
      value={draft}
      className="h-8 w-20 tabular-nums"
      onChange={(e) => {
        setDraft(e.target.value);
        const v = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(v) && v >= min && v <= max) onValue(v);
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <Label htmlFor={htmlFor} className="w-20 flex-none text-xs font-normal text-muted-foreground">{label}</Label>
      <div className="flex min-w-0 flex-1 items-center gap-2">{children}</div>
    </div>
  );
}

function SliderRow({
  label, value, min, max, step, format, onValue,
}: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onValue: (v: number) => void }) {
  return (
    <Row label={label}>
      <Slider aria-label={label} min={min} max={max} step={step} value={[value]} onValueChange={([v]) => onValue(v)} />
      <span className="w-11 flex-none text-right text-xs tabular-nums text-muted-foreground">{format(value)}</span>
    </Row>
  );
}

function Toggle({ pressed, onClick, children, label, disabled }: { pressed: boolean; onClick: () => void; children: ReactNode; label: string; disabled?: boolean }) {
  return (
    <Button
      type="button" variant="outline" size="xs" aria-pressed={pressed} aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className={cn(pressed && 'border-foreground/40 bg-accent text-foreground')}
    >
      {children}
    </Button>
  );
}

// ---------------------------------------------------------------------------

export interface TextLayerPanelProps {
  layer: TextLayer;
  /** Shown in the header ("Text 2" for the second added layer). */
  name: string;
  colors: ThemeColors;
  /** Up to 5 colours sampled from the cover's background image. */
  sampled: string[];
  /** The background under the layer, when known, for the contrast hint. */
  ground: string | null;
  onChange: (patch: Partial<TextLayer>, merge?: string) => void;
  onStyle: (patch: Partial<TextStyle>, merge?: string) => void;
  onDelete: () => void;
}

/** Every property of one text layer. Changes go straight to the book; typing and sliding merge into one undo step. */
export default function TextLayerPanel({ layer, name, colors, sampled, ground, onChange, onStyle, onDelete }: TextLayerPanelProps) {
  const s = layer.style;
  const id = layer.id;
  const builtIn = layer.role !== 'custom';
  const ratio = ground ? contrastRatio(s.band ? s.band.color : ground, s.color) : null;
  const theme = [colors.ink, colors.paper, colors.accent, colors.muted, '#FFFFFF', '#000000'];
  const swatchGroups = [{ label: 'Theme', colors: [...new Set(theme.map((c) => c.toUpperCase()))] }, { label: 'From cover', colors: sampled }];

  const setFont = (font: string) => onStyle({ font, ...faceFor(font, s.weight, s.italic) });

  return (
    <div aria-label={`${name} settings`} role="group">
      <header className="flex items-center justify-between gap-2 px-5 pb-1 pt-4">
        <h2 className="truncate text-lg">{name}</h2>
        <div className="flex items-center gap-1">
          {layer.panel !== 'spine' && (
            <Select value={layer.panel} onValueChange={(v) => onChange({ panel: v as TextLayer['panel'] })}>
              <SelectTrigger size="sm" aria-label="Panel" className="h-7 gap-1 px-2 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="front">Front</SelectItem>
                <SelectItem value="back">Back</SelectItem>
              </SelectContent>
            </Select>
          )}
          <Button
            variant="ghost" size="icon-sm" aria-label={layer.visible ? 'Hide layer' : 'Show layer'} aria-pressed={!layer.visible}
            title={layer.visible ? 'Hide on the cover' : 'Show on the cover'} onClick={() => onChange({ visible: !layer.visible })}
          >
            {layer.visible ? <Eye /> : <EyeOff />}
          </Button>
        </div>
      </header>

      <Section title="Words">
        <Label htmlFor={`text-${id}`} className="sr-only">Text</Label>
        <Textarea
          id={`text-${id}`}
          value={layer.text}
          rows={layer.role === 'back' ? 5 : 2}
          className="min-h-0 resize-y"
          placeholder={layer.role === 'back' ? 'A few lines for the back cover' : 'Type here'}
          onChange={(e) => onChange({ text: e.target.value }, `text:${id}`)}
        />
        {!layer.visible && <p className="text-xs text-muted-foreground">Hidden on the cover. Use the eye to show it again.</p>}
      </Section>

      <Section title="Type">
        <Row label="Font">
          <Select value={s.font} onValueChange={setFont}>
            <SelectTrigger aria-label="Font" className="h-8 w-full" style={{ fontFamily: fontStack(s.font) }}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BUNDLED_FONTS.map((f) => (
                <SelectItem key={f} value={f} style={{ fontFamily: fontStack(f), fontSize: '15px' }}>{f}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Row>
        <Row label="Size (pt)" htmlFor={`size-${id}`}>
          <NumberField id={`size-${id}`} value={s.sizePt} min={4} max={200} onValue={(v) => onStyle({ sizePt: v }, `size:${id}`)} />
          <Toggle label="Italic" pressed={s.italic} disabled={!hasItalic(s.font)} onClick={() => onStyle({ italic: !s.italic })}>
            <Italic />
          </Toggle>
        </Row>
        <Row label="Weight">
          <Segmented
            label="Weight"
            value={String(s.weight)}
            onChange={(v) => onStyle({ weight: Number(v) })}
            options={[300, 400, 500, 600, 700].map((w) => ({
              value: String(w), label: WEIGHT_NAMES[w], disabled: !hasWeight(s.font, w),
              icon: <span style={{ fontFamily: fontStack(s.font), fontWeight: w, fontSize: 13 }}>Aa</span>,
            }))}
          />
        </Row>
        <Row label="Case">
          <Segmented
            label="Case"
            value={s.textCase}
            onChange={(v) => onStyle({ textCase: v })}
            options={[
              { value: 'none', label: 'As typed', icon: <span className="text-[12px]">Aa</span> },
              { value: 'upper', label: 'Upper case', icon: <span className="text-[11px] tracking-wide">AA</span> },
              { value: 'title', label: 'Title case', icon: <span className="text-[12px]">Ab Cd</span> },
            ]}
          />
        </Row>
        <Row label="Align">
          <Segmented
            label="Align"
            value={s.align}
            onChange={(v) => onStyle({ align: v })}
            options={[
              { value: 'left', label: 'Align left', icon: <AlignLeft /> },
              { value: 'center', label: 'Align centre', icon: <AlignCenter /> },
              { value: 'right', label: 'Align right', icon: <AlignRight /> },
            ]}
          />
        </Row>
        <SliderRow
          label="Spacing" value={s.letterSpacingEm} min={-0.06} max={0.4} step={0.005}
          format={(v) => `${v > 0 ? '+' : ''}${Math.round(v * 1000) / 10}%`} onValue={(v) => onStyle({ letterSpacingEm: v }, `spacing:${id}`)}
        />
        {layer.panel !== 'spine' && (
          <SliderRow
            label="Line height" value={s.lineHeight} min={0.8} max={2} step={0.01}
            format={(v) => v.toFixed(2)} onValue={(v) => onStyle({ lineHeight: v }, `leading:${id}`)}
          />
        )}
      </Section>

      <Section title="Colour">
        <Swatches value={s.color} groups={swatchGroups} onPick={(c) => onStyle({ color: c }, `color:${id}`)} pickerLabel="Text colour" />
        {ratio !== null && ratio < LOW_CONTRAST && (
          <p role="status" className="flex items-center gap-1.5 text-xs text-amber-800">
            <TriangleAlert className="size-3.5 flex-none" />
            Low contrast here ({ratio.toFixed(1)}:1). It may be hard to read in print.
          </p>
        )}
      </Section>

      <Section title="Effects">
        <div className="flex flex-wrap gap-1.5">
          <Toggle label="Shadow" pressed={s.shadow} onClick={() => onStyle({ shadow: !s.shadow })}>Shadow</Toggle>
          <Toggle
            label="Outline" pressed={!!s.outline}
            onClick={() => onStyle({ outline: s.outline ? null : { color: contrastRatio(s.color, '#000000') > contrastRatio(s.color, '#FFFFFF') ? '#000000' : '#FFFFFF', widthPt: 0.75 } })}
          >
            Outline
          </Toggle>
          {layer.panel !== 'spine' && (
            <Toggle label="Band" pressed={!!s.band} onClick={() => onStyle({ band: s.band ? null : { color: colors.paper, opacity: 0.92 } })}>Band</Toggle>
          )}
        </div>
        {s.outline && (
          <div className="space-y-2 rounded-md bg-muted/60 p-2.5">
            <SliderRow
              label="Outline" value={s.outline.widthPt} min={0.25} max={3} step={0.05} format={(v) => `${v.toFixed(2)}pt`}
              onValue={(v) => onStyle({ outline: { ...s.outline!, widthPt: v } }, `outline:${id}`)}
            />
            <Swatches value={s.outline.color} groups={[{ label: 'Theme', colors: [...new Set(theme)] }]} pickerLabel="Outline colour"
              onPick={(c) => onStyle({ outline: { ...s.outline!, color: c } })} />
          </div>
        )}
        {s.band && (
          <div className="space-y-2 rounded-md bg-muted/60 p-2.5">
            <SliderRow
              label="Band" value={s.band.opacity} min={0.2} max={1} step={0.01} format={(v) => `${Math.round(v * 100)}%`}
              onValue={(v) => onStyle({ band: { ...s.band!, opacity: v } }, `band:${id}`)}
            />
            <Swatches value={s.band.color} groups={[{ label: 'Theme', colors: [...new Set(theme)] }, { label: 'From cover', colors: sampled }]}
              pickerLabel="Band colour" onPick={(c) => onStyle({ band: { ...s.band!, color: c } })} />
          </div>
        )}
      </Section>

      {!builtIn && (
        <Section title="Layer">
          <Button variant="outline" size="sm" className="w-full text-destructive" onClick={onDelete}>
            <Trash2 /> Delete layer
          </Button>
        </Section>
      )}
    </div>
  );
}
