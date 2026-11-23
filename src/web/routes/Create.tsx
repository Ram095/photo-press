import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Upload } from 'lucide-react';
import type { Book, Job, PhotoMeta } from '@shared/book';
import type { JobProgress, Models, ProvidersResponse, SkippedFile } from '@shared/api';
import { pageTarget } from '@shared/pageTarget';
import { ApiError, createProject, estimate, getJob, getProviders, putBook, startBuild, thumbUrl, uploadPhotos } from '@/api';
import { BuildProgress } from '@/components/BuildProgress';
import { ModelPicker } from '@/components/ModelPicker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Slider } from '@/components/ui/slider';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

const MAX_THUMBS = 48;
const IMAGE_RE = /\.(jpe?g|png|heic|heif)$/i;
const LOST = 'Lost contact with the build.';
const JOBS: Job[] = ['understand', 'plan', 'art'];

export default function Create() {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [adjust, setAdjust] = useState(0);
  const [book, setBook] = useState<Book | null>(null);
  const [photos, setPhotos] = useState<PhotoMeta[]>([]);
  const [skipped, setSkipped] = useState<SkippedFile[]>([]);
  const [unsent, setUnsent] = useState<File[]>([]);
  const [upload, setUpload] = useState<{ sent: number; total: number } | null>(null);
  const [picked, setPicked] = useState<Partial<Models>>({});
  const [providers, setProviders] = useState<ProvidersResponse | null>(null);
  const [usd, setUsd] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [building, setBuilding] = useState(false);
  const [job, setJob] = useState<JobProgress | null>(null);
  const [dragging, setDragging] = useState(false);
  const projectRef = useRef<Promise<Book> | null>(null);
  const nameRef = useRef(name);
  const noteRef = useRef(note);
  nameRef.current = name;
  noteRef.current = note;

  useEffect(() => {
    getProviders().then(setProviders, (e: Error) => setError(e.message));
  }, []);

  const addFiles = useCallback(async (list: File[]) => {
    const files = list.filter((f) => IMAGE_RE.test(f.name) || f.type.startsWith('image/'));
    if (!files.length) return;
    setError(null);
    // The project is created on the first drop so thumbnails (and HEIC previews) come from the server.
    // Only a failed createProject clears the ref; a failed upload keeps the project for the next drop.
    if (!projectRef.current) {
      const created = createProject(nameRef.current.trim() || 'Untitled trip', noteRef.current);
      projectRef.current = created;
      created.catch(() => { if (projectRef.current === created) projectRef.current = null; });
    }
    let sent = 0;
    try {
      const b = await projectRef.current;
      setBook(b);
      setUpload({ sent: 0, total: files.length });
      await uploadPhotos(b.id, files, (n, total) => setUpload({ sent: n, total }), (chunk, n) => {
        sent = n;
        setPhotos((p) => [...p, ...chunk.photos]);
        setSkipped((s) => [...s, ...chunk.skipped]);
      });
    } catch (e) {
      setUnsent((u) => [...u, ...files.slice(sent)]);
      setError(e instanceof Error ? e.message : 'Upload failed');
    } finally {
      setUpload(null);
    }
  }, []);

  const retryUnsent = () => {
    const files = unsent;
    setUnsent([]);
    void addFiles(files);
  };

  // Server defaults come with the project; if a default has no usable provider (no key), or before the
  // project exists, fall back to the first enabled provider for that job.
  const models: Models | null = providers ? (Object.fromEntries(JOBS.map((j) => {
    const usable = (c?: { provider: string; model: string }) =>
      c !== undefined && providers[j].some((o) => !o.disabledReason && o.provider === c.provider && o.models.some((m) => m.id === c.model));
    const first = providers[j].find((o) => !o.disabledReason && o.models[0]);
    const fallback = first ? { provider: first.provider, model: first.models[0]!.id } : book?.models[j] ?? { provider: 'claude', model: '' };
    return [j, picked[j] ?? (usable(book?.models[j]) ? book!.models[j] : fallback)];
  })) as Models) : null;
  const bookId = book?.id;
  const understand = models?.understand;
  const plan = models?.plan;
  useEffect(() => {
    if (!bookId || !understand || !plan || photos.length === 0) return;
    let live = true;
    Promise.all([
      estimate(bookId, 'understand', understand.provider, understand.model),
      estimate(bookId, 'plan', plan.provider, plan.model),
    ]).then(([a, b]) => live && setUsd(a.usd + b.usd), () => live && setUsd(null));
    return () => { live = false; };
  }, [bookId, understand, plan, photos.length]);

  // Poll the job once a second while building. Give up (with a Try again) after 5 failed fetches in a row,
  // or when the server reports no job for 5 s (it restarted: jobs live in memory).
  useEffect(() => {
    if (!building || !bookId) return;
    let live = true;
    let failures = 0;
    let nullSince: number | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    const lost = () => {
      clearInterval(timer);
      setJob({ kind: 'build', phase: 'error', done: 0, total: 0, message: LOST, error: LOST });
    };
    const tick = async () => {
      let j: JobProgress | null;
      try {
        j = await getJob(bookId);
      } catch {
        if (live && ++failures >= 5) lost();
        return;
      }
      if (!live) return;
      failures = 0;
      if (!j) {
        nullSince ??= Date.now();
        if (Date.now() - nullSince >= 5000) lost();
        return;
      }
      nullSince = null;
      setJob(j);
      if (j.phase === 'done') navigate(`/book/${bookId}`);
      if (j.phase === 'done' || j.phase === 'error') clearInterval(timer);
    };
    void tick();
    timer = setInterval(tick, 1000);
    return () => { live = false; clearInterval(timer); };
  }, [building, bookId, navigate]);

  const make = async () => {
    if (!book || !models) return;
    setError(null);
    try {
      await putBook({ ...book, name: name.trim() || book.name, note });
      await startBuild(book.id, adjust, models);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) {
        setError(e instanceof Error ? e.message : 'Could not start the build');
        return;
      }
    }
    setJob(null);
    setBuilding(true);
  };

  const retry = async () => {
    setBuilding(false);
    setJob(null);
    await make();
  };

  const busy = upload !== null;
  const canMake = Boolean(book && models && photos.length > 0 && !busy && unsent.length === 0);

  if (building) {
    return (
      <main className="mx-auto max-w-xl px-6 pb-24 pt-20">
        <BuildProgress job={job} onRetry={retry} />
      </main>
    );
  }

  return (
    <main className="mx-auto grid max-w-5xl gap-12 px-6 pb-24 pt-14 lg:grid-cols-[1.35fr_1fr]">
      <section className="rise space-y-6">
        <div>
          <h1 className="text-5xl font-medium leading-[1.05]">A new book</h1>
          <p className="mt-3 text-muted-foreground">Start with the photos. We will read them, pick the best, and lay out a first draft.</p>
        </div>

        <label
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => { e.preventDefault(); setDragging(false); void addFiles([...e.dataTransfer.files]); }}
          className={cn(
            'flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-input bg-card/50 px-6 py-12 text-center transition hover:border-primary',
            dragging && 'border-primary bg-accent/50',
          )}
        >
          <Upload className="size-7 text-primary" />
          <span className="font-display text-xl">Drop photos here</span>
          <span className="text-sm text-muted-foreground">or click to choose. JPEG, PNG and HEIC are fine.</span>
          <input
            type="file" multiple accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif"
            aria-label="Choose photos" className="sr-only"
            onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ''; }}
          />
        </label>

        {upload && (
          <p role="status" className="text-sm text-muted-foreground">Uploading {upload.sent} of {upload.total}…</p>
        )}
        {photos.length > 0 && (
          <div>
            <p className="mb-3 text-sm font-medium">{photos.length} {photos.length === 1 ? 'photo' : 'photos'}</p>
            <ul className="grid grid-cols-4 gap-3 sm:grid-cols-6">
              {photos.slice(0, MAX_THUMBS).map((p, i) => (
                <li key={p.id} className="settle aspect-square overflow-hidden rounded-sm bg-card p-1 shadow-[0_6px_14px_-8px_oklch(0.3_0.05_55/.6)] ring-1 ring-border"
                  style={{ '--tilt': `${((i * 7) % 5 - 2) * 0.6}deg`, '--d': `${Math.min(i, 20) * 25}ms` } as React.CSSProperties}>
                  <img src={thumbUrl(book!.id, p.id)} alt={p.fileName} loading="lazy" className="size-full object-cover" />
                </li>
              ))}
              {photos.length > MAX_THUMBS && (
                <li className="grid aspect-square place-items-center text-sm text-muted-foreground">+{photos.length - MAX_THUMBS} more</li>
              )}
            </ul>
          </div>
        )}
        {unsent.length > 0 && (
          <div role="alert" className="flex items-center justify-between gap-4 rounded-lg border border-destructive/30 bg-card p-4 text-sm">
            <span>Some photos didn't upload ({unsent.length} left).</span>
            <Button size="sm" variant="outline" disabled={busy} onClick={retryUnsent}>Retry</Button>
          </div>
        )}
        {skipped.length > 0 && (
          <div role="status" className="rounded-lg border border-destructive/30 bg-card p-4 text-sm">
            <p className="font-medium">{skipped.length} {skipped.length === 1 ? 'file was' : 'files were'} skipped</p>
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {skipped.map((s, i) => <li key={`${s.fileName}-${i}`}><span className="text-foreground">{s.fileName}</span>: {s.reason}</li>)}
            </ul>
          </div>
        )}
      </section>

      <aside className="rise space-y-6 rounded-2xl border bg-card/70 p-6 backdrop-blur" style={{ '--d': '120ms' } as React.CSSProperties}>
        <div className="space-y-1.5">
          <Label htmlFor="trip-name">Trip name</Label>
          <Input id="trip-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Lisbon, spring" className="bg-card" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="trip-note">Anything to tell the AI?</Label>
          <Textarea id="trip-note" value={note} onChange={(e) => setNote(e.target.value)} rows={4} className="bg-card"
            placeholder="Who was there, what mattered, what to leave out." />
        </div>

        <div className="space-y-3">
          <Label>Book length</Label>
          <Slider min={-3} max={3} step={1} value={[adjust]} onValueChange={([v]) => setAdjust(v ?? 0)} aria-label="Book length" />
          <div className="flex justify-between text-xs text-muted-foreground"><span>fewer</span><span>more</span></div>
          <p className="text-sm">About <strong>{pageTarget(photos.length, adjust)}</strong> pages</p>
        </div>

        <div className="space-y-4">
          {providers && models
            ? JOBS.map((j) => (
              <ModelPicker key={j} job={j} options={providers[j]} value={models[j]} onChange={(c) => setPicked({ ...picked, [j]: c })} />
            ))
            : <p className="text-sm text-muted-foreground">Loading models…</p>}
        </div>

        {usd !== null && <p className="text-sm text-muted-foreground">Estimated cost: <strong className="text-foreground">${usd.toFixed(2)}</strong> (reading and layout)</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button size="lg" className="w-full" disabled={!canMake} onClick={make}>Make my book</Button>
      </aside>
    </main>
  );
}
