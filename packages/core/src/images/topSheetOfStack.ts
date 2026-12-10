import type { CardQuad } from './cardsOnGround.js';
import type { DecodedImage } from './normalizeDecodedImage.js';

/**
 * A page painted as one raster with a stack of sheets on it (a report on top of a pile of letters and forms, each turned a little): the top
 * sheet, the one wanted. The sheets are light paper like the page's and like one another, and often no shadow parts them, so neither a
 * ground round them (see `cardsOnGround.ts`) nor their edges alone tell them. What tells them is their print: the page sets the top sheet's
 * text as its own text, turned as the sheet is. Knowing the sheet's turn and where its print lies, its edges are looked for along that turn
 * only: across each side of the print, outwards, the line along which the light steps most (summed over the whole side) is that side.
 */

/** The raster is looked at with its long edge this many pixels. */
const WORK_LONG_EDGE = 800;
/** The edges are looked for this share of the page's size outwards from the print at most. */
const EDGE_MAX_REACH = 0.2;
/** An edge: a step of light along it this strong at least on average (luminance per pixel), and this many times the side's typical step. */
const EDGE_MIN_STEP = 4;
const EDGE_MIN_PROMINENCE = 2;
/** The edge is the first step out from the print that is this share of the side's strongest at least. */
const EDGE_NEAR_SHARE = 0.5;
/** The sheet is turned this many degrees at least (an upright one is the page's own layout), and covers this share of the page at least. */
const SHEET_MIN_TILT_DEG = 1;
const SHEET_MIN_AREA = 0.2;
/** Print drawn into the raster: a pixel this much darker than its paper at least (a light share of the block of this many pixels round it). */
const INK_BLOCK_PX = 32;
const INK_PAPER_SHARE = 0.85;
const INK_BELOW_PAPER = 60;
const INK_MIN_PAPER = 150;
/** The lines of print are read in the middle of the page, this share of it left out on each side, and hold this share of it in ink at least. */
const LINES_MIDDLE_X = 0.3;
const LINES_MIDDLE_Y = 0.35;
const LINES_MIN_INK = 0.01;
/** Turns looked for, this many degrees either way, in steps of this many; the best stands out this many times over the mean of all. */
const LINES_MAX_TILT_DEG = 15;
const LINES_TILT_STEP_DEG = 0.25;
const LINES_MIN_CONTRAST = 2;
/** A sheet whose print is drawn is turned this many degrees at least (a page scanned a little askew is not a stack). */
const LINES_MIN_SHEET_TILT_DEG = 2;
/** The search starts from a box this share of the page round its middle; the sides are measured leaving out this share of them at each end. */
const LINES_START_SHARE = 0.15;
const LINES_SIDE_MARGIN = 0.1;
/** An edge: the light steps by this much at least across this share of the line at least... */
const LINES_EDGE_STEP = 10;
const LINES_EDGE_MIN_SHARE = 0.9;
/** ... and the paper inside (this many pixels in) and what lies beyond (to this many out) differ by this much at least. */
const LINES_PAPER_FROM_PX = 3;
const LINES_PAPER_TO_PX = 12;
const LINES_BEYOND_TO_PX = 20;
const LINES_BEYOND_DIFFERS = 8;
/** The sheet covers this share of the page at most (a page scanned whole is no sheet on it). */
const LINES_MAX_AREA = 0.9;
/** A line of the sheet half or more of which lies beyond the raster ends the search there (the sheet runs off the raster). */
const LINES_OFF_SHARE = 0.5;
/** A line of the sheet so little of which is left in sight beside a cover is passed over (not an edge, not the raster's end). */
const LINES_MIN_SEEN_SHARE = 0.15;
/** Read from all of the raster (beside a cover, or when the middle tells nothing), the turn is read tile by tile (pixels at the work size), each tile with ink alike. */
const LINES_TILE_PX = 80;
/** Read tile by tile, the turn the tiles agree on stands out over their mean by this much at least. */
const LINES_MIN_TILES_CONTRAST = 1.2;
/** Read tile by tile, the share of an edge's line across which the light steps (the turn read from the tiles is a little less sure). */
const LINES_EDGE_MIN_SHARE_BESIDE = 0.6;
/** A side whose line lies this much under the cover has run under it. */
const LINES_UNDER_COVER_SHARE = 0.3;
/** A top sheet read from all of the raster (with no cover) covers this share of it at least. */
const LINES_MIN_AREA_WHOLE = 0.3;
/** A cover over the sheet is taken this many times its size round its middle (its rim and white frame with it). */
const LINES_COVER_GROWTH = 1.1;
/** A side moved in to clear a cover over the sheet may give up at most this share of the sheet; else the cover stays over it. */
const LINES_MAX_CLEARED_SHARE = 0.3;

/**
 * The sheet whose print, turned by `tiltDeg` (degrees, clockwise in the raster's pixels), lies in `boxes` (the raster's pixels): its edges
 * looked for outwards from the print along that turn.
 */
export function findSheetAroundPrint(
  image: DecodedImage,
  tiltDeg: number,
  boxes: readonly { x0: number; y0: number; x1: number; y1: number }[],
): CardQuad | null {
  const scale = Math.min(1, WORK_LONG_EDGE / Math.max(image.width, image.height));
  const W = Math.max(1, Math.round(image.width * scale));
  const H = Math.max(1, Math.round(image.height * scale));
  if (W < 64 || H < 64 || boxes.length === 0) return null;
  return sheetAroundPrint(
    luminanceOf(image, scale, W, H),
    W,
    H,
    scale,
    tiltDeg,
    boxes.map((b) => ({ x0: b.x0 * scale, y0: b.y0 * scale, x1: b.x1 * scale, y1: b.y1 * scale })),
  );
}

function sheetAroundPrint(
  lum: Float32Array,
  W: number,
  H: number,
  scale: number,
  tilt: number,
  boxes: readonly { x0: number; y0: number; x1: number; y1: number }[],
): CardQuad | null {
  // In the frame turned by the sheet's turn: u along its lines, v across them.
  const t = (tilt * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const toU = (x: number, y: number): number => x * cos + y * sin;
  const toV = (x: number, y: number): number => -x * sin + y * cos;
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const b of boxes) {
    for (const [x, y] of [
      [b.x0, b.y0],
      [b.x1, b.y0],
      [b.x0, b.y1],
      [b.x1, b.y1],
    ] as const) {
      u0 = Math.min(u0, toU(x, y));
      u1 = Math.max(u1, toU(x, y));
      v0 = Math.min(v0, toV(x, y));
      v1 = Math.max(v1, toV(x, y));
    }
  }
  const at = (u: number, v: number): number => {
    const x = Math.round(u * cos - v * sin);
    const y = Math.round(u * sin + v * cos);
    return x < 0 || y < 0 || x >= W || y >= H ? NaN : lum[y * W + x]!;
  };
  // The step of light across the line v (or u) = s, averaged along the print's extent.
  const step = (across: 'v' | 'u', s: number): number => {
    let sum = 0;
    let n = 0;
    const [from, to] = across === 'v' ? [u0, u1] : [v0, v1];
    for (let a = from; a <= to; a += 2) {
      const before = across === 'v' ? at(a, s - 1) : at(s - 1, a);
      const after = across === 'v' ? at(a, s + 1) : at(s + 1, a);
      if (Number.isNaN(before) || Number.isNaN(after)) continue;
      sum += Math.abs(after - before);
      n++;
    }
    return n === 0 ? 0 : sum / n;
  };
  const reach = EDGE_MAX_REACH * Math.max(W, H);
  // The side's edge outwards from `from`: between the print and the sheet's edge lies only its blank margin, so the edge is the first strong
  // step met (a peak among its neighbours, prominent among the steps of that stretch, near the strongest); the edges of the sheets under it,
  // farther out, may step more (a light sheet over a dark one).
  const edge = (across: 'v' | 'u', from: number, dir: 1 | -1): number | null => {
    const steps: { s: number; value: number }[] = [];
    for (let k = 2; k <= reach; k++)
      steps.push({ s: from + dir * k, value: step(across, from + dir * k) });
    if (steps.length === 0) return null;
    const best = Math.max(...steps.map((s) => s.value));
    const typical = [...steps].map((s) => s.value).sort((a, b) => a - b)[steps.length >> 1]!;
    const enough = Math.max(EDGE_MIN_STEP, EDGE_MIN_PROMINENCE * typical, EDGE_NEAR_SHARE * best);
    const first = steps.find(
      (s, i) =>
        s.value >= enough &&
        s.value >= (steps[i - 1]?.value ?? 0) &&
        s.value >= (steps[i + 1]?.value ?? 0),
    );
    return first === undefined ? null : first.s;
  };
  const top = edge('v', v0, -1);
  const bottom = edge('v', v1, 1);
  const left = edge('u', u0, -1);
  const right = edge('u', u1, 1);
  if (top === null || bottom === null || left === null || right === null) return null;
  if (
    Math.abs(tilt) < SHEET_MIN_TILT_DEG ||
    (right - left) * (bottom - top) < SHEET_MIN_AREA * W * H
  )
    return null;
  const back = (u: number, v: number) => ({
    x: (u * cos - v * sin) / scale,
    y: (u * sin + v * cos) / scale,
  });
  return { corners: [back(left, top), back(right, top), back(right, bottom), back(left, bottom)] };
}

/**
 * The top sheet of a stack whose print is drawn into the raster, not set as the page's text: its turn is read from the lines of print in the
 * middle of the page (the ink lines up best along them), and its edges are looked for from the middle outwards along that turn: on each side
 * the first line across which the light steps nearly all the way along it (a line of print breaks between its letters, an edge does not),
 * with something else than the sheet's paper beyond it (a rule printed on the sheet has the same paper on both sides). One side may run off
 * the raster (the sheet laid over the page's edge), cut along that edge. When the middle tells nothing (the top sheet's print off it, or
 * lines of the sheets under it there too), the turn is read from all the raster, tile by tile, and the edges from the middle of that print,
 * two sides at one corner allowed off the raster.
 *
 * With a `cover` (a photograph laid over the sheet, found already): the lines are read from all the raster beside the cover and the edges
 * looked for from the middle of that print, through the cover as if it were not there (its pixels unseen); two sides at one corner may run off
 * the raster. When moving one side in clears the cover at small cost, the sheet is taken without it; otherwise with the cover's corner over it.
 */
export function findTopSheetByItsLines(image: DecodedImage, cover?: CardQuad): CardQuad | null {
  if (cover !== undefined) return topSheetByLines(image, cover, true);
  return topSheetByLines(image, undefined, false) ?? topSheetByLines(image, undefined, true);
}

/**
 * The top sheet by its lines (see `findTopSheetByItsLines`): its turn read from the middle of the raster, or, `whole`, from all of it tile by
 * tile, its edges looked for from the middle of its print and two sides at one corner allowed off the raster.
 */
function topSheetByLines(image: DecodedImage, cover: CardQuad | undefined, whole: boolean): CardQuad | null {
  // Read from all of the raster with no cover, the sheet is wanted larger (a strip of a crumpled sheet between its folds is not it).
  const minArea = whole && cover === undefined ? LINES_MIN_AREA_WHOLE : SHEET_MIN_AREA;
  const scale = Math.min(1, WORK_LONG_EDGE / Math.max(image.width, image.height));
  const W = Math.max(1, Math.round(image.width * scale));
  const H = Math.max(1, Math.round(image.height * scale));
  if (W < 64 || H < 64) return null;
  // The cover grown round its middle: its outline runs a little inside it, and its rim and frame are not the sheet's print.
  const coverMiddle = cover === undefined ? null : { x: cover.corners.reduce((a, c) => a + c.x, 0) / 4, y: cover.corners.reduce((a, c) => a + c.y, 0) / 4 };
  const covered =
    cover === undefined || coverMiddle === null
      ? null
      : insideQuad(
          cover.corners.map((c) => ({
            x: (coverMiddle.x + (c.x - coverMiddle.x) * LINES_COVER_GROWTH) * scale,
            y: (coverMiddle.y + (c.y - coverMiddle.y) * LINES_COVER_GROWTH) * scale,
          })),
        );
  const coveredItself = cover === undefined ? null : insideQuad(cover.corners.map((c) => ({ x: c.x * scale, y: c.y * scale })));
  // Sampled, not averaged: a line of print keeps the gaps between its letters (averaged, it is a band of grey that steps like an edge).
  const lum = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const at =
        (Math.min(image.height - 1, Math.floor((y + 0.5) / scale)) * image.width +
          Math.min(image.width - 1, Math.floor((x + 0.5) / scale))) *
        4;
      const alpha = image.rgba[at + 3]! / 255;
      lum[y * W + x] =
        (0.299 * image.rgba[at]! + 0.587 * image.rgba[at + 1]! + 0.114 * image.rgba[at + 2]!) *
          alpha +
        255 * (1 - alpha);
      if (covered !== null && covered(x + 0.5, y + 0.5)) lum[y * W + x] = NaN;
    }
  }
  // Ink: much darker than the paper round it (a light share of a block of the page).
  const BW = Math.ceil(W / INK_BLOCK_PX);
  const BH = Math.ceil(H / INK_BLOCK_PX);
  const paper = new Float32Array(BW * BH);
  for (let by = 0; by < BH; by++) {
    for (let bx = 0; bx < BW; bx++) {
      const values: number[] = [];
      for (let y = by * INK_BLOCK_PX; y < Math.min(H, (by + 1) * INK_BLOCK_PX); y++)
        for (let x = bx * INK_BLOCK_PX; x < Math.min(W, (bx + 1) * INK_BLOCK_PX); x++)
          if (!Number.isNaN(lum[y * W + x]!)) values.push(lum[y * W + x]!);
      values.sort((a, b) => a - b);
      paper[by * BW + bx] = values.length === 0 ? 0 : values[Math.floor(values.length * INK_PAPER_SHARE)]!;
    }
  }
  const ink: [number, number][] = [];
  const mx0 = !whole ? Math.round(W * LINES_MIDDLE_X) : 0;
  const mx1 = !whole ? Math.round(W * (1 - LINES_MIDDLE_X)) : W;
  const my0 = !whole ? Math.round(H * LINES_MIDDLE_Y) : 0;
  const my1 = !whole ? Math.round(H * (1 - LINES_MIDDLE_Y)) : H;
  for (let y = my0; y < my1; y++) {
    for (let x = mx0; x < mx1; x++) {
      const p = paper[Math.floor(y / INK_BLOCK_PX) * BW + Math.floor(x / INK_BLOCK_PX)]!;
      if (p >= INK_MIN_PAPER && lum[y * W + x]! <= p - INK_BELOW_PAPER) ink.push([x, y]);
    }
  }
  if (ink.length < LINES_MIN_INK * (mx1 - mx0) * (my1 - my0)) return null;
  // The turn: the one at which the ink's rows are the most uneven (lines of print and the gaps between them). Beside a cover, where the print
  // is not all there is (rules, hatching, the edges of the sheets under it), each tile of the raster gives its say alike, so that what is
  // large and dark does not outweigh the many small lines of print.
  const groups = new Map<number, [number, number][]>();
  for (const point of ink) {
    const key = !whole ? 0 : Math.floor(point[1] / LINES_TILE_PX) * W + Math.floor(point[0] / LINES_TILE_PX);
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [point]);
    else group.push(point);
  }
  const degrees: number[] = [];
  for (let deg = -LINES_MAX_TILT_DEG; deg <= LINES_MAX_TILT_DEG + 1e-9; deg += LINES_TILT_STEP_DEG) degrees.push(deg);
  const said = new Float64Array(degrees.length);
  for (const group of groups.values()) {
    if (whole && group.length < LINES_MIN_INK * LINES_TILE_PX * LINES_TILE_PX) continue;
    const scores = degrees.map((deg) => {
      const t = (deg * Math.PI) / 180;
      const rows = new Map<number, number>();
      for (const [x, y] of group) {
        const v = Math.round(-x * Math.sin(t) + y * Math.cos(t));
        rows.set(v, (rows.get(v) ?? 0) + 1);
      }
      let score = 0;
      for (const n of rows.values()) score += n * n;
      return score;
    });
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
    scores.forEach((score, i) => (said[i] = said[i]! + score / mean));
  }
  let tilt = 0;
  let best = -1;
  said.forEach((score, i) => {
    if (score > best) {
      best = score;
      tilt = degrees[i]!;
    }
  });
  const meanSaid = said.reduce((a, b) => a + b, 0) / said.length;
  if (best < (!whole ? LINES_MIN_CONTRAST : LINES_MIN_TILES_CONTRAST) * meanSaid || Math.abs(tilt) < LINES_MIN_SHEET_TILT_DEG)
    return null;
  const t = (tilt * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  const at = (u: number, v: number): number => {
    const x = Math.round(u * cos - v * sin);
    const y = Math.round(u * sin + v * cos);
    return x < 0 || y < 0 || x >= W || y >= H ? NaN : lum[y * W + x]!;
  };
  const lumAt = (across: 'v' | 'u', s: number, a: number): number =>
    across === 'v' ? at(a, s) : at(s, a);
  const offRaster = (u: number, v: number): boolean => {
    const x = Math.round(u * cos - v * sin);
    const y = Math.round(u * sin + v * cos);
    return x < 0 || y < 0 || x >= W || y >= H;
  };
  // The share of the line `s` (from `a0` to `a1` along it) across which the light steps: -1 when much of it is off the raster, 0 when too
  // little of it is in sight beside the cover.
  const stepShare = (across: 'v' | 'u', s: number, a0: number, a1: number): number => {
    let n = 0;
    let off = 0;
    let hit = 0;
    for (let a = a0; a <= a1; a++) {
      if (across === 'v' ? offRaster(a, s) : offRaster(s, a)) {
        off++;
        continue;
      }
      const before = lumAt(across, s - 1, a);
      const after = lumAt(across, s + 1, a);
      if (Number.isNaN(before) || Number.isNaN(after)) continue;
      n++;
      if (Math.abs(after - before) >= LINES_EDGE_STEP) hit++;
    }
    if (off > LINES_OFF_SHARE * (a1 - a0)) return -1;
    return n < (covered === null ? 0.5 : LINES_MIN_SEEN_SHARE) * (a1 - a0) ? (covered === null ? -1 : 0) : hit / n;
  };
  const median = (across: 'v' | 'u', s0: number, s1: number, a0: number, a1: number): number => {
    const values: number[] = [];
    for (let s = Math.min(s0, s1); s <= Math.max(s0, s1); s++) {
      for (let a = a0; a <= a1; a += 2) {
        const l = lumAt(across, s, a);
        if (!Number.isNaN(l)) values.push(l);
      }
    }
    values.sort((a, b) => a - b);
    return values.length === 0 ? NaN : values[values.length >> 1]!;
  };
  // The share of the line `s` under the cover.
  const hiddenShare = (across: 'v' | 'u', s: number, a0: number, a1: number): number => {
    if (covered === null) return 0;
    let hidden = 0;
    for (let a = a0; a <= a1; a++) {
      if (across === 'v' ? offRaster(a, s) : offRaster(s, a)) continue;
      if (Number.isNaN(lumAt(across, s, a))) hidden++;
    }
    return hidden / Math.max(1, a1 - a0);
  };
  // From the middle outwards: the first edge, or where the raster ends. A side that runs under the cover and on to the raster's end with no
  // edge found has its edge under the cover: it is taken where the cover begins.
  const edge = (
    across: 'v' | 'u',
    from: number,
    dir: 1 | -1,
    a0: number,
    a1: number,
  ): { at: number; off: boolean } => {
    let underCover: number | null = null;
    for (let k = 4; ; k++) {
      const s = from + dir * k;
      const share = stepShare(across, s, a0, a1);
      if (underCover === null && hiddenShare(across, s, a0, a1) >= LINES_UNDER_COVER_SHARE) underCover = s - dir;
      if (share < 0) return underCover === null ? { at: s - dir, off: true } : { at: underCover, off: false };
      if (share < (!whole ? LINES_EDGE_MIN_SHARE : LINES_EDGE_MIN_SHARE_BESIDE)) continue;
      const inside = median(
        across,
        s - dir * LINES_PAPER_FROM_PX,
        s - dir * LINES_PAPER_TO_PX,
        a0,
        a1,
      );
      const outside = median(
        across,
        s + dir * LINES_PAPER_FROM_PX,
        s + dir * LINES_BEYOND_TO_PX,
        a0,
        a1,
      );
      if (Number.isNaN(outside) || Math.abs(inside - outside) >= LINES_BEYOND_DIFFERS)
        return { at: s, off: false };
    }
  };
  // From the middle of the raster, or, read from all of it, from the middle of the print.
  let mxs = W / 2;
  let mys = H / 2;
  if (whole) {
    mxs = ink.reduce((a, [x]) => a + x, 0) / ink.length;
    mys = ink.reduce((a, [, y]) => a + y, 0) / ink.length;
  }
  const cu = mxs * cos + mys * sin;
  const cv = -mxs * sin + mys * cos;
  let u0 = cu - LINES_START_SHARE * W;
  let u1 = cu + LINES_START_SHARE * W;
  let v0 = cv - LINES_START_SHARE * H;
  let v1 = cv + LINES_START_SHARE * H;
  let off = [false, false, false, false];
  for (let round = 0; round < 2; round++) {
    const mu = LINES_SIDE_MARGIN * (u1 - u0);
    const top = edge('v', cv, -1, u0 + mu, u1 - mu);
    const bottom = edge('v', cv, 1, u0 + mu, u1 - mu);
    v0 = top.at;
    v1 = bottom.at;
    const mv = LINES_SIDE_MARGIN * (v1 - v0);
    const left = edge('u', cu, -1, v0 + mv, v1 - mv);
    const right = edge('u', cu, 1, v0 + mv, v1 - mv);
    u0 = left.at;
    u1 = right.at;
    off = [top.off, right.off, bottom.off, left.off];
  }
  const offSides = off.filter(Boolean).length;
  if (
    offSides > (!whole ? 1 : 2) ||
    (offSides === 2 && off[0] === off[2]) ||
    (u1 - u0) * (v1 - v0) < minArea * W * H ||
    (u1 - u0) * (v1 - v0) > LINES_MAX_AREA * W * H
  )
    return null;
  // The corners beyond the raster are pulled in, each by the side that runs over the raster's edge there (across it, or along it).
  const xOf = (u: number, v: number): number => u * cos - v * sin;
  const yOf = (u: number, v: number): number => u * sin + v * cos;
  const inRaster = (u: number, v: number): boolean =>
    xOf(u, v) >= 0 && yOf(u, v) >= 0 && xOf(u, v) <= W - 1 && yOf(u, v) <= H - 1;
  for (let guard = 0; guard < W + H; guard++) {
    let moved = false;
    for (const [atU, atV] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ] as const) {
      const u = atU === 0 ? u0 : u1;
      const v = atV === 0 ? v0 : v1;
      if (inRaster(u, v)) continue;
      moved = true;
      const x = xOf(u, v);
      if (x < 0 || x > W - 1) {
        if (atU === 0) u0++;
        else u1--;
      } else if (atV === 0) v0++;
      else v1--;
    }
    if (!moved) break;
  }
  if (
    ![
      [u0, v0],
      [u1, v0],
      [u1, v1],
      [u0, v1],
    ].every(([u, v]) => inRaster(u!, v!)) ||
    (u1 - u0) * (v1 - v0) < minArea * W * H
  )
    return null;
  if (covered !== null) {
    // The cover cleared by moving one side in past it, the side that gives up the least of the sheet, if that is little.
    let inU0 = u0;
    let inU1 = u1;
    let inV0 = v0;
    let inV1 = v1;
    let any = false;
    for (let v = Math.ceil(v0); v <= v1; v++) {
      for (let u = Math.ceil(u0); u <= u1; u++) {
        const x = u * cos - v * sin;
        const y = u * sin + v * cos;
        if (!coveredItself!(x, y)) continue;
        any = true;
        inU0 = Math.max(inU0, u + 1);
        inU1 = Math.min(inU1, u - 1);
        inV0 = Math.max(inV0, v + 1);
        inV1 = Math.min(inV1, v - 1);
      }
    }
    if (any) {
      const lost = [(inU0 - u0) / (u1 - u0), (u1 - inU1) / (u1 - u0), (inV0 - v0) / (v1 - v0), (v1 - inV1) / (v1 - v0)];
      const least = lost.indexOf(Math.min(...lost));
      if (lost[least]! <= LINES_MAX_CLEARED_SHARE) {
        if (least === 0) u0 = inU0;
        else if (least === 1) u1 = inU1;
        else if (least === 2) v0 = inV0;
        else v1 = inV1;
      }
    }
  }
  const back = (u: number, v: number) => ({
    x: (u * cos - v * sin) / scale,
    y: (u * sin + v * cos) / scale,
  });
  return { corners: [back(u0, v0), back(u1, v0), back(u1, v1), back(u0, v1)] };
}

/** The luminance averaged over each work pixel's area of the raster (thin strokes of type kept, not skipped). */
function luminanceOf(image: DecodedImage, scale: number, W: number, H: number): Float32Array {
  const lum = new Float32Array(W * H);
  const count = new Float32Array(W * H);
  for (let sy = 0; sy < image.height; sy++) {
    const y = Math.min(H - 1, Math.floor(sy * scale));
    for (let sx = 0; sx < image.width; sx++) {
      const x = Math.min(W - 1, Math.floor(sx * scale));
      const at = (sy * image.width + sx) * 4;
      const alpha = image.rgba[at + 3]! / 255;
      lum[y * W + x]! +=
        (0.299 * image.rgba[at]! + 0.587 * image.rgba[at + 1]! + 0.114 * image.rgba[at + 2]!) *
          alpha +
        255 * (1 - alpha);
      count[y * W + x]! += 1;
    }
  }
  for (let p = 0; p < W * H; p++) lum[p] = count[p]! > 0 ? lum[p]! / count[p]! : 255;
  return lum;
}

/** Whether a point lies inside a convex quadrilateral (its corners in order round it). */
function insideQuad(corners: readonly { x: number; y: number }[]): (x: number, y: number) => boolean {
  return (x, y) => {
    let sign = 0;
    for (let i = 0; i < corners.length; i++) {
      const a = corners[i]!;
      const b = corners[(i + 1) % corners.length]!;
      const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
      if (cross === 0) continue;
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  };
}
