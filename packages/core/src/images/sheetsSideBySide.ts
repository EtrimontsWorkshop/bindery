import { multiplyMatrix, type Matrix } from '../geometry.js';
import type { OpaqueMask } from './opaqueOverlap.js';
import type { PixelRect } from './picturesOnGround.js';

/**
 * Sheets of paper laid side by side in one raster (two cuttings from a paper, one set a little lower than the other, their edges touching),
 * the page setting each one's text over it: one picture to the eye of the page's structure, two handouts to the reader. The raster's opaque
 * pixels are two rectangles meeting at a step, not one; each is a sheet of its own.
 */
export const SHEETS_SIDE_BY_SIDE_REASON = 'Z37-sheets-side-by-side';

/** Each sheet fills this share of its box at least (a rectangle, its edges a little worn) ... */
const SHEET_MIN_FILL = 0.9;
/** ... and the two together fill this share of their box at most: a step between them, not one rectangle. */
const SHEETS_MAX_FILL = 0.85;
/** Each sheet runs this share of the two's extent along their row at least (not a strip of one sheet's edge). */
const SHEET_MIN_EXTENT_SHARE = 0.25;

interface Part {
  count: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** A row or column of a part with fewer opaque pixels than this share of its fullest one is a spill of the other sheet over the cut, not of this one. */
const SPILL_MAX_SHARE = 0.25;

function partOf(mask: OpaqueMask, x0: number, x1: number, y0: number, y1: number): Part {
  const cols = new Array<number>(x1 - x0).fill(0);
  const rows = new Array<number>(y1 - y0).fill(0);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (mask.opaque[y * mask.width + x] === 0) continue;
      cols[x - x0]!++;
      rows[y - y0]!++;
    }
  }
  const span = (counts: number[]): [number, number] => {
    const most = Math.max(0, ...counts);
    const first = counts.findIndex((c) => c > 0 && c >= SPILL_MAX_SHARE * most);
    let last = counts.length - 1;
    while (last >= 0 && !(counts[last]! > 0 && counts[last]! >= SPILL_MAX_SHARE * most)) last--;
    return [first, last];
  };
  const [cx0, cx1] = span(cols);
  const [ry0, ry1] = span(rows);
  const part: Part = { count: 0, minX: x0 + cx0, minY: y0 + ry0, maxX: x0 + cx1, maxY: y0 + ry1 };
  if (cx0 < 0 || ry0 < 0) return { ...part, count: 0 };
  for (let y = part.minY; y <= part.maxY; y++) for (let x = part.minX; x <= part.maxX; x++) if (mask.opaque[y * mask.width + x] !== 0) part.count++;
  return part;
}

const fillOf = (p: Part): number => (p.count === 0 ? 0 : p.count / ((p.maxX - p.minX + 1) * (p.maxY - p.minY + 1)));
const rectOf = (p: Part): PixelRect => ({ x: p.minX, y: p.minY, width: p.maxX - p.minX + 1, height: p.maxY - p.minY + 1 });

/**
 * The two sheets laid side by side (or one over the other) in a raster, in the pixels of its opaque mask (see `SHEETS_SIDE_BY_SIDE_REASON`),
 * the left (or upper) first; `null` when its opaque pixels are one rectangle, or anything other than two.
 */
export function findSheetsSideBySide(mask: OpaqueMask): [PixelRect, PixelRect] | null {
  const { width: w, height: h } = mask;
  const whole = partOf(mask, 0, w, 0, h);
  if (whole.count === 0 || fillOf(whole) > SHEETS_MAX_FILL) return null;
  let best: { fill: number; rects: [PixelRect, PixelRect] } | null = null;
  for (const across of [true, false]) {
    const from = across ? whole.minX : whole.minY;
    const to = across ? whole.maxX : whole.maxY;
    const extent = to - from + 1;
    for (let cut = from + 1; cut <= to; cut++) {
      const first = across ? partOf(mask, 0, cut, 0, h) : partOf(mask, 0, w, 0, cut);
      const second = across ? partOf(mask, cut, w, 0, h) : partOf(mask, 0, w, cut, h);
      if (first.count === 0 || second.count === 0) continue;
      const along = (p: Part): number => (across ? p.maxX - p.minX + 1 : p.maxY - p.minY + 1);
      if (along(first) < SHEET_MIN_EXTENT_SHARE * extent || along(second) < SHEET_MIN_EXTENT_SHARE * extent) continue;
      const fill = Math.min(fillOf(first), fillOf(second));
      if (fill >= SHEET_MIN_FILL && (best === null || fill > best.fill)) best = { fill, rects: [rectOf(first), rectOf(second)] };
    }
  }
  return best?.rects ?? null;
}

/** The matrix that lays a sheet found in a raster's mask (`width` x `height` pixels) where the raster's matrix lays the raster: the unit square onto the sheet. */
export function sheetMatrix(raster: Matrix, sheet: PixelRect, width: number, height: number): Matrix {
  // The raster's first row is its top: the unit square's top edge.
  const u0 = sheet.x / width;
  const u1 = (sheet.x + sheet.width) / width;
  const v0 = 1 - (sheet.y + sheet.height) / height;
  const v1 = 1 - sheet.y / height;
  return multiplyMatrix(raster, [u1 - u0, 0, 0, v1 - v0, u0, v0]);
}
