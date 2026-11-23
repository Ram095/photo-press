import type { Book } from '../../shared/book';
import { CROP_MARGIN_MM, coverSheet, interiorPageSizeMm, spineWidthMm } from '../../shared/print';

const mm = (n: number) => String(Math.round(n * 100) / 100);
const inch = (n: number) => String(Math.round((n / 25.4) * 100) / 100);
const both = (w: number, h: number) => `${mm(w)} × ${mm(h)} mm (${inch(w)} × ${inch(h)} in)`;

/** print-notes.txt: the numbers a print-shop person needs, in plain words. */
export function printNotes(book: Book, exportedAt: Date): string {
  const p = book.print;
  const n = book.pages.length;
  const page = interiorPageSizeMm(p);
  const spine = spineWidthMm(n, p);
  const sheet = coverSheet(n, p);
  const marks = p.cropMarks ? 2 * CROP_MARGIN_MM : 0;
  const spineHow = p.spineOverrideMm !== null
    ? 'set by hand in Keepsake'
    : `${n / 2} leaves × ${mm(p.paperThicknessMm)} mm paper + ${mm(p.spineExtraMm)} mm for the boards`;
  const lines = [
    `Print notes: "${book.name}"`,
    `Exported ${exportedAt.toISOString().slice(0, 16).replace('T', ' ')} UTC by Keepsake`,
    '',
    'WHAT IS IN THIS FOLDER',
    '  interior.pdf      the inside pages, one PDF page per book page, in reading order, with bleed',
    '  cover.pdf         the whole cover as one flat sheet: back | spine | front, with the wrap allowance',
    '  print-notes.txt   this file',
    '',
    'THE BOOK',
    `  Print preset:     ${p.presetName}`,
    `  Binding:          hardbound (case bound), square`,
    `  Trim size:        ${both(p.trimMm, p.trimMm)}`,
    `  Bleed:            ${mm(p.bleedMm)} mm on every side`,
    `  Page with bleed:  ${both(page.w + marks, page.h + marks)} (trim + bleed${p.cropMarks ? ' + crop-mark margin' : ''})`,
    `  Page count:       ${n} interior pages (${n / 2} leaves). Page 1 is a right-hand page.`,
    `  Spine:            ${mm(spine)} mm (${inch(spine)} in), ${spineHow}`,
    `  Cover sheet:      ${both(sheet.w, sheet.h)}${p.cropMarks ? ` (the PDF adds ${CROP_MARGIN_MM} mm per side for crop marks)` : ''}`,
    `  Wrap allowance:   ${mm(p.wrapMm)} mm on every edge of the cover sheet, to fold round the boards`,
    `  Cover layout:     from the left edge: wrap ${mm(p.wrapMm)} | back ${mm(p.trimMm)} | spine ${mm(spine)} | front ${mm(p.trimMm)} | wrap ${mm(p.wrapMm)} mm`,
    `  Safe margin:      keep important things ${mm(p.safeMm)} mm inside the trim (Keepsake already does)`,
    '  Colour:           sRGB (RGB photos, not converted to CMYK)',
    `  Crop marks:       ${p.cropMarks ? `on: each PDF page has a ${CROP_MARGIN_MM} mm margin with thin black marks at the trim` : 'off: cut at the trim, the bleed is already included'}`,
    '  Fonts:            embedded in the PDFs',
    '',
    'Ask your shop: RGB OK? spine width? wrap allowance?',
    '',
    'If the shop needs a different spine width or wrap allowance, change it in Keepsake',
    '(Settings, Print) and export again: the cover is rebuilt to match.',
    '',
  ];
  return lines.join('\n');
}
