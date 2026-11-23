import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Job, ModelChoice, ProviderName } from '../../shared/book';
import { keys } from '../config';
import { createAnthropicAdapter } from './providers/anthropic';
import { createDeepSeekAdapter } from './providers/deepseek';
import { fakeAdapter } from './providers/fake';
import { createGeminiAdapter } from './providers/gemini';
import { createOpenAIAdapter } from './providers/openai';
import type { ModelConfig, ProviderAdapter } from './types';

const MODELS_PATH = fileURLToPath(new URL('../../../config/models.json', import.meta.url));
const REAL: ProviderName[] = ['claude', 'gemini', 'openai', 'deepseek'];
export const PROVIDER_LABELS: Record<ProviderName, string> = {
  claude: 'Claude', gemini: 'Gemini', openai: 'OpenAI', deepseek: 'DeepSeek', fake: 'Fake (offline test provider)',
};

let cache: Record<ProviderName, ModelConfig[]> | undefined;

export function loadModels(): Record<ProviderName, ModelConfig[]> {
  if (!cache) {
    const file = JSON.parse(fs.readFileSync(MODELS_PATH, 'utf8')) as Partial<Record<ProviderName, ModelConfig[]>>;
    const all = (): ModelConfig[] => [];
    cache = { claude: all(), gemini: all(), openai: all(), deepseek: all(), ...file, fake: [] };
    // Split by job so each text/art job's capability filter still matches the fake provider.
    cache.fake = [
      { id: 'fake-1', label: 'Fake text model', capabilities: { vision: true, structured: true, imageGen: false, imageEdit: false }, cost: {} },
      { id: 'fake-image-1', label: 'Fake image model', capabilities: { vision: false, structured: false, imageGen: true, imageEdit: true }, cost: {} },
    ];
  }
  return cache;
}

const fits = (m: ModelConfig, job: Job) =>
  job === 'art' ? m.capabilities.imageGen
    : job === 'understand' ? m.capabilities.vision && !m.capabilities.imageGen
    : !m.capabilities.imageGen;

const fakeEnabled = () => process.env.AI_FAKE === '1';
const hasKey = (p: ProviderName) => (p === 'fake' ? fakeEnabled() : Boolean(keys()[p]));

function whyDisabled(p: ProviderName, job: Job): string {
  const name = PROVIDER_LABELS[p];
  if (job === 'art') return `${name} can't generate images`;
  if (job === 'understand') return `${name} models here can't read images`;
  return `${name} has no model for this job`;
}

/** Providers that have a key (or `fake` under AI_FAKE=1), each with the models that fit the job. */
export function jobOptions(job: Job): { provider: ProviderName; models: ModelConfig[]; disabledReason?: string }[] {
  const all = loadModels();
  const providers: ProviderName[] = fakeEnabled() ? [...REAL, 'fake'] : REAL;
  return providers.filter(hasKey).map((provider) => {
    const models = all[provider].filter((m) => fits(m, job));
    return models.length ? { provider, models } : { provider, models, disabledReason: whyDisabled(provider, job) };
  });
}

/** Defaults are returned even when the provider has no key; the UI greys out unavailable entries. */
export function defaultModels(): Record<Job, ModelChoice> {
  const art = loadModels().gemini.find((m) => m.capabilities.imageGen);
  return {
    understand: { provider: 'claude', model: 'claude-sonnet-5-5' },
    plan: { provider: 'claude', model: 'claude-sonnet-5-5' },
    art: { provider: 'gemini', model: art?.id ?? 'gemini-2.5-flash-image' },
  };
}

const adapters: Partial<Record<ProviderName, ProviderAdapter>> = {};

const FACTORIES: Partial<Record<ProviderName, () => ProviderAdapter>> = {
  claude: () => createAnthropicAdapter(),
  openai: () => createOpenAIAdapter(),
  gemini: () => createGeminiAdapter(),
  deepseek: () => createDeepSeekAdapter(),
};

/** Registers (or replaces) an adapter, e.g. a stub in tests. */
export function registerAdapter(a: ProviderAdapter): void {
  adapters[a.name] = a;
}

export function getAdapter(p: ProviderName): ProviderAdapter {
  if (p === 'fake') {
    if (!fakeEnabled()) throw new Error('The fake provider is only available when AI_FAKE=1');
    return fakeAdapter;
  }
  // Real adapters are built on first use; each creates its SDK client (and reads its key) at first call.
  const a = (adapters[p] ??= FACTORIES[p]?.());
  if (!a) throw new Error(`No adapter registered for provider "${p}"`);
  return a;
}

/** Rough USD cost; 0 when the model or its price is unknown. */
export function estimateCostUsd(
  choice: ModelChoice, job: Job, units: { inTok?: number; outTok?: number; images?: number },
): number {
  const m = loadModels()[choice.provider]?.find((x) => x.id === choice.model);
  if (!m) return 0;
  const c = m.cost;
  if (job === 'art') return (units.images ?? 0) * (c.perImageUsd ?? 0);
  return ((units.inTok ?? 0) * (c.inPerMTokUsd ?? 0) + (units.outTok ?? 0) * (c.outPerMTokUsd ?? 0)) / 1e6;
}
