import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setPageText, deletePageSpread } from '@shared/bookOps';
import { makeBook } from '../helpers/makeBook';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, getBook: vi.fn(), putBook: vi.fn() };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import * as api from '@/api';
import { toast } from 'sonner';
import { useBook } from '@/book/useBook';

const caption = (b: ReturnType<typeof makeBook> | null) => b?.pages[0].text.caption;

async function loaded() {
  const hook = renderHook(() => useBook('book1'));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(hook.result.current.book).not.toBeNull();
  return hook;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(api.getBook).mockResolvedValue(makeBook());
  vi.mocked(api.putBook).mockResolvedValue({ ok: true });
});
afterEach(() => { vi.useRealTimers(); });

describe('useBook', () => {
  it('apply updates the state and saves once, 800 ms after a burst of edits', async () => {
    const { result } = await loaded();
    act(() => {
      result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'a'));
      result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'ab'));
      result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'abc'));
    });
    expect(caption(result.current.book)).toBe('abc');
    expect(result.current.saving).toBe('saving');
    await act(async () => { await vi.advanceTimersByTimeAsync(799); });
    expect(api.putBook).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api.putBook).toHaveBeenCalledTimes(1);
    expect(caption(vi.mocked(api.putBook).mock.calls[0][0])).toBe('abc');
    expect(result.current.saving).toBe('saved');
  });

  it('undo restores the prior book and redo reapplies it', async () => {
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'one')); });
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'two')); });
    act(() => { result.current.undo(); });
    expect(caption(result.current.book)).toBe('one');
    act(() => { result.current.undo(); });
    expect(caption(result.current.book)).toBeUndefined();
    act(() => { result.current.redo(); });
    expect(caption(result.current.book)).toBe('one');
  });

  it('keeps at most 50 undo steps', async () => {
    const { result } = await loaded();
    for (let i = 0; i < 60; i++) act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', `v${i}`)); });
    for (let i = 0; i < 60; i++) act(() => { result.current.undo(); });
    expect(caption(result.current.book)).toBe('v9');
  });

  it('an op that throws leaves the book unchanged and shows a toast', async () => {
    const { result } = await loaded();
    const before = result.current.book;
    act(() => { result.current.apply((b) => deletePageSpread(b, 'pg4')); });
    expect(result.current.book).toBe(before);
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/minimum 20/));
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(api.putBook).not.toHaveBeenCalled();
  });

  it('never sends two PUTs at once; edits made during a save go in the next one', async () => {
    let release!: () => void;
    vi.mocked(api.putBook).mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: true }); }));
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'first')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(api.putBook).toHaveBeenCalledTimes(1);
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'second')); });
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'third')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.putBook).toHaveBeenCalledTimes(1); // still in flight
    expect(result.current.saving).toBe('saving');
    await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
    expect(api.putBook).toHaveBeenCalledTimes(2);
    expect(caption(vi.mocked(api.putBook).mock.calls[1][0])).toBe('third');
    expect(result.current.saving).toBe('saved');
  });

  it('a failed save shows error and retries after 2 s, 5 s, then 10 s', async () => {
    vi.mocked(api.putBook)
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue({ ok: true });
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'x')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(result.current.saving).toBe('error');
    await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
    expect(api.putBook).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api.putBook).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(api.putBook).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(9999); });
    expect(api.putBook).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(api.putBook).toHaveBeenCalledTimes(4);
    expect(result.current.saving).toBe('saved');
  });

  it('replace swaps in a book as one undoable step and clears redo', async () => {
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'mine')); });
    act(() => { result.current.undo(); });
    const server = setPageText(makeBook(), 'pg1', 'caption', 'server');
    act(() => { result.current.replace(server); });
    expect(caption(result.current.book)).toBe('server');
    act(() => { result.current.redo(); });
    expect(caption(result.current.book)).toBe('server');
    act(() => { result.current.undo(); });
    expect(caption(result.current.book)).toBeUndefined();
  });

  it('flushes unsaved edits with a keepalive PUT on beforeunload', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'late')); });
    window.dispatchEvent(new Event('beforeunload'));
    expect(fetchSpy).toHaveBeenCalledWith('/api/projects/book1', expect.objectContaining({ method: 'PUT', keepalive: true }));
    const body = JSON.parse(fetchSpy.mock.calls[0][1]!.body as string);
    expect(body.pages[0].text.caption).toBe('late');
    fetchSpy.mockRestore();
  });

  const unloadEvent = () => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e;
  };

  it('asks before leaving when the last save failed, instead of sending a doomed request', async () => {
    vi.mocked(api.putBook).mockRejectedValue(new Error('down'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'x')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(result.current.saving).toBe('error');
    expect(unloadEvent().defaultPrevented).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('asks before leaving when the book is too big for a keepalive request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'x'.repeat(70_000))); });
    expect(unloadEvent().defaultPrevented).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('a small dirty book in a healthy state leaves without a prompt and sends one keepalive PUT', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    const { result } = await loaded();
    act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'late')); });
    expect(unloadEvent().defaultPrevented).toBe(false);
    window.dispatchEvent(new Event('pagehide'));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith('/api/projects/book1', expect.objectContaining({ method: 'PUT', keepalive: true }));
    fetchSpy.mockRestore();
  });

  it('a clean book leaves without a prompt or a request', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await loaded();
    expect(unloadEvent().defaultPrevented).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  describe('when the tab is hidden', () => {
    const hide = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    afterEach(() => { delete (document as { visibilityState?: unknown }).visibilityState; });

    it('saves at once without waiting for the debounce', async () => {
      const { result } = await loaded();
      act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'away')); });
      await act(async () => { hide(); await vi.advanceTimersByTimeAsync(0); });
      expect(api.putBook).toHaveBeenCalledTimes(1);
      expect(caption(vi.mocked(api.putBook).mock.calls[0][0])).toBe('away');
      expect(result.current.saving).toBe('saved');
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(api.putBook).toHaveBeenCalledTimes(1);
    });

    it('does not start a second PUT while one is in flight; the change rides in the next', async () => {
      let release!: () => void;
      vi.mocked(api.putBook).mockImplementationOnce(() => new Promise((r) => { release = () => r({ ok: true }); }));
      const { result } = await loaded();
      act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'one')); });
      await act(async () => { await vi.advanceTimersByTimeAsync(800); });
      act(() => { result.current.apply((b) => setPageText(b, 'pg1', 'caption', 'two')); });
      await act(async () => { hide(); await vi.advanceTimersByTimeAsync(0); });
      expect(api.putBook).toHaveBeenCalledTimes(1);
      await act(async () => { release(); await vi.advanceTimersByTimeAsync(0); });
      expect(api.putBook).toHaveBeenCalledTimes(2);
      expect(caption(vi.mocked(api.putBook).mock.calls[1][0])).toBe('two');
    });
  });

  it('ignores a load that finishes after the id changed', async () => {
    const other = { ...makeBook(), id: 'book2', name: 'Other' };
    let slow!: (b: ReturnType<typeof makeBook>) => void;
    vi.mocked(api.getBook).mockImplementation((id) =>
      id === 'book1' ? new Promise((r) => { slow = r; }) : Promise.resolve(other));
    const { result, rerender } = renderHook(({ id }) => useBook(id), { initialProps: { id: 'book1' } });
    rerender({ id: 'book2' });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.book?.id).toBe('book2');
    await act(async () => { slow(makeBook()); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.book?.id).toBe('book2');
  });
});
