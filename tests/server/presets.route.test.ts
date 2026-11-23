import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrintSettings } from '../../src/shared/book';
import { DEFAULT_PRINT } from '../../src/shared/print';
import { useTempProjectsDir } from './setup';

let cleanup: () => Promise<void>;
let dir: string;
let file: string;
let app: import('express').Express;
const REAL = path.resolve('config/print-presets.json');
let realBefore: string;

const preset = (name: string, over: Partial<PrintSettings> = {}): PrintSettings => ({ ...DEFAULT_PRINT, presetName: name, ...over });

beforeAll(async () => {
  cleanup = await useTempProjectsDir();
  realBefore = await fs.readFile(REAL, 'utf8');
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'presets-test-'));
  file = path.join(dir, 'print-presets.json');
  await fs.writeFile(file, realBefore);
  process.env.PRINT_PRESETS_PATH = file;
  app = (await import('../../src/server/app')).createApp();
});
afterAll(async () => {
  delete process.env.PRINT_PRESETS_PATH;
  expect(await fs.readFile(REAL, 'utf8')).toBe(realBefore); // the real config is never touched
  await fs.rm(dir, { recursive: true, force: true });
  await cleanup();
});

describe('print presets route', () => {
  it('lists the presets', async () => {
    const r = await request(app).get('/api/print-presets').expect(200);
    expect(r.body.map((p: PrintSettings) => p.presetName)).toEqual(['Local shop – 8.25 hardbound', 'Local shop – 10.25 hardbound']);
  });

  it('rejects duplicate preset names with a 400', async () => {
    const r = await request(app).put('/api/print-presets').send([preset('A'), preset('a')]).expect(400);
    expect(r.body.error).toMatch(/duplicate/i);
  });

  it('rejects an empty list and invalid presets', async () => {
    await request(app).put('/api/print-presets').send([]).expect(400);
    await request(app).put('/api/print-presets').send([preset('A', { trimMm: 10 })]).expect(400);
    await request(app).put('/api/print-presets').send([{ presetName: 'A' }]).expect(400);
  });

  it('writes a valid list atomically, leaving no temp files, and serialises concurrent writes', async () => {
    const lists = [1, 2, 3, 4, 5].map((n) => [preset(`P${n}`), preset('Other')]);
    await Promise.all(lists.map((l) => request(app).put('/api/print-presets').send(l).expect(200)));
    const saved = JSON.parse(await fs.readFile(file, 'utf8')) as PrintSettings[];
    expect(lists.map((l) => JSON.stringify(l))).toContain(JSON.stringify(saved)); // one whole write, not a blend
    expect(await fs.readdir(dir)).toEqual(['print-presets.json']);
  });
});
