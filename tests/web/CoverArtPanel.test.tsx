import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, CoverArt, PhotoMeta } from '@shared/book';
import type { ProviderOption } from '@shared/api';
import { makeBook } from '../helpers/makeBook';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, getProviders: vi.fn(), getJob: vi.fn(), getBook: vi.fn(), startArt: vi.fn(), suggestArtPrompt: vi.fn() };
});
import * as api from '@/api';
import CoverArtPanel from '@/cover/CoverArtPanel';

const caps = (imageEdit: boolean) => ({ vision: false, structured: false, imageGen: true, imageEdit });
const GEMINI: ProviderOption = {
  provider: 'gemini',
  models: [{ id: 'img-1', label: 'Gemini Image', capabilities: caps(true), cost: { perImageUsd: 0.04 } }],
};
const photos: Record<string, PhotoMeta> = { p1: { id: 'p1', fileName: 'harbour.jpg', width: 4000, height: 3000, takenAt: null, gps: null, dhash: '0' } };
const art = (id: string): CoverArt => ({
  id, mode: 'fromTrip', prompt: 'a harbour', style: 'watercolour', provider: 'gemini', model: 'img-1', sourcePhotoId: null,
  file: `art/${id}.png`, upscaledFile: `art/${id}@print.jpg`, width: 1024, height: 1024, createdAt: '2026-01-01T00:00:00Z',
});

function setup(initial: Book) {
  const commits: Book[] = [];
  function Harness() {
    const ref = useRef(initial);
    const [book, setBook] = useState(initial);
    const apply = (op: (b: Book) => Book) => { ref.current = op(ref.current); commits.push(ref.current); setBook(ref.current); return true; };
    return <CoverArtPanel book={book} apply={apply} photos={photos} />;
  }
  render(<Harness />);
  return { latest: () => commits[commits.length - 1] ?? initial };
}

const bookWith = (arts: CoverArt[] = []) => {
  const b = makeBook({ pages: 4 });
  b.coverArts = arts;
  b.models.art = { provider: 'gemini', model: 'img-1' };
  return b;
};

beforeEach(() => {
  vi.mocked(api.getProviders).mockResolvedValue({ understand: [], plan: [], art: [GEMINI] });
  vi.mocked(api.getJob).mockResolvedValue(null);
  vi.mocked(api.suggestArtPrompt).mockResolvedValue({ prompt: 'A harbour at dusk, no text, no lettering.' });
  vi.mocked(api.startArt).mockResolvedValue({ kind: 'art', phase: 'art', done: 0, total: 3, message: 'Starting' });
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('CoverArtPanel', () => {
  it('shows the key hint when no art provider is enabled', async () => {
    vi.mocked(api.getProviders).mockResolvedValue({ understand: [], plan: [], art: [{ provider: 'gemini', models: [], disabledReason: 'x' }] });
    setup(bookWith());
    expect(await screen.findByText('Add a Gemini or OpenAI key to enable AI artwork')).toBeInTheDocument();
  });

  it('prefills an editable prompt, shows the cost, and generates', async () => {
    setup(bookWith());
    const box = await screen.findByLabelText('Prompt');
    await waitFor(() => expect(box).toHaveValue('A harbour at dusk, no text, no lettering.'));
    expect(screen.getByText(/about \$0\.12 for 3/)).toBeInTheDocument();
    await userEvent.type(box, ' Warm.');
    await userEvent.click(screen.getByRole('button', { name: /Generate 3/ }));
    expect(api.startArt).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      mode: 'fromTrip', style: 'watercolour', count: 3, prompt: 'A harbour at dusk, no text, no lettering. Warm.',
    }));
  });

  it('needs a photo for restyling, then asks for a prompt about it', async () => {
    setup(bookWith());
    await userEvent.click(await screen.findByRole('radio', { name: 'Restyle a photo' }));
    expect(screen.getByRole('button', { name: /Generate 3/ })).toBeDisabled();
    expect(screen.getByText('Pick a photo to restyle.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('radio', { name: 'Restyle harbour.jpg' }));
    await waitFor(() => expect(api.suggestArtPrompt).toHaveBeenLastCalledWith(expect.any(String), { mode: 'fromPhoto', style: 'watercolour', sourcePhotoId: 'p1' }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate 3/ })).toBeEnabled());
  });

  it('lists history and sets the cover background when one is clicked', async () => {
    const { latest } = setup(bookWith([art('a1'), art('a2')]));
    const grid = await screen.findByRole('radiogroup', { name: 'History' });
    const items = grid.querySelectorAll('[role=radio]');
    expect(items).toHaveLength(2);
    await userEvent.click(items[0] as HTMLElement);
    expect(latest().cover.background).toEqual({ kind: 'art', artId: 'a2' });
  });

  it('writes the art model choice through apply', async () => {
    vi.mocked(api.getProviders).mockResolvedValue({
      understand: [], plan: [],
      art: [GEMINI, { provider: 'openai', models: [{ id: 'gpt-image-1', label: 'GPT Image 1', capabilities: caps(true), cost: {} }] }],
    });
    const { latest } = setup(bookWith());
    await userEvent.click(await screen.findByRole('combobox'));
    await userEvent.click(await screen.findByRole('option', { name: 'GPT Image 1' }));
    expect(latest().models.art).toEqual({ provider: 'openai', model: 'gpt-image-1' });
  });

  it('follows the job and merges new artwork when it finishes', async () => {
    const server = bookWith([art('n1'), art('n2'), art('n3')]);
    vi.mocked(api.getBook).mockResolvedValue(server);
    vi.mocked(api.getJob).mockResolvedValueOnce(null).mockResolvedValue({ kind: 'art', phase: 'done', done: 3, total: 3, message: 'Done' });
    const { latest } = setup(bookWith());
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate 3/ })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: /Generate 3/ }));
    await waitFor(() => expect(screen.getByRole('radiogroup', { name: 'New artwork' })).toBeInTheDocument());
    expect(latest().coverArts.map((a) => a.id)).toEqual(['n1', 'n2', 'n3']);
  });

  it('gives up after 5 failed polls with Try again', async () => {
    vi.mocked(api.getJob).mockRejectedValue(new Error('offline'));
    setup(bookWith());
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate 3/ })).toBeEnabled());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: /Generate 3/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(screen.getByRole('alert')).toHaveTextContent('Lost contact');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('gives up when the server reports no job for 5 seconds', async () => {
    setup(bookWith());
    await waitFor(() => expect(screen.getByRole('button', { name: /Generate 3/ })).toBeEnabled());
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: /Generate 3/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(6500); });
    expect(screen.getByRole('alert')).toHaveTextContent('Lost contact');
  });
});

describe('CoverView artwork', () => {
  it('draws the preview on screen and the print file in print mode', async () => {
    const { default: CoverView } = await import('@/book/CoverView');
    const b = bookWith([art('a1')]);
    b.cover.background = { kind: 'art', artId: 'a1' };
    const url = (id: string, size: 'preview' | 'print') => `/art/${id}?size=${size}`;
    const { container, rerender } = render(<CoverView book={b} mode="screen" part="front" scale={1} photoUrl={() => ''} artUrl={url} />);
    expect(container.querySelector('img[src="/art/a1?size=preview"]')).not.toBeNull();
    rerender(<CoverView book={b} mode="print" part="front" scale={1} photoUrl={() => ''} artUrl={url} />);
    expect(container.querySelector('img[src="/art/a1?size=print"]')).not.toBeNull();
  });
});
