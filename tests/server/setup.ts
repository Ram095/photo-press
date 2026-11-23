import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';

/** Create a temp projects dir and point PROJECTS_DIR at it. Call before importing server modules. */
export async function useTempProjectsDir(): Promise<() => Promise<void>> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photobook-test-'));
  process.env.PROJECTS_DIR = dir;
  return () => fs.rm(dir, { recursive: true, force: true });
}

function gradient(w: number, h: number, flip = false) {
  // Horizontal gradient so dhash is stable under resizing; flip gives a clearly different image.
  const row = Buffer.alloc(w * 3);
  for (let x = 0; x < w; x++) {
    const v = Math.round(((flip ? w - 1 - x : x) / (w - 1)) * 255);
    row[x * 3] = v; row[x * 3 + 1] = (v * 2) % 256; row[x * 3 + 2] = 255 - v;
  }
  return sharp(Buffer.concat(Array.from({ length: h }, () => row)), { raw: { width: w, height: h, channels: 3 } });
}

export const GPS_FIXTURE = { lat: 12.5, lon: 77.25 };

/** 4000x3000 JPEG with DateTimeOriginal 2024-03-05 10:20:30 and GPS 12.5N 77.25E. */
export const exifJpeg = () =>
  gradient(4000, 3000).jpeg().withMetadata({
    exif: {
      IFD2: { DateTimeOriginal: '2024:03:05 10:20:30' },
      IFD3: {
        GPSLatitudeRef: 'N', GPSLatitude: '12/1 30/1 0/1',
        GPSLongitudeRef: 'E', GPSLongitude: '77/1 15/1 0/1',
      },
    },
  }).toBuffer();

/** 1600x1200 JPEG, no EXIF. */
export const plainJpeg = () => gradient(1600, 1200).jpeg().toBuffer();

/** Different-looking image (reversed gradient). */
export const otherJpeg = () => gradient(1600, 1200, true).jpeg().toBuffer();

/** Landscape 2000x1000 raster tagged with EXIF orientation 6, so it displays as 1000x2000 portrait. */
export const rotatedJpeg = () =>
  gradient(2000, 1000).jpeg().withMetadata({ orientation: 6 }).toBuffer();
