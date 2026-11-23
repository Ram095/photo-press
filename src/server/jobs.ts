import type { JobKind, JobProgress } from '../shared/api';

export type { JobKind, JobProgress };

// In memory only: progress is lost on restart, which is fine for a local single-user app.
// One slot per project and kind, so a cover-art job can run while the book builds.
const jobs = new Map<string, JobProgress>();
const slot = (projectId: string, kind: JobKind) => `${projectId}:${kind}`;

export function getJob(projectId: string, kind: JobKind = 'build'): JobProgress | null {
  return jobs.get(slot(projectId, kind)) ?? null;
}

/** Starts `run` in the background. Refuses while a job of the same kind for the project is still running. */
export function startJob(
  projectId: string,
  kind: JobKind,
  run: (progress: (p: JobProgress) => void) => Promise<void>,
): void {
  const key = slot(projectId, kind);
  const cur = jobs.get(key);
  if (cur && cur.phase !== 'done' && cur.phase !== 'error') throw new Error(`A ${cur.kind} job is already running`);
  jobs.set(key, { kind, phase: kind === 'art' ? 'art' : 'dedupe', done: 0, total: 0, message: 'Starting' });
  void (async () => {
    try {
      await run((p) => jobs.set(key, p));
      const last = jobs.get(key)!;
      if (last.phase !== 'done') jobs.set(key, { ...last, phase: 'done', done: last.total, message: 'Done' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const last = jobs.get(key)!;
      jobs.set(key, { ...last, phase: 'error', message, error: message });
    }
  })();
}
