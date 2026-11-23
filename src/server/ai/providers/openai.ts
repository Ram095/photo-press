import OpenAI, { toFile } from 'openai';
import { AiError } from '../json';
import type { ImageRequest, ProviderAdapter, TextRequest } from '../types';
import { userContent } from './openai-compat';
import { debugUsage, IMAGE_TIMEOUT_MS, requireKey, TEXT_TIMEOUT_MS } from './util';

/** Chat Completions with json_schema structured output; Images API for cover art (generate, or edit when a source is given). */
export function createOpenAIAdapter(client?: OpenAI): ProviderAdapter {
  let c = client;
  return {
    name: 'openai',
    async text(model: string, req: TextRequest): Promise<string> {
      c ??= new OpenAI({ apiKey: requireKey('openai', model), maxRetries: 0, timeout: TEXT_TIMEOUT_MS });
      const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
        model,
        max_completion_tokens: req.maxTokens,
        messages: [
          { role: 'system', content: req.system },
          { role: 'user', content: userContent(req.user, req.images) },
        ],
      };
      if (req.json) {
        params.response_format = {
          type: 'json_schema',
          json_schema: { name: req.json.name, schema: req.json.schema as Record<string, unknown>, strict: false },
        };
      }
      const t0 = Date.now();
      const res = await c.chat.completions.create(params);
      debugUsage('openai', model, t0, { in: res.usage?.prompt_tokens, out: res.usage?.completion_tokens });
      return res.choices[0]?.message?.content ?? '';
    },
    async images(model: string, req: ImageRequest): Promise<Buffer[]> {
      c ??= new OpenAI({ apiKey: requireKey('openai', model), maxRetries: 0, timeout: TEXT_TIMEOUT_MS });
      const opts = { timeout: IMAGE_TIMEOUT_MS };
      const t0 = Date.now();
      // GPT image models always return base64 and accept n up to 10 (callers ask for 2 to 4).
      const res = req.source
        ? await c.images.edit({
          model, prompt: req.prompt, n: req.count, size: req.size,
          image: await toFile(req.source.data, 'source.' + (req.source.mime === 'image/png' ? 'png' : 'jpg'), { type: req.source.mime }),
        }, opts)
        : await c.images.generate({ model, prompt: req.prompt, n: req.count, size: req.size }, opts);
      debugUsage('openai', model, t0);
      const out = (res.data ?? []).flatMap((d) => (d.b64_json ? [Buffer.from(d.b64_json, 'base64')] : []));
      if (!out.length) throw new AiError('OpenAI returned no image', 'openai', model, []);
      return out;
    },
  };
}
