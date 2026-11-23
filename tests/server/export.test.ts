/**
 * End-to-end export: builds the web app once into a temp dir, serves it from the API server on a free port
 * (temp PROJECTS_DIR, AI_FAKE=1), and renders real PDFs with Playwright. Independent of any dev servers.
 */
import { execFile as execFileCb } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, type PDFPage } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Book, PhotoMeta } from '../../src/shared/book';
import { setLayout } from '../../src/shared/bookOps';
import { rotatedJpeg, useTempProjectsDir } from './setup';

const execFile = promisify(execFileCb);

const opened = vi.hoisted(() => [] as { cmd: string; args: string[] }[]);
vi.mock('node:child_process', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:child_process')>();
  return {
    ...real,
    // The reveal route must never really open Finder from a test.
    execFile: (...a: unknown[]) => {
      if (a[0] === 'open') {
        opened.push({ cmd: a[0], args: a[1] as string[] });
        (a.at(-1) as (e: Error | null) => void)(null);
        return;
      }
      return (real.execFile as (...b: unknown[]) => unknown)(...a);
    },
  };
});

const PT = 72 / 25.4;
// Square, so a full-bleed (square) slot shows the whole photo: Chromium embeds only the visible part of an image,
// at full density, so a cropped photo would embed fewer pixels than its width. Larger than any thumb or preview.
const ORIGINAL_W = 3000;
const ORIGINAL_H = 3000;

let cleanup: () => Promise<void>;
let webDist: string;
let server: Server;
let api: ReturnType<typeof request.agent>;
let projects: typeof import('../../src/server/projects');
let id: string;
let book: Book;
let photos: PhotoMeta[];

/** A distinct, deterministic 3000x3000 JPEG (a blocky hash pattern, so dhash never calls two alike). */
async function distinctJpeg(i: number): Promise<Buffer> {
  const bytes = Buffer.concat([0, 1, 2, 3].map((k) => crypto.createHash('sha512').update(`${i}:${k}`).digest())).subarray(0, 9 * 8 * 3);
  return sharp(bytes, { raw: { width: 9, height: 8, channels: 3 } })
    .resize(ORIGINAL_W, ORIGINAL_H, { kernel: 'nearest', fit: 'fill' })
    .jpeg({ quality: 85 })
    .toBuffer();
}

async function pollJob(pid: string): Promise<{ phase: string; error?: string }> {
  for (let i = 0; i < 600; i++) {
    const job = (await api.get(`/api/projects/${pid}/job`).expect(200)).body;
    if (job && (job.phase === 'done' || job.phase === 'error')) return job;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('build did not finish');
}

const getBook = async (pid = id): Promise<Book> => (await api.get(`/api/projects/${pid}`).expect(200)).body;
const putBook = (b: Book) => api.put(`/api/projects/${b.id}`).send(b).expect(200);

async function exportKind(kind: 'print' | 'preview', pid = id): Promise<{ stamp: string; files: string[] }> {
  const res = await api.post(`/api/projects/${pid}/export`).send({ kind });
  if (res.status !== 200) throw new Error(`export failed ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body;
}

async function loadPdf(stamp: string, file: string, pid = id): Promise<PDFDocument> {
  return PDFDocument.load(await fs.readFile(projects.projectPath(pid, 'exports', stamp, file)));
}

const sizeMm = (p: PDFPage) => ({ w: p.getWidth() / PT, h: p.getHeight() / PT });

/** Every image XObject reachable from a page, descending into form XObjects. */
function imageWidths(doc: PDFDocument, page: PDFPage): number[] {
  const out: number[] = [];
  const seen = new Set<string>();
  const walk = (resources: PDFDict | undefined) => {
    const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
    if (!xobjects) return;
    for (const [, ref] of xobjects.entries()) {
      const key = ref instanceof PDFRef ? ref.toString() : '';
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      const subtype = obj.dict.get(PDFName.of('Subtype'));
      if (subtype === PDFName.of('Image')) {
        out.push((obj.dict.get(PDFName.of('Width')) as PDFNumber).asNumber());
      } else if (subtype === PDFName.of('Form')) {
        walk(obj.dict.lookupMaybe(PDFName.of('Resources'), PDFDict));
      }
    }
  };
  walk(page.node.Resources());
  return out;
}

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  webDist = await fs.mkdtemp(path.join(os.tmpdir(), 'keepsake-web-'));
  // One production build of the web app; the API server serves it and the export prints from it.
  await execFile(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', webDist, '--emptyOutDir', '--logLevel', 'error'], {
    cwd: process.cwd(), maxBuffer: 16 * 1024 * 1024,
  });
  process.env.WEB_DIST = webDist;
  delete process.env.WEB_ORIGIN;
  process.env.AI_FAKE = '1';
  process.env.PRINT_PRESETS_PATH = path.join(process.env.PROJECTS_DIR!, 'presets.json');
  projects = await import('../../src/server/projects');
  const app = (await import('../../src/server/app')).createApp();
  server = await new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  api = request.agent(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);

  ({ id } = (await api.post('/api/projects').send({ name: 'Export test', note: '' }).expect(200)).body);
  let upload = api.post(`/api/projects/${id}/photos`);
  for (let i = 0; i < 12; i++) upload = upload.attach('photos', await distinctJpeg(i), `IMG_${i}.jpg`);
  photos = (await upload.expect(200)).body.photos;
  expect(photos).toHaveLength(12);
  const fake = { provider: 'fake', model: 'fake-1' };
  await api.post(`/api/projects/${id}/build`).send({ adjust: 0, models: { understand: fake, plan: fake, art: { provider: 'fake', model: 'fake-image-1' } } }).expect(202);
  // The fake draft is deliberately short; the planner warns while it repairs it.
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect((await pollJob(id)).phase).toBe('done');
  } finally {
    warn.mockRestore();
  }
  book = await getBook();
  expect(book.pages).toHaveLength(20);
  // Make sure one page is a full-bleed photo, whatever the fake planner chose.
  const target = book.pages.findIndex((p) => p.slots.length > 0);
  if (book.pages[target].layout !== 'full-bleed') {
    book = setLayout(book, book.pages[target].id, 'full-bleed');
    await putBook(book);
  }
}, 240_000);

afterAll(async () => {
  await new Promise((r) => server?.close(r));
  await fs.rm(webDist, { recursive: true, force: true });
  await cleanup?.();
});

describe('print export', { timeout: 180_000 }, () => {
  let stamp: string;
  let files: string[];

  beforeAll(async () => {
    ({ stamp, files } = await exportKind('print'));
  }, 180_000);

  it('writes interior.pdf, cover.pdf and print-notes.txt into exports/<timestamp>/', async () => {
    expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/);
    expect(files.sort()).toEqual(['cover.pdf', 'interior.pdf', 'print-notes.txt']);
  });

  it('interior.pdf has one 215.55 mm (611 pt) page per book page', async () => {
    const pdf = await loadPdf(stamp, 'interior.pdf');
    expect(pdf.getPageCount()).toBe(20);
    for (const p of pdf.getPages()) {
      expect(Math.abs(p.getWidth() - 611.0)).toBeLessThanOrEqual(1);
      expect(Math.abs(p.getHeight() - 611.0)).toBeLessThanOrEqual(1);
    }
  });

  it('cover.pdf is one flat sheet of (36 + 419.1 + spine) x 245.55 mm', async () => {
    const pdf = await loadPdf(stamp, 'cover.pdf');
    expect(pdf.getPageCount()).toBe(1);
    const spine = (20 / 2) * 0.25 + 3;
    const p = pdf.getPage(0);
    expect(Math.abs(p.getWidth() - (36 + 419.1 + spine) * PT)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.getHeight() - 245.55 * PT)).toBeLessThanOrEqual(1);
  });

  it('print-notes.txt gives the shop the numbers in plain language', async () => {
    const notes = await fs.readFile(projects.projectPath(id, 'exports', stamp, 'print-notes.txt'), 'utf8');
    expect(notes).toContain('Spine:');
    expect(notes).toContain('5.5 mm');
    expect(notes).toContain('sRGB');
    expect(notes).toContain('209.55 × 209.55 mm (8.25 × 8.25 in)');
    expect(notes).toContain('Bleed:');
    expect(notes).toContain('20 interior pages');
    expect(notes).toContain('460.6 × 245.55 mm');
    expect(notes).toContain('Wrap allowance:');
    expect(notes).toContain(book.print.presetName);
    expect(notes).toContain('Ask your shop: RGB OK? spine width? wrap allowance?');
  });

  it('a full-bleed page embeds its photo at full resolution (the original, not a thumbnail)', async () => {
    const index = book.pages.findIndex((p) => p.layout === 'full-bleed');
    expect(index).toBeGreaterThanOrEqual(0);
    const meta = photos.find((m) => m.id === book.pages[index].slots[0].photoId)!;
    expect(meta.width).toBe(ORIGINAL_W);
    const pdf = await loadPdf(stamp, 'interior.pdf');
    const widths = imageWidths(pdf, pdf.getPage(index));
    expect(widths.length).toBeGreaterThan(0);
    expect(Math.max(...widths)).toBeGreaterThanOrEqual(meta.width);
  });

  it('downloads an export file, and rejects bad stamps and file names', async () => {
    const res = await api.get(`/api/projects/${id}/exports/${stamp}/print-notes.txt`).expect(200);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
    await api.get(`/api/projects/${id}/exports/${stamp}/book.json`).expect(400);
    await api.get(`/api/projects/${id}/exports/..%2F..%2F/interior.pdf`).expect(400);
    await api.get(`/api/projects/${id}/exports/${stamp}/..%2Fbook.json`).expect(400);
    await api.get(`/api/projects/${id}/exports/2001-01-01T00-00-00-000Z/interior.pdf`).expect(404);
  });

  it('reveal opens the export folder with `open` on macOS and is 501 elsewhere', async () => {
    const real = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' });
      await api.post(`/api/projects/${id}/exports/${stamp}/reveal`).expect(200);
      expect(opened.at(-1)).toEqual({ cmd: 'open', args: [projects.projectPath(id, 'exports', stamp)] });
      await api.post(`/api/projects/${id}/exports/bad;rm -rf/reveal`).expect(400);
      await api.post(`/api/projects/${id}/exports/2001-01-01T00-00-00-000Z/reveal`).expect(404);
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await api.post(`/api/projects/${id}/exports/${stamp}/reveal`).expect(501);
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  });
});

describe('export options and refusals', { timeout: 180_000 }, () => {
  it('with crop marks on, interior pages grow by 10 mm per side (235.55 mm)', async () => {
    const b = await getBook();
    await putBook({ ...b, print: { ...b.print, cropMarks: true } });
    try {
      const { stamp } = await exportKind('print');
      const pdf = await loadPdf(stamp, 'interior.pdf');
      expect(pdf.getPageCount()).toBe(20);
      const s = sizeMm(pdf.getPage(0));
      expect(Math.abs(s.w - 235.55) * PT).toBeLessThanOrEqual(1);
      expect(Math.abs(s.h - 235.55) * PT).toBeLessThanOrEqual(1);
    } finally {
      await putBook({ ...(await getBook()), print: { ...b.print, cropMarks: false } });
    }
  });

  it('preview.pdf is the cover front at trim, then every spread side by side at trim', async () => {
    const { files, stamp } = await exportKind('preview');
    expect(files).toEqual(['preview.pdf']);
    const pdf = await loadPdf(stamp, 'preview.pdf');
    expect(pdf.getPageCount()).toBe(1 + 11); // (–,p1), (p2,p3) … (p20,–)
    const T = 209.55;
    const first = sizeMm(pdf.getPage(0));
    expect(Math.abs(first.w - T) * PT).toBeLessThanOrEqual(1);
    expect(Math.abs(first.h - T) * PT).toBeLessThanOrEqual(1);
    for (const p of pdf.getPages().slice(1)) {
      const s = sizeMm(p);
      expect(Math.abs(s.w - 2 * T) * PT).toBeLessThanOrEqual(1);
      expect(Math.abs(s.h - T) * PT).toBeLessThanOrEqual(1);
    }
  });

  it('refuses with 400 listing the 1-based pages that have empty slots', async () => {
    const b = await getBook();
    const pages = structuredClone(b.pages);
    const withSlots = pages.flatMap((p, i) => (p.slots.length ? [i] : [])).slice(1, 3);
    for (const i of withSlots) pages[i].slots[0].photoId = null;
    await putBook({ ...b, pages });
    const numbers = withSlots.map((i) => i + 1);
    try {
      const res = await api.post(`/api/projects/${id}/export`).send({ kind: 'print' }).expect(400);
      expect(res.body.error).toContain(`pages ${numbers.join(', ')}`);
      expect(res.body.pages).toEqual(numbers);
    } finally {
      await putBook({ ...(await getBook()), pages: b.pages });
    }
  });

  it('refuses a book with no pages, and a bad kind', async () => {
    const { id: empty } = (await api.post('/api/projects').send({ name: 'Empty', note: '' }).expect(200)).body;
    const res = await api.post(`/api/projects/${empty}/export`).send({ kind: 'print' }).expect(400);
    expect(res.body.error).toMatch(/no pages/i);
    await api.post(`/api/projects/${id}/export`).send({ kind: 'poster' }).expect(400);
  });

  it('a second export while one is running gets 409', async () => {
    const [a, b] = await Promise.all([
      api.post(`/api/projects/${id}/export`).send({ kind: 'preview' }),
      api.post(`/api/projects/${id}/export`).send({ kind: 'preview' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((a.status === 409 ? a : b).body.error).toMatch(/already/i);
  });
});

describe('web app serving', () => {
  it('serves the built app only when WEB_ORIGIN is unset (dev never uses a stale dist/)', async () => {
    const { createApp } = await import('../../src/server/app');
    await request(createApp()).get(`/print/${id}/interior`).expect(200).expect('content-type', /html/);
    process.env.WEB_ORIGIN = 'http://localhost:5999';
    try {
      await request(createApp()).get(`/print/${id}/interior`).expect(404);
    } finally {
      delete process.env.WEB_ORIGIN;
    }
  });
});

describe('preview photo variant', () => {
  it('serves a 1600 px upright JPEG with EXIF stripped, cached in previews/', async () => {
    const pid = photos[0].id;
    const res = await api.get(`/api/projects/${id}/photos/${pid}/preview`).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    }).expect(200);
    const meta = await sharp(res.body as Buffer).metadata();
    expect(meta.width).toBe(1600);
    expect(meta.height).toBe(Math.round((1600 * ORIGINAL_H) / ORIGINAL_W));
    await fs.access(projects.projectPath(id, 'previews', `${pid}.jpg`));
  });

  it('applies EXIF orientation before resizing and strips the tag', async () => {
    const up = await api.post(`/api/projects/${id}/photos`).attach('photos', await rotatedJpeg(), 'rot.jpg').expect(200);
    const rot = up.body.photos[0] as PhotoMeta;
    await api.get(`/api/projects/${id}/photos/${rot.id}/preview`).expect(200);
    const meta = await sharp(projects.projectPath(id, 'previews', `${rot.id}.jpg`)).metadata();
    expect([meta.width, meta.height]).toEqual([800, 1600]);
    expect(meta.orientation ?? 1).toBe(1);
    expect(meta.exif).toBeUndefined();
  });

  it('404s for an unknown photo', async () => {
    await api.get(`/api/projects/${id}/photos/${crypto.randomUUID()}/preview`).expect(404);
  });
});
