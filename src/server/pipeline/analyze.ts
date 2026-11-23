import fs from 'node:fs/promises';
import { z } from 'zod';
import {
  PhotoAnalysisSchema, type ModelChoice, type PhotoAnalysis, type PhotoId, type PhotoMeta,
} from '../../shared/book';
import { getAdapter } from '../ai/registry';
import { AiError, generateValidated } from '../ai/json';
import { SCHEMA_PHOTO_ANALYSIS, type InputImage } from '../ai/types';
import { hamming } from '../images';
import type { JobProgress } from '../jobs';
import { projectPath, saveAnalysis, withProjectLock } from '../projects';
import { ANALYZE_SYSTEM, analyzeUser } from './prompts';

const DUP_DISTANCE = 6;
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** takenAt ascending; undated photos stay after the nearest preceding dated photo in filename order (or lead). */
export function orderPhotos(photos: PhotoMeta[]): PhotoMeta[] {
  const byName = [...photos].sort((a, b) => natural(a.fileName, b.fileName));
  const lead: PhotoMeta[] = [];
  const groups: PhotoMeta[][] = [];
  for (const p of byName) {
    if (p.takenAt) groups.push([p]);
    else if (groups.length) groups[groups.length - 1].push(p);
    else lead.push(p);
  }
  groups.sort((a, b) => Date.parse(a[0].takenAt!) - Date.parse(b[0].takenAt!));
  return [...lead, ...groups.flat()];
}

/** Maps duplicate -> keeper (larger image; ties go to the earlier photo). */
export function localDedupe(photos: PhotoMeta[]): Map<PhotoId, PhotoId> {
  const groups: { keeper: PhotoMeta; members: PhotoMeta[] }[] = [];
  for (const p of orderPhotos(photos)) {
    const g = groups.find((x) => hamming(x.keeper.dhash, p.dhash) <= DUP_DISTANCE);
    if (!g) groups.push({ keeper: p, members: [p] });
    else {
      g.members.push(p);
      if (p.width * p.height > g.keeper.width * g.keeper.height) g.keeper = p;
    }
  }
  const out = new Map<PhotoId, PhotoId>();
  for (const g of groups) for (const m of g.members) if (m.id !== g.keeper.id) out.set(m.id, g.keeper.id);
  return out;
}

/**
 * Makes every non-null duplicateOf point to a photo whose own duplicateOf is null. A cycle's root is its
 * highest heroScore member (ties: earlier in `inputOrder`); chains collapse to their final root.
 */
export function resolveDuplicates(all: PhotoAnalysis[], inputOrder: PhotoId[]): PhotoAnalysis[] {
  const byId = new Map(all.map((a) => [a.photoId, { ...a }]));
  const rank = new Map(inputOrder.map((id, i) => [id, i]));
  for (const a of byId.values()) {
    if (a.duplicateOf && (!byId.has(a.duplicateOf) || a.duplicateOf === a.photoId)) a.duplicateOf = null;
  }
  // Break cycles: walk each chain; on revisiting a node of the current path, the path tail is a cycle.
  const settled = new Set<PhotoId>();
  for (const start of byId.keys()) {
    const path: PhotoId[] = [];
    let cur: PhotoId | null = start;
    while (cur && !settled.has(cur)) {
      const at = path.indexOf(cur);
      if (at >= 0) {
        const cycle = path.slice(at);
        const root = cycle.reduce((best, id) => {
          const d = byId.get(id)!.heroScore - byId.get(best)!.heroScore;
          return d > 0 || (d === 0 && rank.get(id)! < rank.get(best)!) ? id : best;
        });
        for (const id of cycle) byId.get(id)!.duplicateOf = id === root ? null : root;
        break;
      }
      path.push(cur);
      cur = byId.get(cur)!.duplicateOf;
    }
    path.forEach((id) => settled.add(id));
  }
  const rootOf = (id: PhotoId): PhotoId => {
    let cur = id;
    while (byId.get(cur)!.duplicateOf) cur = byId.get(cur)!.duplicateOf!;
    return cur;
  };
  return all.map((a) => {
    const r = byId.get(a.photoId)!;
    return r.duplicateOf ? { ...r, duplicateOf: rootOf(r.photoId) } : r;
  });
}

const defaultAnalysis = (photoId: string): PhotoAnalysis => ({
  photoId, description: '', place: null, peopleCount: 0, mood: [],
  quality: { sharpness: 0.5, exposure: 0.5, composition: 0.5 },
  focal: { x: 0.5, y: 0.5 }, heroScore: 0.3, duplicateOf: null, isDefault: true,
});

const ResponseSchema = z.object({ photos: z.array(PhotoAnalysisSchema) });
const clamp01 = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : v);

/** Models sometimes return 1.02 or -0.01; clamp those before validating so the batch survives. */
function clampResponse(raw: unknown): unknown {
  const r = raw as { photos?: unknown } | null;
  if (!r || !Array.isArray(r.photos)) return raw;
  return {
    ...r,
    photos: r.photos.map((p) => {
      if (!p || typeof p !== 'object') return p;
      const a = p as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : v);
      const q = obj(a.quality) as Record<string, unknown> | unknown;
      const f = obj(a.focal) as Record<string, unknown> | unknown;
      return {
        ...a,
        heroScore: clamp01(a.heroScore),
        quality: q && typeof q === 'object'
          ? { ...q, sharpness: clamp01((q as any).sharpness), exposure: clamp01((q as any).exposure), composition: clamp01((q as any).composition) }
          : q,
        focal: f && typeof f === 'object' ? { ...f, x: clamp01((f as any).x), y: clamp01((f as any).y) } : f,
      };
    }),
  };
}
const LenientResponse = z.preprocess(clampResponse, ResponseSchema);

const { $schema: _omit, ...JSON_SCHEMA } = z.toJSONSchema(ResponseSchema) as Record<string, unknown>;

async function analyzeBatch(projectId: string, batch: PhotoMeta[], choice: ModelChoice): Promise<PhotoAnalysis[]> {
  const images: InputImage[] = await Promise.all(batch.map(async (p) => ({
    mime: 'image/jpeg' as const,
    data: await fs.readFile(projectPath(projectId, 'thumbs', `${p.id}.jpg`)),
    label: `photo:${p.id}`,
  })));
  const ids = new Set(batch.map((p) => p.id));
  const res = await generateValidated(
    getAdapter(choice.provider), choice.model,
    {
      system: ANALYZE_SYSTEM, user: analyzeUser(batch), images, maxTokens: 400 * batch.length + 500,
      json: { name: SCHEMA_PHOTO_ANALYSIS, schema: JSON_SCHEMA },
    },
    LenientResponse as z.ZodType<z.infer<typeof ResponseSchema>>,
    {
      extraCheck: (v) => {
        const got = new Set(v.photos.map((p) => p.photoId));
        const missing = [...ids].filter((id) => !got.has(id));
        return missing.length ? [`Missing analysis for photo ids: ${missing.join(', ')}`] : [];
      },
    },
  );
  const seen = new Set<string>();
  const out: PhotoAnalysis[] = [];
  for (const a of res.photos) {
    if (!ids.has(a.photoId) || seen.has(a.photoId)) continue;
    seen.add(a.photoId);
    out.push({ ...a, duplicateOf: a.duplicateOf && ids.has(a.duplicateOf) && a.duplicateOf !== a.photoId ? a.duplicateOf : null });
  }
  return out;
}

export async function analyzePhotos(
  projectId: string,
  photos: PhotoMeta[],
  choice: ModelChoice,
  progress: (p: JobProgress) => void,
  opts: { batchSize?: number; concurrency?: number } = {},
): Promise<PhotoAnalysis[]> {
  const batchSize = opts.batchSize ?? 12;
  const concurrency = opts.concurrency ?? 3;
  const total = photos.length;
  const report = (phase: JobProgress['phase'], done: number, message: string) =>
    progress({ kind: 'build', phase, done, total, message });

  report('dedupe', 0, 'Looking for duplicates');
  const dups = localDedupe(photos);
  const ordered = orderPhotos(photos).filter((p) => !dups.has(p.id));
  const batches: PhotoMeta[][] = [];
  for (let i = 0; i < ordered.length; i += batchSize) batches.push(ordered.slice(i, i + batchSize));

  const results = new Map<PhotoId, PhotoAnalysis>();
  let done = dups.size;
  report('analyze', done, 'Looking at your photos');

  let next = 0;
  let batchIndex = 0;
  let failedBatches = 0;
  let lastError = '';
  const worker = async () => {
    while (next < batches.length) {
      const index = batchIndex++;
      const batch = batches[next++];
      let analyses: PhotoAnalysis[];
      try {
        analyses = await analyzeBatch(projectId, batch, choice);
      } catch (e) {
        const detail = e instanceof AiError && e.lastErrors.length ? `${e.message}: ${e.lastErrors.join('; ')}` : e instanceof Error ? e.message : String(e);
        console.warn(`Photo analysis batch ${index} failed (${choice.provider}/${choice.model}): ${detail}`);
        failedBatches++;
        lastError = detail;
        analyses = [];
      }
      for (const p of batch) {
        results.set(p.id, analyses.find((a) => a.photoId === p.id) ?? defaultAnalysis(p.id));
      }
      done += batch.length;
      report('analyze', done, `Looked at ${done} of ${total} photos`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));

  if (batches.length > 0 && failedBatches === batches.length) {
    throw new AiError(
      `Photo analysis failed for all photos — check your API key and model (${choice.provider}/${choice.model}). Last error: ${lastError}`,
      choice.provider, choice.model, [lastError],
    );
  }

  const merged = orderPhotos(photos).map((p): PhotoAnalysis => {
    const keeper = dups.get(p.id);
    if (!keeper) return results.get(p.id)!;
    return { ...results.get(keeper)!, photoId: p.id, duplicateOf: keeper };
  });
  const all = resolveDuplicates(merged, photos.map((p) => p.id));
  const defaults = all.filter((a) => a.isDefault).length;
  report('analyze', total, defaults
    ? `Analysed ${total} photos (${defaults} could not be analysed and use defaults)`
    : `Analysed ${total} photos`);
  await withProjectLock(projectId, () => saveAnalysis(projectId, all));
  return all;
}
