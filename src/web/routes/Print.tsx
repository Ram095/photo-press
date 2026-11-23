import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import type { Book, Page } from '@shared/book';
import { spreads } from '@shared/bookOps';
import { CROP_MARGIN_MM, coverSheet, interiorPageSizeMm } from '@shared/print';
import { THEMES } from '@shared/themes';
import { artUrlFor, getBook, photoUrlFor } from '@/api';
import CoverView from '@/book/CoverView';
import PageView from '@/book/PageView';
import { whenPrintReady } from '@/book/printReady';
import { PT_MM, mmFn, type PhotoSize } from '@/book/units';

declare global {
  interface Window { __READY__?: boolean; __READY_ERROR__?: string }
}

export type PrintKind = 'interior' | 'cover' | 'preview';
const KINDS: PrintKind[] = ['interior', 'cover', 'preview'];

const mm = mmFn('print');
const MARK_WIDTH_MM = 0.25 * PT_MM;
/** Crop marks stop this far short of the bleed (or the cover sheet's edge). */
const MARK_GAP_MM = 2;

/**
 * /print/:id/:kind — the page headless Chromium turns into a PDF. No app chrome; every sheet is one PDF page
 * sized by @page. interior: each book page at bleed size. cover: the flat cover sheet. preview: the cover
 * front, then the spreads at trim, with the 1600 px preview images. Sets `window.__READY__` when it can print.
 */
export default function Print() {
  const { id = '', kind = '' } = useParams();
  const [book, setBook] = useState<Book | null>(null);
  const valid = (KINDS as string[]).includes(kind);

  useEffect(() => {
    window.__READY__ = false;
    if (!valid) {
      window.__READY_ERROR__ = `Unknown print kind: ${kind}`;
      return;
    }
    let live = true;
    getBook(id).then(
      (b) => { if (live) setBook(b); },
      (e) => { window.__READY_ERROR__ = `Could not load the book: ${e instanceof Error ? e.message : String(e)}`; },
    );
    return () => { live = false; };
  }, [id, kind, valid]);

  useEffect(() => {
    if (!book) return;
    let live = true;
    whenPrintReady().then(
      () => { if (live) window.__READY__ = true; },
      (e) => { if (live) window.__READY_ERROR__ = e instanceof Error ? e.message : String(e); },
    );
    return () => { live = false; };
  }, [book]);

  const photoUrl = useMemo(() => photoUrlFor(id), [id]);
  const artUrl = useMemo(() => artUrlFor(id), [id]);
  if (!book || !valid) return null;

  const p = book.print;
  const paper = { ...THEMES[book.themeId].colors, ...book.themeOverrides }.paper;
  const marks = p.cropMarks && kind !== 'preview' ? CROP_MARGIN_MM : 0;

  let sheets: ReactNode[];
  let size: { w: number; h: number };
  let pageRules = '';

  if (kind === 'interior') {
    const bleedBox = interiorPageSizeMm(p);
    size = { w: bleedBox.w + 2 * marks, h: bleedBox.h + 2 * marks };
    const trim = { x: marks + p.bleedMm, y: marks + p.bleedMm, w: p.trimMm, h: p.trimMm };
    sheets = book.pages.map((page, i) => (
      <Sheet key={page.id} size={size}>
        <div style={{ position: 'absolute', left: mm(marks), top: mm(marks) }}>
          <PageView book={book} page={page} side={i % 2 === 0 ? 'right' : 'left'} mode="print" photoUrl={photoUrl} />
        </div>
        {marks > 0 && <CropMarks size={size} xs={[trim.x, trim.x + trim.w]} ys={[trim.y, trim.y + trim.h]} reach={marks - p.bleedMm} />}
      </Sheet>
    ));
  } else if (kind === 'cover') {
    const sheet = coverSheet(book.pages.length, p);
    size = { w: sheet.w + 2 * marks, h: sheet.h + 2 * marks };
    // The sheet is cut at its edge (the wrap folds round the boards); the spine folds are marked too.
    const xs = [marks, marks + sheet.w];
    const folds = [marks + sheet.spine.x, marks + sheet.spine.x + sheet.spine.w];
    sheets = [(
      <Sheet key="cover" size={size}>
        <div style={{ position: 'absolute', left: mm(marks), top: mm(marks) }}>
          <CoverView book={book} mode="print" part="sheet" photoUrl={photoUrl} artUrl={artUrl} />
        </div>
        {marks > 0 && <CropMarks size={size} xs={[...xs, ...folds]} ys={[marks, marks + sheet.h]} reach={marks} />}
      </Sheet>
    )];
  } else {
    // Lighter preview: cover front at trim (its own page size), then each spread at trim.
    const T = p.trimMm;
    size = { w: 2 * T, h: T };
    pageRules = `@page front { size: ${mm(T)} ${mm(T)}; margin: 0 }`;
    const img: PhotoSize = 'preview';
    sheets = [
      <Sheet key="front" size={{ w: T, h: T }} named="front">
        <CoverView book={book} mode="print" part="front" photoUrl={photoUrl} artUrl={artUrl} imageSize={img} />
      </Sheet>,
      ...spreads(book).map(([l, r], i) => (
        <Sheet key={`spread${i}`} size={size}>
          <div style={{ display: 'flex' }}>
            <TrimPage book={book} page={l} side="left" paper={paper} photoUrl={photoUrl} />
            <TrimPage book={book} page={r} side="right" paper={paper} photoUrl={photoUrl} />
          </div>
        </Sheet>
      )),
    ];
  }

  return (
    <div data-testid="print-root" data-kind={kind}>
      <style>{`
        @page { size: ${mm(size.w)} ${mm(size.h)}; margin: 0 }
        ${pageRules}
        html, body { margin: 0 !important; padding: 0 !important; background: none !important; }
        .print-sheet { break-after: page; }
        .print-sheet:last-child { break-after: auto; }
      `}</style>
      {sheets}
    </div>
  );
}

function Sheet({ size, named, children }: { size: { w: number; h: number }; named?: string; children: ReactNode }) {
  return (
    <div
      className="print-sheet"
      // White paper behind everything, so a crop-mark margin is white rather than transparent.
      style={{ position: 'relative', width: mm(size.w), height: mm(size.h), overflow: 'hidden', backgroundColor: '#fff', ...(named ? { page: named } : {}) }}
    >
      {children}
    </div>
  );
}

/** One book page seen through its trim (the preview shows the book as it will look once cut). */
function TrimPage({ book, page, side, paper, photoUrl }: {
  book: Book; page: Page | null; side: 'left' | 'right'; paper: string; photoUrl: (id: string, s: PhotoSize) => string;
}) {
  const T = book.print.trimMm;
  const B = book.print.bleedMm;
  return (
    <div style={{ position: 'relative', width: mm(T), height: mm(T), overflow: 'hidden', backgroundColor: paper, flex: 'none' }}>
      {page && (
        <div style={{ position: 'absolute', left: mm(-B), top: mm(-B) }}>
          <PageView book={book} page={page} side={side} mode="print" photoUrl={photoUrl} imageSize="preview" />
        </div>
      )}
    </div>
  );
}

/**
 * Thin black trim marks in the crop-mark margin: at each x a vertical mark above and below the sheet,
 * at each y a horizontal mark left and right of it.
 * Each mark runs from the paper's edge to MARK_GAP_MM short of the bleed (`reach` = margin outside the bleed).
 */
function CropMarks({ size, xs, ys, reach }: { size: { w: number; h: number }; xs: number[]; ys: number[]; reach: number }) {
  const len = reach - MARK_GAP_MM;
  const lines: [number, number, number, number][] = [];
  for (const x of xs) lines.push([x, 0, x, len], [x, size.h - len, x, size.h]);
  for (const y of ys) lines.push([0, y, len, y], [size.w - len, y, size.w, y]);
  return (
    <svg
      data-testid="crop-marks"
      aria-hidden
      viewBox={`0 0 ${size.w} ${size.h}`}
      style={{ position: 'absolute', left: 0, top: 0, width: mm(size.w), height: mm(size.h) }}
    >
      {lines.map(([x1, y1, x2, y2], i) => (
        <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#000" strokeWidth={MARK_WIDTH_MM} />
      ))}
    </svg>
  );
}
