import type { Rect } from '../geometry.js';
import type { Placement } from '../inventory/imageRegistry.js';
import type { DecodedImage } from './normalizeDecodedImage.js';

/**
 * Where a raster that has transparent margins actually shows something. A paper note or a torn scrap is placed in
 * a box that also holds its transparent edge (a shadow, a splatter, an empty margin): rendering the box copies
 * whatever page text lies in that margin. The visible part is the box of the pixels that are opaque enough, taken
 * over rows and columns that hold a real share of them, so that a few stray specks do not stretch it.
 */

/** A pixel with alpha above this counts as visible. */
const VISIBLE_ALPHA = 128;
/** A row (column) counts when at least this share of its pixels is visible. */
const MIN_LINE_SHARE = 0.01;
/** ...and at least this share of the visible share of the most visible line. Measured on a real rulebook: the body of a parchment note shows 73% in every column, the blood streak along its edge 32%. */
const BODY_SHARE = 0.5;
/** The visible box must be smaller than the raster by this much in area for it to be worth using. */
const MIN_SHRINK = 0.05;
/** At most this many samples per axis are looked at — enough to find an edge to a fraction of a percent. */
const MAX_SAMPLES_PER_AXIS = 700;

export interface FractionalBounds {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** For `opaqueBounds` taken over the whole extent of what is drawn (several pieces spread over a transparent field): a row or column counts when 0.3% of it is visible. */
export const FULL_EXTENT_BOUNDS = { bodyShare: 0, minLineShare: 0.003 } as const;

/**
 * The bounds (0-1, in image fractions) of the visible part of the image, or `null` when nothing is visible. By default it is the body of one
 * picture (a note, a scrap); with `FULL_EXTENT_BOUNDS` it is everything that is drawn.
 */
export function opaqueBounds(image: DecodedImage, options: { bodyShare: number; minLineShare: number } = { bodyShare: BODY_SHARE, minLineShare: MIN_LINE_SHARE }): FractionalBounds | null {
  const { width, height, rgba } = image;
  if (width <= 0 || height <= 0) return null;
  const sx = Math.max(1, Math.ceil(width / MAX_SAMPLES_PER_AXIS));
  const sy = Math.max(1, Math.ceil(height / MAX_SAMPLES_PER_AXIS));
  const cols = Math.ceil(width / sx);
  const rows = Math.ceil(height / sy);
  const colCount = new Uint32Array(cols);
  const rowCount = new Uint32Array(rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (rgba[((r * sy) * width + c * sx) * 4 + 3]! > VISIBLE_ALPHA) {
        colCount[c]!++;
        rowCount[r]!++;
      }
    }
  }
  // A row (column) belongs to the body of the picture when it is visible over at least `MIN_LINE_SHARE` of its length
  // and over at least `BODY_SHARE` of what the most visible row (column) shows: a blood streak or a drip that runs
  // along the edge of a note is visible over a smaller share of the lines than the note itself.
  const bodyLines = (counts: Uint32Array, lineLength: number): { first: number; last: number } => {
    const peak = Math.max(...counts) / lineLength;
    const limit = Math.max(options.minLineShare, options.bodyShare * peak);
    const first = counts.findIndex((n) => n / lineLength >= limit);
    let last = -1;
    for (let i = counts.length - 1; i >= 0; i--) {
      if (counts[i]! / lineLength >= limit) {
        last = i;
        break;
      }
    }
    return { first, last };
  };
  const { first: c0, last: c1 } = bodyLines(colCount, rows);
  const { first: r0, last: r1 } = bodyLines(rowCount, cols);
  if (c0 < 0 || r0 < 0 || c1 < c0 || r1 < r0) return null;
  return { x0: c0 / cols, y0: r0 / rows, x1: (c1 + 1) / cols, y1: (r1 + 1) / rows };
}

/**
 * The part of the placement box (`placed`, where the whole raster is painted) that the visible part of the raster
 * covers; `null` when it is not smaller than the box by `MIN_SHRINK`, or when the raster is turned (its box is then
 * not where its pixels are). The y axis of the page runs up and the rows of the image run down, hence the flip; a
 * raster that is mirrored on the page is mirrored back first.
 */
export function tightenToVisible(placed: Rect, bounds: FractionalBounds, placement?: Placement): Rect | null {
  if (placement?.rotated) return null;
  const w = placed.maxX - placed.minX;
  const h = placed.maxY - placed.minY;
  if (w <= 0 || h <= 0) return null;
  const share = (bounds.x1 - bounds.x0) * (bounds.y1 - bounds.y0);
  if (share > 1 - MIN_SHRINK) return null;
  const [x0, x1] = placement?.flipX ? [1 - bounds.x1, 1 - bounds.x0] : [bounds.x0, bounds.x1];
  const [y0, y1] = placement?.flipY ? [1 - bounds.y1, 1 - bounds.y0] : [bounds.y0, bounds.y1];
  return {
    minX: placed.minX + x0 * w,
    maxX: placed.minX + x1 * w,
    minY: placed.minY + (1 - y1) * h,
    maxY: placed.minY + (1 - y0) * h,
  };
}

/** A pixel of a mask shows what it masks when it is opaque and light (a soft mask in luminance: white shows, black hides). */
const MASK_SHOWS_MIN_LUMINANCE = 128;
/** The rows of the shape that count for its sides: those at least this share as wide as its widest row (the corners of a tilted sheet are not). */
const INNER_ROW_MIN_SHARE = 0.9;
/**
 * A sheet stands upright when its sides lean by this share of its width at most between the top and the bottom third of its rows (measured:
 * 0.2-0.4% for cards with ornamented frames, their deepest notch 4-8% of the width in; a sheet a degree askew leans by about 2%).
 */
const UPRIGHT_MAX_LEAN_SHARE = 0.01;

/**
 * The largest upright box within the part of `mask` that shows what it masks (see `MASK_SHOWS_MIN_LUMINANCE`), as fractions of the mask (x from
 * the left, y from the top): for a sheet laid slightly askew, the box within its edges, without the wedges of the page between its tilted sides
 * and its upright box. `null` when nothing shows.
 */
export function innerVisibleBounds(mask: DecodedImage): FractionalBounds | null {
  const { width, height, rgba } = mask;
  if (width <= 0 || height <= 0) return null;
  const shows = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4;
    return rgba[i + 3]! > VISIBLE_ALPHA && 0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]! >= MASK_SHOWS_MIN_LUMINANCE;
  };
  const left: number[] = [];
  const right: number[] = [];
  let widest = 0;
  for (let y = 0; y < height; y++) {
    let l = -1;
    let r = -1;
    for (let x = 0; x < width; x++) {
      if (!shows(x, y)) continue;
      if (l < 0) l = x;
      r = x;
    }
    left.push(l);
    right.push(r);
    if (l >= 0) widest = Math.max(widest, r - l + 1);
  }
  if (widest === 0) return null;
  const sides = left.map((l, y) => (l >= 0 && right[y]! - l + 1 >= INNER_ROW_MIN_SHARE * widest ? y : -1)).filter((y) => y >= 0);
  // A sheet standing upright, its rim ragged or ornamented (a card with a decorated frame): its sides are where most of its rows begin and end,
  // its top and bottom its first and last rows that count; the deepest notch of its rim is no side of it.
  const third = Math.floor(sides.length / 3);
  const medianOf = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
  const lean = (edge: number[]): number => Math.abs(medianOf(sides.slice(0, third).map((y) => edge[y]!)) - medianOf(sides.slice(sides.length - third).map((y) => edge[y]!)));
  if (third > 0 && Math.max(lean(left), lean(right)) <= UPRIGHT_MAX_LEAN_SHARE * width) {
    const x0 = medianOf(sides.map((y) => left[y]!));
    const x1 = medianOf(sides.map((y) => right[y]!)) + 1;
    if (x1 > x0) return { x0: x0 / width, y0: sides[0]! / height, x1: x1 / width, y1: (sides[sides.length - 1]! + 1) / height };
  }
  const x0 = Math.max(...sides.map((y) => left[y]!));
  const x1 = Math.min(...sides.map((y) => right[y]!)) + 1;
  if (x1 <= x0) return null;
  // The rows that span the whole box, the longest run of them: its top and bottom.
  let best: [number, number] | null = null;
  let start = -1;
  for (let y = 0; y <= height; y++) {
    const spans = y < height && left[y]! >= 0 && left[y]! <= x0 && right[y]! + 1 >= x1;
    if (spans && start < 0) start = y;
    if (!spans && start >= 0) {
      if (best === null || y - start > best[1] - best[0]) best = [start, y];
      start = -1;
    }
  }
  if (best === null) return null;
  return { x0: x0 / width, y0: best[0] / height, x1: x1 / width, y1: best[1] / height };
}
