import { test, expect } from 'vitest';
import { DEFAULT_PRINT, spineWidthMm, interiorPageSizeMm, coverSheet, effectiveDpi, spineTextVisible } from '../../src/shared/print';

test('spine width from page count', () => {
  expect(spineWidthMm(40, DEFAULT_PRINT)).toBeCloseTo(8);            // 20 leaves*0.25 + 3
  expect(spineWidthMm(40, { ...DEFAULT_PRINT, spineOverrideMm: 11 })).toBe(11);
});
test('interior page has bleed', () => {
  expect(interiorPageSizeMm(DEFAULT_PRINT)).toEqual({ w: 215.55, h: 215.55 });
});
test('cover sheet layout', () => {
  const s = coverSheet(40, DEFAULT_PRINT);
  expect(s.w).toBeCloseTo(18*2 + 209.55*2 + 8); expect(s.h).toBeCloseTo(18*2 + 209.55);
  expect(s.back.x).toBe(18); expect(s.spine.x).toBeCloseTo(18 + 209.55); expect(s.front.x).toBeCloseTo(18 + 209.55 + 8);
});
test('effective DPI: WhatsApp photo full-bleed is under 200', () => {
  expect(effectiveDpi({ width: 1600, height: 1200 }, { w: 215.55, h: 215.55 }, { focalX: .5, focalY: .5, zoom: 1 })).toBeLessThan(200);
  expect(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 1 })).toBeGreaterThan(300);
  expect(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 2 }))
    .toBeCloseTo(effectiveDpi({ width: 4032, height: 3024 }, { w: 100, h: 75 }, { focalX: .5, focalY: .5, zoom: 1 }) / 2);
});
test('spine text hides under 6mm', () => { expect(spineTextVisible(5.9)).toBe(false); expect(spineTextVisible(6)).toBe(true); });
