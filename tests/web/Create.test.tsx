import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book } from '@shared/book';
import type { ProvidersResponse } from '@shared/api';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    createProject: vi.fn(), putBook: vi.fn(), uploadPhotos: vi.fn(), getProviders: vi.fn(),
    startBuild: vi.fn(), getJob: vi.fn(), estimate: vi.fn(),
  };
});
import * as api from '@/api';
import Create from '@/routes/Create';

const models = {
  understand: { provider: 'claude', model: 'claude-sonnet-5-5' },
  plan: { provider: 'claude', model: 'claude-sonnet-5-5' },
  art: { provider: 'gemini', model: 'img-1' },
} as const;
const book = { id: 'b1', name: 'Untitled trip', note: '', models } as unknown as Book;
const text = { vision: true, structured: true, imageGen: false, imageEdit: false };
const providers: ProvidersResponse = {
  understand: [{ provider: 'claude', models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet', capabilities: text, cost: {} }] }],
  plan: [{ provider: 'claude', models: [{ id: 'claude-sonnet-5-5', label: 'Sonnet', capabilities: text, cost: {} }] }],
  art: [
    { provider: 'gemini', models: [{ id: 'img-1', label: 'Image one', capabilities: { ...text, imageGen: true }, cost: {} }] },
    { provider: 'deepseek', models: [], disabledReason: "DeepSeek can't generate images" },
  ],
};

function renderCreate() {
  return render(
    <MemoryRouter initialEntries={['/new']}>
      <Routes>
        <Route path="/new" element={<Create />} />
        <Route path="/book/:id" element={<div>Editor placeholder</div>} />
      </Routes>
    </MemoryRouter>,
  );
}
const files = () => [1, 2, 3].map((i) => new File(['x'], `p${i}.jpg`, { type: 'image/jpeg' }));
const photos = [1, 2, 3].map((i) => ({ id: `ph${i}`, fileName: `p${i}.jpg`, width: 1, height: 1, takenAt: null, gps: null, dhash: '' }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getProviders).mockResolvedValue(providers);
  vi.mocked(api.createProject).mockResolvedValue(book);
  vi.mocked(api.putBook).mockResolvedValue({ ok: true });
  vi.mocked(api.estimate).mockResolvedValue({ usd: 0.5 });
  vi.mocked(api.uploadPhotos).mockResolvedValue({ photos, skipped: [{ fileName: 'x.gif', reason: 'Unsupported file type' }] });
  vi.mocked(api.startBuild).mockResolvedValue({ kind: 'build', phase: 'dedupe', done: 0, total: 0, message: 'Starting' });
});

async function dropAndStart(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(screen.getByLabelText(/choose photos/i), files());
  await screen.findByText(/3 photos/i);
  expect(screen.getByText(/x\.gif/)).toBeInTheDocument();
  await user.type(screen.getByLabelText(/anything to tell the ai/i), 'Beach week with the cousins');
  await user.click(screen.getByRole('button', { name: /make my book/i }));
}

describe('Create', () => {
  it('uploads photos, then builds with the note and the default models; shows skipped files and disabled reasons', async () => {
    vi.mocked(api.getJob).mockResolvedValue({ kind: 'build', phase: 'done', done: 3, total: 3, message: 'Done' });
    const user = userEvent.setup();
    renderCreate();
    expect(await screen.findByText(/DeepSeek can't generate images/)).toBeInTheDocument();
    await dropAndStart(user);
    expect(api.uploadPhotos).toHaveBeenCalledWith('b1', expect.any(Array), expect.any(Function));
    expect(vi.mocked(api.uploadPhotos).mock.calls[0]![1]).toHaveLength(3);
    await waitFor(() => expect(api.startBuild).toHaveBeenCalledWith('b1', 0, models));
    expect(api.putBook).toHaveBeenCalledWith(expect.objectContaining({ id: 'b1', note: 'Beach week with the cousins' }));
    expect(await screen.findByText('Editor placeholder')).toBeInTheDocument();
  });

  it('switches to the progress view on a 409', async () => {
    vi.mocked(api.startBuild).mockRejectedValue(new api.ApiError(409, 'A build job is already running'));
    vi.mocked(api.getJob).mockResolvedValue({ kind: 'build', phase: 'analyze', done: 2, total: 5, message: 'Looking at photos' });
    const user = userEvent.setup();
    renderCreate();
    await dropAndStart(user);
    expect(await screen.findByText('Looking at photos')).toBeInTheDocument();
    expect(screen.getByText('2 / 5')).toBeInTheDocument();
  });

  it('shows the error and a Try again button when the job fails', async () => {
    vi.mocked(api.getJob).mockResolvedValue({ kind: 'build', phase: 'error', done: 1, total: 5, message: 'boom', error: 'Provider exploded' });
    const user = userEvent.setup();
    renderCreate();
    await dropAndStart(user);
    expect(await screen.findByText('Provider exploded')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /try again/i }));
    await waitFor(() => expect(api.startBuild).toHaveBeenCalledTimes(2));
  });
});
