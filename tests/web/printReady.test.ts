import { afterEach, describe, expect, it } from 'vitest';
import { whenPrintReady } from '@/book/printReady';

afterEach(() => { document.body.innerHTML = ''; });

describe('whenPrintReady', () => {
  it('resolves once every text box has fitted and every image has decoded', async () => {
    document.body.innerHTML = '<div data-fit="pending"></div><img src="/a.jpg">';
    const img = document.querySelector('img')!;
    let decoded = false;
    img.decode = async () => { decoded = true; };
    const ready = whenPrintReady(document, 2000);
    setTimeout(() => { (document.querySelector('[data-fit]') as HTMLElement).dataset.fit = 'done'; }, 30);
    await ready;
    expect(decoded).toBe(true);
  });

  it('times out naming the text boxes that never fitted', async () => {
    document.body.innerHTML = '<div data-fit="pending"></div><div data-fit="done"></div>';
    await expect(whenPrintReady(document, 80)).rejects.toThrow(/not ready after .*1 text box\(es\) never finished fitting/);
  });

  it('times out naming the images still loading', async () => {
    document.body.innerHTML = '<img src="http://x/slow.jpg">';
    document.querySelector('img')!.decode = () => new Promise(() => {});
    await expect(whenPrintReady(document, 80)).rejects.toThrow(/1 image\(s\) still loading: http:\/\/x\/slow\.jpg/);
  });

  it('fails straight away when an image cannot load', async () => {
    document.body.innerHTML = '<img src="http://x/missing.jpg">';
    document.querySelector('img')!.decode = () => Promise.reject(new Error('EncodingError'));
    await expect(whenPrintReady(document, 5000)).rejects.toThrow(/could not be loaded for printing: http:\/\/x\/missing\.jpg/);
  });
});
