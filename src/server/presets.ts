import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { PrintSettingsSchema } from '../shared/book';
import { PRINT_LIMITS } from '../shared/print';

/** Resolved at call time from the project root (not the cwd); PRINT_PRESETS_PATH lets tests use a temp copy. */
export const presetsPath = (): string =>
  process.env.PRINT_PRESETS_PATH
    ?? fileURLToPath(new URL('../../config/print-presets.json', import.meta.url));

const inRange = (n: number, [lo, hi]: readonly [number, number]) => n >= lo && n <= hi;

const PresetSchema = PrintSettingsSchema.superRefine((p, ctx) => {
  if (!p.presetName.trim()) ctx.addIssue({ code: 'custom', message: 'Preset name is required', path: ['presetName'] });
  for (const k of ['trimMm', 'bleedMm', 'safeMm', 'gutterMm', 'wrapMm', 'paperThicknessMm', 'spineExtraMm'] as const) {
    if (!inRange(p[k], PRINT_LIMITS[k])) ctx.addIssue({ code: 'custom', message: `${k} must be ${PRINT_LIMITS[k][0]}–${PRINT_LIMITS[k][1]}`, path: [k] });
  }
  if (p.spineOverrideMm !== null && !inRange(p.spineOverrideMm, PRINT_LIMITS.spineOverrideMm)) {
    ctx.addIssue({ code: 'custom', message: 'spineOverrideMm out of range', path: ['spineOverrideMm'] });
  }
});

export const PresetsSchema = z.array(PresetSchema).min(1, 'Keep at least one preset').superRefine((list, ctx) => {
  const seen = new Set<string>();
  for (const p of list) {
    const key = p.presetName.trim().toLowerCase();
    if (seen.has(key)) ctx.addIssue({ code: 'custom', message: `Duplicate preset name: ${p.presetName}` });
    seen.add(key);
  }
});

export async function readPresets() {
  return PresetsSchema.parse(JSON.parse(await fs.readFile(presetsPath(), 'utf8')));
}

let chain: Promise<unknown> = Promise.resolve();

/** Writes are serialised through a module-level promise chain and land atomically (temp file + rename). */
export function writePresets(presets: z.infer<typeof PresetsSchema>): Promise<void> {
  const run = async () => {
    const file = presetsPath();
    const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
    try {
      await fs.writeFile(tmp, `${JSON.stringify(presets, null, 2)}\n`);
      await fs.rename(tmp, file);
    } catch (e) {
      await fs.rm(tmp, { force: true });
      throw e;
    }
  };
  const next = chain.then(run, run);
  chain = next.catch(() => {});
  return next;
}
