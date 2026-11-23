import { GoogleGenAI, type Part } from '@google/genai';
import { AiError } from '../json';
import type { ImageRequest, ProviderAdapter, TextRequest } from '../types';
import { debugUsage, b64, IMAGE_TIMEOUT_MS, requireKey, TEXT_TIMEOUT_MS } from './util';

/** generateContent for text, and for cover art with an image-capable model (one image per call). */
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
    async images(model: string, req: ImageRequest): Promise<Buffer[]> {
      c ??= new GoogleGenAI({
        apiKey: requireKey('gemini', model),
        httpOptions: { timeout: TEXT_TIMEOUT_MS, retryOptions: { attempts: 1 } },
      });
      const client = c;
      const parts: Part[] = [];
      if (req.source) parts.push({ inlineData: { mimeType: req.source.mime, data: b64(req.source.data) } });
      parts.push({ text: req.prompt });
      const one = async (): Promise<Buffer> => {
        const t0 = Date.now();
        const res = await client.models.generateContent({
          model,
          contents: [{ role: 'user', parts }],
          config: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1' }, httpOptions: { timeout: IMAGE_TIMEOUT_MS } },
        });
        debugUsage('gemini', model, t0);
        const data = res.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
        if (!data) throw new AiError('Gemini returned no image (it may have declined the prompt)', 'gemini', model, []);
        return Buffer.from(data, 'base64');
      };
      // generateContent yields one image per call.
      // Keep what succeeded; only fail when every call did.
      const settled = await Promise.allSettled(Array.from({ length: req.count }, one));
      const ok = settled.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
      if (!ok.length) throw (settled[0] as PromiseRejectedResult).reason;
      return ok;
    },
  };
}
