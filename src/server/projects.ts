import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BookSchema, type Book, type PhotoAnalysis, type PhotoMeta } from '../shared/book';
import { coverTemplate } from '../shared/layouts';
import { DEFAULT_PRINT } from '../shared/print';
import { defaultModels } from './ai/registry';
import { PROJECTS_DIR } from './config';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Absolute path inside a project dir. Throws on a non-uuid id or any part that escapes the project. */
export function projectPath(id: string, ...parts: string[]): string {
  if (!UUID_RE.test(id)) throw new Error(`Invalid project id: ${id}`);
  const root = path.join(PROJECTS_DIR, id);
  const full = path.resolve(root, ...parts);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error('Path escapes project directory');
  return full;
}

const locks = new Map<string, Promise<unknown>>();

/** Serialise async read-modify-write sections per project id (in-process promise chain). */
export function withProjectLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  locks.set(id, tail);
  void tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
  return run;
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(data, null, 2));
  await fs.rename(tmp, file);
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(file, 'utf8')) as T;
}

export async function createProject(name: string, note: string): Promise<Book> {
  const id = crypto.randomUUID();
  for (const sub of ['originals', 'thumbs', 'art', 'exports']) {
    await fs.mkdir(projectPath(id, sub), { recursive: true });
  }
  const cover = {
    ...coverTemplate('cover-typographic', { title: name, subtitle: '', dateline: null, photoIds: [], themeId: 'film' }),
    backPhotoId: null,
    userEdited: false,
  };
  const book: Book = {
    version: 1,
    id,
    name,
    note,
    themeId: 'film',
    themeOverrides: {},
    cover,
    pages: [],
    unused: [],
    coverArts: [],
    print: { ...DEFAULT_PRINT },
    models: defaultModels(),
    provenance: {},
  };
  await saveBook(book);
  await savePhotos(id, []);
  await saveAnalysis(id, []);
  return book;
}

export async function loadBook(id: string): Promise<Book> {
  return BookSchema.parse(await readJson(projectPath(id, 'book.json')));
}

export async function saveBook(book: Book): Promise<void> {
  const valid = BookSchema.parse(book);
  await writeJsonAtomic(projectPath(valid.id, 'book.json'), valid);
}

export async function loadPhotos(id: string): Promise<PhotoMeta[]> {
  return readJson<PhotoMeta[]>(projectPath(id, 'photos.json'));
}

export async function savePhotos(id: string, photos: PhotoMeta[]): Promise<void> {
  await writeJsonAtomic(projectPath(id, 'photos.json'), photos);
}

export async function loadAnalysis(id: string): Promise<PhotoAnalysis[]> {
  return readJson<PhotoAnalysis[]>(projectPath(id, 'analysis.json'));
}

export async function saveAnalysis(id: string, a: PhotoAnalysis[]): Promise<void> {
  await writeJsonAtomic(projectPath(id, 'analysis.json'), a);
}

export async function listProjects(): Promise<{ id: string; name: string; updatedAt: string; coverThumb: string | null }[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(PROJECTS_DIR);
  } catch {
    return [];
  }
  const out: { id: string; name: string; updatedAt: string; coverThumb: string | null }[] = [];
  for (const id of entries.filter((e) => UUID_RE.test(e))) {
    try {
      const book = await loadBook(id);
      const stat = await fs.stat(projectPath(id, 'book.json'));
      const bg = book.cover.background;
      const coverPhoto = bg.kind === 'photo' ? bg.photoId : bg.kind === 'collage' ? (bg.photoIds[0] ?? null) : null;
      out.push({
        id,
        name: book.name,
        updatedAt: stat.mtime.toISOString(),
        coverThumb: coverPhoto ? `/api/projects/${id}/photos/${coverPhoto}/thumb` : null,
      });
    } catch {
      // Skip directories without a readable book.json.
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
