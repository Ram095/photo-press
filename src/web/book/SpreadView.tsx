import type { ReactNode } from 'react';
import type { Book, Page, PhotoMeta } from '@shared/book';
import { THEMES } from '@shared/themes';
import PageView from './PageView';
import { mmFn, mmVar, type PhotoSize, type RenderMode } from './units';

export interface SpreadViewProps {
  book: Book;
  /** As printed: (–, p1), (p2, p3), … , (pN, –). */
  spread: [Page | null, Page | null];
  mode: RenderMode;
  scale?: number;
  photoUrl: (photoId: string, size: PhotoSize) => string;
  imageSize?: PhotoSize;
  overlays?: boolean;
  photos?: Record<string, PhotoMeta>;
  slotOverlay?: (page: Page, slotIndex: number) => ReactNode;
}

/**
 * Two facing pages. A missing side (opposite page 1, or after the last page) is the endpaper: blank
 * paper, shown dimmed. On screen a soft fold shadow sits over the gutter; it is editor dressing only
 * (the print export renders single pages, never spreads).
 */
export default function SpreadView({ book, spread, mode, scale, overlays, ...rest }: SpreadViewProps) {
  const mm = mmFn(mode);
  const paper = { ...THEMES[book.themeId].colors, ...book.themeOverrides }.paper;
  const [left, right] = spread;
  const blank = (side: 'left' | 'right') => (
    <div
      data-testid={`endpaper-${side}`}
      aria-hidden
      style={{ width: mm(book.print.trimMm), height: mm(book.print.trimMm), backgroundColor: paper, opacity: 0.45, flex: 'none' }}
    />
  );
  const page = (p: Page | null, side: 'left' | 'right') =>
    p ? <PageView book={book} page={p} side={side} mode={mode} scale={scale} overlays={overlays} {...rest} /> : blank(side);

  return (
    <div data-testid="spread" style={{ ...mmVar(mode, scale), position: 'relative', display: 'flex', width: 'max-content' }}>
      {page(left, 'left')}
      {page(right, 'right')}
      {mode === 'screen' && left && right && !overlays && (
        <div
          aria-hidden
          style={{
            position: 'absolute', top: 0, bottom: 0, left: `calc(50% - ${mm(9)})`, width: mm(18), pointerEvents: 'none',
            background: 'linear-gradient(90deg, transparent 0%, rgba(0,0,0,0.05) 38%, rgba(0,0,0,0.16) 50%, rgba(0,0,0,0.05) 62%, transparent 100%)',
            mixBlendMode: 'multiply',
          }}
        />
      )}
    </div>
  );
}
