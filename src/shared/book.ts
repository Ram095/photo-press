import { z } from 'zod';

import { LAYOUT_IDS, COVER_TEMPLATE_IDS, type LayoutId, type CoverTemplateId } from './layouts';
import { THEME_IDS, ThemeColorsSchema, type ThemeId, type ThemeColors } from './themes';

// The id unions live with their definitions (layouts.ts, themes.ts); the schemas derive from the same arrays.
export type { LayoutId, CoverTemplateId, ThemeId, ThemeColors };
export { ThemeColorsSchema };
export const LayoutIdSchema = z.enum(LAYOUT_IDS);
export const CoverTemplateIdSchema = z.enum(COVER_TEMPLATE_IDS);
export const ThemeIdSchema = z.enum(THEME_IDS);

export const PhotoIdSchema = z.string();
export const PageIdSchema = z.string();
export const ArtIdSchema = z.string();
export type PhotoId = string;
export type PageId = string;
export type ArtId = string;

export const JobSchema = z.enum(['understand', 'plan', 'art']);
export type Job = z.infer<typeof JobSchema>;

export const ProviderNameSchema = z.enum(['claude', 'gemini', 'openai', 'deepseek', 'fake']);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const PhotoMetaSchema = z.object({
  id: PhotoIdSchema,
  fileName: z.string(),
  width: z.number(),
  height: z.number(),
  takenAt: z.string().nullable(),
  gps: z.object({ lat: z.number(), lon: z.number() }).nullable(),
  dhash: z.string(),
});
export type PhotoMeta = z.infer<typeof PhotoMetaSchema>;

const unit = z.number().min(0).max(1);
export const PhotoAnalysisSchema = z.object({
  photoId: PhotoIdSchema,
  description: z.string(),
  place: z.string().nullable(),
  peopleCount: z.number().int().min(0),
  mood: z.array(z.string()),
  quality: z.object({ sharpness: unit, exposure: unit, composition: unit }),
  focal: z.object({ x: unit, y: unit }),
  heroScore: unit,
  duplicateOf: PhotoIdSchema.nullable(),
  isDefault: z.boolean().optional(),
});
export type PhotoAnalysis = z.infer<typeof PhotoAnalysisSchema>;

export const CropSchema = z.object({
  focalX: z.number().min(0).max(1),
  focalY: z.number().min(0).max(1),
  zoom: z.number().min(1),
});
export type Crop = z.infer<typeof CropSchema>;

export const SlotSchema = z.object({ photoId: PhotoIdSchema.nullable(), crop: CropSchema });
export type Slot = z.infer<typeof SlotSchema>;

export const PageSchema = z.object({
  id: PageIdSchema,
  layout: LayoutIdSchema,
  slots: z.array(SlotSchema),
  text: z.record(z.string(), z.string()),
  chapterTitle: z.string().nullable(),
  userEdited: z.boolean(),
});
export type Page = z.infer<typeof PageSchema>;

export const TextStyleSchema = z.object({
  font: z.string(),
  sizePt: z.number(),
  weight: z.number(),
  italic: z.boolean(),
  letterSpacingEm: z.number(),
  lineHeight: z.number(),
  textCase: z.enum(['none', 'upper', 'title']),
  color: z.string(),
  align: z.enum(['left', 'center', 'right']),
  shadow: z.boolean(),
  outline: z.object({ color: z.string(), widthPt: z.number() }).nullable(),
  band: z.object({ color: z.string(), opacity: z.number() }).nullable(),
});
export type TextStyle = z.infer<typeof TextStyleSchema>;

export const TextLayerSchema = z.object({
  id: z.string(),
  role: z.enum(['title', 'subtitle', 'dateline', 'spine', 'back', 'custom']),
  panel: z.enum(['front', 'back', 'spine']),
  text: z.string(),
  x: z.number(), // fractions of panel
  y: z.number(),
  w: z.number(),
  style: TextStyleSchema,
  visible: z.boolean(),
});
export type TextLayer = z.infer<typeof TextLayerSchema>;

export const CoverBackgroundSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('photo'), photoId: PhotoIdSchema, crop: CropSchema }),
  z.object({ kind: z.literal('art'), artId: ArtIdSchema }),
  z.object({ kind: z.literal('color'), color: z.string(), texture: z.enum(['linen', 'cloth']).nullable() }),
  z.object({ kind: z.literal('collage'), photoIds: z.array(PhotoIdSchema) }),
]);
export type CoverBackground = z.infer<typeof CoverBackgroundSchema>;

export const RectSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });

/** A photo placed on top of the cover background (framed or typographic covers). */
export const CoverInsetSchema = z.object({
  photoId: PhotoIdSchema,
  crop: CropSchema,
  rect: RectSchema, // fractions of the front panel
});
export type CoverInset = z.infer<typeof CoverInsetSchema>;

export const CoverSchema = z.object({
  templateId: CoverTemplateIdSchema,
  background: CoverBackgroundSchema,
  inset: CoverInsetSchema.nullable(),
  backPhotoId: PhotoIdSchema.nullable(),
  textLayers: z.array(TextLayerSchema),
  userEdited: z.boolean(),
});
export type Cover = z.infer<typeof CoverSchema>;

export const CoverArtSchema = z.object({
  id: ArtIdSchema,
  mode: z.enum(['fromPhoto', 'fromTrip']),
  prompt: z.string(),
  style: z.string(),
  provider: ProviderNameSchema,
  model: z.string(),
  sourcePhotoId: PhotoIdSchema.nullable(),
  file: z.string(),
  upscaledFile: z.string().nullable(),
  width: z.number(),
  height: z.number(),
  createdAt: z.string(),
});
export type CoverArt = z.infer<typeof CoverArtSchema>;

export const PrintSettingsSchema = z.object({
  presetName: z.string(),
  trimMm: z.number(),
  bleedMm: z.number(),
  safeMm: z.number(),
  gutterMm: z.number(),
  wrapMm: z.number(),
  paperThicknessMm: z.number(),
  spineExtraMm: z.number(),
  spineOverrideMm: z.number().nullable(),
  cropMarks: z.boolean(),
});
export type PrintSettings = z.infer<typeof PrintSettingsSchema>;

export const ProvenanceSchema = z.object({ provider: ProviderNameSchema, model: z.string(), at: z.string() });
export type Provenance = z.infer<typeof ProvenanceSchema>;

export const ModelChoiceSchema = z.object({ provider: ProviderNameSchema, model: z.string() });
export type ModelChoice = z.infer<typeof ModelChoiceSchema>;

export const BookSchema = z.object({
  version: z.literal(1),
  id: z.string(),
  name: z.string(),
  note: z.string(),
  themeId: ThemeIdSchema,
  themeOverrides: ThemeColorsSchema.partial(),
  cover: CoverSchema,
  pages: z.array(PageSchema),
  unused: z.array(PhotoIdSchema),
  coverArts: z.array(CoverArtSchema),
  print: PrintSettingsSchema,
  models: z.object({ understand: ModelChoiceSchema, plan: ModelChoiceSchema, art: ModelChoiceSchema }),
  provenance: z.object({
    understand: ProvenanceSchema.optional(),
    plan: ProvenanceSchema.optional(),
    art: ProvenanceSchema.optional(),
  }),
});
export type Book = z.infer<typeof BookSchema>;
