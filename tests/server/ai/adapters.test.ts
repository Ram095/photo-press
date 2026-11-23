import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAnthropicAdapter } from '../../../src/server/ai/providers/anthropic';
import { createDeepSeekAdapter } from '../../../src/server/ai/providers/deepseek';
import { createGeminiAdapter } from '../../../src/server/ai/providers/gemini';
import { createOpenAIAdapter } from '../../../src/server/ai/providers/openai';
import type { TextRequest } from '../../../src/server/ai/types';

const images = [
  { mime: 'image/jpeg' as const, data: Buffer.from('AAA'), label: 'Photo 1' },
  { mime: 'image/png' as const, data: Buffer.from('BBB'), label: 'Photo 2' },
];
const schema = { type: 'object', properties: { a: { type: 'string' } } };
const req: TextRequest = { system: 'SYS', user: 'USER', images, maxTokens: 500, json: { name: 'photo_analysis', schema } };
const plain: TextRequest = { system: 'SYS', user: 'USER', maxTokens: 500 };

describe('claude adapter', () => {
  const mk = (content: unknown[]) => {
    const create = vi.fn().mockResolvedValue({ content, usage: {} });
    return { create, adapter: createAnthropicAdapter({ messages: { create } } as never) };
  };
  it('sends model, labelled base64 images, cached system and a single schema tool; returns tool input as JSON', async () => {
    const { create, adapter } = mk([{ type: 'tool_use', name: 'photo_analysis', input: { a: 'x' } }]);
    const out = await adapter.text('claude-sonnet-5-5', req);
    expect(JSON.parse(out)).toEqual({ a: 'x' });
    const p = create.mock.calls[0][0];
    expect(p.model).toBe('claude-sonnet-5-5');
    expect(p.system[0]).toMatchObject({ text: 'SYS', cache_control: { type: 'ephemeral' } });
    expect(p.tools).toEqual([expect.objectContaining({ name: 'photo_analysis', input_schema: schema })]);
    expect(p.tool_choice).toEqual({ type: 'auto' });
    const c = p.messages[0].content;
    expect(c.map((b: { type: string }) => b.type)).toEqual(['text', 'image', 'text', 'image', 'text']);
    expect(c[0].text).toBe('Photo 1');
    expect(c[1].source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: Buffer.from('AAA').toString('base64') });
    expect(c[4].text).toBe('USER');
  });
  it('returns non-JSON text when the schema tool was not called, so generateValidated re-asks', async () => {
    const { adapter } = mk([{ type: 'text', text: 'sorry' }]);
    const { generateValidated } = await import('../../../src/server/ai/json');
    const { z } = await import('zod');
    const create = vi.fn()
      .mockResolvedValueOnce({ content: [{ type: 'text', text: 'sorry' }], usage: {} })
      .mockResolvedValueOnce({ content: [{ type: 'tool_use', name: 'photo_analysis', input: { a: 'ok' } }], usage: {} });
    const a2 = createAnthropicAdapter({ messages: { create } } as never);
    expect(await adapter.text('m', req)).toBe('sorry');
    expect(await generateValidated(a2, 'm', req, z.object({ a: z.string() }), { sleep: async () => {} })).toEqual({ a: 'ok' });
    expect(create).toHaveBeenCalledTimes(2);
  });
  it('returns text when no json is requested', async () => {
    const { create, adapter } = mk([{ type: 'text', text: 'hello' }]);
    expect(await adapter.text('m', plain)).toBe('hello');
    expect(create.mock.calls[0][0].tools).toBeUndefined();
  });
});

describe('openai adapter', () => {
  it('uses json_schema response_format and data-URL images in order', async () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: '{"a":"y"}' } }] });
    const out = await createOpenAIAdapter({ chat: { completions: { create } } } as never).text('gpt-5', req);
    expect(out).toBe('{"a":"y"}');
    const p = create.mock.calls[0][0];
    expect(p.model).toBe('gpt-5');
    expect(p.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'photo_analysis', schema, strict: false } });
    const u = p.messages[1].content;
    expect(u[0]).toEqual({ type: 'text', text: 'Photo 1' });
    expect(u[1].image_url.url).toBe(`data:image/jpeg;base64,${Buffer.from('AAA').toString('base64')}`);
    expect(u[2].text).toBe('Photo 2');
    expect(u[4].text).toBe('USER');
  });
});

describe('gemini adapter', () => {
  it('uses responseMimeType + responseJsonSchema and inlineData parts', async () => {
    const generateContent = vi.fn().mockResolvedValue({ text: '{"a":"z"}' });
    const out = await createGeminiAdapter({ models: { generateContent } } as never).text('gemini-2.5-flash', req);
    expect(out).toBe('{"a":"z"}');
    const p = generateContent.mock.calls[0][0];
    expect(p.model).toBe('gemini-2.5-flash');
    expect(p.config).toMatchObject({ systemInstruction: 'SYS', responseMimeType: 'application/json', responseJsonSchema: schema });
    const parts = p.contents[0].parts;
    expect(parts[0]).toEqual({ text: 'Photo 1' });
    expect(parts[1]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: Buffer.from('AAA').toString('base64') } });
    expect(parts[4]).toEqual({ text: 'USER' });
  });
});

describe('image adapters', () => {
  const png = Buffer.from('PNGDATA');
  const source = { mime: 'image/jpeg' as const, data: Buffer.from('SRC'), label: 'photo:x' };

  it('openai generates with n and b64 output, and edits when a source is given', async () => {
    const generate = vi.fn().mockResolvedValue({ data: [{ b64_json: png.toString('base64') }, { b64_json: png.toString('base64') }] });
    const edit = vi.fn().mockResolvedValue({ data: [{ b64_json: png.toString('base64') }] });
    const a = createOpenAIAdapter({ images: { generate, edit } } as never);
    const out = await a.images!('gpt-image-1', { prompt: 'P', count: 2, size: '1024x1024' });
    expect(out).toEqual([png, png]);
    expect(generate).toHaveBeenCalledWith({ model: 'gpt-image-1', prompt: 'P', n: 2, size: '1024x1024' }, { timeout: 300_000 });
    expect(edit).not.toHaveBeenCalled();
    await a.images!('gpt-image-1', { prompt: 'P', count: 1, size: '1024x1024', source });
    const p = edit.mock.calls[0][0];
    expect(p).toMatchObject({ model: 'gpt-image-1', prompt: 'P', n: 1, size: '1024x1024' });
    expect(p.image.name).toBe('source.jpg');
    expect(p.image.type).toBe('image/jpeg');
    expect(generate).toHaveBeenCalledTimes(1);
  });
  it('openai throws when nothing comes back', async () => {
    const a = createOpenAIAdapter({ images: { generate: vi.fn().mockResolvedValue({ data: [] }) } } as never);
    await expect(a.images!('gpt-image-1', { prompt: 'P', count: 2, size: '1024x1024' })).rejects.toThrow('no image');
  });

  const reply = (data?: string) => ({ candidates: [{ content: { parts: [{ text: 'hi' }, ...(data ? [{ inlineData: { mimeType: 'image/png', data } }] : [])] } }] });
  it('gemini calls generateContent once per image with IMAGE modality, the source as inlineData first', async () => {
    const generateContent = vi.fn().mockResolvedValue(reply(png.toString('base64')));
    const a = createGeminiAdapter({ models: { generateContent } } as never);
    const out = await a.images!('gemini-2.5-flash-image', { prompt: 'P', count: 3, size: '1024x1024', source });
    expect(out).toEqual([png, png, png]);
    expect(generateContent).toHaveBeenCalledTimes(3);
    const p = generateContent.mock.calls[0][0];
    expect(p.model).toBe('gemini-2.5-flash-image');
    expect(p.config).toMatchObject({ responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '1:1' }, httpOptions: { timeout: 300_000 } });
    expect(p.contents[0].parts).toEqual([{ inlineData: { mimeType: 'image/jpeg', data: Buffer.from('SRC').toString('base64') } }, { text: 'P' }]);
  });
  it('gemini returns the successful images when some calls fail, and throws only if all fail', async () => {
    const ok = reply(png.toString('base64'));
    const generateContent = vi.fn().mockResolvedValueOnce(ok).mockRejectedValueOnce(new Error('blocked')).mockResolvedValueOnce(ok);
    const a = createGeminiAdapter({ models: { generateContent } } as never);
    expect(await a.images!('m', { prompt: 'P', count: 3, size: '1024x1024' })).toEqual([png, png]);
    const failing = createGeminiAdapter({ models: { generateContent: vi.fn().mockRejectedValue(new Error('blocked')) } } as never);
    await expect(failing.images!('m', { prompt: 'P', count: 2, size: '1024x1024' })).rejects.toThrow('blocked');
  });
  it('gemini without a source sends only the prompt, and a reply with no image throws', async () => {
    const generateContent = vi.fn().mockResolvedValue(reply());
    const a = createGeminiAdapter({ models: { generateContent } } as never);
    await expect(a.images!('m', { prompt: 'P', count: 1, size: '1024x1024' })).rejects.toThrow('no image');
    expect(generateContent.mock.calls[0][0].contents[0].parts).toEqual([{ text: 'P' }]);
  });
});

describe('deepseek adapter', () => {
  const mk = () => {
    const create = vi.fn().mockResolvedValue({ choices: [{ message: { content: '{"a":"d"}' } }] });
    return { create, adapter: createDeepSeekAdapter({ chat: { completions: { create } } } as never) };
  };
  it('uses json_object and puts the schema in the system prompt', async () => {
    const { create, adapter } = mk();
    expect(await adapter.text('deepseek-v4-pro', { ...req, images: undefined })).toBe('{"a":"d"}');
    const p = create.mock.calls[0][0];
    expect(p.model).toBe('deepseek-v4-pro');
    expect(p.response_format).toEqual({ type: 'json_object' });
    expect(p.messages[0].content).toContain(JSON.stringify(schema));
    expect(p.messages[0].content).toContain('SYS');
  });
  it('rejects images for a non-vision model', async () => {
    const { create, adapter } = mk();
    await expect(adapter.text('deepseek-v4-pro', req)).rejects.toThrow('model does not accept images');
    expect(create).not.toHaveBeenCalled();
  });
  it('sends images for a vision model', async () => {
    const models = await import('../../../src/server/ai/registry');
    const flash = models.loadModels().deepseek.find((m) => m.id === 'deepseek-flash')!;
    flash.capabilities.vision = true; // simulate a vision-enabled config
    const { create, adapter } = mk();
    try { await adapter.text('deepseek-flash', req); } finally { flash.capabilities.vision = false; }
    expect(create.mock.calls[0][0].messages[1].content[1].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
  });
});

describe('lazy registration', () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  afterEach(() => { saved === undefined ? delete process.env.ANTHROPIC_API_KEY : (process.env.ANTHROPIC_API_KEY = saved); });
  it('getAdapter returns real adapters and a missing key throws AiError at call time', async () => {
    delete process.env.ANTHROPIC_API_KEY;
    const { getAdapter } = await import('../../../src/server/ai/registry');
    const { AiError } = await import('../../../src/server/ai/json');
    const a = getAdapter('claude');
    expect(a.name).toBe('claude');
    await expect(a.text('m', plain)).rejects.toThrow(AiError);
    await expect(a.text('m', plain)).rejects.toThrow('No API key for claude');
  });
});
