import type { DecodedImage } from './normalizeDecodedImage.js';
import type { PixelRect } from './picturesOnGround.js';

/**
 * Panels of text printed on a page (a box of rules, a sidebar, a block of statistics), found in a render of the page by their edges: a book
 * whose pages are stored as grids of rasters paints its panels into those rasters, cut along the grid, so neither the rasters nor the page's
 * text tell where a panel begins. A panel is a shade darker than the page's paper round it (measured on two books: 226-236 inside, 236-249
 * outside), its rim darker still (about 190): with the letters taken away (the brightest pixel round each), its four sides are long straight
 * steps in the tone of the page's background, the page lighter outside than the panel inside. The paper of the page itself darkens only
 * slowly towards its margins, and a column of text set on it has no edge once its letters are gone.
 */

/** The letters are taken away by keeping the brightest pixel within this share of the image's long side round each. */
const LETTER_SHARE = 0.004;
/** An edge: the background's tone steps by this much at least across it ... */
const EDGE_MIN_STEP = 12;
/** ... along a straight run this share of the image's long side at least (gaps of a few pixels bridged). */
const EDGE_MIN_LENGTH_SHARE = 0.05;
const EDGE_MAX_GAP_PX = 3;
/** Edges of one side of a panel lie within this share of the image's long side of each other. */
const SIDE_TOLERANCE_SHARE = 0.012;
/** A side's edge runs along this share of it at least. */
const SIDE_MIN_COVER = 0.7;
/** The horizontal edges at its top and bottom share this share of the longer of them. */
const TOP_BOTTOM_MIN_SHARED = 0.8;
/** Three of its sides at least have the page lighter outside than the panel inside, by this much. */
const SIDE_MIN_OUT_IN = 3;
const SIDES_MIN_OUT_IN = 4;
/** Its inside is a light, neutral background for this share at least (no picture). */
const INSIDE_MIN_LIGHT_SHARE = 0.7;
const INSIDE_MIN_BACKGROUND = 190;
const INSIDE_MAX_SATURATION = 40;
/**
 * A rectangle holding two panels apart (the strip where they meet lighter than both by this much: the page's paper between them) is the pair of
 * them, side by side or one above the other, not a panel; one holding more than this many is a table, its rows shaded in turn, kept whole.
 */
const PAIR_MIN_GAP_LIGHTER = 4;
const TABLE_MIN_ROWS = 4;
/** Panels side by side or one above another meet at this many gaps at most (three of them); more are the white rows of a table. */
const PANELS_MAX_GAPS = 2;
/** An inner rectangle counts when it covers this share of the outer one at least. */
const INNER_MIN_SHARE = 0.1;
/** Two inner panels overlap by less than this share of the smaller one. */
const PAIR_MAX_OVERLAP = 0.25;
/** A rectangle overlapping two panels by this share of the smaller of each pair at least, holding neither, lies across the gap between them. */
const CROSSING_MIN_OVERLAP = 0.1;

interface Segment {
  at: number;
  a: number;
  b: number;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function brightest(src: Float32Array, w: number, h: number, r: number): Float32Array {
  // The brightest pixel within r along rows, then along columns (separable), each with a sliding window and a monotonic deque.
  const pass = (input: Float32Array, length: number, lines: number, index: (line: number, i: number) => number): Float32Array => {
    const out = new Float32Array(w * h);
    const deque = new Int32Array(length);
    for (let line = 0; line < lines; line++) {
      let head = 0;
      let tail = 0;
      let next = 0;
      for (let i = 0; i < length; i++) {
        while (next < length && next <= i + r) {
          const v = input[index(line, next)]!;
          while (tail > head && input[index(line, deque[tail - 1]!)]! <= v) tail--;
          deque[tail++] = next++;
        }
        while (deque[head]! < i - r) head++;
        out[index(line, i)] = input[index(line, deque[head]!)]!;
      }
    }
    return out;
  };
  const rows = pass(src, w, h, (y, x) => y * w + x);
  return pass(rows, h, w, (x, y) => y * w + x);
}

function runs(lines: number, length: number, on: (line: number, i: number) => boolean, minLength: number, from: number): Segment[] {
  const found: Segment[] = [];
  for (let line = from; line < lines - from; line++) {
    let start = -1;
    let gap = 0;
    for (let i = 0; i <= length; i++) {
      const hit = i < length && on(line, i);
      if (hit) {
        if (start < 0) start = i;
        gap = 0;
      } else if (start >= 0) {
        gap++;
        if (gap > EDGE_MAX_GAP_PX || i === length) {
          const end = i - gap;
          if (end - start >= minLength) found.push({ at: line, a: start, b: end });
          start = -1;
          gap = 0;
        }
      }
    }
  }
  return found;
}

/** The panels of text on a render of a page, as boxes in its pixels (see the comment above). */
export function findTextPanels(image: DecodedImage): PixelRect[] {
  const { width: w, height: h, rgba } = image;
  const long = Math.max(w, h);
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = (rgba[i * 4]! + rgba[i * 4 + 1]! + rgba[i * 4 + 2]!) / 3;
  const r = Math.max(1, Math.round(long * LETTER_SHARE));
  const bg = brightest(lum, w, h, r);
  const off = r + 2;
  const minLength = Math.round(long * EDGE_MIN_LENGTH_SHARE);
  const vertical = runs(w, h, (x, y) => Math.abs(bg[y * w + x + off]! - bg[y * w + x - off]!) >= EDGE_MIN_STEP, minLength, off);
  const horizontal = runs(h, w, (y, x) => Math.abs(bg[(y + off) * w + x]! - bg[(y - off) * w + x]!) >= EDGE_MIN_STEP, minLength, off);
  const near = Math.max(off * 2, Math.round(long * SIDE_TOLERANCE_SHARE));
  const meanBg = (xa: number, xb: number, ya: number, yb: number): number => {
    let sum = 0;
    let n = 0;
    for (let y = Math.max(0, Math.round(ya)); y < Math.min(h, yb); y += 2) {
      for (let x = Math.max(0, Math.round(xa)); x < Math.min(w, xb); x += 2) {
        sum += bg[y * w + x]!;
        n++;
      }
    }
    return n > 0 ? sum / n : 0;
  };
  // The share of a side (at `at`, from a to b) that edges of the other direction run along.
  const cover = (at: number, a: number, b: number, edges: readonly Segment[]): number => {
    const hit = new Uint8Array(b - a + 1);
    for (const s of edges) {
      if (Math.abs(s.at - at) > near) continue;
      for (let k = Math.max(a, s.a); k <= Math.min(b, s.b); k++) hit[k - a] = 1;
    }
    let n = 0;
    for (const v of hit) n += v;
    return n / hit.length;
  };
  // Neighbouring parallel edges (one step seen from a few lines) are one edge: the first of each cluster stands for it.
  const sides = (edges: Segment[]): Segment[] => {
    const kept: Segment[] = [];
    for (const s of [...edges].sort((p, q) => q.b - q.a - (p.b - p.a))) {
      if (!kept.some((k) => Math.abs(k.at - s.at) <= near / 2 && Math.abs(k.a - s.a) <= near && Math.abs(k.b - s.b) <= near)) kept.push(s);
    }
    return kept;
  };
  const tops = sides(horizontal);
  const boxes: Box[] = [];
  for (const top of tops) {
    for (const bottom of tops) {
      if (bottom.at - top.at < minLength) continue;
      const x0 = Math.max(top.a, bottom.a);
      const x1 = Math.min(top.b, bottom.b);
      if (x1 - x0 < TOP_BOTTOM_MIN_SHARED * Math.max(top.b - top.a, bottom.b - bottom.a)) continue;
      if (cover(x0, top.at, bottom.at, vertical) < SIDE_MIN_COVER || cover(x1, top.at, bottom.at, vertical) < SIDE_MIN_COVER) continue;
      const w2 = near * 2;
      const outIn = [
        meanBg(x0, x1, top.at - w2, top.at - near) - meanBg(x0, x1, top.at + near, top.at + w2),
        meanBg(x0, x1, bottom.at + near, bottom.at + w2) - meanBg(x0, x1, bottom.at - w2, bottom.at - near),
        meanBg(x0 - w2, x0 - near, top.at, bottom.at) - meanBg(x0 + near, x0 + w2, top.at, bottom.at),
        meanBg(x1 + near, x1 + w2, top.at, bottom.at) - meanBg(x1 - w2, x1 - near, top.at, bottom.at),
      ];
      if (outIn.filter((v) => v >= SIDE_MIN_OUT_IN).length < SIDES_MIN_OUT_IN) continue;
      let light = 0;
      let n = 0;
      for (let y = top.at + near; y < bottom.at - near; y += 3) {
        for (let x = x0 + near; x < x1 - near; x += 3) {
          const i = (y * w + x) * 4;
          const top3 = Math.max(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
          const low3 = Math.min(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
          n++;
          if (bg[y * w + x]! >= INSIDE_MIN_BACKGROUND && top3 - low3 <= INSIDE_MAX_SATURATION) light++;
        }
      }
      if (n === 0 || light < INSIDE_MIN_LIGHT_SHARE * n) continue;
      if (boxes.some((u) => Math.abs(u.x0 - x0) <= near && Math.abs(u.x1 - x1) <= near && Math.abs(u.y0 - top.at) <= near && Math.abs(u.y1 - bottom.at) <= near)) continue;
      boxes.push({ x0, y0: top.at, x1, y1: bottom.at });
    }
  }
  const area = (b: Box): number => (b.x1 - b.x0) * (b.y1 - b.y0);
  const overlap = (a: Box, b: Box): number => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
  const inside = (inner: Box, outer: Box): boolean =>
    inner !== outer && outer.x0 <= inner.x0 + near && outer.x1 >= inner.x1 - near && outer.y0 <= inner.y0 + near && outer.y1 >= inner.y1 - near && area(outer) > area(inner);
  // Two panels with the page's paper between them: the strip where they meet lighter than both.
  const apart = (a: Box, b: Box): boolean => {
    const [p, q] = a.y0 <= b.y0 ? [a, b] : [b, a];
    if (q.y0 >= p.y0 + 0.5 * (p.y1 - p.y0)) {
      const y = (p.y1 + q.y0) / 2;
      const xa = Math.max(p.x0, q.x0) + near;
      const xb = Math.min(p.x1, q.x1) - near;
      const gap = meanBg(xa, xb, y - near / 2, y + near / 2);
      return gap >= meanBg(xa, xb, p.y0 + near, p.y1 - near) + PAIR_MIN_GAP_LIGHTER && gap >= meanBg(xa, xb, q.y0 + near, q.y1 - near) + PAIR_MIN_GAP_LIGHTER;
    }
    const [left, right] = a.x0 <= b.x0 ? [a, b] : [b, a];
    const x = (left.x1 + right.x0) / 2;
    const ya = Math.max(left.y0, right.y0) + near;
    const yb = Math.min(left.y1, right.y1) - near;
    const gap = meanBg(x - near / 2, x + near / 2, ya, yb);
    return gap >= meanBg(left.x0 + near, left.x1 - near, ya, yb) + PAIR_MIN_GAP_LIGHTER && gap >= meanBg(right.x0 + near, right.x1 - near, ya, yb) + PAIR_MIN_GAP_LIGHTER;
  };
  const holdsTwo = (outer: Box): boolean => {
    const all = boxes.filter((b) => inside(b, outer) && area(b) >= INNER_MIN_SHARE * area(outer));
    const inner = all.filter((b) => !all.some((o) => inside(b, o)));
    if (inner.length >= TABLE_MIN_ROWS) return false;
    // The pairs are looked for among all the rectangles inside, not only the largest: the edges of the dark bands of two panels' headings make
    // rectangles of their own across the gap between them. Panels apart meet at a gap or two; the rows of a table at many (each white row).
    const gaps: number[] = [];
    for (const a of all) {
      for (const b of all) {
        if (a === b || overlap(a, b) >= PAIR_MAX_OVERLAP * Math.min(area(a), area(b)) || !apart(a, b)) continue;
        const stacked = Math.max(a.y0, b.y0) >= Math.min(a.y0, b.y0) + 0.5 * (a.y0 <= b.y0 ? a.y1 - a.y0 : b.y1 - b.y0);
        const at = stacked ? (Math.min(a.y1, b.y1) + Math.max(a.y0, b.y0)) / 2 : (Math.min(a.x1, b.x1) + Math.max(a.x0, b.x0)) / 2;
        if (!gaps.some((g) => Math.abs(g - at) <= near * 2)) gaps.push(at);
      }
    }
    return gaps.length > 0 && gaps.length <= PANELS_MAX_GAPS;
  };
  const panels = boxes.filter((b) => !holdsTwo(b));
  const outermost = panels.filter((b) => !panels.some((o) => inside(b, o)));
  // A rectangle across the gap between two panels (from the edge of one's heading to the edge of the other's) overlaps both in part.
  const crossing = (b: Box): boolean =>
    outermost.filter((o) => o !== b && overlap(b, o) >= CROSSING_MIN_OVERLAP * Math.min(area(b), area(o)) && !inside(b, o) && !inside(o, b)).length >= 2;
  return outermost.filter((b) => !crossing(b)).map((b) => ({ x: b.x0, y: b.y0, width: b.x1 - b.x0, height: b.y1 - b.y0 }));
}
