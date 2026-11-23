import { useCallback, useRef, useState } from 'react';
import { FileText, FolderOpen, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError, exportBook, exportFileUrl, revealExport, type ExportKind, type ExportResult } from '@/api';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';

const FILE_NOTES: Record<string, string> = {
  'interior.pdf': 'The inside pages, with bleed',
  'cover.pdf': 'The flat cover: back, spine and front, with the wrap',
  'print-notes.txt': 'Sizes and questions for your print shop',
  'preview.pdf': 'A lighter PDF to look through or share',
};

export type ExportState =
  | { phase: 'running' }
  | { phase: 'done'; result: ExportResult }
  | { phase: 'error'; message: string; pages: number[] };

/**
 * One export at a time, started from a click (not an effect, so it never runs twice): saves pending edits
 * first, then asks the server for the files.
 */
export function useExport(bookId: string, flush: () => Promise<boolean>) {
  const [kind, setKind] = useState<ExportKind | null>(null);
  const [state, setState] = useState<ExportState>({ phase: 'running' });
  const run = useRef(0);

  const start = useCallback(async (k: ExportKind) => {
    const mine = ++run.current;
    setKind(k);
    setState({ phase: 'running' });
    let next: ExportState;
    try {
      if (!(await flush())) throw new Error("Couldn't save your latest changes, so the export would miss them. Try again in a moment.");
      next = { phase: 'done', result: await exportBook(bookId, k) };
    } catch (e) {
      const pages = e instanceof ApiError && Array.isArray(e.body.pages) ? (e.body.pages as number[]) : [];
      next = { phase: 'error', message: e instanceof Error ? e.message : 'The export failed', pages };
    }
    if (run.current === mine) setState(next);
  }, [bookId, flush]);

  const close = useCallback(() => setKind(null), []);
  return { kind, state, start, close, running: kind !== null && state.phase === 'running' };
}

/** Progress, then the files with download links and "Open folder", or the error with the pages to fix. */
export default function ExportDialog({ bookId, kind, state, onClose, onGoToPage }: {
  bookId: string;
  kind: ExportKind | null;
  state: ExportState;
  onClose: () => void;
  /** Jump to a 1-based page (from the empty-slot error). */
  onGoToPage: (n: number) => void;
}) {
  const running = state.phase === 'running';
  const title = kind === 'preview' ? 'Preview PDF' : 'Export for print';

  const reveal = async (stamp: string) => {
    try {
      await revealExport(bookId, stamp);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not open the folder');
    }
  };

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => { if (!open && !running) onClose(); }}>
      <DialogContent showClose={!running} onEscapeKeyDown={(e) => running && e.preventDefault()} onInteractOutside={(e) => running && e.preventDefault()}>
        <DialogTitle>{title}</DialogTitle>
        {state.phase === 'running' && (
          <div role="status" className="flex items-center gap-3 py-2">
            <Loader2 className="size-5 flex-none animate-spin text-primary" />
            <DialogDescription>
              {kind === 'preview' ? 'Making the preview PDF…' : 'Rendering the pages and cover at full resolution…'} This can take a minute for a big book.
            </DialogDescription>
          </div>
        )}
        {state.phase === 'done' && (
          <>
            <DialogDescription>
              {kind === 'print' ? 'Your print files are ready. Hand all three to your print shop.' : 'Your preview is ready.'}
            </DialogDescription>
            <ul className="flex flex-col gap-2">
              {state.result.files.map((f) => (
                <li key={f}>
                  <a
                    href={exportFileUrl(bookId, state.result.stamp, f)}
                    download={f}
                    className="flex items-center gap-3 rounded-lg border border-border/80 px-3 py-2 hover:bg-accent"
                  >
                    <FileText className="size-4 flex-none text-muted-foreground" />
                    <span className="flex min-w-0 flex-col">
                      <span className="text-sm font-medium">{f}</span>
                      <span className="text-xs text-muted-foreground">{FILE_NOTES[f]}</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => void reveal(state.result.stamp)}><FolderOpen /> Open folder</Button>
              <Button onClick={onClose}>Done</Button>
            </div>
          </>
        )}
        {state.phase === 'error' && (
          <>
            <DialogDescription role="alert" className="text-destructive">{state.message}</DialogDescription>
            {state.pages.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm text-muted-foreground">Go to</span>
                {state.pages.map((n) => (
                  <Button key={n} size="sm" variant="outline" onClick={() => { onGoToPage(n); onClose(); }}>Page {n}</Button>
                ))}
              </div>
            )}
            <div className="flex justify-end"><Button variant="outline" onClick={onClose}>Close</Button></div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
