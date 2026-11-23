import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { emptySlots } from '../../shared/bookOps';
import { webOrigin } from '../config';
import { HttpError } from '../httpError';
import { loadBook, projectPath } from '../projects';
import { printNotes } from './notes';

export type ExportKind = 'print' | 'preview';
type PrintView = 'interior' | 'cover' | 'preview';

/** exports/<stamp>/: an ISO timestamp with `:` and `.` made file-name safe. */
export const STAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/;
export const EXPORT_FILE_RE = /^(interior\.pdf|cover\.pdf|preview\.pdf|print-notes\.txt)$/;

/** The print page waits up to 60 s for itself to be ready; this is only a backstop above that. */
const READY_BACKSTOP_MS = 75_000;

const inFlight = new Set<string>();

/**
 * Launches the browser for one export. Playwright's bundled Chromium (`npx playwright install chromium`)
 * first, else the system Google Chrome. KEEPSAKE_BROWSER=chrome|chromium forces one.
 */
async function launchBrowser(): Promise<Browser> {
  const pref = process.env.KEEPSAKE_BROWSER;
  if (pref === 'chrome') return chromium.launch({ channel: 'chrome' });
  if (pref === 'chromium') return chromium.launch();
  try {
    return await chromium.launch();
  } catch (bundled) {
    try {
      return await chromium.launch({ channel: 'chrome' });
    } catch {
      const why = bundled instanceof Error ? bundled.message.split('\n')[0] : String(bundled);
      throw new Error(`Could not start a browser to make the PDF. Run "npx playwright install chromium" or install Google Chrome. (${why})`);
    }
  }
}

/** Opens one print view, waits until it reports ready (fonts, fitted text, decoded images), and saves it as a PDF. */
async function renderPdf(browser: Browser, url: string, file: string): Promise<void> {
  const page = await browser.newPage();
  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    try {
      await page.waitForFunction(
        () => (window as { __READY__?: boolean }).__READY__ === true || typeof (window as { __READY_ERROR__?: string }).__READY_ERROR__ === 'string',
        null,
        { timeout: READY_BACKSTOP_MS, polling: 100 },
      );
    } catch {
      throw new Error(`The print page never became ready${pageErrors.length ? `: ${pageErrors[0]}` : ''}`);
    }
    const err = await page.evaluate(() => (window as { __READY_ERROR__?: string }).__READY_ERROR__);
    if (err) throw new Error(err);
    await page.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  } finally {
    await page.close().catch(() => undefined);
  }
}

/**
 * Renders a book to PDF through the web app's /print route.
 * 'print': interior.pdf + cover.pdf + print-notes.txt. 'preview': preview.pdf (lighter images, spreads).
 * Files go to exports/<timestamp>/. One export per project at a time (409 otherwise).
 */
export async function exportBook(
  projectId: string,
  kind: ExportKind,
  origin: string = webOrigin(),
): Promise<{ dir: string; stamp: string; files: string[] }> {
  if (inFlight.has(projectId)) throw new HttpError(409, 'An export is already running for this book');
  inFlight.add(projectId);
  try {
    const book = await loadBook(projectId);
    if (book.pages.length === 0) throw new HttpError(400, 'This book has no pages yet, so there is nothing to export');
    const empty = [...new Set(emptySlots(book).map((s) => book.pages.findIndex((p) => p.id === s.pageId) + 1))].sort((a, b) => a - b);
    if (empty.length) {
      throw new HttpError(400, `Fill the empty photo slots first: page${empty.length > 1 ? 's' : ''} ${empty.join(', ')}`, { pages: empty });
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const dir = projectPath(projectId, 'exports', stamp);
    await fs.mkdir(dir, { recursive: true });
    const views: [PrintView, string][] = kind === 'print'
      ? [['interior', 'interior.pdf'], ['cover', 'cover.pdf']]
      : [['preview', 'preview.pdf']];
    try {
      const browser = await launchBrowser();
      try {
        for (const [view, file] of views) {
          await renderPdf(browser, `${origin}/print/${projectId}/${view}`, path.join(dir, file));
        }
      } finally {
        await browser.close().catch(() => undefined);
      }
      const files = views.map(([, f]) => f);
      if (kind === 'print') {
        await fs.writeFile(path.join(dir, 'print-notes.txt'), printNotes(book, now));
        files.push('print-notes.txt');
      }
      return { dir, stamp, files };
    } catch (e) {
      await fs.rm(dir, { recursive: true, force: true });
      throw e;
    }
  } finally {
    inFlight.delete(projectId);
  }
}
