import type { ZodType } from 'zod';
import type { ProviderName } from '../../shared/book';
import type { ProviderAdapter, TextRequest } from './types';

export class AiError extends Error {
  constructor(message: string, public provider: ProviderName, public model: string, public lastErrors: string[]) {
    super(message);
    this.name = 'AiError';
  }
}

/** Strips ``` fences and returns the first balanced {...} or [...] parsed as JSON. Throws if none. */
export function extractJson(raw: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const text = fenced ? fenced[1] : raw;
  for (let start = 0; start < text.length; start++) {
    const open = text[start];
    if (open !== '{' && open !== '[') continue;
    const end = balancedEnd(text, start);
    if (end < 0) continue;
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch {
      // not valid JSON from here; try the next opener
    }
  }
  throw new Error('No JSON object or array found in the response');
}

function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inStr = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const asRec = (e: unknown) => (e && typeof e === 'object' ? (e as Record<string, unknown>) : {});

export function isRetryable(e: unknown): boolean {
  const r = asRec(e);
  const status = typeof r.status === 'number' ? r.status : undefined;
  if (status !== undefined && (status === 429 || (status >= 500 && status <= 599))) return true;
  return [r.name, r.code].some((v) => typeof v === 'string' && /timeout|timedout|abort|etimedout|econnreset/i.test(v));
}

const BACKOFF_MS = [2000, 8000];
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Calls the model and validates the result. Parse, schema and extraCheck failures re-ask with the errors
 * appended; retryable transport errors back off 2 s then 8 s. Retries share one budget (default 2).
 */
export async function generateValidated<T>(
  adapter: ProviderAdapter,
  model: string,
  req: TextRequest,
  schema: ZodType<T>,
  opts: { retries?: number; extraCheck?: (v: T) => string[]; sleep?: (ms: number) => Promise<void> } = {},
): Promise<T> {
  const retries = opts.retries ?? 2;
  const sleep = opts.sleep ?? defaultSleep;
  let current = req;
  let lastErrors: string[] = [];
  for (let attempt = 0; attempt <= retries; attempt++) {
    let errors: string[];
    try {
      const raw = await adapter.text(model, current);
      errors = [];
      let value: unknown;
      try {
        value = extractJson(raw);
      } catch (e) {
        errors = [`Response was not valid JSON: ${(e as Error).message}`];
      }
      if (!errors.length) {
        const parsed = schema.safeParse(value);
        if (!parsed.success) {
          errors = parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
        } else {
          errors = opts.extraCheck?.(parsed.data) ?? [];
          if (!errors.length) return parsed.data;
        }
      }
      current = {
        ...req,
        user: `${req.user}\n\nYour previous reply was rejected for these reasons:\n${errors.map((e) => `- ${e}`).join('\n')}\nReturn corrected JSON only.`,
      };
    } catch (e) {
      if (!isRetryable(e)) throw e;
      errors = [`Provider error: ${e instanceof Error ? e.message : String(e)}`];
      if (attempt < retries) await sleep(BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)]);
    }
    lastErrors = errors;
  }
  throw new AiError(`${adapter.name}/${model} failed after ${retries + 1} attempts`, adapter.name, model, lastErrors);
}
