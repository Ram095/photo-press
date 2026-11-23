import type OpenAI from 'openai';
import type { InputImage } from '../types';
import { b64 } from './util';

export type UserContent = OpenAI.Chat.ChatCompletionContentPart[];

/** Each image is preceded by a text part carrying its label, as data URLs. */
export function userContent(user: string, images: InputImage[] = []): UserContent {
  const parts: UserContent = [];
  for (const img of images) {
    parts.push({ type: 'text', text: img.label });
    parts.push({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${b64(img.data)}` } });
  }
  parts.push({ type: 'text', text: user });
  return parts;
}
