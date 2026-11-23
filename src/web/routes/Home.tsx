import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ImagePlus } from 'lucide-react';
import type { ProjectSummary } from '@shared/api';
import { listProjects } from '@/api';
import { Button } from '@/components/ui/button';

export default function Home() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listProjects().then(setProjects, (e: Error) => setError(e.message));
  }, []);

  return (
    <main className="mx-auto max-w-5xl px-6 pb-24 pt-14">
      <div className="rise flex flex-wrap items-end justify-between gap-6">
        <div>
          <h1 className="text-5xl font-medium leading-[1.05] sm:text-6xl">Your books</h1>
          <p className="mt-3 max-w-md text-muted-foreground">Every trip deserves a spine. Pick one up, or start a new one.</p>
        </div>
        <Button asChild size="lg"><Link to="/new">Start a new book</Link></Button>
      </div>

      {error && <p role="alert" className="mt-10 text-destructive">{error}</p>}
      {projects && projects.length === 0 && (
        <Link to="/new" className="rise mt-14 flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-input px-6 py-20 text-center transition hover:border-primary hover:bg-card/60" style={{ '--d': '120ms' } as React.CSSProperties}>
          <ImagePlus className="size-8 text-primary" />
          <span className="font-display text-2xl">Nothing on the shelf yet</span>
          <span className="text-sm text-muted-foreground">Drop in a folder of photos and we will lay out the first draft.</span>
        </Link>
      )}
      {projects && projects.length > 0 && (
        <ul className="mt-14 grid gap-x-8 gap-y-12 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p, i) => (
            <li key={p.id} className="settle" style={{ '--d': `${i * 70}ms`, '--tilt': `${i % 2 ? 0.8 : -0.8}deg` } as React.CSSProperties}>
              <Link to={`/book/${p.id}`} className="group block">
                <div className="aspect-[4/3] overflow-hidden rounded-md bg-secondary shadow-[0_1px_0_oklch(1_0_0/.6)_inset,0_12px_28px_-14px_oklch(0.3_0.05_55/.5)] ring-1 ring-border transition duration-300 group-hover:-translate-y-1">
                  {p.coverThumb ? <img src={p.coverThumb} alt="" className="size-full object-cover" /> : (
                    <div className="grid size-full place-items-center font-display text-4xl text-muted-foreground/60">{p.name.slice(0, 1)}</div>
                  )}
                </div>
                <h2 className="mt-3 truncate text-xl">{p.name}</h2>
                <p className="text-xs text-muted-foreground">Edited {new Date(p.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
