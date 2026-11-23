import OpenAI from 'openai';
import { loadModels } from '../registry';
import type { ProviderAdapter, TextRequest } from '../types';
import { userContent } from './openai-compat';
import { debugUsage, requireKey, TEXT_TIMEOUT_MS } from './util';

/** DeepSeek has no schema enforcement: json_object mode plus the schema text in the system prompt. */
export function createDeepSeekAdapter(client?: OpenAI): ProviderAdapter {
  let c = client;
  return {
    name: 'deepseek',
    async text(model: string, req: TextRequest): Promise<string> {
      if (req.images?.length) {
        const cfg = loadModels().deepseek.find((m) => m.id === model);
        if (!cfg?.capabilities.vision) throw new Error('model does not accept images');
      }
      c ??= new OpenAI({
        apiKey: requireKey('deepseek', model), baseURL: 'https://api.deepseek.com', maxRetries: 0, timeout: TEXT_TIMEOUT_MS,
      });
      const system = req.json
        ? `${req.system}\n\nRespond with a single JSON object only (no prose) matching this JSON Schema "${req.json.name}":\n${JSON.stringify(req.json.schema)}`
        : req.system;
      const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
        model,
        max_tokens: req.maxTokens,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: req.images?.length ? userContent(req.user, req.images) : req.user },
        ],
      };
      if (req.json) params.response_format = { type: 'json_object' };
      const t0 = Date.now();
      const res = await c.chat.completions.create(params);
      debugUsage('deepseek', model, t0, { in: res.usage?.prompt_tokens, out: res.usage?.completion_tokens });
      return res.choices[0]?.message?.content ?? '';
    },
  };
}
