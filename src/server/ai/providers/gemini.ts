import { GoogleGenAI, type Part } from '@google/genai';
import type { ProviderAdapter, TextRequest } from '../types';
import { debugUsage, b64, requireKey, TEXT_TIMEOUT_MS } from './util';

/** Image generation arrives in Task 15. */
export function createGeminiAdapter(client?: GoogleGenAI): ProviderAdapter {
  let c = client;
  return {
    name: 'gemini',
    async text(model: string, req: TextRequest): Promise<string> {
      c ??= new GoogleGenAI({
        apiKey: requireKey('gemini', model),
        httpOptions: { timeout: TEXT_TIMEOUT_MS, retryOptions: { attempts: 1 } },
      });
      const parts: Part[] = [];
      for (const img of req.images ?? []) {
        parts.push({ text: img.label });
        parts.push({ inlineData: { mimeType: img.mime, data: b64(img.data) } });
      }
      parts.push({ text: req.user });
      const t0 = Date.now();
      const res = await c.models.generateContent({
        model,
        contents: [{ role: 'user', parts }],
        config: {
          systemInstruction: req.system,
          maxOutputTokens: req.maxTokens,
          ...(req.json ? { responseMimeType: 'application/json', responseJsonSchema: req.json.schema } : {}),
        },
      });
      debugUsage('gemini', model, t0, { in: res.usageMetadata?.promptTokenCount, out: res.usageMetadata?.candidatesTokenCount });
      return res.text ?? '';
    },
  };
}
