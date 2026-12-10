import type { CardQuad } from './cardsOnGround.js';
import type { DecodedImage } from './normalizeDecodedImage.js';

/**
 * A page painted as one raster, a photo print with a white border laid askew on it: the photo, straight, without its border or what lies round
 * it. What tells the print is its border: a ring of white, nearly without colour, square to itself.
 *
 * On a dark ground (a board of green felt, strips of tape over the print's corners) the border is the white with the ground near it (white
 * within the photo, a shirt, has none); lines along the photo's edges that cream tape crosses are cut off. On a light ground (mottled paper,
 * a note and other prints beside it) the border is the white whiter than any of the paper, in bands, not specks; each side of it is the
 * densest line of that white, and one side may run off the raster (the print laid over the page's edge), cut along that edge. The cards found
 * by their outlines on plain paper are found otherwise (see `cardsOnGround.ts`).
 *
 * The border's pixels are gathered, the turn at which they fit the smallest box is the print's turn, and that box, with its border taken
 * off, is the photo. It is a print only when its border runs along the sides of the box (a frame, not a white patch).
 */

/** The raster is looked at with its long edge this many pixels. */
const WORK_LONG_EDGE = 500;
/** A pixel of the border: each channel this light at least, the channels within this of one another (white, not cream). */
const BORDER_MIN_CHANNEL = 200;
const BORDER_MAX_CHROMA = 20;
/** The ground is dark: the median luminance of the raster this much at most. */
const GROUND_MAX_LUMINANCE = 110;
/**
 * Or light: paper whose lightest channel is this at most over half of it, the border whiter than it, each channel this light at least and
 * the channels within this of one another, the border this share of the raster at most.
 */
const LIGHT_GROUND_MAX_CHANNEL = 240;
const LIGHT_BORDER_MIN_CHANNEL = 245;
const LIGHT_BORDER_MAX_CHROMA = 15;
const LIGHT_BORDER_MAX_SHARE = 0.05;
/** A pixel of that border has this many of the 25 round it (itself among them) white at least: a band, not a speck. */
const LIGHT_BORDER_MIN_NEIGHBOURS = 8;
/** Each side of that border is looked for in this share of the box on its side, and runs out to where its lines hold this share of the densest. */
const LIGHT_SIDE_SEARCH = 0.4;
const LIGHT_SIDE_OUTER_SHARE = 0.5;
/** A pixel is of the ground when it is within this of its colour (mean of the three channels); the border lies within this many pixels of it. */
const GROUND_TOLERANCE = 40;
const GROUND_REACH_PX = 6;
/** Pixels of the border this close to one another are one piece of it (bridging the tape over a corner; a sheet laid beside the print lies farther). */
const PIECE_JOIN_PX = 30;
/** The turn is looked for this many degrees either way at most, in steps of this many. */
const MAX_TILT_DEG = 20;
const TILT_STEP_DEG = 0.25;
/** The box of the border leaves out this share of its pixels at each end (specks of white on the ground, a highlight in the photo). */
const BOX_TRIM = 0.003;
/** The border runs along each side of the box for this share of it at least (tape covers a part). */
const SIDE_MIN_BORDER = 0.4;
/** A pixel of the border is on a side when it lies within this share of the box's short side from it. */
const SIDE_BAND = 0.06;
/** This share at least of the border's pixels lies along the sides (a frame, not a white patch). */
const FRAME_MIN_SHARE = 0.8;
/** The print covers this share of the raster at least, and at most. */
const PRINT_MIN_AREA = 0.04;
const PRINT_MAX_AREA = 0.7;
/**
 * Tape: a pixel this red at least, this much redder than blue (cream, not the photo's paper); a line along a side is crossed by it when this
 * share of it is tape, and lines are cut off a tenth of the photo at most on each side.
 */
const TAPE_MIN_RED = 170;
const TAPE_MIN_WARMTH = 25;
const TAPE_MIN_LINE_SHARE = 0.05;
const TAPE_MAX_CUT = 0.1;
/** The print is turned this many degrees at least (an upright one is a picture of the page found otherwise). */
const PRINT_MIN_TILT_DEG = 0.5;

export function findPrintOnGround(image: DecodedImage): CardQuad | null {
  const scale = Math.min(1, WORK_LONG_EDGE / Math.max(image.width, image.height));
  const W = Math.max(1, Math.round(image.width * scale));
  const H = Math.max(1, Math.round(image.height * scale));
  if (W < 64 || H < 64) return null;
  const rgb = new Float32Array(W * H * 3);
  const white = new Uint8Array(W * H);
  const lums: number[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const at = (Math.min(image.height - 1, Math.floor((y + 0.5) / scale)) * image.width + Math.min(image.width - 1, Math.floor((x + 0.5) / scale))) * 4;
      const r = image.rgba[at]!;
      const g = image.rgba[at + 1]!;
      const b = image.rgba[at + 2]!;
      if (image.rgba[at + 3]! < 128) return null;
      rgb.set([r, g, b], (y * W + x) * 3);
      lums.push(0.299 * r + 0.587 * g + 0.114 * b);
      if (Math.min(r, g, b) >= BORDER_MIN_CHANNEL && Math.max(r, g, b) - Math.min(r, g, b) <= BORDER_MAX_CHROMA) white[y * W + x] = 1;
    }
  }
  const sortedLums = [...lums].sort((a, b) => a - b);
  // The border's pixels and where they lie.
  const xs: number[] = [];
  const ys: number[] = [];
  if (sortedLums[sortedLums.length >> 1]! > GROUND_MAX_LUMINANCE) {
    // A light ground (paper, mottled): the border is whiter than any of it. The paper's lightest channel is well below white over most of
    // it, and the white is little of the raster (a page of white paper is all white).
    const mins: number[] = [];
    const whiter = new Uint8Array(W * H);
    let whiterCount = 0;
    for (let p = 0; p < W * H; p++) {
      const m = Math.min(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!);
      mins.push(m);
      if (m >= LIGHT_BORDER_MIN_CHANNEL && Math.max(rgb[p * 3]!, rgb[p * 3 + 1]!, rgb[p * 3 + 2]!) - m <= LIGHT_BORDER_MAX_CHROMA) {
        whiter[p] = 1;
        whiterCount++;
      }
    }
    mins.sort((a, b) => a - b);
    if (mins[mins.length >> 1]! > LIGHT_GROUND_MAX_CHANNEL || whiterCount > LIGHT_BORDER_MAX_SHARE * W * H) return null;
    // The border is a band of white; specks of white on the paper (a glint in its print) stand alone, left out.
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (!whiter[y * W + x]) continue;
        let near = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H) near += whiter[(y + dy) * W + x + dx]!;
        if (near >= LIGHT_BORDER_MIN_NEIGHBOURS) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    return printOfBorder(xs, ys, rgb, W, H, scale, true);
  }
  // The ground's colour: the median of the dark half of the raster.
  const dark: number[][] = [[], [], []];
  for (let p = 0; p < W * H; p++) if (lums[p]! <= sortedLums[sortedLums.length >> 1]!) for (let c = 0; c < 3; c++) dark[c]!.push(rgb[p * 3 + c]!);
  const ground = dark.map((v) => v.sort((a, b) => a - b)[v.length >> 1]!);
  const isGround = (p: number): boolean => (Math.abs(rgb[p * 3]! - ground[0]!) + Math.abs(rgb[p * 3 + 1]! - ground[1]!) + Math.abs(rgb[p * 3 + 2]! - ground[2]!)) / 3 <= GROUND_TOLERANCE;
  // The border's pixels: white ones with the ground near them (its outer edge); white within the photo (a shirt) has none.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!white[y * W + x]) continue;
      let near = false;
      for (let dy = -GROUND_REACH_PX; dy <= GROUND_REACH_PX && !near; dy++) {
        for (let dx = -GROUND_REACH_PX; dx <= GROUND_REACH_PX && !near; dx++) {
          const qx = x + dx;
          const qy = y + dy;
          if (qx >= 0 && qy >= 0 && qx < W && qy < H && isGround(qy * W + qx)) near = true;
        }
      }
      if (near) {
        xs.push(x);
        ys.push(y);
      }
    }
  }
  return printOfBorder(xs, ys, rgb, W, H, scale);
}

/** The print whose border's pixels (in the work raster, `scale` of the image) are these: the photo within it, straight. */
function printOfBorder(xs: number[], ys: number[], rgb: Float32Array, W: number, H: number, scale: number, light = false): CardQuad | null {
  // A piece of border by itself (a print, and a sheet of paper laid beside it on the ground): the largest that is a print wins.
  const fit = (xs: number[], ys: number[]): CardQuad | null => {
    const n = xs.length;
    if (n < 50) return null;
    // The box of the border turned by `deg`, its ends trimmed: in the frame turned back by that much.
    const boxAt = (deg: number) => {
      const t = (deg * Math.PI) / 180;
      const cos = Math.cos(t);
      const sin = Math.sin(t);
      const us = new Float64Array(n);
      const vs = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        us[i] = xs[i]! * cos + ys[i]! * sin;
        vs[i] = -xs[i]! * sin + ys[i]! * cos;
      }
      const su = Array.from(us).sort((a, b) => a - b);
      const sv = Array.from(vs).sort((a, b) => a - b);
      const k = Math.floor(BOX_TRIM * n);
      return { t, us, vs, u0: su[k]!, u1: su[n - 1 - k]!, v0: sv[k]!, v1: sv[n - 1 - k]! };
    };
    let best: ReturnType<typeof boxAt> | null = null;
    let bestDeg = 0;
    for (let deg = -MAX_TILT_DEG; deg <= MAX_TILT_DEG + 1e-9; deg += TILT_STEP_DEG) {
      const box = boxAt(deg);
      if (best === null || (box.u1 - box.u0) * (box.v1 - box.v0) < (best.u1 - best.u0) * (best.v1 - best.v0)) {
        best = box;
        bestDeg = deg;
      }
    }
    if (best === null || Math.abs(bestDeg) < PRINT_MIN_TILT_DEG) return null;
    const { t, us, vs } = best;
    let { u0, u1, v0, v1 } = best;
    // On a light ground, white of what else lies on the paper (a note's highlights) may stretch the box: each side is the densest line of
    // the border within the outer part of the box on that side, from where it starts outwards.
    if (light) {
      const sideAt = (values: Float64Array, from: number, to: number, outwards: 1 | -1): number => {
        const lo = Math.floor(Math.min(from, to));
        const count = new Float64Array(Math.ceil(Math.max(from, to)) - lo + 2);
        for (const value of values) if (value >= Math.min(from, to) && value <= Math.max(from, to)) count[Math.round(value) - lo]!++;
        let peak = 0;
        for (let i = 1; i < count.length; i++) if (count[i]! > count[peak]!) peak = i;
        while (peak + outwards >= 0 && peak + outwards < count.length && count[peak + outwards]! >= LIGHT_SIDE_OUTER_SHARE * count[peak]!) peak += outwards;
        return peak + lo;
      };
      const du = LIGHT_SIDE_SEARCH * (u1 - u0);
      const dv = LIGHT_SIDE_SEARCH * (v1 - v0);
      [u0, u1, v0, v1] = [sideAt(us, u0, u0 + du, -1), sideAt(us, u1 - du, u1, 1), sideAt(vs, v0, v0 + dv, -1), sideAt(vs, v1 - dv, v1, 1)];
    }
    const bw = u1 - u0;
    const bh = v1 - v0;
    if (bw * bh < PRINT_MIN_AREA * W * H || bw * bh > PRINT_MAX_AREA * W * H) return null;
    // The border along each side, and how thick it is there (the median depth of its pixels from the side).
    const band = SIDE_BAND * Math.min(bw, bh);
    const sides = [0, 0, 0, 0];
    const depth: number[][] = [[], [], [], []];
    const cellsPerSide = [Math.max(1, Math.round(bw)), Math.max(1, Math.round(bh)), Math.max(1, Math.round(bw)), Math.max(1, Math.round(bh))];
    const seen = cellsPerSide.map((c) => new Uint8Array(c));
    let onSides = 0;
    for (let i = 0; i < n; i++) {
      const u = us[i]!;
      const v = vs[i]!;
      if (u < u0 - 1 || u > u1 + 1 || v < v0 - 1 || v > v1 + 1) continue;
      const d = [v - v0, u1 - u, v1 - v, u - u0];
      let on = false;
      for (let s = 0; s < 4; s++) {
        if (d[s]! > band) continue;
        on = true;
        depth[s]!.push(d[s]!);
        const along = s % 2 === 0 ? u - u0 : v - v0;
        const cell = Math.min(cellsPerSide[s]! - 1, Math.max(0, Math.floor(along)));
        seen[s]![cell] = 1;
      }
      if (on) onSides++;
    }
    for (let s = 0; s < 4; s++) sides[s] = seen[s]!.reduce((a, b) => a + b, 0) / cellsPerSide[s]!;
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    // On a light ground, one side may run off the raster (a print laid over the page's edge): a side with no border, a corner of it beyond
    // the raster's edge, is cut along that edge, as far in as the edge comes.
    const xAt = (u: number, v: number): number => u * cos - v * sin;
    const yAt = (u: number, v: number): number => u * sin + v * cos;
    const off = (p: { x: number; y: number }): boolean => p.x < 1 || p.y < 1 || p.x > W - 2 || p.y > H - 2;
    let cut = -1;
    if (light) {
      const missing = [0, 1, 2, 3].filter((k) => sides[k]! < SIDE_MIN_BORDER);
      if (missing.length === 1) {
        const k = missing[0]!;
        const ends = [
          [u0, v0, u1, v0],
          [u1, v0, u1, v1],
          [u0, v1, u1, v1],
          [u0, v0, u0, v1],
        ][k]!;
        if (off({ x: xAt(ends[0]!, ends[1]!), y: yAt(ends[0]!, ends[1]!) }) || off({ x: xAt(ends[2]!, ends[3]!), y: yAt(ends[2]!, ends[3]!) })) cut = k;
      }
    }
    if (sides.some((v, k) => v < SIDE_MIN_BORDER && k !== cut) || onSides < FRAME_MIN_SHARE * n) return null;
    if (cut >= 0) {
      // Pull the side in until both its ends are within the raster.
      const inward = cut === 0 || cut === 3 ? 1 : -1;
      const ends = (): [number, number][] =>
        cut === 0 ? [[u0, v0], [u1, v0]] : cut === 1 ? [[u1, v0], [u1, v1]] : cut === 2 ? [[u0, v1], [u1, v1]] : [[u0, v0], [u0, v1]];
      for (let guard = 0; guard < Math.max(W, H) && ends().some(([u, v]) => off({ x: xAt(u, v), y: yAt(u, v) })); guard++) {
        if (cut === 0) v0 += inward;
        else if (cut === 1) u1 += inward;
        else if (cut === 2) v1 += inward;
        else u0 += inward;
      }
      if (u1 - u0 < SIDE_MIN_BORDER * bw || v1 - v0 < SIDE_MIN_BORDER * bh) return null;
    }
    // Taken in by the border's thickness (the photo within it), the deepest of the sides' medians, a pixel more.
    const inset = Math.max(...depth.map((d) => (d.length === 0 ? 0 : d.sort((a, b) => a - b)[d.length >> 1]!))) * 2 + 1;
    let a0 = u0 + inset;
    let a1 = u1 - inset;
    let b0 = v0 + inset;
    let b1 = v1 - inset;
    if (cut === 0) b0 = v0;
    else if (cut === 1) a1 = u1;
    else if (cut === 2) b1 = v1;
    else if (cut === 3) a0 = u0;
    if (a1 <= a0 || b1 <= b0) return null;
    // Strips of tape laid over the photo's edge (cream, warmer than its paper): the rows or columns along a side that they cross are cut
    // off, a tenth of the photo at most on each side.
    const tapeAt = (u: number, v: number): boolean => {
      const x = Math.round(u * cos - v * sin);
      const y = Math.round(u * sin + v * cos);
      if (x < 0 || y < 0 || x >= W || y >= H) return false;
      const p = (y * W + x) * 3;
      const r = rgb[p]!;
      const g = rgb[p + 1]!;
      const b = rgb[p + 2]!;
      return r >= TAPE_MIN_RED && r - b >= TAPE_MIN_WARMTH && g >= b;
    };
    const tapeShare = (fromU: number, toU: number, fromV: number, toV: number): number => {
      let hit = 0;
      let all = 0;
      for (let u = fromU; u <= toU; u += 1) for (let v = fromV; v <= toV; v += 1) { all++; if (tapeAt(u, v)) hit++; }
      return all === 0 ? 0 : hit / all;
    };
    // (Not on a light ground: there tape is no warmer than the paper's tone, and a warm photo would be taken for it.)
    const maxCutU = light ? 0 : TAPE_MAX_CUT * (a1 - a0);
    const maxCutV = light ? 0 : TAPE_MAX_CUT * (b1 - b0);
    const top0 = b0;
    while (b0 - top0 < maxCutV && tapeShare(a0, a1, b0, b0) >= TAPE_MIN_LINE_SHARE) b0++;
    const bottom0 = b1;
    while (bottom0 - b1 < maxCutV && tapeShare(a0, a1, b1, b1) >= TAPE_MIN_LINE_SHARE) b1--;
    const left0 = a0;
    while (a0 - left0 < maxCutU && tapeShare(a0, a0, b0, b1) >= TAPE_MIN_LINE_SHARE) a0++;
    const right0 = a1;
    while (right0 - a1 < maxCutU && tapeShare(a1, a1, b0, b1) >= TAPE_MIN_LINE_SHARE) a1--;
    const back = (u: number, v: number) => ({ x: (u * cos - v * sin) / scale, y: (u * sin + v * cos) / scale });
    return { corners: [back(a0, b0), back(a1, b0), back(a1, b1), back(a0, b1)] };
  };
  // The pieces: border pixels joined within a few pixels of one another.
  const index = new Int32Array(W * H).fill(-1);
  xs.forEach((x, i) => (index[ys[i]! * W + x] = i));
  const piece = new Int32Array(xs.length).fill(-1);
  const pieces: number[][] = [];
  for (let i = 0; i < xs.length; i++) {
    if (piece[i] !== -1) continue;
    const members = [i];
    piece[i] = pieces.length;
    for (let k = 0; k < members.length; k++) {
      const j = members[k]!;
      for (let dy = -PIECE_JOIN_PX; dy <= PIECE_JOIN_PX; dy++) {
        for (let dx = -PIECE_JOIN_PX; dx <= PIECE_JOIN_PX; dx++) {
          const qx = xs[j]! + dx;
          const qy = ys[j]! + dy;
          if (qx < 0 || qy < 0 || qx >= W || qy >= H) continue;
          const q = index[qy * W + qx]!;
          if (q === -1 || piece[q] !== -1) continue;
          piece[q] = pieces.length;
          members.push(q);
        }
      }
    }
    pieces.push(members);
  }
  // All the border at once first (a print whose border tape breaks into pieces); failing that, piece by piece.
  const whole = fit(xs, ys);
  if (whole !== null) return whole;
  let found: CardQuad | null = null;
  let foundArea = 0;
  for (const members of pieces.sort((p, q) => q.length - p.length)) {
    const quad = fit(members.map((i) => xs[i]!), members.map((i) => ys[i]!));
    if (quad === null) continue;
    const [p0, p1, , p3] = quad.corners;
    const area = Math.hypot(p1.x - p0.x, p1.y - p0.y) * Math.hypot(p3.x - p0.x, p3.y - p0.y);
    if (area > foundArea) {
      found = quad;
      foundArea = area;
    }
  }
  return found;
}

