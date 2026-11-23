import type { Book, Job, PhotoMeta, PrintSettings } from '@shared/book';
import type { PhotoSize } from './book/units';
import type { JobKind, JobProgress, Models, ProjectSummary, ProvidersResponse, SkippedFile } from '@shared/api';

export class ApiError extends Error {
  /** The full JSON error body (some errors carry extra fields, e.g. the export's `pages`). */
  constructor(public status: number, message: string, public body: Record<string, unknown> = {}) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? `Request failed (${res.status})`, body);
  }
  return (await res.json()) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const createProject = (name: string, note: string) => request<Book>('/api/projects', json('POST', { name, note }));
export const listProjects = () => request<ProjectSummary[]>('/api/projects');
export const getBook = (id: string) => request<Book>(`/api/projects/${id}`);
export const putBook = (book: Book) => request<{ ok: true }>(`/api/projects/${book.id}`, json('PUT', book));
export const listPhotos = (id: string) => request<PhotoMeta[]>(`/api/projects/${id}/photos`);
export const thumbUrl = (id: string, photoId: string) => `/api/projects/${id}/photos/${photoId}/thumb`;
export const originalUrl = (id: string, photoId: string) => `/api/projects/${id}/photos/${photoId}/original`;

export const previewPhotoUrl = (id: string, photoId: string) => `/api/projects/${id}/photos/${photoId}/preview`;

/** thumb: 1024 px; preview: 1600 px, upright (made on first request, for the preview PDF); original: as uploaded. */
export function photoUrl(id: string, photoId: string, size: PhotoSize): string {
  if (size === 'original') return originalUrl(id, photoId);
  return size === 'preview' ? previewPhotoUrl(id, photoId) : thumbUrl(id, photoId);
}
/** A `photoUrl` bound to one project, in the shape PageView/CoverView take. */
export const photoUrlFor = (id: string) => (photoId: string, size: PhotoSize) => photoUrl(id, photoId, size);

export const UPLOAD_CHUNK = 10;

export interface UploadChunk { photos: PhotoMeta[]; skipped: SkippedFile[] }

/**
 * Uploads in chunks of 10 so progress is visible. Each landed chunk is reported through onChunk
 * (with the number of files sent so far) so callers keep partial progress if a later chunk fails.
 */
export async function uploadPhotos(
  id: string,
  files: File[],
  onProgress?: (sent: number, total: number) => void,
  onChunk?: (chunk: UploadChunk, sent: number) => void,
): Promise<UploadChunk> {
  const photos: PhotoMeta[] = [];
  const skipped: SkippedFile[] = [];
  for (let i = 0; i < files.length; i += UPLOAD_CHUNK) {
    const chunk = files.slice(i, i + UPLOAD_CHUNK);
    const form = new FormData();
    for (const f of chunk) form.append('photos', f);
    const r = await request<UploadChunk>(`/api/projects/${id}/photos`, { method: 'POST', body: form });
    photos.push(...r.photos);
    skipped.push(...r.skipped);
    const sent = Math.min(i + UPLOAD_CHUNK, files.length);
    onChunk?.(r, sent);
    onProgress?.(sent, files.length);
  }
  return { photos, skipped };
}

export const getProviders = () => request<ProvidersResponse>('/api/providers');
export const startBuild = (id: string, adjust: number, models: Partial<Models>) =>
  request<JobProgress>(`/api/projects/${id}/build`, json('POST', { adjust, models }));
export const getJob = (id: string, kind: JobKind = 'build') =>
  request<JobProgress | null>(`/api/projects/${id}/job${kind === 'art' ? '?kind=art' : ''}`);
export const estimate = (id: string, job: 'understand' | 'plan', provider: string, model: string) =>
  request<{ usd: number }>(`/api/projects/${id}/estimate?${new URLSearchParams({ job, provider, model })}`);
export const redoPage = (id: string, pageId: string, force = false) =>
  request<Book>(`/api/projects/${id}/pages/${pageId}/redo`, json('POST', { force }));
export const suggestTitles = (id: string) => request<{ suggestions: { title: string; subtitle: string }[] }>(`/api/projects/${id}/titles`, json('POST', {}));
export type { Job };

export interface ArtPromptRequest { mode: 'fromPhoto' | 'fromTrip'; style: string; sourcePhotoId: string | null }
export const suggestArtPrompt = (id: string, r: ArtPromptRequest) =>
  request<{ prompt: string }>(`/api/projects/${id}/art/prompt`, json('POST', r));
export const startArt = (id: string, r: ArtPromptRequest & { prompt: string; count: 2 | 3 | 4 }) =>
  request<JobProgress>(`/api/projects/${id}/art`, json('POST', r));
export type ArtSize = 'preview' | 'print';
export const artUrl = (id: string, artId: string, size: ArtSize = 'preview') => `/api/projects/${id}/art/${artId}?size=${size}`;
/** An `artUrl` bound to one project, in the shape CoverView takes. */
export const artUrlFor = (id: string) => (artId: string, size: ArtSize) => artUrl(id, artId, size);

export const getPrintPresets = () => request<PrintSettings[]>('/api/print-presets');
export const putPrintPresets = (presets: PrintSettings[]) => request<PrintSettings[]>('/api/print-presets', json('PUT', presets));

export type ExportKind = 'print' | 'preview';
export interface ExportResult { stamp: string; files: string[] }
export const exportBook = (id: string, kind: ExportKind) => request<ExportResult>(`/api/projects/${id}/export`, json('POST', { kind }));
export const exportFileUrl = (id: string, stamp: string, file: string) => `/api/projects/${id}/exports/${stamp}/${file}`;
export const revealExport = (id: string, stamp: string) => request<{ ok: true }>(`/api/projects/${id}/exports/${stamp}/reveal`, json('POST', {}));
