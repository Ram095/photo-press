import fs from 'node:fs/promises';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GPS_FIXTURE, exifJpeg, otherJpeg, plainJpeg, rotatedJpeg, useTempProjectsDir } from './setup';

let cleanup: () => Promise<void>;
let images: typeof import('../../src/server/images');
let projects: typeof import('../../src/server/projects');
let pid: string;

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  images = await import('../../src/server/images');
  projects = await import('../../src/server/projects');
  pid = (await projects.createProject('T', '')).id;
});
afterAll(() => cleanup());

describe('ingestPhoto', () => {
  it('reads EXIF time and GPS and writes a 1024px thumb', async () => {
    const m = await images.ingestPhoto(pid, { originalname: 'a.jpg', buffer: await exifJpeg() });
    expect(m.fileName).toBe('a.jpg');
    expect(m.takenAt).not.toBeNull();
    expect(new Date(m.takenAt!).getFullYear()).toBe(2024);
    expect(m.gps!.lat).toBeCloseTo(GPS_FIXTURE.lat, 3);
    expect(m.gps!.lon).toBeCloseTo(GPS_FIXTURE.lon, 3);
    expect([m.width, m.height]).toEqual([4000, 3000]);
    const t = await sharp(projects.projectPath(pid, 'thumbs', `${m.id}.jpg`)).metadata();
    expect(Math.max(t.width!, t.height!)).toBe(1024);
    await fs.access(projects.projectPath(pid, 'originals', `${m.id}.jpg`));
  });

  it('gives null takenAt and gps without EXIF', async () => {
    const m = await images.ingestPhoto(pid, { originalname: 'b.jpg', buffer: await plainJpeg() });
    expect(m.takenAt).toBeNull();
    expect(m.gps).toBeNull();
    expect(m.dhash).toMatch(/^[0-9a-f]{16}$/);
  });

  it('stores orientation-6 photos upright', async () => {
    const m = await images.ingestPhoto(pid, { originalname: 'c.jpg', buffer: await rotatedJpeg() });
    expect([m.width, m.height]).toEqual([1000, 2000]);
    const t = await sharp(projects.projectPath(pid, 'thumbs', `${m.id}.jpg`)).metadata();
    expect(t.width!).toBeLessThan(t.height!);
  });

  it('rejects unsupported content', async () => {
    await expect(images.ingestPhoto(pid, { originalname: 'x.jpg', buffer: Buffer.from('not an image') })).rejects.toThrow();
  });
});

describe('dhash', () => {
  it('is stable under resize and differs for other images', async () => {
    const a = await plainJpeg();
    const resized = await sharp(a).resize(400, 300).jpeg().toBuffer();
    const ha = await images.dhash(a);
    expect(images.hamming(ha, await images.dhash(resized))).toBeLessThanOrEqual(5);
    expect(images.hamming(ha, await images.dhash(await otherJpeg()))).toBeGreaterThan(10);
  });
});
