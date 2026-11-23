import { describe, expect, it } from 'vitest';
import { setPageText, setSlotPhoto } from '@shared/bookOps';
import { mergeRedo } from '@/editor/mergeRedo';
import { makeBook } from '../helpers/makeBook';

describe('mergeRedo', () => {
  it('takes the redone page from the server and keeps local edits elsewhere', () => {
    const local = setPageText(makeBook({ unused: ['u1'] }), 'pg5', 'caption', 'mine');
    const server = structuredClone(makeBook({ unused: ['u1'] }));
    server.pages[0].slots[0].photoId = 'u1';
    server.unused = ['p1-0'];
    const merged = mergeRedo(local, server, 'pg1');
    expect(merged.pages[0].slots[0].photoId).toBe('u1');
    expect(merged.pages[4].text.caption).toBe('mine');
    expect(merged.unused).toEqual(['p1-0']);
  });

  it('falls back to the server book when a photo the AI chose was placed elsewhere meanwhile', () => {
    const local = setSlotPhoto(makeBook({ unused: ['u1'] }), 'pg5', 0, 'u1');
    const server = structuredClone(makeBook({ unused: ['u1'] }));
    server.pages[0].slots[0].photoId = 'u1';
    server.unused = ['p1-0'];
    expect(mergeRedo(local, server, 'pg1')).toBe(server);
  });
});
