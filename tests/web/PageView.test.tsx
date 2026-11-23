import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Book, Page, PhotoMeta } from '@shared/book';
import { coverTemplate } from '@shared/layouts';
import PageView from '@/book/PageView';
import CoverView from '@/book/CoverView';
import SpreadView from '@/book/SpreadView';
import { spreads } from '@shared/bookOps';
import { makeBook } from '../helpers/makeBook';

/** Photos are decorative (alt=""), so they are found by tag. */
const img = () => screen.getByTestId('slot-0').querySelector('img')!;

const photoUrl = (id: string, size: string) => `/img/${size}/${id}`;

function meta(id: string, width: number, height: number): PhotoMeta {
  return { id, fileName: `${id}.jpg`, width, height, takenAt: null, gps: null, dhash: '0' };
}

function fullBleed(focalX = 0.5, focalY = 0.5): { book: Book; page: Page } {
  const book = makeBook({ layouts: ['full-bleed'] });
  const page = book.pages[0];
  page.slots[0].crop = { focalX, focalY, zoom: 1 };
  return { book, page };
}

describe('PageView', () => {
  it('renders the bleed box in real millimetres in print mode', () => {
    const { book, page } = fullBleed();
    render(<PageView book={book} page={page} side="right" mode="print" photoUrl={photoUrl} />);
    expect(screen.getByTestId('page-root').style.width).toBe('215.55mm');
    expect(screen.getByTestId('page-root').style.height).toBe('215.55mm');
  });

  it('uses original images in print mode and thumbs on screen', () => {
    const { book, page } = fullBleed();
    const { unmount } = render(<PageView book={book} page={page} side="right" mode="print" photoUrl={photoUrl} />);
    expect(img()).toHaveAttribute('src', '/img/original/p1-0');
    unmount();
    render(<PageView book={book} page={page} side="right" mode="screen" photoUrl={photoUrl} />);
    expect(img()).toHaveAttribute('src', '/img/thumb/p1-0');
  });

  it('puts the gutter guide on the right edge of a left page', () => {
    const book = makeBook({ layouts: ['four-grid', 'two-portrait'] });
    render(<PageView book={book} page={book.pages[1]} side="left" mode="screen" photoUrl={photoUrl} overlays />);
    const gutter = screen.getByTestId('gutter-guide');
    expect(gutter).toHaveAttribute('data-edge', 'right');
    expect(gutter.style.right).not.toBe('');
    expect(gutter.style.left).toBe('');
  });

  it('puts the gutter guide on the left edge of a right page', () => {
    const book = makeBook();
    render(<PageView book={book} page={book.pages[0]} side="right" mode="screen" photoUrl={photoUrl} overlays />);
    expect(screen.getByTestId('gutter-guide')).toHaveAttribute('data-edge', 'left');
  });

  it('positions the image on the crop focal point', () => {
    const { book, page } = fullBleed(0.2, 0.8);
    render(<PageView book={book} page={page} side="right" mode="print" photoUrl={photoUrl} />);
    const photo = img();
    expect(photo.style.objectPosition).toBe('20% 80%');
    expect(photo.style.objectFit).toBe('cover');
  });

  it('badges a photo that prints below 200 DPI and not one that prints sharply', () => {
    const { book, page } = fullBleed();
    const small = { 'p1-0': meta('p1-0', 1600, 1200) };
    const { unmount } = render(
      <PageView book={book} page={page} side="right" mode="screen" photoUrl={photoUrl} photos={small} />,
    );
    expect(screen.getByTestId('dpi-badge')).toBeInTheDocument();
    unmount();
    const big = { 'p1-0': meta('p1-0', 4000, 3000) };
    render(<PageView book={book} page={page} side="right" mode="screen" photoUrl={photoUrl} photos={big} />);
    expect(screen.queryByTestId('dpi-badge')).not.toBeInTheDocument();
  });

  it('renders each half of a panorama from the same photo', () => {
    const book = makeBook({ layouts: ['four-grid', 'panorama', 'panorama'] });
    book.pages[2].slots[0].photoId = book.pages[1].slots[0].photoId;
    book.pages[2].text = { continuation: 'true' };
    const { unmount } = render(
      <PageView book={book} page={book.pages[1]} side="left" mode="print" photoUrl={photoUrl} />,
    );
    const left = screen.getByTestId('slot-0');
    expect(left.dataset.half).toBe('left');
    unmount();
    render(<PageView book={book} page={book.pages[2]} side="right" mode="print" photoUrl={photoUrl} />);
    const right = screen.getByTestId('slot-0');
    expect(right.dataset.half).toBe('right');
    expect(img()).toHaveAttribute('src', '/img/original/p2-0');
  });
});

describe('SpreadView', () => {
  it('shows the endpaper opposite page 1 and two pages in a full spread', () => {
    const book = makeBook();
    const [first, second] = spreads(book);
    const { unmount } = render(<SpreadView book={book} spread={first} mode="screen" photoUrl={photoUrl} />);
    expect(screen.getByTestId('endpaper-left')).toBeInTheDocument();
    expect(screen.getAllByTestId('page-root')).toHaveLength(1);
    unmount();
    render(<SpreadView book={book} spread={second} mode="screen" photoUrl={photoUrl} />);
    expect(screen.getAllByTestId('page-root').map((e) => e.dataset.pageId)).toEqual(['pg2', 'pg3']);
  });
});

describe('CoverView', () => {
  it('renders no spine text when the spine is under 6 mm', () => {
    const book = makeBook({ pages: 20 });
    render(<CoverView book={book} mode="print" part="sheet" photoUrl={photoUrl} />);
    expect(screen.getByTestId('cover-root').style.width).toBe(`${2 * 18 + 2 * 209.55 + 5.5}mm`);
    expect(screen.queryByTestId('spine-text')).not.toBeInTheDocument();
  });

  it('renders spine text when the spine is wide enough', () => {
    const book = makeBook({ pages: 40 });
    render(<CoverView book={book} mode="print" part="sheet" photoUrl={photoUrl} />);
    expect(screen.getByTestId('spine-text')).toHaveTextContent('Test');
  });

  it('sets a Devanagari title in a stack that includes Noto Sans Devanagari', () => {
    const book = makeBook();
    const title = 'लद्दाख की यादें';
    const cover = coverTemplate('cover-framed', {
      title, subtitle: 'एक सफ़र', dateline: null, photoIds: ['p1-0'], themeId: 'family',
    });
    book.cover = { ...cover, backPhotoId: null, userEdited: false };
    render(<CoverView book={book} mode="screen" part="front" photoUrl={photoUrl} />);
    const el = screen.getByTestId('layer-title');
    expect(el).toHaveTextContent(title);
    expect(el.style.fontFamily).toContain('Noto Sans Devanagari');
  });

  it('draws the back photo when the cover has one', () => {
    const book = makeBook();
    book.cover.backPhotoId = 'p9-1';
    render(<CoverView book={book} mode="print" part="sheet" photoUrl={photoUrl} />);
    expect(screen.getByTestId('back-photo').querySelector('img')).toHaveAttribute('src', '/img/original/p9-1');
  });
});
