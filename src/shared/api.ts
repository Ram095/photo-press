import type { Job, ModelChoice, ProviderName } from './book';

export type JobKind = 'build' | 'art';
export interface JobProgress {
  kind: JobKind;
  phase: 'dedupe' | 'analyze' | 'plan' | 'art' | 'done' | 'error';
  done: number;
  total: number;
  message: string;
  error?: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  verified?: boolean;
  capabilities: { vision: boolean; structured: boolean; imageGen: boolean; imageEdit: boolean };
  cost: { inPerMTokUsd?: number; outPerMTokUsd?: number; perImageUsd?: number };
}
export interface ProviderOption { provider: ProviderName; models: ModelInfo[]; disabledReason?: string }
export type ProvidersResponse = Record<Job, ProviderOption[]>;
export type Models = Record<Job, ModelChoice>;

export interface ProjectSummary { id: string; name: string; updatedAt: string; coverThumb: string | null }
export interface SkippedFile { fileName: string; reason: string }
