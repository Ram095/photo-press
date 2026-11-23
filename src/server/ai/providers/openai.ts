import OpenAI from 'openai';
import type { ProviderAdapter, TextRequest } from '../types';
import { userContent } from './openai-compat';
import { debugUsage, requireKey, TEXT_TIMEOUT_MS } from './util';

/** Chat Completions with json_schema structured output. Image generation arrives in Task 15. */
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
  };
}
