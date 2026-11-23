export type JobKind = 'build' | 'art';
export interface JobProgress {
  kind: JobKind;
  phase: 'dedupe' | 'analyze' | 'plan' | 'art' | 'done' | 'error';
  done: number;
  total: number;
  message: string;
  error?: string;
}

// In memory only: progress is lost on restart, which is fine for a local single-user app.
const jobs = new Map<string, JobProgress>();

export function getJob(projectId: string): JobProgress | null {
  return jobs.get(projectId) ?? null;
}

/** Starts `run` in the background. Refuses while a job for the project is still running. */
export function startJob(
  projectId: string,
  kind: JobKind,
  run: (progress: (p: JobProgress) => void) => Promise<void>,
): void {
  const cur = jobs.get(projectId);
  if (cur && cur.phase !== 'done' && cur.phase !== 'error') throw new Error(`A ${cur.kind} job is already running`);
  jobs.set(projectId, { kind, phase: 'dedupe', done: 0, total: 0, message: 'Starting' });
  void (async () => {
    try {
      await run((p) => jobs.set(projectId, p));
      const last = jobs.get(projectId)!;
      if (last.phase !== 'done') jobs.set(projectId, { ...last, phase: 'done', done: last.total, message: 'Done' });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const last = jobs.get(projectId)!;
      jobs.set(projectId, { ...last, phase: 'error', message, error: message });
    }
  })();
}
