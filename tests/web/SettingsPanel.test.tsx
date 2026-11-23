import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Book, PrintSettings } from '@shared/book';
import type { ProvidersResponse } from '@shared/api';
import { DEFAULT_PRINT } from '@shared/print';
import { makeBook } from '../helpers/makeBook';

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return { ...actual, getProviders: vi.fn(), getPrintPresets: vi.fn(), putPrintPresets: vi.fn() };
});
import * as api from '@/api';
import SettingsPanel, { keepOpenForDirtyField } from '@/settings/SettingsPanel';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';

const text = { vision: true, structured: true, imageGen: false, imageEdit: false };
const model = (id: string, label: string) => ({ id, label, capabilities: text, cost: {} });
const providers: ProvidersResponse = {
  understand: [{ provider: 'claude', models: [model('claude-sonnet-5-5', 'Sonnet 5.5')] }],
  plan: [
    { provider: 'claude', models: [model('claude-sonnet-5-5', 'Sonnet 5.5')] },
    { provider: 'deepseek', models: [model('deepseek-chat', 'DeepSeek Chat')] },
  ],
  art: [{ provider: 'gemini', models: [], disabledReason: 'Add a Gemini key' }],
};
const P825: PrintSettings = DEFAULT_PRINT;
const P1025: PrintSettings = { ...DEFAULT_PRINT, presetName: 'Local shop – 10.25 hardbound', trimMm: 260.35 };

function setup(over: (b: Book) => void = () => {}) {
  const initial = makeBook({ pages: 20 });
  over(initial);
  const commits: Book[] = [];
  function Harness() {
    const ref = useRef(initial);
    const [book, setBook] = useState(initial);
    const apply = (op: (b: Book) => Book) => { ref.current = op(ref.current); commits.push(ref.current); setBook(ref.current); return true; };
    return <SettingsPanel book={book} apply={apply} />;
  }
  render(<Harness />);
  return { initial, commits: () => commits, latest: () => commits[commits.length - 1] ?? initial };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getProviders).mockResolvedValue(providers);
  vi.mocked(api.getPrintPresets).mockResolvedValue([P825, P1025]);
  vi.mocked(api.putPrintPresets).mockImplementation(async (p) => p);
});

describe('SettingsPanel AI models', () => {
  it('changing the plan model writes book.models only and leaves pages untouched', async () => {
    const user = userEvent.setup();
    const { initial, latest } = setup();
    await user.click(await screen.findByLabelText('Book planning & writing'));
    await user.click(await screen.findByRole('option', { name: 'DeepSeek Chat' }));
    expect(latest().models.plan).toEqual({ provider: 'deepseek', model: 'deepseek-chat' });
    expect(latest().models.understand).toEqual(initial.models.understand);
    expect(latest().pages).toBe(initial.pages);
    expect(latest().cover).toBe(initial.cover);
    expect(screen.getAllByText('Applies to what you run next').length).toBeGreaterThan(0);
  });

  it('shows disabled providers with their reason and the per-job provenance', async () => {
    setup((b) => { b.provenance.understand = { provider: 'claude', model: 'claude-sonnet-5-5', at: '2026-11-23T10:00:00Z' }; });
    expect(await screen.findByText('Add a Gemini key')).toBeInTheDocument();
    expect(await screen.findByText('Photos read with Claude · Sonnet 5.5 on 23 Nov')).toBeInTheDocument();
  });
});

describe('SettingsPanel print', () => {
  async function openPrint() {
    const user = userEvent.setup();
    const h = setup();
    await user.click(await screen.findByRole('tab', { name: 'Print' }));
    await screen.findByLabelText('Bleed (mm)');
    return { user, ...h };
  }

  it('a spine override of 12 shows "Spine: 12 mm" live and commits on blur', async () => {
    const { user, latest } = await openPrint();
    const f = screen.getByLabelText('Spine override (mm)');
    await user.clear(f);
    await user.type(f, '12');
    expect(screen.getByText('Spine: 12 mm')).toBeInTheDocument(); // draft preview
    expect(latest().print.spineOverrideMm).toBeNull(); // nothing applied yet
    await user.tab();
    expect(latest().print.spineOverrideMm).toBe(12);
    expect(screen.getByText(/Cover sheet: 467\.1 × 245\.55 mm/)).toBeInTheDocument();
    await user.clear(f);
    await user.tab();
    expect(latest().print.spineOverrideMm).toBeNull();
  });

  it('typing without blur applies nothing; blur applies once; Enter commits too', async () => {
    const { user, initial, latest, commits } = await openPrint();
    const f = screen.getByLabelText('Gutter (mm)');
    await user.clear(f);
    await user.type(f, '11');
    expect(latest().print.gutterMm).toBe(initial.print.gutterMm);
    expect(commits()).toHaveLength(0);
    await user.tab();
    expect(latest().print.gutterMm).toBe(11);
    expect(commits()).toHaveLength(1);
    await user.clear(f);
    await user.type(f, '12{Enter}');
    expect(latest().print.gutterMm).toBe(12);
    expect(commits()).toHaveLength(2);
  });

  it('invalid input shows a live inline error; blur applies nothing and the error stays; Escape reverts', async () => {
    const { user, initial, latest, commits } = await openPrint();
    const f = screen.getByLabelText('Bleed (mm)');
    await user.clear(f);
    await user.type(f, '11');
    expect(screen.getByText('Bleed must be 0–10 mm')).toBeInTheDocument();
    await user.tab();
    expect(screen.getByText('Bleed must be 0–10 mm')).toBeInTheDocument();
    expect(commits()).toHaveLength(0);
    expect(latest().print.bleedMm).toBe(initial.print.bleedMm);
    await user.click(f);
    await user.keyboard('{Escape}');
    expect(screen.queryByText('Bleed must be 0–10 mm')).toBeNull();
    expect(f).toHaveValue(String(initial.print.bleedMm));
  });

  it('changing the trim applies it and notes the layout is kept', async () => {
    const { user, latest } = await openPrint();
    expect(screen.queryByText(/Changing size keeps your layout/)).toBeNull();
    await user.click(screen.getByLabelText('Trim size'));
    await user.click(await screen.findByRole('option', { name: '10.25 in' }));
    expect(latest().print.trimMm).toBe(260.35);
    expect(screen.getByText('Changing size keeps your layout; check photo sharpness badges')).toBeInTheDocument();
  });

  it('choosing a preset writes book.print', async () => {
    const { user, latest, initial } = await openPrint();
    await user.click(screen.getByLabelText('Preset'));
    await user.click(await screen.findByRole('option', { name: P1025.presetName }));
    expect(latest().print).toEqual(P1025);
    expect(latest().pages).toBe(initial.pages);
  });

  it('Save as preset calls PUT with the new name and rejects duplicates', async () => {
    const { user, latest } = await openPrint();
    await user.click(screen.getByRole('button', { name: 'Save as preset…' }));
    await user.type(screen.getByLabelText('Preset name'), P1025.presetName);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('A preset with that name already exists')).toBeInTheDocument();
    expect(api.putPrintPresets).not.toHaveBeenCalled();
    const name = screen.getByLabelText('Preset name');
    await user.clear(name);
    await user.type(name, 'My shop');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.putPrintPresets).toHaveBeenCalled());
    const sent = vi.mocked(api.putPrintPresets).mock.calls[0][0];
    expect(sent.map((p) => p.presetName)).toEqual([P825.presetName, P1025.presetName, 'My shop']);
    await waitFor(() => expect(latest().print.presetName).toBe('My shop'));
  });

  it('Update preset overwrites the current preset with the edited values', async () => {
    const { user } = await openPrint();
    const f = screen.getByLabelText('Gutter (mm)');
    await user.clear(f);
    await user.type(f, '12');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Update preset' }));
    await waitFor(() => expect(api.putPrintPresets).toHaveBeenCalled());
    const sent = vi.mocked(api.putPrintPresets).mock.calls[0][0];
    expect(sent[0]).toEqual({ ...P825, gutterMm: 12 });
    expect(sent[1]).toEqual(P1025);
  });
});

describe('SettingsPanel inside the Sheet', () => {
  it('Escape reverts a dirty field and keeps the Sheet open; a second Escape closes it', async () => {
    const user = userEvent.setup();
    const initial = makeBook({ pages: 20 });
    function Harness() {
      const [open, setOpen] = useState(true);
      const [book, setBook] = useState(initial);
      return (
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetContent onEscapeKeyDown={keepOpenForDirtyField}>
            <SheetTitle>Settings</SheetTitle>
            <SheetDescription>d</SheetDescription>
            <SettingsPanel book={book} apply={(op) => { setBook(op); return true; }} />
          </SheetContent>
        </Sheet>
      );
    }
    render(<Harness />);
    await user.click(await screen.findByRole('tab', { name: 'Print' }));
    const f = await screen.findByLabelText('Bleed (mm)');
    await user.clear(f);
    await user.type(f, '11');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(f).toHaveValue(String(initial.print.bleedMm));
    expect(screen.queryByText('Bleed must be 0–10 mm')).toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
