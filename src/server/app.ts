import express, { type NextFunction, type Request, type Response } from 'express';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import multer from 'multer';
import { z } from 'zod';
import { BookSchema, ModelChoiceSchema, ProviderNameSchema, type PhotoMeta } from '../shared/book';
import { jobOptions } from './ai/registry';
import { getJob, startJob } from './jobs';
import { HttpError } from './httpError';
import { ART_STYLES, assertCanRestyle, generateCoverArt, suggestArtPrompt } from './pipeline/coverArt';
import { buildBook, estimateJobUsd } from './pipeline/plan';
import { applyRedo, redoPage, suggestTitles } from './pipeline/redo';
import { readPresets, writePresets, PresetsSchema } from './presets';
import { detectKind, findOriginal, ingestPhoto, previewVariant } from './images';
import { WEB_DIST } from './config';
import { EXPORT_FILE_RE, STAMP_RE, exportBook } from './export/render';
import {
  UUID_RE, createProject, listProjects, loadAnalysis, loadBook, loadPhotos, projectPath, saveBook, savePhotos, withProjectLock,
} from './projects';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 60 * 1024 * 1024 } });

// Express 5 forwards rejected promises from async handlers to the error middleware.
export function createApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  // Path-traversal guard: ids must be uuids.
  app.param('id', (_req, _res, next, v) => (UUID_RE.test(v) ? next() : next(new HttpError(400, 'Invalid project id'))));
  app.param('artId', (_req, _res, next, v) => (UUID_RE.test(v) ? next() : next(new HttpError(400, 'Invalid art id'))));
  app.param('photoId', (_req, _res, next, v) => (UUID_RE.test(v) ? next() : next(new HttpError(400, 'Invalid photo id'))));

  const requireProject = async (id: string) => {
    try {
      await fs.access(projectPath(id, 'book.json'));
    } catch {
      throw new HttpError(404, 'Project not found');
    }
  };

  // Capability/availability only; never includes key values.
  app.get('/api/providers', (_req, res) => {
    res.json({ understand: jobOptions('understand'), plan: jobOptions('plan'), art: jobOptions('art') });
  });

  app.get('/api/print-presets', async (_req, res) => {
    res.json(await readPresets());
  });

  app.put('/api/print-presets', async (req, res) => {
    const parsed = PresetsSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `Invalid presets: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
    await writePresets(parsed.data);
    res.json(parsed.data);
  });

  app.post('/api/projects', async (req, res) => {
    const { name, note } = req.body ?? {};
    if (typeof name !== 'string' || !name.trim()) throw new HttpError(400, 'name is required');
    res.json(await createProject(name.trim(), typeof note === 'string' ? note : ''));
  });

  app.get('/api/projects', async (_req, res) => {
    res.json(await listProjects());
  });

  app.get('/api/projects/:id', async (req, res) => {
    await requireProject(req.params.id);
    res.json(await loadBook(req.params.id));
  });

  app.put('/api/projects/:id', async (req, res) => {
    await requireProject(req.params.id);
    const parsed = BookSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, `Invalid book: ${parsed.error.message}`);
    if (parsed.data.id !== req.params.id) throw new HttpError(400, 'Book id does not match project id');
    // Cover art is only ever added (by the art job); a stale editor copy must not drop it.
    await withProjectLock(req.params.id, async () => {
      const onDisk = await loadBook(req.params.id).catch(() => null);
      const have = new Set(parsed.data.coverArts.map((a) => a.id));
      const kept = onDisk ? onDisk.coverArts.filter((a) => !have.has(a.id)) : [];
      const next = { ...parsed.data, coverArts: [...parsed.data.coverArts, ...kept] };
      // Keep whichever art provenance is newer, so a stale editor copy can't roll it back.
      const disk = onDisk?.provenance.art;
      if (disk && (!next.provenance.art || disk.at > next.provenance.art.at)) next.provenance = { ...next.provenance, art: disk };
      await saveBook(next);
    });
    res.json({ ok: true });
  });

  app.post('/api/projects/:id/photos', upload.array('photos'), async (req, res) => {
    const id = req.params.id as string;
    await requireProject(id);
    const files = (req.files ?? []) as Express.Multer.File[];
    const added: PhotoMeta[] = [];
    const skipped: { fileName: string; reason: string }[] = [];
    await withProjectLock(id, async () => {
      const photos = await loadPhotos(id);
      for (const f of files) {
        if (!detectKind(f.buffer)) {
          skipped.push({ fileName: f.originalname, reason: 'Unsupported file type (need JPEG, PNG, HEIC or HEIF)' });
          continue;
        }
        try {
          const meta = await ingestPhoto(id, f);
          photos.push(meta);
          added.push(meta);
        } catch (e) {
          skipped.push({ fileName: f.originalname, reason: e instanceof Error ? e.message : 'Could not read image' });
        }
      }
      await savePhotos(id, photos);
    });
    res.json({ photos: added, skipped });
  });

  app.get('/api/projects/:id/photos', async (req, res) => {
    await requireProject(req.params.id);
    res.json(await loadPhotos(req.params.id));
  });

  app.get('/api/projects/:id/photos/:photoId/thumb', async (req, res) => {
    const file = projectPath(req.params.id, 'thumbs', `${req.params.photoId}.jpg`);
    await fs.access(file).catch(() => { throw new HttpError(404, 'Photo not found'); });
    res.sendFile(file);
  });

  app.get('/api/projects/:id/photos/:photoId/original', async (req, res) => {
    const file = await findOriginal(req.params.id, req.params.photoId);
    if (!file) throw new HttpError(404, 'Photo not found');
    res.sendFile(file);
  });

  app.get('/api/projects/:id/photos/:photoId/preview', async (req, res) => {
    const file = await previewVariant(req.params.id, req.params.photoId);
    if (!file) throw new HttpError(404, 'Photo not found');
    res.sendFile(file);
  });

  const BuildBody = z.object({
    adjust: z.number().int().min(-3).max(3).default(0),
    models: z.object({ understand: ModelChoiceSchema, plan: ModelChoiceSchema, art: ModelChoiceSchema }).partial().default({}),
  });

  app.post('/api/projects/:id/build', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const body = BuildBody.safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, `Invalid build request: ${body.error.message}`);
    if (!(await loadPhotos(id)).length) throw new HttpError(400, 'Add some photos before building the book');
    const models = { ...(await loadBook(id)).models, ...body.data.models };
    try {
      startJob(id, 'build', async (progress) => { await buildBook(id, { adjust: body.data.adjust, models, progress }); });
    } catch (e) {
      throw new HttpError(409, e instanceof Error ? e.message : 'A job is already running');
    }
    res.status(202).json(getJob(id));
  });

  app.get('/api/projects/:id/job', async (req, res) => {
    await requireProject(req.params.id);
    res.json(getJob(req.params.id, req.query.kind === 'art' ? 'art' : 'build'));
  });

  app.get('/api/projects/:id/estimate', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const { job, provider, model } = req.query;
    if (job !== 'understand' && job !== 'plan') throw new HttpError(400, 'job must be understand or plan');
    const saved = (await loadBook(id)).models[job];
    const p = provider === undefined ? saved.provider : ProviderNameSchema.safeParse(provider).data;
    if (!p) throw new HttpError(400, `Unknown provider: ${String(provider)}`);
    const m = typeof model === 'string' && model ? model : saved.model;
    const count = (await loadPhotos(id)).length;
    res.json({ usd: estimateJobUsd(job, count, { provider: p, model: m }) });
  });

  const loadContext = async (id: string) => ({
    photos: await loadPhotos(id),
    analyses: await loadAnalysis(id).catch(() => []),
  });

  app.post('/api/projects/:id/pages/:pageId/redo', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const force = (req.body ?? {}).force === true;
    const book = await loadBook(id);
    const page = await redoPage(book, req.params.pageId, { ...(await loadContext(id)), force }, book.models.plan);
    res.json(await withProjectLock(id, async () => {
      const next = applyRedo(await loadBook(id), page, force);
      await saveBook(next);
      return next;
    }));
  });

  app.post('/api/projects/:id/titles', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const book = await loadBook(id);
    res.json({ suggestions: await suggestTitles(book, await loadContext(id), book.models.plan) });
  });

  const ArtPromptBody = z.object({
    mode: z.enum(['fromPhoto', 'fromTrip']),
    style: z.string().trim().min(1).max(80).default(ART_STYLES[0]),
    sourcePhotoId: z.string().regex(UUID_RE).nullable().default(null),
  });
  const ArtBody = ArtPromptBody.extend({
    prompt: z.string().trim().min(1).max(2000),
    count: z.union([z.literal(2), z.literal(3), z.literal(4)]),
  });

  app.post('/api/projects/:id/art/prompt', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const body = ArtPromptBody.safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, `Invalid art prompt request: ${body.error.message}`);
    const b = body.data;
    if (b.mode === 'fromPhoto' && !b.sourcePhotoId) throw new HttpError(400, 'Pick a photo to restyle');
    const book = await loadBook(id);
    const analyses = await loadAnalysis(id).catch(() => []);
    res.json({ prompt: await suggestArtPrompt(book, analyses, b.mode, b.style, b.sourcePhotoId, book.models.plan) });
  });

  app.post('/api/projects/:id/art', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const body = ArtBody.safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, `Invalid art request: ${body.error.message}`);
    const b = body.data;
    const choice = (await loadBook(id)).models.art;
    const usable = jobOptions('art').some((o) => o.provider === choice.provider && o.models.some((m) => m.id === choice.model));
    if (!usable) throw new HttpError(400, 'Add a Gemini or OpenAI key to enable AI artwork');
    assertCanRestyle(b.mode, choice);
    if (b.mode === 'fromPhoto') {
      if (!b.sourcePhotoId || !(await loadPhotos(id)).some((p) => p.id === b.sourcePhotoId)) throw new HttpError(400, 'Pick a photo to restyle');
    }
    try {
      startJob(id, 'art', async (progress) => { await generateCoverArt(id, b, choice, progress); });
    } catch (e) {
      throw new HttpError(409, e instanceof Error ? e.message : 'A job is already running');
    }
    res.status(202).json(getJob(id, 'art'));
  });

  app.get('/api/projects/:id/art/:artId', async (req, res) => {
    await requireProject(req.params.id);
    const art = (await loadBook(req.params.id)).coverArts.find((a) => a.id === req.params.artId);
    if (!art) throw new HttpError(404, 'Artwork not found');
    const size = req.query.size === 'print' ? 'print' : 'preview';
    const file = projectPath(req.params.id, size === 'print' ? (art.upscaledFile ?? art.file) : art.file);
    await fs.access(file).catch(() => { throw new HttpError(404, 'Artwork file not found'); });
    res.sendFile(file);
  });

  // ---- export -------------------------------------------------------------

  // WEB_ORIGIN set (`npm run dev`): print from the live Vite app, and never serve a possibly stale dist/.
  // Unset (`npm start`): serve the built app and print from this server itself.
  const serveWeb = !process.env.WEB_ORIGIN && existsSync(path.join(WEB_DIST, 'index.html'));
  const printOrigin = (req: Request) => (serveWeb ? `http://127.0.0.1:${req.socket.localPort}` : undefined);

  const ExportBody = z.object({ kind: z.enum(['print', 'preview']) });

  app.post('/api/projects/:id/export', async (req, res) => {
    const id = req.params.id;
    await requireProject(id);
    const body = ExportBody.safeParse(req.body ?? {});
    if (!body.success) throw new HttpError(400, 'kind must be print or preview');
    const { stamp, files } = await exportBook(id, body.data.kind, printOrigin(req));
    res.json({ stamp, files });
  });

  const exportDir = (id: string, stamp: string) => {
    if (!STAMP_RE.test(stamp)) throw new HttpError(400, 'Invalid export');
    return projectPath(id, 'exports', stamp);
  };

  app.get('/api/projects/:id/exports/:stamp/:file', async (req, res) => {
    const dir = exportDir(req.params.id, req.params.stamp);
    if (!EXPORT_FILE_RE.test(req.params.file)) throw new HttpError(400, 'Invalid export file');
    const file = path.join(dir, req.params.file);
    await fs.access(file).catch(() => { throw new HttpError(404, 'Export file not found'); });
    res.download(file);
  });

  app.post('/api/projects/:id/exports/:stamp/reveal', async (req, res) => {
    if (process.platform !== 'darwin') throw new HttpError(501, 'Opening the folder is only supported on macOS');
    const dir = exportDir(req.params.id, req.params.stamp);
    await fs.access(dir).catch(() => { throw new HttpError(404, 'Export not found'); });
    // No shell: the path is passed as a single argument.
    await new Promise<void>((resolve, reject) => execFile('open', [dir], (e) => (e ? reject(e) : resolve())));
    res.json({ ok: true });
  });

  if (serveWeb) {
    app.use(express.static(WEB_DIST, { index: false }));
    // Client-side routes (/book/..., /print/...) all load the app shell.
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
      res.sendFile(path.join(WEB_DIST, 'index.html'));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError ? err.status
      : err instanceof multer.MulterError ? (err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
      : 500;
    const details = err instanceof HttpError ? err.details : undefined;
    res.status(status).json({ ...details, error: err instanceof Error ? err.message : 'Internal error' });
  });

  return app;
}
