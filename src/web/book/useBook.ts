import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { Book } from '@shared/book';
import { getBook, putBook } from '@/api';

/*
 * The editor's book state: the Task 3 ops applied as pure reducers, a 50-step undo history, and autosave.
 *
 * Autosave rules:
 *  - a change is saved 800 ms after the last edit (a burst of edits is one PUT);
 *  - at most one PUT is in flight; edits made meanwhile ride in the next one;
 *  - every edit bumps a revision, and a save only marks the revision it actually sent as saved, so a slow
 *    response for an older book never reports newer edits as saved (the stale-write guard). The server's
 *    reply never overwrites local state for the same reason;
 *  - a failed PUT shows 'error' and retries after 2 s, 5 s, 10 s, then every 10 s, always sending the latest book;
 *  - when the tab is hidden, pending edits are saved at once with a normal PUT;
 *  - on `beforeunload` (and `pagehide`, for Safari) unsaved edits go out in a keepalive PUT (sendBeacon can only
 *    POST). When that can't work (the last save failed, or the body is over the keepalive cap), beforeunload
 *    asks the browser to confirm leaving instead of losing the edits silently.
 */

export type SaveState = 'idle' | 'saving' | 'saved' | 'error';

export const UNDO_LIMIT = 50;
export const SAVE_DEBOUNCE_MS = 800;
export const RETRY_DELAYS_MS = [2000, 5000, 10000];
/** Edits sharing a merge key within this window (typing into one field) are one undo step. */
const MERGE_WINDOW_MS = 1500;
/** Browsers cap keepalive bodies at 64 KB in total; leave headroom. */
export const KEEPALIVE_MAX_BYTES = 60_000;

export interface ApplyOptions {
  /** Consecutive applies with the same key fold into a single undo step. */
  merge?: string;
}

export interface UseBook {
  book: Book | null;
  /** Load failure, if any. */
  error: string | null;
  /** Applies a pure op. An op that throws leaves the book unchanged, shows its message as a toast and returns false. */
  apply: (op: (b: Book) => Book, opts?: ApplyOptions) => boolean;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  saving: SaveState;
  /** Swaps in a book from elsewhere (the server's redo result) as one undoable step; clears redo. */
  replace: (b: Book) => void;
  /** Saves now and resolves once nothing is pending or in flight (true) or the save failed (false). */
  flush: () => Promise<boolean>;
  /** Reloads from the server, dropping history (after a build). */
  reload: () => Promise<void>;
}

interface History { past: Book[]; future: Book[] }

export function useBook(id: string): UseBook {
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<SaveState>('idle');
  const [history, setHistory] = useState<History>({ past: [], future: [] });

  const bookRef = useRef<Book | null>(null);
  const historyRef = useRef<History>({ past: [], future: [] });
  const rev = useRef(0);
  const savedRev = useRef(0);
  const inFlight = useRef<Promise<void> | null>(null);
  const debounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attempt = useRef(0);
  const lastMerge = useRef<{ key: string; at: number } | null>(null);
  const waiters = useRef<((ok: boolean) => void)[]>([]);
  /** Bumped on id change and unmount; work from an older generation is ignored. */
  const generation = useRef(0);
  const saveRef = useRef<() => void>(() => {});
  /** The last save failed (mirrors saving === 'error' for the unload handler). */
  const failing = useRef(false);
  /** Revision last sent by keepalive, so one exit sends it once. */
  const keepaliveRev = useRef(-1);

  const commit = (next: Book, h: History) => {
    bookRef.current = next;
    historyRef.current = h;
    setBook(next);
    setHistory(h);
  };

  const clearTimer = (t: { current: ReturnType<typeof setTimeout> | null }) => {
    if (t.current !== null) clearTimeout(t.current);
    t.current = null;
  };

  const settle = (ok: boolean) => {
    const w = waiters.current;
    waiters.current = [];
    w.forEach((fn) => fn(ok));
  };

  const save = useCallback(() => {
    const gen = generation.current;
    clearTimer(debounce);
    if (inFlight.current) return; // picked up when the current PUT finishes
    const b = bookRef.current;
    if (!b || rev.current === savedRev.current) {
      settle(true);
      return;
    }
    clearTimer(retry);
    const sent = rev.current;
    setSaving((s) => (s === 'error' ? s : 'saving'));
    inFlight.current = putBook(b).then(
      () => {
        if (gen !== generation.current) return;
        inFlight.current = null;
        attempt.current = 0;
        failing.current = false;
        savedRev.current = Math.max(savedRev.current, sent);
        if (rev.current === savedRev.current) {
          setSaving('saved');
          settle(true);
        } else {
          setSaving('saving');
          if (debounce.current === null) saveRef.current(); // edits arrived mid-flight
        }
      },
      () => {
        if (gen !== generation.current) return;
        inFlight.current = null;
        const delay = RETRY_DELAYS_MS[Math.min(attempt.current, RETRY_DELAYS_MS.length - 1)];
        attempt.current += 1;
        failing.current = true;
        setSaving('error');
        settle(false);
        clearTimer(debounce);
        retry.current = setTimeout(() => saveRef.current(), delay);
      },
    );
  }, []);
  saveRef.current = save;

  const markDirty = () => {
    rev.current += 1;
    setSaving((s) => (s === 'error' ? s : 'saving'));
    // While backing off after a failure, the retry timer sends the latest book; don't hammer the server.
    if (retry.current !== null) return;
    clearTimer(debounce);
    debounce.current = setTimeout(() => saveRef.current(), SAVE_DEBOUNCE_MS);
  };

  const load = useCallback(async () => {
    const gen = generation.current;
    try {
      const b = await getBook(id);
      if (gen !== generation.current) return;
      rev.current = 0;
      savedRev.current = 0;
      commit(b, { past: [], future: [] });
      setSaving('idle');
      setError(null);
    } catch (e) {
      if (gen !== generation.current) return;
      setError(e instanceof Error ? e.message : 'Could not load this book');
    }
  }, [id]);

  useEffect(() => {
    generation.current += 1;
    bookRef.current = null;
    setBook(null);
    setError(null);
    void load();

    const dirtyBook = () => {
      const b = bookRef.current;
      return b && rev.current !== savedRev.current ? b : null;
    };
    /** Sends the latest book with keepalive (it outlives the page). The one place a PUT may overlap another. */
    const sendKeepalive = (b: Book, body: string) => {
      if (keepaliveRev.current === rev.current) return; // beforeunload and pagehide both fire on one exit
      keepaliveRev.current = rev.current;
      void fetch(`/api/projects/${b.id}`, {
        method: 'PUT', keepalive: true, headers: { 'Content-Type': 'application/json' }, body,
      }).catch(() => {});
    };
    const beforeUnload = (e: BeforeUnloadEvent) => {
      const b = dirtyBook();
      if (!b) return;
      const body = JSON.stringify(b);
      // A request that can't land (server unreachable, or over the browser's 64 KB keepalive cap) would lose
      // edits silently: ask the browser to confirm leaving instead.
      if (failing.current || new Blob([body]).size > KEEPALIVE_MAX_BYTES) {
        e.preventDefault();
        e.returnValue = '';
        return;
      }
      sendKeepalive(b, body);
    };
    // Safari doesn't reliably fire beforeunload; pagehide is its last chance.
    const pageHide = () => {
      const b = dirtyBook();
      if (!b) return;
      const body = JSON.stringify(b);
      if (new Blob([body]).size <= KEEPALIVE_MAX_BYTES) sendKeepalive(b, body);
    };
    // Tab hidden (switching away, closing, phone lock): save now with a normal, uncapped PUT while the page
    // is still alive, so leaving rarely depends on keepalive. save() keeps the single-flight rule.
    const visibility = () => {
      if (document.visibilityState === 'hidden' && dirtyBook()) saveRef.current();
    };
    window.addEventListener('beforeunload', beforeUnload);
    window.addEventListener('pagehide', pageHide);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('beforeunload', beforeUnload);
      window.removeEventListener('pagehide', pageHide);
      document.removeEventListener('visibilitychange', visibility);
      // Leaving the editor inside the app: save what's left, after any PUT already in flight.
      const b = bookRef.current;
      const dirty = b && rev.current !== savedRev.current;
      const pending = inFlight.current ?? Promise.resolve();
      generation.current += 1;
      clearTimer(debounce);
      clearTimer(retry);
      inFlight.current = null;
      attempt.current = 0;
      failing.current = false;
      settle(false);
      if (dirty) void pending.then(() => putBook(b)).catch(() => {});
    };
  }, [load]);

  const apply = useCallback((op: (b: Book) => Book, opts: ApplyOptions = {}): boolean => {
    const cur = bookRef.current;
    if (!cur) return false;
    let next: Book;
    try {
      next = op(cur);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      return false;
    }
    if (next === cur) return true;
    const now = Date.now();
    const m = lastMerge.current;
    const merging = !!opts.merge && !!m && m.key === opts.merge && now - m.at < MERGE_WINDOW_MS;
    lastMerge.current = opts.merge ? { key: opts.merge, at: now } : null;
    const h = historyRef.current;
    commit(next, { past: merging ? h.past : [...h.past, cur].slice(-UNDO_LIMIT), future: [] });
    markDirty();
    return true;
  }, []);

  const undo = useCallback(() => {
    const cur = bookRef.current;
    const h = historyRef.current;
    if (!cur || !h.past.length) return;
    lastMerge.current = null;
    commit(h.past[h.past.length - 1], { past: h.past.slice(0, -1), future: [cur, ...h.future].slice(0, UNDO_LIMIT) });
    markDirty();
  }, []);

  const redo = useCallback(() => {
    const cur = bookRef.current;
    const h = historyRef.current;
    if (!cur || !h.future.length) return;
    lastMerge.current = null;
    commit(h.future[0], { past: [...h.past, cur].slice(-UNDO_LIMIT), future: h.future.slice(1) });
    markDirty();
  }, []);

  const replace = useCallback((b: Book) => {
    const cur = bookRef.current;
    lastMerge.current = null;
    commit(b, { past: cur ? [...historyRef.current.past, cur].slice(-UNDO_LIMIT) : [], future: [] });
    markDirty();
  }, []);

  const flush = useCallback(() => {
    const p = new Promise<boolean>((resolve) => { waiters.current.push(resolve); });
    if (!inFlight.current) {
      clearTimer(retry);
      saveRef.current();
    }
    return p;
  }, []);

  const reload = useCallback(async () => {
    await inFlight.current; // never let an older PUT land after the fresh load
    generation.current += 1;
    clearTimer(debounce);
    clearTimer(retry);
    inFlight.current = null;
    await load();
  }, [load]);

  return {
    book, error, apply, undo, redo, replace, flush, reload, saving,
    canUndo: history.past.length > 0, canRedo: history.future.length > 0,
  };
}
