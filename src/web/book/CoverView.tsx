import type { CSSProperties, ReactNode } from 'react';
import type { Book, CoverBackground, TextLayer } from '@shared/book';
import { THEMES } from '@shared/themes';
import { coverSheet, spineTextVisible, type Rect } from '@shared/print';
import CroppedPhoto from './CroppedPhoto';
import FitText from './FitText';
import { PT_MM, mmFn, mmVar, sizeFor, softShadow, textCss, withOpacity, type Mm, type PhotoSize, type RenderMode } from './units';

export interface CoverViewProps {
  book: Book;
  mode: RenderMode;
  /** 'sheet': the flat wrap (back | spine | front) as printed. 'front': just the front panel at trim. */
  part: 'sheet' | 'front';
  overlays?: boolean;
  scale?: number;
  photoUrl: (photoId: string, size: PhotoSize) => string;
  /** URL for a generated cover artwork (preview on screen, print size in print mode); without it an art background shows the plain paper ground. */
  artUrl?: (artId: string, size: 'preview' | 'print') => string;
  imageSize?: PhotoSize;
}

type Sheet = ReturnType<typeof coverSheet>;

/** Gap between collage tiles, and the paper mat around framed photos. */
const COLLAGE_GAP_MM = 1.4;
/** Spine type keeps clear of the head and tail of the spine by this much. */
const SPINE_END_MM = 16;
/** Minimum space kept between a text layer and the next layer below it. */
const LAYER_GAP_MM = 3.5;

/** Collage tiles as fractions of the front panel, by photo count: never a plain grid past two photos. */
const COLLAGE: Record<number, Rect[]> = {
  1: [{ x: 0, y: 0, w: 1, h: 1 }],
  2: [{ x: 0, y: 0, w: 0.56, h: 1 }, { x: 0.56, y: 0, w: 0.44, h: 1 }],
  3: [{ x: 0, y: 0, w: 1, h: 0.5 }, { x: 0, y: 0.5, w: 0.42, h: 0.5 }, { x: 0.42, y: 0.5, w: 0.58, h: 0.5 }],
  4: [
    { x: 0, y: 0, w: 0.6, h: 0.5 }, { x: 0.6, y: 0, w: 0.4, h: 0.5 },
    { x: 0, y: 0.5, w: 0.4, h: 0.5 }, { x: 0.4, y: 0.5, w: 0.6, h: 0.5 },
  ],
  5: [
    { x: 0, y: 0, w: 0.62, h: 0.48 }, { x: 0.62, y: 0, w: 0.38, h: 0.48 },
    { x: 0, y: 0.48, w: 0.3, h: 0.52 }, { x: 0.3, y: 0.48, w: 0.4, h: 0.52 }, { x: 0.7, y: 0.48, w: 0.3, h: 0.52 },
  ],
  6: [
    { x: 0, y: 0, w: 0.38, h: 0.5 }, { x: 0.38, y: 0, w: 0.34, h: 0.5 }, { x: 0.72, y: 0, w: 0.28, h: 0.5 },
    { x: 0, y: 0.5, w: 0.3, h: 0.5 }, { x: 0.3, y: 0.5, w: 0.36, h: 0.5 }, { x: 0.66, y: 0.5, w: 0.34, h: 0.5 },
  ],
};

/** Most photos a collage cover shows. */
export const COLLAGE_MAX = 6;

/** Cloth and linen as fine CSS weaves, sized in mm so they print at the same scale they show. */
function texture(kind: 'linen' | 'cloth' | null, mm: Mm): CSSProperties {
  if (kind === 'linen') {
    return {
      backgroundImage: [
        'repeating-linear-gradient(0deg, rgba(255,255,255,0.07) 0 1px, transparent 1px 3px)',
        'repeating-linear-gradient(90deg, rgba(0,0,0,0.022) 0 1px, transparent 1px 3px)',
        'radial-gradient(ellipse at 30% 20%, rgba(255,255,255,0.18), transparent 60%)',
      ].join(','),
      backgroundSize: `${mm(0.9)} ${mm(0.9)}, ${mm(1.1)} ${mm(1.1)}, 100% 100%`,
    };
  }
  if (kind === 'cloth') {
    return {
      backgroundImage: [
        'repeating-linear-gradient(45deg, rgba(255,255,255,0.07) 0 1px, transparent 1px 2px)',
        'repeating-linear-gradient(-45deg, rgba(0,0,0,0.08) 0 1px, transparent 1px 2px)',
        'radial-gradient(ellipse at 50% 40%, rgba(255,255,255,0.08), rgba(0,0,0,0.14))',
      ].join(','),
      backgroundSize: `${mm(0.7)} ${mm(0.7)}, ${mm(0.7)} ${mm(0.7)}, 100% 100%`,
    };
  }
  return {};
}

function abs(x: number, y: number, w: number, h: number, mm: Mm): CSSProperties {
  return { position: 'absolute', left: mm(x), top: mm(y), width: mm(w), height: mm(h) };
}

function panelOf(sheet: Sheet, panel: TextLayer['panel']): Rect {
  return sheet[panel];
}

/**
 * How tall a layer may grow: down to the next visible layer below it that it overlaps (`below: true`),
 * or else to the safe line.
 */
function room(layer: TextLayer, all: TextLayer[], p: Rect, safeMm: number): { mm: number; below: boolean } {
  const x0 = layer.x; const x1 = layer.x + layer.w;
  const below = all
    .filter((o) => o !== layer && o.visible && o.text.trim() && o.panel === layer.panel && o.y > layer.y)
    .filter((o) => o.x < x1 && o.x + o.w > x0)
    .map((o) => o.y);
  const limit = below.length > 0 ? (Math.min(...below) - layer.y) * p.h - LAYER_GAP_MM : (1 - layer.y) * p.h - safeMm;
  return { mm: Math.max(limit, 4), below: below.length > 0 };
}

/** Everything about a layer that changes how much room its text takes; FitText refits when it changes. */
function fitKey(text: string, s: TextLayer['style'], box: string): string {
  const band = s.band ? 'band' : '';
  return [text, s.font, s.weight, s.italic, s.letterSpacingEm, s.lineHeight, s.textCase, band, box].join('|');
}

/** A title in the lower part of its panel sits on the layer below and grows upward towards its `y`. */
const SITS_ON_BELOW_FROM = 0.45;

export default function CoverView({
  book, mode, part, overlays = false, scale, photoUrl, artUrl, imageSize,
}: CoverViewProps) {
  const mm = mmFn(mode);
  const print = book.print;
  const sheet = coverSheet(book.pages.length, print);
  const theme = THEMES[book.themeId];
  const colors = { ...theme.colors, ...book.themeOverrides };
  const cover = book.cover;
  const size = imageSize ?? sizeFor(mode);
  const guides = mode === 'screen' && overlays;
  const { front, back, spine } = sheet;

  // The front picture runs from the spine fold out through the wrap; back and spine are paper linen,
  // like a jacketed book, so the photo's subject never lands on the fold.
  const frontArea = { x: front.x, y: 0, w: sheet.w - front.x, h: sheet.h };
  const ground = backgroundLayer(cover.background);

  function backgroundLayer(bg: CoverBackground): ReactNode {
    const paperBack = (
      <div key="back" style={{ ...abs(0, 0, front.x, sheet.h, mm), backgroundColor: colors.paper, ...texture('linen', mm) }} />
    );
    switch (bg.kind) {
      case 'color':
        return (
          <div
            className={bg.texture ? `cover-texture-${bg.texture}` : undefined}
            style={{ ...abs(0, 0, sheet.w, sheet.h, mm), backgroundColor: bg.color, ...texture(bg.texture, mm) }}
          />
        );
      case 'photo':
        return [paperBack, (
          <div key="photo" style={{ ...abs(frontArea.x, frontArea.y, frontArea.w, frontArea.h, mm), overflow: 'hidden' }}>
            <CroppedPhoto src={photoUrl(bg.photoId, size)} crop={bg.crop} />
          </div>
        )];
      case 'art':
        return [paperBack, (
          <div key="art" style={{ ...abs(frontArea.x, frontArea.y, frontArea.w, frontArea.h, mm), overflow: 'hidden', backgroundColor: colors.paper }}>
            {artUrl && <CroppedPhoto src={artUrl(bg.artId, mode === 'print' ? 'print' : 'preview')} crop={{ focalX: 0.5, focalY: 0.5, zoom: 1 }} />}
          </div>
        )];
      case 'collage': {
        const ids = bg.photoIds.slice(0, COLLAGE_MAX);
        const tiles = COLLAGE[ids.length] ?? [];
        const g = COLLAGE_GAP_MM / 2;
        return [paperBack, (
          <div key="collage" style={{ ...abs(frontArea.x, 0, frontArea.w, sheet.h, mm), backgroundColor: colors.paper }} />
        ), ...tiles.map((t, i) => {
          // Tiles touching the outer edges run on into the wrap; interior edges leave a paper gap.
          const x0 = front.x + t.x * front.w + (t.x > 0 ? g : 0);
          const x1 = t.x + t.w >= 1 ? sheet.w : front.x + (t.x + t.w) * front.w - g;
          const y0 = t.y <= 0 ? 0 : front.y + t.y * front.h + g;
          const y1 = t.y + t.h >= 1 ? sheet.h : front.y + (t.y + t.h) * front.h - g;
          return (
            <div key={`tile${i}`} style={{ ...abs(x0, y0, x1 - x0, y1 - y0, mm), overflow: 'hidden' }}>
              <CroppedPhoto src={photoUrl(ids[i], size)} crop={{ focalX: 0.5, focalY: 0.5, zoom: 1 }} />
            </div>
          );
        })];
      }
    }
  }

  // Light, shadowed type on a photo or artwork gets a soft scrim behind it (foot and head of the front),
  // so it stays readable on a busy picture without a hard band.
  const pictured = cover.background.kind === 'photo' || cover.background.kind === 'art';
  const lightOnPicture = pictured && cover.textLayers.some((l) => l.panel === 'front' && l.visible && l.text.trim() && l.style.shadow);
  const scrim = lightOnPicture && (
    <div
      aria-hidden
      style={{
        ...abs(frontArea.x, 0, frontArea.w, sheet.h, mm),
        background: 'linear-gradient(180deg, rgba(0,0,0,0.26) 0%, rgba(0,0,0,0) 22%, rgba(0,0,0,0) 48%, rgba(0,0,0,0.5) 100%)',
      }}
    />
  );

  const framed = cover.templateId === 'cover-framed';
  const mat = (thicknessMm: number): CSSProperties => ({
    boxSizing: 'content-box',
    border: `${mm(thicknessMm)} solid ${colors.paper}`,
    filter: softShadow(mm, [[0.5, 1.8, 0.22]]),
  });

  const inset = cover.inset && (() => {
    const r = cover.inset.rect;
    const border = framed ? 1.6 : 0;
    return (
      <div
        data-testid="cover-inset"
        style={{
          ...abs(front.x + r.x * front.w - border, front.y + r.y * front.h - border, r.w * front.w, r.h * front.h, mm),
          overflow: 'hidden', ...(framed ? mat(border) : {}),
        }}
      >
        <CroppedPhoto src={photoUrl(cover.inset.photoId, size)} crop={cover.inset.crop} />
      </div>
    );
  })();

  const layers = cover.textLayers;
  const backLayer = layers.find((l) => l.role === 'back');
  const backPhoto = cover.backPhotoId && (() => {
    const w = 0.34 * back.w; const h = 0.255 * back.h; const border = 1.8;
    const bottom = back.y + ((backLayer?.visible && backLayer.text.trim() ? backLayer.y : 0.8) - 0.07) * back.h;
    return (
      <div
        data-testid="back-photo"
        style={{ ...abs(back.x + (back.w - w) / 2 - border, bottom - h - 2 * border, w, h, mm), overflow: 'hidden', ...mat(border) }}
      >
        <CroppedPhoto src={photoUrl(cover.backPhotoId, size)} crop={{ focalX: 0.5, focalY: 0.5, zoom: 1 }} />
      </div>
    );
  })();

  const texts = layers.filter((l) => l.panel !== 'spine' && l.visible && l.text.trim()).map((l) => {
    const p = panelOf(sheet, l.panel);
    const s = l.style;
    const r = room(l, layers, p, print.safeMm);
    const maxH = r.mm;
    const sits = l.role === 'title' && r.below && l.y >= SITS_ON_BELOW_FROM;
    const body = s.band
      ? (
        <span style={{
          backgroundColor: withOpacity(s.band.color, s.band.opacity), padding: '0.16em 0.5em',
          boxDecorationBreak: 'clone', WebkitBoxDecorationBreak: 'clone',
        }}
        >{l.text}</span>
      )
      : l.text;
    return (
      <FitText
        key={l.id}
        testId={`layer-${l.id}`}
        mm={mm}
        sizeMm={s.sizePt * PT_MM}
        fitKey={fitKey(l.text, s, `${l.w}|${maxH}`)}
        bottom={sits}
        style={{
          position: 'absolute', left: mm(p.x + l.x * p.w), top: mm(p.y + l.y * p.h), width: mm(l.w * p.w),
          ...(sits ? { height: mm(maxH) } : { maxHeight: mm(maxH) }),
          ...textCss(s, mm),
          // A band needs its line boxes to have room for the padding.
          ...(s.band ? { lineHeight: Math.max(s.lineHeight, 1.5) } : {}),
        }}
      >
        {body}
      </FitText>
    );
  });

  const spineLayer = layers.find((l) => l.panel === 'spine' && l.visible && l.text.trim());
  const spineText = spineLayer && spineTextVisible(spine.w) && (() => {
    const s = spineLayer.style;
    const sizeMm = Math.min(s.sizePt * PT_MM, spine.w * 0.48);
    const h = spine.h - 2 * SPINE_END_MM;
    return (
      <div style={{ ...abs(spine.x, spine.y + SPINE_END_MM, spine.w, h, mm), display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <FitText
          testId="spine-text"
          mm={mm}
          sizeMm={sizeMm}
          fitKey={fitKey(spineLayer.text, s, String(spine.w))}
          innerStyle={{ height: 'max-content' }}
          style={{
            ...textCss(s, mm), writingMode: 'vertical-rl', height: mm(h), whiteSpace: 'nowrap',
            textAlign: 'center', lineHeight: 1,
          }}
        >
          {spineLayer.text}
        </FitText>
      </div>
    );
  })();

  const content = (
    <div style={{ ...abs(0, 0, sheet.w, sheet.h, mm), overflow: 'hidden' }}>
      {ground}
      {scrim}
      {inset}
      {backPhoto}
      {texts}
      {spineText}
      {guides && <CoverGuides sheet={sheet} safeMm={print.safeMm} mm={mm} />}
    </div>
  );

  if (part === 'front') {
    return (
      <div
        data-testid="cover-root"
        style={{ ...mmVar(mode, scale), position: 'relative', width: mm(front.w), height: mm(front.h), overflow: 'hidden', flex: 'none' }}
      >
        <div style={{ position: 'absolute', left: mm(-front.x), top: mm(-front.y) }}>{content}</div>
      </div>
    );
  }
  return (
    <div
      data-testid="cover-root"
      style={{ ...mmVar(mode, scale), position: 'relative', width: mm(sheet.w), height: mm(sheet.h), overflow: 'hidden', flex: 'none' }}
    >
      {content}
    </div>
  );
}

/** Wrap (folded round the board), trim, spine folds and safe zones. Screen only. */
function CoverGuides({ sheet, safeMm, mm }: { sheet: Sheet; safeMm: number; mm: Mm }) {
  const { back, spine, front } = sheet;
  const wrapShade = 'rgba(214, 69, 65, 0.24)';
  const trimX = back.x; const trimY = back.y; const trimW = front.x + front.w - back.x; const trimH = back.h;
  return (
    <div data-testid="cover-guides" aria-hidden style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
      <div style={{ ...abs(trimX, trimY, trimW, trimH, mm), outline: `${mm(Math.max(trimX, trimY))} solid ${wrapShade}` }} />
      {[spine.x, spine.x + spine.w].map((x) => (
        <div key={x} style={{ ...abs(x, 0, 0, sheet.h, mm), borderLeft: '1px dashed rgba(234, 88, 12, 0.8)' }} />
      ))}
      <div style={{ ...abs(spine.x, spine.y, spine.w, spine.h, mm), background: 'rgba(234, 88, 12, 0.10)' }} />
      {[back, front].map((p) => (
        <div
          key={p.x}
          style={{ ...abs(p.x + safeMm, p.y + safeMm, p.w - 2 * safeMm, p.h - 2 * safeMm, mm), border: '1px dashed rgba(37, 99, 235, 0.65)' }}
        />
      ))}
    </div>
  );
}
