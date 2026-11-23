import crypto from 'node:crypto';
import sharp from 'sharp';
import type { ImageRequest, ProviderAdapter, TextRequest } from '../types';
import {
  SCHEMA_ART_PROMPT, SCHEMA_BOOK_PLAN, SCHEMA_PAGE_REDO, SCHEMA_PHOTO_ANALYSIS, SCHEMA_TITLE_SUGGESTIONS,
} from '../types';

/** Deterministic number in [0,1) derived from a string and a salt. */
function h(s: string, salt: string): number {
  return crypto.createHash('sha1').update(`${salt}:${s}`).digest().readUInt32BE(0) / 2 ** 32;
}
const round2 = (n: number) => Math.round(n * 100) / 100;
const PLACES = ['harbour', 'old town', 'hill road', 'beach', 'market street'];
const MOODS = ['calm', 'joyful', 'golden', 'busy', 'quiet'];

const idOf = (label: string) => label.replace(/^photo:/, '');

function photoIdsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/photo:([A-Za-z0-9_-]+)/g)].map((m) => m[1]))];
}

function analyse(id: string) {
  return {
    photoId: id,
    description: `A fake scene (${id})`,
    place: PLACES[Math.floor(h(id, 'place') * PLACES.length)],
    peopleCount: Math.floor(h(id, 'people') * 4),
    mood: [MOODS[Math.floor(h(id, 'mood') * MOODS.length)]],
    quality: {
      sharpness: round2(0.5 + h(id, 'sharp') / 2),
      exposure: round2(0.5 + h(id, 'exp') / 2),
      composition: round2(0.5 + h(id, 'comp') / 2),
    },
    focal: { x: round2(0.3 + h(id, 'fx') * 0.4), y: round2(0.3 + h(id, 'fy') * 0.4) },
    heroScore: round2(h(id, 'hero')),
    duplicateOf: null,
  };
}

/** A deliberately simple draft: one photo per page. `repairPlan` is expected to pad, trim and fix it. */
function plan(ids: string[]) {
  const pages = ids.map((id, i) => ({
    layout: i % 5 === 0 ? 'full-bleed' : 'hero-caption',
    photoIds: [id],
    text: i % 3 === 0 ? { caption: `Moment ${i + 1}` } : {},
    chapterTitle: null as string | null,
  }));
  return {
    title: 'A Fake Journey',
    subtitle: 'Generated offline',
    dateline: null,
    themeId: 'film',
    coverTemplateId: 'cover-fullbleed',
    coverPhotoId: ids[0] ?? '',
    backPhotoId: ids.length > 1 ? ids[ids.length - 1] : null,
    pages,
    unused: [] as string[],
  };
}

function textFor(req: TextRequest): unknown {
  switch (req.json?.name) {
    case SCHEMA_PHOTO_ANALYSIS: {
      const ids = (req.images ?? []).map((i) => idOf(i.label));
      return { photos: (ids.length ? ids : photoIdsIn(req.user)).map(analyse) };
    }
    case SCHEMA_BOOK_PLAN:
      return plan(photoIdsIn(req.user));
    case SCHEMA_PAGE_REDO: {
      // Candidates are listed current-page photos first; a single margin-caption page is always valid.
      const first = photoIdsIn(req.user)[0];
      return first
        ? { layout: 'margin-caption', photoIds: [first], text: {}, chapterTitle: null }
        : { layout: 'quote', photoIds: [], text: { quote: '' }, chapterTitle: null };
    }
    case SCHEMA_TITLE_SUGGESTIONS:
      return {
        titles: [
          ['A Fake Journey', 'Generated offline'], ['Roads We Took', 'A test book'], ['Salt and Sunlight', 'Days by the water'],
          ['The Long Way Round', 'Wandering without a plan'], ['Slow Mornings', 'A week of small moments'],
        ].map(([title, subtitle]) => ({ title, subtitle })),
      };
    case SCHEMA_ART_PROMPT:
      return { prompt: 'A soft watercolour travel illustration in warm tones' };
    default:
      return { ok: true };
  }
}

export const fakeAdapter: ProviderAdapter = {
  name: 'fake',
  async text(_model, req) {
    return JSON.stringify(textFor(req));
  },
  async images(_model, req: ImageRequest) {
    const out: Buffer[] = [];
    for (let i = 0; i < req.count; i++) {
      const key = `${req.prompt}#${i}`;
      const background = {
        r: Math.floor(h(key, 'r') * 256), g: Math.floor(h(key, 'g') * 256), b: Math.floor(h(key, 'b') * 256),
      };
      out.push(await sharp({ create: { width: 64, height: 64, channels: 3, background } }).png().toBuffer());
    }
    return out;
  },
};
