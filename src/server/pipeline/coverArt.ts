import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { z } from 'zod';
import type { Book, CoverArt, ModelChoice, PhotoAnalysis, PhotoId } from '../../shared/book';
import { AiError, generateValidated } from '../ai/json';
import { getAdapter, loadModels } from '../ai/registry';
import { SCHEMA_ART_PROMPT, type InputImage } from '../ai/types';
import { HttpError } from '../httpError';
import type { JobProgress } from '../jobs';
import { loadBook, projectPath, saveBook, withProjectLock } from '../projects';
import { ART_PROMPT_SYSTEM, ART_STYLES, NO_TEXT_CLAUSE, artPromptUser, capText } from './prompts';
import { tidyText } from './plan';

export { ART_STYLES };

export type ArtMode = CoverArt['mode'];
export interface ArtRequest {
  mode: ArtMode;
  style: string;
  prompt: string;
  sourcePhotoId: PhotoId | null;
  count: 2 | 3 | 4;
}

export const CANT_RESTYLE = "This model can't restyle a photo — pick another or use From the trip";
const ART_PROMPT_MAX_TOKENS = 800;
const PROMPT_MAX = 1_200;
const MAX_PLACES = 8;
const MAX_MOODS = 6;
const SAMPLE = 10;
const PRINT_DPI = 300;
const MM_PER_INCH = 25.4;
const JPEG_QUALITY = 92;

const ArtPromptSchema = z.object({ prompt: z.string().min(10) });
const { $schema: _s, ...ART_PROMPT_JSON_SCHEMA } = z.toJSONSchema(ArtPromptSchema) as Record<string, unknown>;

/** Square print size in px: the front panel plus bleed and wrap on every side, at 300 DPI. */
export const printPx = (print: Book['print']): number =>
  Math.ceil(((print.trimMm + 2 * print.wrapMm) / MM_PER_INCH) * PRINT_DPI);

/** Throws if the chosen model cannot restyle a supplied photo. */
export function assertCanRestyle(mode: ArtMode, choice: ModelChoice): void {
  if (mode !== 'fromPhoto') return;
  const m = loadModels()[choice.provider]?.find((x) => x.id === choice.model);
  if (!m?.capabilities.imageEdit) throw new HttpError(400, CANT_RESTYLE);
}

/** Counts of the most frequent strings, most common first. */
function top(values: string[], n: number): string[] {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([v]) => v);
}

/**
 * A vivid, place-specific prompt for the image model, grounded in the analysed photos' places and moods.
 * The user's note is never sent, so no names reach the prompt. Always carries "no text, no lettering".
 */
export async function suggestArtPrompt(
  _book: Book, analyses: PhotoAnalysis[], mode: ArtMode, style: string, sourcePhotoId: PhotoId | null, choice: ModelChoice,
): Promise<string> {
  const places = top(analyses.flatMap((a) => (a.place ? [capText(a.place, 30).toLowerCase()] : [])), MAX_PLACES);
  const moods = top(analyses.flatMap((a) => a.mood.map((m) => m.toLowerCase())), MAX_MOODS);
  const sample = [...analyses].filter((a) => a.description).sort((a, b) => b.heroScore - a.heroScore)
    .slice(0, SAMPLE).map((a) => capText(a.description, 80));
  const src = sourcePhotoId ? analyses.find((a) => a.photoId === sourcePhotoId) : undefined;

  let res: z.infer<typeof ArtPromptSchema>;
  try {
    res = await generateValidated(
      getAdapter(choice.provider), choice.model,
      {
        system: ART_PROMPT_SYSTEM,
        user: artPromptUser({
          mode, style, places, moods, sample,
          source: mode === 'fromPhoto' ? { place: src?.place ?? null, description: src?.description ?? '' } : null,
        }),
        maxTokens: ART_PROMPT_MAX_TOKENS,
        json: { name: SCHEMA_ART_PROMPT, schema: ART_PROMPT_JSON_SCHEMA },
      },
      ArtPromptSchema,
    );
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    console.warn(`Art prompt (${choice.provider}/${choice.model}) failed: ${e.lastErrors.slice(0, 5).join('; ')}`);
    throw new HttpError(502, "The AI couldn't write an art prompt — try again");
  }
  let prompt = tidyText(res.prompt);
  if (prompt.length > PROMPT_MAX) prompt = capText(prompt, PROMPT_MAX);
  // The model is told to include this; make sure, so the user's typography stays in control.
  if (!prompt.toLowerCase().includes(NO_TEXT_CLAUSE)) prompt = `${prompt.replace(/\s*$/, '')} Absolutely ${NO_TEXT_CLAUSE}.`;
  return prompt;
}

/**
 * Generates `count` cover artworks, keeps every original (art/<id>.png) plus a print-size JPEG
 * (art/<id>@print.jpg), then appends them to the book. Nothing is written to the book if generation fails.
 */
export async function generateCoverArt(
  projectId: string, req: ArtRequest, choice: ModelChoice, progress?: (p: JobProgress) => void,
): Promise<CoverArt[]> {
  const report = (done: number, message: string) =>
    progress?.({ kind: 'art', phase: 'art', done, total: req.count, message });
  assertCanRestyle(req.mode, choice);
  const adapter = getAdapter(choice.provider);
  if (!adapter.images) throw new HttpError(400, `${choice.provider} can't generate images`);

  let source: InputImage | undefined;
  if (req.mode === 'fromPhoto') {
    if (!req.sourcePhotoId) throw new HttpError(400, 'Pick a photo to restyle');
    // The thumbnail (already upright, at most 1024 px), never the original.
    const data = await fs.readFile(projectPath(projectId, 'thumbs', `${req.sourcePhotoId}.jpg`))
      .catch(() => { throw new HttpError(404, 'Photo not found'); });
    source = { mime: 'image/jpeg', data, label: `photo:${req.sourcePhotoId}` };
  }

  const book = await loadBook(projectId);
  const px = printPx(book.print);
  report(0, `Painting ${req.count} covers`);
  const raw = await adapter.images(choice.model, { prompt: req.prompt, source, count: req.count, size: '1024x1024' });
  if (!raw.length) throw new HttpError(502, 'The image model returned no pictures — try again');

  const made: CoverArt[] = [];
  const written: string[] = [];
  try {
    for (const [i, buf] of raw.slice(0, req.count).entries()) {
      report(i, `Preparing cover ${i + 1} of ${raw.length} for print`);
      const id = crypto.randomUUID();
      const png = await sharp(buf).png().toBuffer();
      const meta = await sharp(png).metadata();
      // Centre-crop to square (cover fit) while scaling up to print size.
      const print = await sharp(png)
        .resize({ width: px, height: px, kernel: 'lanczos3', fit: 'cover' })
        .sharpen()
        .jpeg({ quality: JPEG_QUALITY })
        .toBuffer();
      written.push(projectPath(projectId, 'art', `${id}.png`), projectPath(projectId, 'art', `${id}@print.jpg`));
      await fs.writeFile(projectPath(projectId, 'art', `${id}.png`), png);
      await fs.writeFile(projectPath(projectId, 'art', `${id}@print.jpg`), print);
      made.push({
        id, mode: req.mode, prompt: req.prompt, style: req.style, provider: choice.provider, model: choice.model,
        sourcePhotoId: req.mode === 'fromPhoto' ? req.sourcePhotoId : null,
        file: `art/${id}.png`, upscaledFile: `art/${id}@print.jpg`,
        width: meta.width ?? 0, height: meta.height ?? 0, createdAt: new Date().toISOString(),
      });
    }
  } catch (e) {
    // All or nothing: remove files from this run so no orphans are left behind.
    await Promise.all(written.map((f) => fs.rm(f, { force: true })));
    throw e;
  }

  // Reload under the lock and merge only what we own, so concurrent editor saves are never overwritten.
  await withProjectLock(projectId, async () => {
    const latest = await loadBook(projectId);
    await saveBook({
      ...latest,
      coverArts: [...latest.coverArts, ...made],
      provenance: { ...latest.provenance, art: { provider: choice.provider, model: choice.model, at: new Date().toISOString() } },
    });
  });
  report(made.length, 'Done');
  return made;
}
