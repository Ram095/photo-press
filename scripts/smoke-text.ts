// Usage: npx tsx scripts/smoke-text.ts <provider> <model>
// Describes one fixture thumbnail as JSON through the real adapter. Skips (exit 0) when the key is missing.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { keys } from '../src/server/config';
import { getAdapter, loadModels } from '../src/server/ai/registry';
import type { ProviderName } from '../src/shared/book';

const provider = process.argv[2] as ProviderName | undefined;
const model = process.argv[3];
if (!provider || !model) {
  console.error('usage: smoke-text.ts <provider> <model>');
  process.exit(2);
}
if (!keys()[provider]) {
  console.log(`skip ${provider}: no key`);
  process.exit(0);
}
const cfg = loadModels()[provider]?.find((m) => m.id === model);
const dir = path.resolve('sample-photos');
const file = fs.readdirSync(dir).find((f) => /\.jpe?g$/i.test(f));
if (!file) throw new Error('no .jpg fixture in sample-photos');
const data = await sharp(path.join(dir, file)).rotate().resize(1024, 1024, { fit: 'inside' }).jpeg({ quality: 80 }).toBuffer();
const schema = {
  type: 'object',
  properties: { description: { type: 'string' }, mood: { type: 'string' }, tags: { type: 'array', items: { type: 'string' } } },
  required: ['description', 'mood', 'tags'],
};
const text = await getAdapter(provider).text(model, {
  system: 'You describe photos for a photobook.',
  user: 'Describe this photo as JSON with description, mood and tags.',
  images: cfg && !cfg.capabilities.vision ? undefined : [{ mime: 'image/jpeg', data, label: 'Photo 1' }],
  maxTokens: 1000,
  json: { name: 'smoke_describe', schema },
});
console.log(JSON.stringify(JSON.parse(text), null, 2));
