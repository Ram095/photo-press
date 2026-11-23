import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, PhotoMeta } from '@shared/book';
import { makeBook } from '../helpers/makeBook';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, getBook: vi.fn(), putBook: vi.fn(), listPhotos: vi.fn(), redoPage: vi.fn(), startBuild: vi.fn(), getJob: vi.fn(), exportBook: vi.fn(), revealExport: vi.fn() };
});
vi.mock('sonner', async () => {
  const actual = await vi.importActual<typeof import('sonner')>('sonner');
  return { ...actual, toast: { error: vi.fn(), success: vi.fn() } };
});
import * as api from '@/api';
import { toast } from 'sonner';
import Editor from '@/routes/Editor';

const meta = (id: string): PhotoMeta => ({ id, fileName: `${id}.jpg`, width: 4000, height: 3000, takenAt: null, gps: null, dhash: '0' });

function bookWith(over: (b: Book) => void = () => {}): Book {
  const b = makeBook({ layouts: ['hero-caption'], unused: ['u1', 'u2'] });
  over(b);
  return b;
}

async function renderEditor(b: Book) {
  vi.mocked(api.getBook).mockResolvedValue(b);
  const ids = [...b.pages.flatMap((p) => p.slots.map((s) => s.photoId!)), ...b.unused];
  vi.mocked(api.listPhotos).mockResolvedValue(ids.map(meta));
  render(
    <MemoryRouter initialEntries={[`/book/${b.id}`]}>
      <Routes>
        <Route path="/book/:id" element={<Editor />} />
        <Route path="/new" element={<div>Create page</div>} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByTestId('editor-stage');
}

/** The page as drawn in the central spread (the strip draws small copies too). */
const stagePage = (pageId: string) =>
  within(screen.getByTestId('editor-stage')).getAllByTestId('page-root').find((el) => el.dataset.pageId === pageId)!;

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.putBook).mockResolvedValue({ ok: true });
});

describe('Editor', () => {
  it('choosing full-bleed in the layout picker leaves the page with one slot', async () => {
    await renderEditor(makeBook());
    expect(within(stagePage('pg1')).getAllByTestId(/^slot-/)).toHaveLength(4);
    await userEvent.click(screen.getByRole('button', { name: 'Full bleed' }));
    expect(within(stagePage('pg1')).getAllByTestId(/^slot-/)).toHaveLength(1);
  });

  it('"Give this its own page" on a tray photo adds two pages', async () => {
    await renderEditor(bookWith());
    expect(screen.getAllByTestId('strip-page')).toHaveLength(20);
    fireEvent.contextMenu(screen.getByRole('button', { name: /unused photo u1/i }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Give this its own page' }));
    expect(screen.getAllByTestId('strip-page')).toHaveLength(22);
  });

  it('typing into the caption updates the rendered caption', async () => {
    await renderEditor(bookWith());
    await userEvent.type(screen.getByLabelText('Caption'), 'Low tide');
    expect(within(stagePage('pg1')).getByTestId('text-caption')).toHaveTextContent('Low tide');
  });

  it('on a page you edited, Redo is disabled and offers "Redo anyway" with an inline confirm', async () => {
    await renderEditor(bookWith((b) => { b.pages[0].userEdited = true; }));
    expect(screen.getByRole('button', { name: /redo this page/i })).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Redo anyway' }));
    expect(screen.getByText(/replace your edits on this page/i)).toBeInTheDocument();
    vi.mocked(api.redoPage).mockResolvedValue(bookWith((b) => { b.pages[0].text.caption = 'From the AI'; }));
    await userEvent.click(screen.getByRole('button', { name: 'Replace my edits' }));
    expect(api.redoPage).toHaveBeenCalledWith('book1', 'pg1', true);
    await waitFor(() => expect(within(stagePage('pg1')).getByTestId('text-caption')).toHaveTextContent('From the AI'));
  });

  it('a 409 from redo asks inline instead of failing', async () => {
    await renderEditor(bookWith());
    vi.mocked(api.redoPage).mockRejectedValue(new api.ApiError(409, 'page was edited by you'));
    await userEvent.click(screen.getByRole('button', { name: /redo this page/i }));
    expect(await screen.findByText(/replace your edits on this page/i)).toBeInTheDocument();
  });

  it('a 502 from redo shows a toast and keeps the page', async () => {
    await renderEditor(bookWith());
    vi.mocked(api.redoPage).mockRejectedValue(new api.ApiError(502, 'The AI could not redo this page'));
    await userEvent.click(screen.getByRole('button', { name: /redo this page/i }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The AI could not redo this page'));
    expect(within(stagePage('pg1')).getAllByTestId(/^slot-/)).toHaveLength(1);
  });

  it('deleting a spread at the minimum length shows a toast and changes nothing', async () => {
    await renderEditor(bookWith());
    await userEvent.click(screen.getByRole('button', { name: /delete spread/i }));
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/minimum 20/));
    expect(screen.getAllByTestId('strip-page')).toHaveLength(20);
  });

  it('a selected tray photo goes into a slot on Enter', async () => {
    await renderEditor(bookWith());
    await userEvent.click(screen.getByRole('button', { name: /unused photo u1/i }));
    const slot = within(stagePage('pg1')).getByRole('button', { name: /photo slot 1/i });
    slot.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByRole('button', { name: /unused photo u1/i })).toBeNull();
    expect(screen.getByRole('button', { name: /unused photo p1-0/i })).toBeInTheDocument();
  });

  it('a book with no pages offers to build it', async () => {
    vi.mocked(api.startBuild).mockResolvedValue({ kind: 'build', phase: 'dedupe', done: 0, total: 0, message: 'Starting' });
    vi.mocked(api.getJob).mockResolvedValue({ kind: 'build', phase: 'analyze', done: 1, total: 4, message: 'Looking' });
    const empty = makeBook({ pages: 0 });
    vi.mocked(api.getBook).mockResolvedValue(empty);
    vi.mocked(api.listPhotos).mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={['/book/book1']}>
        <Routes><Route path="/book/:id" element={<Editor />} /></Routes>
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Build my book' }));
    expect(api.startBuild).toHaveBeenCalledWith('book1', 0, empty.models);
    await act(async () => {});
  });
});

describe('Editor redo in progress', () => {
  it('locks the page and shows a spinner until the AI answers', async () => {
    await renderEditor(bookWith());
    let answer!: (b: Book) => void;
    vi.mocked(api.redoPage).mockImplementation(() => new Promise((r) => { answer = r; }));
    await userEvent.click(screen.getByRole('button', { name: /redo this page/i }));
    expect(await screen.findByText('Redoing this page…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Full bleed' })).toBeDisabled();
    expect(screen.getByLabelText('Caption')).toBeDisabled();
    await act(async () => { answer(bookWith((b) => { b.pages[0].text.caption = 'Fresh'; })); });
    expect(screen.queryByText('Redoing this page…')).toBeNull();
    expect(within(stagePage('pg1')).getByTestId('text-caption')).toHaveTextContent('Fresh');
  });
});

describe('Editor cover designer', () => {
  it('"Cover" opens the designer on the same book, and edits there are undoable back in the pages view', async () => {
    const b = bookWith();
    vi.mocked(api.getBook).mockResolvedValue(b);
    vi.mocked(api.listPhotos).mockResolvedValue([]);
    render(
      <MemoryRouter initialEntries={[`/book/${b.id}`]}>
        <Routes><Route path="/book/:id/*" element={<Editor />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByTestId('editor-stage');
    await userEvent.click(screen.getByRole('link', { name: /cover/i }));
    const canvas = await screen.findByTestId('cover-canvas');
    await userEvent.click(screen.getByRole('button', { name: /^title layer/i }));
    const text = screen.getByLabelText('Text');
    await userEvent.clear(text);
    await userEvent.type(text, 'Shore');
    expect(within(canvas).getByTestId('layer-title')).toHaveTextContent('Shore');
    await userEvent.click(screen.getByRole('link', { name: /pages/i }));
    await screen.findByTestId('editor-stage');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await userEvent.click(screen.getByRole('link', { name: /cover/i }));
    expect(within(await screen.findByTestId('cover-canvas')).getByTestId('layer-title')).toHaveTextContent('Test');
  });
});

describe('Editor export', () => {
  it('"Export for print" saves, shows progress, then download links and "Open folder"', async () => {
    let finish!: (r: api.ExportResult) => void;
    vi.mocked(api.exportBook).mockReturnValue(new Promise((r) => { finish = r; }));
    vi.mocked(api.revealExport).mockResolvedValue({ ok: true });
    const b = bookWith();
    await renderEditor(b);
    await userEvent.type(screen.getByLabelText('Caption'), 'Low tide');
    await userEvent.click(screen.getByRole('button', { name: /export for print/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('status')).toHaveTextContent(/rendering/i);
    expect(screen.getByRole('button', { name: /export preview pdf/i, hidden: true })).toBeDisabled(); // behind the modal
    await waitFor(() => expect(api.exportBook).toHaveBeenCalledWith(b.id, 'print'));
    // The pending caption edit was saved before the server rendered the book.
    const saved = vi.mocked(api.putBook).mock.calls.at(-1)![0];
    expect(saved.pages[0].text.caption).toBe('Low tide');
    expect(vi.mocked(api.putBook).mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(api.exportBook).mock.invocationCallOrder[0]);
    const stamp = '2026-11-23T10-20-30-123Z';
    await act(async () => finish({ stamp, files: ['interior.pdf', 'cover.pdf', 'print-notes.txt'] }));
    const link = within(dialog).getByRole('link', { name: /interior\.pdf/ });
    expect(link).toHaveAttribute('href', `/api/projects/${b.id}/exports/${stamp}/interior.pdf`);
    expect(within(dialog).getAllByRole('link')).toHaveLength(3);
    await userEvent.click(within(dialog).getByRole('button', { name: /open folder/i }));
    expect(api.revealExport).toHaveBeenCalledWith(b.id, stamp);
  });

  it('an export refused for empty slots lists the pages and jumps to one', async () => {
    vi.mocked(api.exportBook).mockRejectedValue(new api.ApiError(400, 'Fill the empty photo slots first: pages 3, 7', { pages: [3, 7] }));
    await renderEditor(bookWith());
    await userEvent.click(screen.getByRole('button', { name: /export preview pdf/i }));
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('pages 3, 7');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Page 7' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('navigation', { name: 'Spreads' })).toHaveTextContent(/Pages 6–7/);
  });
});
