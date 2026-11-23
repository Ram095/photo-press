import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import convert from 'heic-convert';
import exifr from 'exifr';
import sharp from 'sharp';
import type { PhotoMeta } from '../shared/book';
import { projectPath } from './projects';

export type ImageKind = 'jpeg' | 'png' | 'heic';

const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);

/** Detect by magic bytes; null when the file is not a supported image. */
export function detectKind(buf: Buffer): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp' && HEIF_BRANDS.has(buf.toString('latin1', 8, 12))) return 'heic';
  return null;
}

const THUMB_EDGE = 1024;

export async function ingestPhoto(
  projectId: string,
  file: { originalname: string; buffer: Buffer },
): Promise<PhotoMeta> {
  const kind = detectKind(file.buffer);
  if (!kind) throw new Error(`Unsupported image type: ${file.originalname}`);
  const id = crypto.randomUUID();

  let stored = file.buffer;
  let ext: string;
  if (kind === 'heic') {
    stored = Buffer.from(await convert({ buffer: file.buffer, format: 'JPEG', quality: 0.92 }));
    ext = '.jpg';
  } else {
    const userExt = path.extname(file.originalname).toLowerCase();
    ext = kind === 'png' ? '.png' : userExt === '.jpeg' ? '.jpeg' : '.jpg';
  }

  // Upright pixels: sharp().rotate() applies EXIF orientation.
  const upright = sharp(stored).rotate();
  const { info } = await upright.clone().toBuffer({ resolveWithObject: true });
  const thumb = await upright
    .clone()
    .resize(THUMB_EDGE, THUMB_EDGE, { fit: 'inside', withoutEnlargement: false })
    .jpeg({ quality: 80 })
    .toBuffer();

  // EXIF: read from the file as uploaded (HEIC keeps its metadata there), falling back to the converted JPEG.
  let exif: Record<string, unknown> | undefined;
  for (const src of [file.buffer, stored]) {
    try {
      exif = await exifr.parse(src, { gps: true });
    } catch {
      exif = undefined;
    }
    if (exif) break;
  }
  const date = (exif?.DateTimeOriginal ?? exif?.CreateDate) as Date | undefined;
  const takenAt = date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
  const lat = exif?.latitude;
  const lon = exif?.longitude;
  const gps = typeof lat === 'number' && typeof lon === 'number' ? { lat, lon } : null;

  await fs.writeFile(projectPath(projectId, 'originals', `${id}${ext}`), stored);
  await fs.writeFile(projectPath(projectId, 'thumbs', `${id}.jpg`), thumb);

  return {
    id,
    fileName: file.originalname,
    width: info.width,
    height: info.height,
    takenAt,
    gps,
    dhash: await dhash(stored),
  };
}

/** 64-bit difference hash: 9x8 greyscale, each bit is "left pixel brighter than right". 16 hex chars. */
export async function dhash(buf: Buffer): Promise<string> {
  const px = await sharp(buf).rotate().greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
  let bits = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) bits += px[y * 9 + x] > px[y * 9 + x + 1] ? '1' : '0';
  }
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    let x = parseInt(a[i] ?? '0', 16) ^ parseInt(b[i] ?? '0', 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}

/** Find the stored original for a photo (extension varies). */
export async function findOriginal(projectId: string, photoId: string): Promise<string | null> {
  const dir = projectPath(projectId, 'originals');
  const hit = (await fs.readdir(dir).catch(() => [] as string[])).find((f) => path.parse(f).name === photoId);
  return hit ? path.join(dir, hit) : null;
}

const PREVIEW_EDGE = 1600;

/**
 * The 1600 px preview variant (for the preview PDF), made on first request and cached at previews/<id>.jpg.
 * Rotated upright first, and written without metadata so no orientation tag can turn it a second time.
 */
export async function previewVariant(projectId: string, photoId: string): Promise<string | null> {
  const file = projectPath(projectId, 'previews', `${photoId}.jpg`);
  try {
    await fs.access(file);
    return file;
  } catch { /* not made yet */ }
  const original = await findOriginal(projectId, photoId);
  if (!original) return null;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  await sharp(original)
    .rotate()
    .resize(PREVIEW_EDGE, PREVIEW_EDGE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 85 })
    .toFile(tmp);
  await fs.rename(tmp, file);
  return file;
}
