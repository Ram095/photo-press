import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import type { Mm } from './units';

/** Never shrink below this fraction of the designed size; past that the text should be edited, not squeezed. */
const MIN_FACTOR = 0.3;
const STEP = 0.94;

/**
 * A text box that sets its font size to `sizeMm` and steps it down until the content fits the box.
 * The box's height or max-height comes from `style`. "Fits" compares the laid-out content block
 * (line boxes) with the box, rather than `scrollHeight`, which also counts glyph ink spilling past a
 * tight line-height and would over-shrink display type. In vertical writing (the spine) the same
 * comparison measures the line's length against the spine.
 *
 * Fits again once webfonts have loaded, since metrics change; sets `data-fit="done"` after the
 * `document.fonts.ready` pass so the print route can wait for it.
 */
export default function FitText({
  sizeMm, mm, style, children, testId, fitKey, bottom = false, innerStyle,
}: {
  sizeMm: number;
  mm: Mm;
  style: CSSProperties;
  children: ReactNode;
  testId?: string;
  /** Anything that changes the text's measure (text, font, width); refits when it changes. */
  fitKey: string;
  /** Sit the text on the bottom of the box (it grows upward). */
  bottom?: boolean;
  /** Extra style for the measured content block (the spine sets `height: max-content`). */
  innerStyle?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const content = inner.current;
    if (!el || !content) return;
    let cancelled = false;
    const fit = () => {
      if (cancelled) return;
      let f = 1;
      el.style.fontSize = mm(sizeMm);
      while (content.offsetHeight > el.clientHeight + 1 && f > MIN_FACTOR) {
        f *= STEP;
        el.style.fontSize = mm(sizeMm * f);
      }
    };
    fit();
    el.dataset.fit = 'pending';
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts?.ready) {
      el.dataset.fit = 'done';
      return () => { cancelled = true; };
    }
    // A face this text needs may only start loading after the first layout, when `ready` has already
    // resolved; refit whenever any face finishes loading.
    const onLoaded = () => fit();
    fonts.addEventListener?.('loadingdone', onLoaded);
    void fonts.ready.then(() => {
      fit();
      if (!cancelled) el.dataset.fit = 'done';
    });
    return () => {
      cancelled = true;
      fonts.removeEventListener?.('loadingdone', onLoaded);
    };
  }, [sizeMm, mm, fitKey]);

  return (
    <div
      ref={ref}
      data-testid={testId}
      style={{ ...style, overflow: 'hidden', ...(bottom ? { display: 'flex', flexDirection: 'column' } : {}) }}
    >
      {/* An auto top margin bottom-aligns without hiding overflow from the measurement. */}
      <div ref={inner} style={{ flex: 'none', ...(bottom ? { marginTop: 'auto' } : {}), ...innerStyle }}>{children}</div>
    </div>
  );
}
