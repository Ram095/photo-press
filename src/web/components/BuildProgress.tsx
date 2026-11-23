import { AlertTriangle, Loader2 } from 'lucide-react';
import type { JobProgress } from '@shared/api';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

const PHASES: Record<JobProgress['phase'], string> = {
  dedupe: 'Sorting out near-duplicates',
  analyze: 'Looking at every photo',
  plan: 'Laying out the pages',
  art: 'Painting the cover',
  done: 'Finished',
  error: 'Something went wrong',
};

export function BuildProgress({ job, onRetry }: { job: JobProgress | null; onRetry: () => void }) {
  if (job?.phase === 'error') {
    return (
      <div role="alert" className="rise rounded-2xl border border-destructive/30 bg-card p-8 text-center">
        <AlertTriangle className="mx-auto size-8 text-destructive" />
        <h2 className="mt-3 text-2xl">The book did not finish</h2>
        <p className="mt-2 text-muted-foreground">{job.error ?? job.message}</p>
        <Button className="mt-6" onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  const pct = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <div className="rise rounded-2xl border bg-card p-8 text-center" aria-live="polite">
      <Loader2 className="mx-auto size-8 animate-spin text-primary" />
      <h2 className="mt-3 text-2xl">{job ? PHASES[job.phase] : 'Getting started'}</h2>
      <p className="mt-1 text-muted-foreground">{job?.message ?? 'Starting'}</p>
      <Progress value={pct} className="mx-auto mt-6 max-w-md" />
      {job && job.total > 0 && <p className="mt-2 text-sm tabular-nums text-muted-foreground">{job.done} / {job.total}</p>}
    </div>
  );
}
