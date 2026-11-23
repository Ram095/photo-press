import Anthropic from '@anthropic-ai/sdk';
import type { ProviderAdapter, TextRequest } from '../types';
import { debugUsage, b64, requireKey, TEXT_TIMEOUT_MS } from './util';

type Block = Anthropic.TextBlockParam | Anthropic.ImageBlockParam;

/**
 * Structured output uses a single tool whose input_schema is the schema. tool_choice is `auto` (plus an
 * instruction naming the tool) rather than forced: forced tool_choice 400s on the Claude 5.5 models.
 */
export function createAnthropicAdapter(client?: Anthropic): ProviderAdapter {
  let c = client;
  return {
    name: 'claude',
    async text(model: string, req: TextRequest): Promise<string> {
      c ??= new Anthropic({ apiKey: requireKey('claude', model), maxRetries: 0, timeout: TEXT_TIMEOUT_MS });
      const content: Block[] = [];
      for (const img of req.images ?? []) {
        content.push({ type: 'text', text: img.label });
        content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: b64(img.data) } });
      }
      content.push({ type: 'text', text: req.user });
      const system: Anthropic.TextBlockParam[] = [
        { type: 'text', text: req.system, cache_control: { type: 'ephemeral' } },
      ];
      const params: Anthropic.MessageCreateParamsNonStreaming = {
        model,
        max_tokens: req.maxTokens,
        system,
        messages: [{ role: 'user', content }],
      };
      if (req.json) {
        const { name, schema } = req.json;
        params.tools = [{
          name,
          description: `Return the final answer by calling this tool with JSON matching the schema.`,
          input_schema: schema as Anthropic.Tool.InputSchema,
        }];
        params.tool_choice = { type: 'auto' };
        system.push({ type: 'text', text: `Respond only by calling the "${name}" tool.` });
      }
      const t0 = Date.now();
      const res = await c.messages.create(params);
      debugUsage('claude', model, t0, { in: res.usage?.input_tokens, out: res.usage?.output_tokens });
      if (req.json) for (const b of res.content) if (b.type === 'tool_use') return JSON.stringify(b.input);
      // No tool call: return the text (possibly empty). A plain Error would not be retried by isRetryable,
      // whereas non-JSON text makes generateValidated re-ask with "Response was not valid JSON".
      return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    },
  };
}
