import type { ProviderName } from '../../shared/book';

export interface Capabilities { vision: boolean; structured: boolean; imageGen: boolean; imageEdit: boolean }
export interface ModelConfig {
  id: string;
  label: string;
  /** false until Task 7's smoke script has confirmed the id against the provider's list-models endpoint. */
  verified?: boolean;
  capabilities: Capabilities;
  cost: { inPerMTokUsd?: number; outPerMTokUsd?: number; perImageUsd?: number };
}
export interface InputImage { mime: 'image/jpeg' | 'image/png'; data: Buffer; label: string }
export interface TextRequest {
  system: string;
  user: string;
  images?: InputImage[];
  maxTokens: number;
  json?: { name: string; schema: object };
}
export interface ImageRequest { prompt: string; source?: InputImage; count: number; size: '1024x1024' }
export interface ProviderAdapter {
  name: ProviderName;
  /** Returns raw text (JSON text when req.json is set). */
  text(model: string, req: TextRequest): Promise<string>;
  images?(model: string, req: ImageRequest): Promise<Buffer[]>;
}

/** Schema names (`req.json.name`) shared by the pipeline and the fake provider. */
export const SCHEMA_PHOTO_ANALYSIS = 'photo_analysis';
export const SCHEMA_BOOK_PLAN = 'book_plan';
export const SCHEMA_PAGE_REDO = 'page_redo';
export const SCHEMA_TITLE_SUGGESTIONS = 'title_suggestions';
export const SCHEMA_ART_PROMPT = 'art_prompt';
