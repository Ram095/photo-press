import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Sparkles } from 'lucide-react';
import type { Book, CoverArt, ModelChoice, PhotoMeta } from '@shared/book';
import type { JobProgress, ProviderOption } from '@shared/api';
import { ART_STYLES } from '@shared/art';
import { setCover } from '@shared/bookOps';
import { ApiError, artUrl, getBook, getJob, getProviders, startArt, suggestArtPrompt, thumbUrl } from '@/api';
import { ModelPicker } from '@/components/ModelPicker';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { Segmented } from './TextLayerPanel';

const LOST = 'Lost contact with the artwork job.';
const NO_KEY = 'Add a Gemini or OpenAI key to enable AI artwork';
const COUNTS = [2, 3, 4] as const;
type Count = (typeof COUNTS)[number];
type Mode = CoverArt['mode'];

export interface CoverArtPanelProps {
  book: Book;
  apply: (op: (b: Book) => Book) => boolean;
  /** The project's photos by id (for the restyle picker). */
  photos: Record<string, PhotoMeta>;
}

const enabled = (o: ProviderOption) => !o.disabledReason && o.models.length > 0;

/** Adds artworks the server made (it only ever appends) without touching anything else the user has edited. */
export function mergeArts(b: Book, server: Book): Book {
  const have = new Set(b.coverArts.map((a) => a.id));
  const added = server.coverArts.filter((a) => !have.has(a.id));
  if (!added.length) return b;
  return { ...b, coverArts: [...b.coverArts, ...added], provenance: { ...b.provenance, art: server.provenance.art ?? b.provenance.art } };
}

/** AI cover artwork: prompt, style and model, a progress view, this run's results and the history of every past one. */
export default function CoverArtPanel({ book, apply, photos }: CoverArtPanelProps) {
  const id = book.id;
  const [options, setOptions] = useState<ProviderOption[] | null>(null);
  const [mode, setMode] = useState<Mode>('fromTrip');
  const [style, setStyle] = useState<string>(ART_STYLES[0]);
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [edited, setEdited] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [count, setCount] = useState<Count>(3);
  const [running, setRunning] = useState(false);
  const [job, setJob] = useState<JobProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<string[]>([]);
  const before = useRef<Set<string>>(new Set());
  const bookRef = useRef(book);
  bookRef.current = book;

  useEffect(() => {
    let live = true;
    getProviders().then((p) => live && setOptions(p.art), () => live && setOptions([]));
    return () => { live = false; };
  }, []);

  // A job started earlier (the user left the tab and came back) is followed, not restarted.
  useEffect(() => {
    let live = true;
    getJob(id, 'art').then((j) => {
      if (live && j && j.phase !== 'done' && j.phase !== 'error') { setJob(j); setRunning(true); }
    }, () => {});
    return () => { live = false; };
  }, [id]);

  const choice = book.models.art;
  const current = options?.find((o) => enabled(o) && o.provider === choice.provider)?.models.find((m) => m.id === choice.model);
  const canEdit = current?.capabilities.imageEdit ?? false;
  const photoList = Object.values(photos);

  // Prefill the prompt from the trip's places and moods until the user edits it.
  const wantsPrompt = !!options?.some(enabled) && (mode === 'fromTrip' || !!sourceId);
  useEffect(() => {
    if (!wantsPrompt || edited) return;
    let live = true;
    setSuggesting(true);
    setError(null);
    suggestArtPrompt(id, { mode, style, sourcePhotoId: mode === 'fromPhoto' ? sourceId : null }).then(
      (r) => { if (live) { setPrompt(r.prompt); setSuggesting(false); } },
      (e: Error) => { if (live) { setSuggesting(false); setError(e.message); } },
    );
    return () => { live = false; setSuggesting(false); };
  }, [id, mode, style, sourceId, wantsPrompt, edited]);

  const finish = useCallback(async () => {
    try {
      const server = await getBook(id);
      setFresh(server.coverArts.filter((a) => !before.current.has(a.id)).map((a) => a.id));
      apply((b) => mergeArts(b, server));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the new artwork');
    }
    setRunning(false);
    setJob(null);
  }, [id, apply]);

  // Same lost-contact rules as Create: 5 failed polls in a row, or no job for 5 s, ends with an error and Try again.
  useEffect(() => {
    if (!running) return;
    let live = true;
    let failures = 0;
    let nullSince: number | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = (msg: string) => { clearInterval(timer); setRunning(false); setJob(null); setError(msg); };
    const tick = async () => {
      let j: JobProgress | null;
      try {
        j = await getJob(id, 'art');
      } catch {
        if (live && ++failures >= 5) stop(LOST);
        return;
      }
      if (!live) return;
      failures = 0;
      if (!j) {
        nullSince ??= Date.now();
        if (Date.now() - nullSince >= 5000) stop(LOST);
        return;
      }
      nullSince = null;
      setJob(j);
      if (j.phase === 'done') { clearInterval(timer); void finish(); }
      if (j.phase === 'error') { clearInterval(timer); stop(j.error ?? j.message); }
    };
    void tick();
    timer = setInterval(tick, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [running, id, finish]);

  const generate = async () => {
    setError(null);
    setFresh([]);
    before.current = new Set(bookRef.current.coverArts.map((a) => a.id));
    try {
      await startArt(id, { mode, style, sourcePhotoId: mode === 'fromPhoto' ? sourceId : null, prompt, count });
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) { // 409: one is already running; follow it
        setError(e instanceof Error ? e.message : 'Could not start the artwork');
        return;
      }
    }
    setJob(null);
    setRunning(true);
  };

  const setChoice = (c: ModelChoice) => apply((b) => ({ ...b, models: { ...b.models, art: c } }));
  const useArt = (artId: string) => apply((b) => setCover(b, { background: { kind: 'art', artId } }));

  if (!options) return <p className="text-xs text-muted-foreground">Checking AI artwork…</p>;
  if (!options.some(enabled)) {
    return (
      <div className="flex items-start gap-2.5 rounded-md border border-dashed border-border p-3 text-xs leading-relaxed text-muted-foreground">
        <Sparkles className="mt-0.5 size-4 flex-none text-primary" />
        <p>{NO_KEY}</p>
      </div>
    );
  }

  const history = [...book.coverArts].reverse();
  const picked = book.cover.background.kind === 'art' ? book.cover.background.artId : null;
  const unit = current?.cost.perImageUsd;
  const cost = !current ? null : choice.provider === 'fake' ? 'free (offline test model)'
    : unit ? `about $${(unit * count).toFixed(2)} for ${count}` : null;
  const blocked = !current ? 'Pick an available art model.'
    : mode === 'fromPhoto' && !canEdit ? "This model can't restyle a photo — pick another or use From the trip"
    : mode === 'fromPhoto' && !sourceId ? 'Pick a photo to restyle.'
    : !prompt.trim() ? 'Write a prompt first.' : null;
  const pct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;

  return (
    <div className="space-y-3.5">
      <Segmented
        label="Artwork source"
        value={mode}
        onChange={(m) => { setMode(m); setEdited(false); }}
        options={[{ value: 'fromTrip', label: 'From the trip' }, { value: 'fromPhoto', label: 'Restyle a photo' }]}
      />

      <div role="group" aria-label="Style" className="flex flex-wrap gap-1">
        {ART_STYLES.map((s) => (
          <button
            key={s}
            type="button"
            aria-pressed={style === s}
            onClick={() => { setStyle(s); setEdited(false); }}
            className={cn(
              'rounded-full border px-2.5 py-1 text-xs capitalize outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring',
              style === s ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
            )}
          >
            {s}
          </button>
        ))}
      </div>

      {mode === 'fromPhoto' && (
        <div role="radiogroup" aria-label="Photo to restyle" className="grid max-h-40 grid-cols-5 gap-1 overflow-y-auto pr-0.5">
          {photoList.map((p) => (
            <button
              key={p.id}
              type="button"
              role="radio"
              aria-checked={sourceId === p.id}
              aria-label={`Restyle ${p.fileName}`}
              onClick={() => { setSourceId(p.id); setEdited(false); }}
              className={cn('aspect-square overflow-hidden rounded-[4px] bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring', sourceId === p.id && 'ring-2 ring-primary')}
            >
              <img src={thumbUrl(id, p.id)} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
            </button>
          ))}
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label htmlFor="art-prompt" className="text-[11px] uppercase tracking-wider text-muted-foreground">Prompt</label>
          {edited && wantsPrompt && (
            <button type="button" className="text-[11px] text-primary underline-offset-2 hover:underline" onClick={() => setEdited(false)}>
              Suggest again
            </button>
          )}
        </div>
        <Textarea
          id="art-prompt"
          rows={5}
          value={prompt}
          placeholder={suggesting ? 'Writing a prompt from your photos…' : 'Describe the cover you want. The AI will not add any text.'}
          onChange={(e) => { setPrompt(e.target.value); setEdited(true); }}
          className="text-xs leading-relaxed"
        />
      </div>

      <ModelPicker job="art" options={options} value={choice} onChange={setChoice} />

      <div className="flex items-center gap-2">
        <Segmented
          label="How many"
          className="w-24 flex-none"
          value={String(count)}
          onChange={(v) => setCount(Number(v) as Count)}
          options={COUNTS.map((n) => ({ value: String(n), label: String(n) }))}
        />
        <Button className="flex-1" disabled={running || suggesting || !!blocked} onClick={() => void generate()}>
          <Sparkles /> Generate {count}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        {blocked ?? (cost ? `Cost: ${cost}.` : 'Cost depends on your provider.')}
      </p>

      {running && (
        <div role="status" aria-live="polite" className="space-y-1.5 rounded-md border bg-card p-3">
          <div className="flex items-center gap-2 text-xs"><Loader2 className="size-4 animate-spin text-primary" /> Painting the cover</div>
          <p className="text-xs text-muted-foreground">{job?.message ?? 'Starting'}. This can take a minute or two.</p>
          <div className="h-1 overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-all" style={{ width: `${pct}%` }} /></div>
        </div>
      )}

      {error && !running && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/30 p-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 flex-none text-destructive" />
          <div className="flex-1 space-y-2">
            <p>{error}</p>
            {!blocked && <Button size="sm" variant="outline" onClick={() => void generate()}>Try again</Button>}
          </div>
        </div>
      )}

      {fresh.length > 0 && (
        <ArtGrid title="New artwork" ids={fresh} arts={book.coverArts} bookId={id} picked={picked} onPick={useArt} />
      )}
      {history.length > 0 && (
        <ArtGrid title="History" ids={history.map((a) => a.id)} arts={book.coverArts} bookId={id} picked={picked} onPick={useArt} />
      )}
    </div>
  );
}

function ArtGrid({ title, ids, arts, bookId, picked, onPick }: {
  title: string; ids: string[]; arts: CoverArt[]; bookId: string; picked: string | null; onPick: (artId: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-[11px] uppercase tracking-wider text-muted-foreground">{title}</h4>
      <div role="radiogroup" aria-label={title} className="grid grid-cols-3 gap-1.5">
        {ids.map((artId) => {
          const a = arts.find((x) => x.id === artId);
          if (!a) return null;
          return (
            <button
              key={artId}
              type="button"
              role="radio"
              aria-checked={picked === artId}
              aria-label={`Use ${a.style} artwork from ${new Date(a.createdAt).toLocaleString()}`}
              title={a.prompt}
              onClick={() => onPick(artId)}
              className={cn('aspect-square overflow-hidden rounded-[4px] bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring', picked === artId && 'ring-2 ring-primary')}
            >
              <img src={artUrl(bookId, artId)} alt="" loading="lazy" draggable={false} className="size-full object-cover" />
            </button>
          );
        })}
      </div>
    </div>
  );
}
