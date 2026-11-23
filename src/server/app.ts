import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs/promises';
import multer from 'multer';
import { z } from 'zod';
import { BookSchema, ModelChoiceSchema, ProviderNameSchema, type PhotoMeta } from '../shared/book';
import { jobOptions } from './ai/registry';
import { getJob, startJob } from './jobs';
import { HttpError } from './httpError';
import { buildBook, estimateJobUsd } from './pipeline/plan';
import { applyRedo, redoPage, suggestTitles } from './pipeline/redo';
import { detectKind, findOriginal, ingestPhoto } from './images';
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
    await saveBook(parsed.data);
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
    res.json(getJob(req.params.id));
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

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = err instanceof HttpError ? err.status
      : err instanceof multer.MulterError ? (err.code === 'LIMIT_FILE_SIZE' ? 413 : 400)
      : 500;
    res.status(status).json({ error: err instanceof Error ? err.message : 'Internal error' });
  });

  return app;
}
