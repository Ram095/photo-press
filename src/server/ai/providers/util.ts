import { keys } from '../../config';
import type { ProviderName } from '../../../shared/book';
import { AiError } from '../json';

export const TEXT_TIMEOUT_MS = 120_000;
export const IMAGE_TIMEOUT_MS = 300_000;

export function requireKey(provider: ProviderName, model: string): string {
  const key = keys()[provider];
  if (!key) throw new AiError(`No API key for ${provider}`, provider, model, []);
  return key;
}

/** Debug-level log of provider, model, latency and token usage only. Never request bodies or images. */
export function debugUsage(provider: ProviderName, model: string, startedAt: number, usage?: { in?: number; out?: number }): void {
  if (process.env.AI_DEBUG !== '1') return;
  console.debug(`[ai] ${provider}/${model} ${Date.now() - startedAt}ms in=${usage?.in ?? '?'} out=${usage?.out ?? '?'}`);
}

export const b64 = (d: Buffer) => d.toString('base64');
