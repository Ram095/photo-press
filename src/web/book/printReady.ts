/**
 * Resolves once a print page can be turned into a PDF: webfonts loaded, one frame laid out, every
 * shrink-to-fit text box settled (`data-fit="done"`), and every <img> decoded. Rejects after `timeoutMs`
 * with an error naming what never became ready, or straight away if an image fails to load.
 */
export async function whenPrintReady(root: ParentNode = document, timeoutMs = 60_000): Promise<void> {
  let stage = 'fonts';
  const pendingImages = new Set<string>();
  const work = (async () => {
    await document.fonts?.ready;
    stage = 'first layout';
    await frame();
    stage = 'text fitting';
    while (pendingFits(root).length) await frame();
    stage = 'images';
    const imgs = [...root.querySelectorAll('img')];
    for (const img of imgs) pendingImages.add(img.currentSrc || img.src);
    await Promise.all(imgs.map(async (img) => {
      const src = img.currentSrc || img.src;
      try {
        await img.decode();
      } catch {
        throw new Error(`An image could not be loaded for printing: ${src}`);
      }
      pendingImages.delete(src);
    }));
    // Decoding can't move text, but a late webfont can: one more check that the fitting has settled.
    stage = 'text fitting';
    while (pendingFits(root).length) await frame();
  })();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const detail = stage === 'images'
        ? `${pendingImages.size} image(s) still loading: ${[...pendingImages].slice(0, 5).join(', ')}`
        : stage === 'text fitting'
          ? `${pendingFits(root).length} text box(es) never finished fitting`
          : stage === 'fonts' ? 'the fonts never finished loading' : 'the page never laid out';
      reject(new Error(`The print page was not ready after ${Math.round(timeoutMs / 1000)} s: ${detail}`));
    }, timeoutMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const pendingFits = (root: ParentNode) => [...root.querySelectorAll<HTMLElement>('[data-fit]')].filter((el) => el.dataset.fit !== 'done');
