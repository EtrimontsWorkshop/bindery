import { describe, expect, it } from 'vitest';
import { findSheetsSideBySide, sheetMatrix } from '../../src/images/sheetsSideBySide.js';
import type { OpaqueMask } from '../../src/images/opaqueOverlap.js';

/** A mask of `w` x `h` cells, opaque within the given rectangles (x0, y0, x1, y1, ends excluded). */
const maskOf = (w: number, h: number, rects: [number, number, number, number][]): OpaqueMask => {
  const opaque = new Uint8Array(w * h);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) opaque[y * w + x] = 1;
  return { width: w, height: h, opaque };
};

describe('findSheetsSideBySide', () => {
  it('finds two sheets side by side, one set lower, their edges touching and one spilling a column over the other', () => {
    const mask = maskOf(93, 96, [
      [1, 3, 46, 78],
      [45, 23, 91, 95],
    ]);
    expect(findSheetsSideBySide(mask)).toEqual([
      // (The column both cover goes to one of them.)
      { x: 1, y: 3, width: 44, height: 75 },
      { x: 45, y: 23, width: 46, height: 72 },
    ]);
  });

  it('finds two sheets one over the other', () => {
    const mask = maskOf(80, 100, [
      [0, 0, 60, 48],
      [15, 48, 80, 100],
    ]);
    expect(findSheetsSideBySide(mask)).toEqual([
      { x: 0, y: 0, width: 60, height: 48 },
      { x: 15, y: 48, width: 65, height: 52 },
    ]);
  });

  it('takes one sheet, a figure cut out or a sheet with a strip along its edge for no pair of sheets', () => {
    expect(findSheetsSideBySide(maskOf(96, 74, [[2, 2, 94, 72]]))).toBeNull();
    // A figure: a head over a body, neither filling its box.
    const figure = maskOf(60, 90, [
      [25, 0, 35, 20],
      [10, 20, 50, 60],
      [15, 60, 25, 90],
      [35, 60, 45, 90],
    ]);
    expect(findSheetsSideBySide(figure)).toBeNull();
    // A sheet with a narrow tab on its side: the tab is no sheet.
    expect(findSheetsSideBySide(maskOf(100, 80, [[0, 0, 90, 80], [90, 30, 100, 50]]))).toBeNull();
  });
});

describe('sheetMatrix', () => {
  it("lays the sheet where the raster lays its pixels, the raster's first row its top", () => {
    // A raster 200 x 100 points at (50, 100), upright; its mask 20 x 10 cells.
    const m = sheetMatrix([200, 0, 0, 100, 50, 100], { x: 10, y: 0, width: 10, height: 5 }, 20, 10);
    // The right half of the raster's upper half: x 150-250, y 150-200.
    expect(m).toEqual([100, 0, 0, 50, 150, 150]);
  });
});
