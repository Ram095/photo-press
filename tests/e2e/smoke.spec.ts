/**
 * End-to-end smoke: new book -> upload 25 generated JPEGs -> build (fake AI) -> full-bleed page -> cover title
 * -> reload -> export for print. Runs against its own stack (see playwright.config.ts).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { expect, test } from 'playwright/test';

const COUNT = 25;

/** 25 distinct JPEGs: portraits and landscapes of varied sizes, the last 3 without any EXIF (sharp writes none by default). */
async function makeFixtures(dir: string): Promise<string[]> {
  const files: string[] = [];
  for (let i = 0; i < COUNT; i++) {
    const portrait = i % 3 === 0;
    const w = (portrait ? 2000 : 2800) + (i % 5) * 150;
    const h = (portrait ? 2900 : 2000) + (i % 4) * 100;
    const noise = Buffer.alloc(8 * 8 * 3);
    for (let k = 0; k < noise.length; k++) noise[k] = (i * 53 + k * 97 + ((k * k * (i + 3)) % 251)) % 256;
    let img = sharp(noise, { raw: { width: 8, height: 8, channels: 3 } }).resize(w, h, { kernel: 'cubic', fit: 'fill' });
    if (i < COUNT - 3) {
      img = img.withExif({ IFD0: { Make: 'Keepsake', Model: 'E2E', DateTime: `2025:03:${String(10 + (i % 10)).padStart(2, '0')} 1${i % 10}:00:00` } });
    }
    const file = path.join(dir, `IMG_${String(i + 1).padStart(3, '0')}.jpg`);
    await fs.writeFile(file, await img.jpeg({ quality: 82 }).toBuffer());
    files.push(file);
  }
  return files;
}

test('photos in, book built, cover edited, print files out', async ({ page, request }) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'keepsake-e2e-photos-'));
  try {
    const files = await makeFixtures(dir);

    // 1. Home -> New
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Your books' })).toBeVisible();
    await page.getByRole('link', { name: 'Start a new book' }).click();
    await expect(page).toHaveURL(/\/new$/);

    // 2. Upload
    await page.getByLabel('Trip name').fill('Goa trip');
    await page.getByLabel('Choose photos').setInputFiles(files);
    await expect(page.getByText(`${COUNT} photos`, { exact: true })).toBeVisible();

    // 3. Make my book -> editor
    await page.getByRole('button', { name: 'Make my book' }).click();
    await expect(page).toHaveURL(/\/book\/[0-9a-f-]+(\?|$)/, { timeout: 120_000 });
    await expect(page.getByRole('navigation', { name: 'Pages' })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Layout' })).toBeVisible();
    const bookId = new URL(page.url()).pathname.split('/')[2]!;

    // 4. One page to full-bleed (a one-photo page, so the change is real whatever the draft chose)
    await page.getByRole('navigation', { name: 'Pages' }).getByRole('button', { name: 'Page 2', exact: true }).click();
    const fullBleed = page.getByRole('group', { name: 'Layout' }).getByRole('button', { name: 'Full bleed' });
    await fullBleed.click();
    await expect(fullBleed).toHaveAttribute('aria-pressed', 'true');

    // 5. Cover title: Goa, Finally / Playfair Display / 54 pt
    await page.getByRole('link', { name: 'Cover' }).click();
    await expect(page).toHaveURL(/\/cover/);
    await page.getByRole('button', { name: 'Title layer' }).first().click();
    const settings = page.getByRole('group', { name: 'Title settings' });
    await settings.getByRole('textbox', { name: 'Text', exact: true }).fill('Goa, Finally');
    await settings.getByRole('combobox', { name: 'Font' }).click();
    await page.getByRole('option', { name: 'Playfair Display' }).click();
    await settings.getByLabel('Size (pt)').fill('54');
    await expect(settings.getByRole('combobox', { name: 'Font' })).toHaveText('Playfair Display');
    // Autosave is debounced; wait for it to land on the server before reloading.
    await expect.poll(async () => {
      const b = await (await request.get(`/api/projects/${bookId}`)).json();
      const t = b.cover.textLayers.find((l: { role: string }) => l.role === 'title');
      return `${t?.text}|${t?.style.font}|${t?.style.sizePt}`;
    }, { timeout: 30_000 }).toBe('Goa, Finally|Playfair Display|54');

    // 6. Reload: the title persists (read back from the rendered controls)
    await page.reload();
    await page.getByRole('button', { name: 'Title layer' }).first().click();
    const again = page.getByRole('group', { name: 'Title settings' });
    await expect(again.getByRole('textbox', { name: 'Text', exact: true })).toHaveValue('Goa, Finally');
    await expect(again.getByRole('combobox', { name: 'Font' })).toHaveText('Playfair Display');
    await expect(again.getByLabel('Size (pt)')).toHaveValue('54');

    // The cover preview itself renders the saved title: its text, its font, and 54 pt at the preview's zoom
    // (scoped to the main canvas, not the template thumbnails; the preview sets --mm, pixels per millimetre, on the cover root; 54 pt = 54 * 25.4 / 72 mm).
    const canvas = page.getByTestId('cover-canvas');
    const title = canvas.getByTestId('layer-title');
    await expect(title).toHaveText('Goa, Finally');
    await expect(title).toHaveCSS('font-family', /Playfair Display/);
    await expect(title).toHaveAttribute('data-fit', 'done');
    const pxPerMm = await canvas.getByTestId('cover-root').evaluate((el) => parseFloat(getComputedStyle(el).getPropertyValue('--mm')));
    expect(pxPerMm).toBeGreaterThan(0);
    const fontPx = await title.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(fontPx).toBeCloseTo((54 * 25.4 / 72) * pxPerMm, 0);

    // 7. Export for print: both PDFs listed, interior.pdf downloads and has pages
    await page.getByRole('button', { name: 'Export for print' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('interior.pdf')).toBeVisible({ timeout: 150_000 });
    await expect(dialog.getByText('cover.pdf')).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      dialog.getByRole('link', { name: /interior\.pdf/ }).click(),
    ]);
    const pdfPath = path.join(dir, 'interior.pdf');
    await download.saveAs(pdfPath);
    const pdf = await PDFDocument.load(await fs.readFile(pdfPath));
    const saved = await (await request.get(`/api/projects/${bookId}`)).json();
    expect(saved.pages.find((pg: { layout: string }) => pg.layout === 'full-bleed')).toBeTruthy();
    expect(pdf.getPageCount()).toBe(saved.pages.length);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
