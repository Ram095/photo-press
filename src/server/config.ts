import 'dotenv/config';
import path from 'node:path';
import type { ProviderName } from '../shared/book';

export const PROJECTS_DIR = path.resolve(process.env.PROJECTS_DIR ?? './projects');
export const PORT = Number(process.env.PORT ?? 5174);

/** The built web app (`npm run build`). When it exists the server serves it, and exports print from the server itself. */
export const WEB_DIST = path.resolve(process.env.WEB_DIST ?? './dist');

/** Where the export's headless browser finds the web app when the server isn't serving a build (`npm run dev` sets it to the Vite origin). */
export const webOrigin = (): string => (process.env.WEB_ORIGIN || 'http://localhost:5173').replace(/\/+$/, '');

/** API keys are read only on the server, at call time (so tests can toggle env vars), and never leave it. */
export const keys = (): Partial<Record<ProviderName, string>> => ({
  claude: process.env.ANTHROPIC_API_KEY || undefined,
  gemini: process.env.GEMINI_API_KEY || undefined,
  openai: process.env.OPENAI_API_KEY || undefined,
  deepseek: process.env.DEEPSEEK_API_KEY || undefined,
});
