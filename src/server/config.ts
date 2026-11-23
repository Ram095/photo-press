import 'dotenv/config';
import path from 'node:path';
import type { ModelChoice, ProviderName } from '../shared/book';

export const PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR ?? './projects');
export const PORT = 5174;

/** API keys are read only here, on the server, and never leave it. */
export const keys: Partial<Record<ProviderName, string>> = {
  claude: process.env.ANTHROPIC_API_KEY,
  gemini: process.env.GEMINI_API_KEY,
  openai: process.env.OPENAI_API_KEY,
  deepseek: process.env.DEEPSEEK_API_KEY,
};

/** Placeholder defaults until Task 6's provider registry supplies real ones. */
export const DEFAULT_MODELS: { understand: ModelChoice; plan: ModelChoice; art: ModelChoice } = {
  understand: { provider: 'claude', model: 'claude-sonnet-5-5' },
  plan: { provider: 'claude', model: 'claude-sonnet-5-5' },
  art: { provider: 'gemini', model: 'gemini-image-default' },
};
