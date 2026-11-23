import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { Book, Job, ModelChoice, PrintSettings, Provenance } from '@shared/book';
import type { ProvidersResponse } from '@shared/api';
import { PRINT_LIMITS, TRIM_10_25, TRIM_8_25, coverSheet, spineWidthMm } from '@shared/print';
import { getPrintPresets, getProviders, putPrintPresets } from '@/api';
import { ModelPicker } from '@/components/ModelPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

type Apply = (op: (b: Book) => Book) => boolean;

const ROWS: { job: Job; label: string; verb: string }[] = [
  { job: 'understand', label: 'Photo understanding', verb: 'Photos read with' },
  { job: 'plan', label: 'Book planning & writing', verb: 'Book planned and written with' },
  { job: 'art', label: 'Cover artwork', verb: 'Cover art made with' },
];
const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', openai: 'OpenAI', deepseek: 'DeepSeek', fake: 'Fake' };

const fmt = (n: number) => String(Math.round(n * 100) / 100);
const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

function provenanceLine(job: Job, verb: string, p: Provenance | undefined, providers: ProvidersResponse | null): string {
  if (!p) return job === 'art' ? 'No cover art made yet' : 'Not run yet';
  const label = providers?.[job].flatMap((o) => o.models).find((m) => m.id === p.model)?.label ?? p.model;
  return `${verb} ${PROVIDER_NAMES[p.provider] ?? p.provider} · ${label} on ${day(p.at)}`;
}

export default function SettingsPanel({ book, apply }: { book: Book; apply: Apply }) {
  return (
    <Tabs defaultValue="models">
      <TabsList>
        <TabsTrigger value="models">AI models</TabsTrigger>
        <TabsTrigger value="print">Print</TabsTrigger>
      </TabsList>
      <TabsContent value="models"><ModelsTab book={book} apply={apply} /></TabsContent>
      <TabsContent value="print"><PrintTab book={book} apply={apply} /></TabsContent>
    </Tabs>
  );
}

function ModelsTab({ book, apply }: { book: Book; apply: Apply }) {
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { getProviders().then(setProviders, (e: Error) => setError(e.message)); }, []);

  const choose = (job: Job, c: ModelChoice) => apply((b) => ({ ...b, models: { ...b.models, [job]: c } }));

  if (error) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  if (!providers) return <p className="text-sm text-muted-foreground">Loading models…</p>;
  return (
    <div className="space-y-5">
      {ROWS.map(({ job, label, verb }) => (
        <div key={job} className="space-y-1.5">
          <ModelPicker job={job} label={label} options={providers[job]} value={book.models[job]} onChange={(c) => choose(job, c)} />
          <p className="text-xs text-muted-foreground">Applies to what you run next</p>
          <p className="text-xs">{provenanceLine(job, verb, book.provenance[job], providers)}</p>
        </div>
      ))}
    </div>
  );
}

type NumKey = 'trimMm' | 'bleedMm' | 'safeMm' | 'gutterMm' | 'wrapMm' | 'paperThicknessMm' | 'spineExtraMm';

/**
 * For the Sheet's `onEscapeKeyDown`: Radix closes on Escape at the document (capture phase), before a field's own
 * handler runs. Escape in a field with an unsaved draft should revert that field instead, so veto the dismissal.
 */
export function keepOpenForDirtyField(e: KeyboardEvent): void {
  if (e.target instanceof HTMLElement && e.target.dataset.dirty === 'true') e.preventDefault();
}

/**
 * A mm field. Typing shows validation live but applies nothing; the value is committed on blur or Enter
 * (one undo step per commit). Escape reverts to the last applied value. `onDraft` previews a valid draft
 * (undefined when invalid or settled) so readouts can follow along without committing.
 */
function MmField({ id, label, name, value, range, nullable, onCommit, onDraft }: {
  id: string; label: string; name: string; value: number | null; range: readonly [number, number];
  nullable?: boolean; onCommit: (n: number | null) => void; onDraft?: (n: number | null | undefined) => void;
}) {
  const show = (v: number | null) => (v === null ? '' : fmt(v));
  const [draft, setDraft] = useState(show(value));
  const [error, setError] = useState<string | null>(null);
  // Follow outside changes (undo, preset) unless the user is mid-typing something invalid.
  useEffect(() => {
    if (error) return;
    const cur = draft.trim() === '' ? null : Number(draft);
    if (cur !== value) { setDraft(show(value)); onDraft?.(undefined); }
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The draft's value: a number, null (blank, when allowed) or an error message. */
  const parse = (text: string): { ok: true; n: number | null } | { ok: false; msg: string } => {
    const msg = `${name} must be ${range[0]}–${range[1]} mm${nullable ? ' (or blank)' : ''}`;
    if (text.trim() === '') return nullable ? { ok: true, n: null } : { ok: false, msg };
    const n = Number(text);
    return Number.isFinite(n) && n >= range[0] && n <= range[1] ? { ok: true, n } : { ok: false, msg };
  };

  const change = (text: string) => {
    setDraft(text);
    const r = parse(text);
    setError(r.ok ? null : r.msg);
    onDraft?.(r.ok ? r.n : undefined);
  };

  const commit = () => {
    const r = parse(draft);
    if (!r.ok) { setError(r.msg); return; }
    if (r.n !== value) onCommit(r.n);
    onDraft?.(undefined);
  };

  const revert = () => { setDraft(show(value)); setError(null); onDraft?.(undefined); };

  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs">{label}</Label>
      <Input
        id={id} inputMode="decimal" value={draft} data-dirty={error !== null || draft !== show(value) ? 'true' : undefined} aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-err` : undefined} onChange={(e) => change(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') { e.stopPropagation(); revert(); }
        }}
      />
      {error && <p id={`${id}-err`} className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

const FIELDS: { key: NumKey; label: string; name: string }[] = [
  { key: 'bleedMm', label: 'Bleed (mm)', name: 'Bleed' },
  { key: 'safeMm', label: 'Safe margin (mm)', name: 'Safe margin' },
  { key: 'gutterMm', label: 'Gutter (mm)', name: 'Gutter' },
  { key: 'wrapMm', label: 'Cover wrap (mm)', name: 'Cover wrap' },
  { key: 'paperThicknessMm', label: 'Paper thickness (mm)', name: 'Paper thickness' },
  { key: 'spineExtraMm', label: 'Spine extra (mm)', name: 'Spine extra' },
];

const sameSettings = (a: PrintSettings, b: PrintSettings) => (Object.keys(a) as (keyof PrintSettings)[]).every((k) => a[k] === b[k]);
const CUSTOM = '__custom';

function PrintTab({ book, apply }: { book: Book; apply: Apply }) {
  const print = book.print;
  const [presets, setPresets] = useState<PrintSettings[]>([]);
  const [customTrim, setCustomTrim] = useState(false);
  const [trimChanged, setTrimChanged] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Partial<PrintSettings>>({});
  const draftOf = (key: keyof PrintSettings) => (n: number | null | undefined) =>
    setPreview((p) => { const { [key]: _gone, ...rest } = p; return n === undefined ? rest : { ...rest, [key]: n }; });

  useEffect(() => { getPrintPresets().then(setPresets, (e: Error) => toast.error(e.message)); }, []);

  const write = (patch: Partial<PrintSettings>) => {
    if (patch.trimMm !== undefined && patch.trimMm !== print.trimMm) setTrimChanged(true);
    apply((b) => ({ ...b, print: { ...b.print, ...patch } }));
  };

  const trimChoice = customTrim || (print.trimMm !== TRIM_8_25 && print.trimMm !== TRIM_10_25) ? 'custom' : String(print.trimMm);
  const matching = presets.find((p) => sameSettings(p, print));
  const current = presets.find((p) => p.presetName === print.presetName);

  const savePresets = async (next: PrintSettings[]) => {
    setBusy(true);
    try {
      setPresets(await putPrintPresets(next));
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not save presets');
      return false;
    } finally { setBusy(false); }
  };

  const saveAs = async () => {
    const n = name.trim();
    if (!n) return setNameError('Give the preset a name');
    if (presets.some((p) => p.presetName.toLowerCase() === n.toLowerCase())) return setNameError('A preset with that name already exists');
    const saved = { ...print, presetName: n };
    if (await savePresets([...presets, saved])) {
      write({ presetName: n });
      setNaming(false); setName(''); setNameError(null);
      toast.success(`Saved preset “${n}”`);
    }
  };

  const update = async () => {
    if (!current) return;
    if (await savePresets(presets.map((p) => (p === current ? { ...print } : p)))) toast.success(`Updated preset “${print.presetName}”`);
  };

  const shown = { ...print, ...preview };
  const sheet = coverSheet(book.pages.length, shown);

  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="print-preset" className="text-xs uppercase tracking-wider text-muted-foreground">Preset</Label>
        <Select
          value={matching?.presetName ?? CUSTOM}
          onValueChange={(v) => {
            const p = presets.find((x) => x.presetName === v);
            if (!p) return;
            if (p.trimMm !== print.trimMm) setTrimChanged(true);
            setCustomTrim(false);
            apply((b) => ({ ...b, print: { ...p } }));
          }}
        >
          <SelectTrigger id="print-preset" aria-label="Preset" className="w-full bg-card"><SelectValue /></SelectTrigger>
          <SelectContent>
            {!matching && <SelectItem value={CUSTOM} disabled>{`${print.presetName} (edited)`}</SelectItem>}
            {presets.map((p) => <SelectItem key={p.presetName} value={p.presetName}>{p.presetName}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => { setNaming(true); setNameError(null); }}>Save as preset…</Button>
          <Button variant="outline" size="sm" disabled={!current || busy || (!!matching && matching === current)} onClick={update}>Update preset</Button>
        </div>
        {naming && (
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Input aria-label="Preset name" value={name} autoFocus placeholder="Preset name" onChange={(e) => { setName(e.target.value); setNameError(null); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveAs(); }} />
              <Button size="sm" disabled={busy} onClick={() => void saveAs()}>Save</Button>
              <Button size="sm" variant="ghost" onClick={() => { setNaming(false); setNameError(null); }}>Cancel</Button>
            </div>
            {nameError && <p className="text-xs text-destructive">{nameError}</p>}
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="print-trim" className="text-xs">Trim size</Label>
        <Select
          value={trimChoice}
          onValueChange={(v) => {
            if (v === 'custom') { setCustomTrim(true); return; }
            setCustomTrim(false);
            write({ trimMm: v === String(TRIM_10_25) ? TRIM_10_25 : TRIM_8_25 });
          }}
        >
          <SelectTrigger id="print-trim" aria-label="Trim size" className="w-full bg-card"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={String(TRIM_8_25)}>8.25 in</SelectItem>
            <SelectItem value={String(TRIM_10_25)}>10.25 in</SelectItem>
            <SelectItem value="custom">Custom</SelectItem>
          </SelectContent>
        </Select>
        {trimChoice === 'custom' && (
          <MmField id="print-trimMm" label="Trim (mm)" name="Trim" value={print.trimMm} range={PRINT_LIMITS.trimMm} onCommit={(n) => write({ trimMm: n ?? print.trimMm })} onDraft={draftOf('trimMm')} />
        )}
        {trimChanged && <p className="text-xs text-muted-foreground">Changing size keeps your layout; check photo sharpness badges</p>}
      </div>

      <div className="grid grid-cols-2 gap-3">
        {FIELDS.map((f) => (
          <MmField key={f.key} id={`print-${f.key}`} label={f.label} name={f.name} value={print[f.key]} range={PRINT_LIMITS[f.key]}
            onCommit={(n) => n !== null && write({ [f.key]: n })} onDraft={draftOf(f.key)} />
        ))}
        <MmField id="print-spineOverrideMm" label="Spine override (mm)" name="Spine override" nullable value={print.spineOverrideMm}
          range={PRINT_LIMITS.spineOverrideMm} onCommit={(n) => write({ spineOverrideMm: n })} onDraft={draftOf('spineOverrideMm')} />
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={print.cropMarks} onChange={(e) => write({ cropMarks: e.target.checked })} />
        Crop marks
      </label>

      <div className="rounded-md border border-border/70 bg-muted/40 p-3 text-sm" aria-live="polite">
        <p>Spine: {fmt(spineWidthMm(book.pages.length, shown))} mm</p>
        <p>Cover sheet: {fmt(sheet.w)} × {fmt(sheet.h)} mm</p>
      </div>
    </div>
  );
}
