import type { Rect } from '../geometry.js';
import type { DecodedImage } from './normalizeDecodedImage.js';

/**
 * [at the user's request, after the fix] Some publications export
 * EVERY page as ONE flat raster (background + illustration + everything),
 * with no separate PDF resource for the illustration itself — confirmed
 * directly on a real rulebook PDF (`buildInventory`: exactly ONE `ImageEntry` per such
 * page, bbox ~the whole MediaBox). `treatFullBleedAsContent` (classify.ts)
 * correctly reveals such an image as `content`, but the "whole canvas"
 * itself can be mostly empty margin/paper around a small illustration (e.g.
 * an NPC portrait in a corner) — this can't be separated from the PDF's
 * STRUCTURE (it's one resource, not two), so the only way is to analyze the
 * PIXELS of the already-decoded image.
 *
 * Deliberately EXPERIMENTAL and opt-in (`autoCropUniformMargins`, see
 * `buildImageExtraction.ts`) — this is a heuristic, not structure parsing: pages where the
 * illustration fills nearly the whole canvas (e.g. a ship cross-section
 * spread, p. 11 of a real rulebook PDF) are meant to deliberately NOT be cropped, because
 * their edges are already part of the content themselves (texture, frame),
 * not empty margin — the algorithm below is deliberately CONSERVATIVE
 * (prefers NOT cropping when uncertain) for exactly this reason.
 *
 * Algorithm: each row/column gets its own "boringness" coefficient (the
 * share of pixels within `COLOR_TOLERANCE` of its OWN average color — NOT of
 * a single global background color; this book's real frame is
 * MULTI-COLORED: a dark "leather" strip on the left, light "paper" in the
 * middle, a rounded "folded corner" — a single reference color from the
 * corner wouldn't match the paper elsewhere on the same edge). From each
 * edge we crop while the MOVING AVERAGE (`WINDOW_PX` neighboring
 * rows/columns) of this coefficient stays >= `WINDOW_COVERAGE_THRESHOLD`.
 *
 * [Calibrated on a real rulebook PDF, p. 25 — a key discovery] A single sharp
 * threshold (the earlier version, WITHOUT a window) failed on real data:
 * thin decorative strips touching the edge (a top ribbon with the title, a
 * bottom one with the page number, a folded corner) have their OWN, though
 * "boring", coloring, but with visible text/texture — their OWN coverage can
 * momentarily drop below the threshold (e.g. 0.23 exactly on a row with
 * letters), even though it's STILL decoration, not a genuine illustration.
 * A sharp threshold stopped cropping at the FIRST such dip, a dozen-odd
 * pixels from the edge — in practice almost nothing got cropped. A portrait
 * (genuine content), by contrast, produces hundreds of CONSECUTIVE
 * rows/columns with coverage close to zero — the window-averaged value tells
 * "a momentary dip in decoration" apart from "a long, moderately-low stretch
 * of genuine content" far more reliably than a single row/column on its own.
 */

export interface PixelBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Max deviation of an RGB channel from the row/column average for a pixel to
 * count as "the same boring color" — tolerates paper/texture noise, doesn't
 * tolerate an illustration edge. [Calibrated on a real rulebook PDF, p. 25] The
 * first attempt (18) was drastically too sharp for real "aged paper" with
 * visible grain/texture — measured directly: even purely decorative rows
 * (leather strip, blank paper) only reached 22-66% coverage at a tolerance
 * of 18-30, and only consistently reached >=92% at 45. Rows INSIDE the
 * portrait (genuine content) nonetheless stay CLEARLY lower (<=23% even at a
 * tolerance of 45) — the resolution margin is still large.
 */
const COLOR_TOLERANCE = 45;
/**
 * Window size (in rows/columns) averaging the "boringness" coefficient —
 * see the rationale in the file header. [Calibrated on p. 27/28 of a real rulebook PDF,
 * second iteration] The first attempt (80px) turned out to be TOO LARGE:
 * when genuine content (a portrait) starts soon after the end of a ribbon
 * (~140px of decoration), an 80px window starts "seeing" the upcoming
 * content far BEFORE the actual boundary — even a small (~15%) share of
 * content pixels (coverage ~0.03, near zero) in the window is enough to drag
 * the average below the threshold, stopping the crop several dozen pixels
 * too early (measured directly: p. 27/28 stopped at row 108 of 1759,
 * instead of reaching ~150-172, leaving readable ribbon text in frame). A
 * smaller window (30px) is TIGHTER around the current position — it needs
 * far less "buffer" of good rows to survive a momentary dip (letter glyphs),
 * BUT is also much less prone to being prematurely dragged down by a
 * distant, not-yet-dominant fragment of genuine content — it allows cropping
 * to within ~10-25px of the actual boundary instead of ~65-70px too early.
 */
const WINDOW_PX = 30;
/** Moving-average threshold — see the calibration at `WINDOW_PX`. Deliberately lower than the single-row `ROW_UNIFORM_COVERAGE` of the first (failed) version: averaging itself already filters out noise, no extra buffer is needed here. */
const WINDOW_COVERAGE_THRESHOLD = 0.75;
/**
 * Safety margin added back around the detected content, so as not to cut
 * off the illustration's edge flush.
 *
 * [Measured directly on a real report, p. 20 of a real rulebook PDF (`img_p19_1`)] The
 * original value (12) was UNCALIBRATED against real data (unlike
 * `COLOR_TOLERANCE`/`WINDOW_PX` above) — on this image `topTrim` (before
 * adding the margin) came out at y=134, and per-row coverage shows that the
 * actual edge of the book title ribbon (together with the
 * double line and text) ends around y=125 (the last row below the 0.75
 * threshold). A 12px margin pulled the boundary back to y=122 — STILL
 * INSIDE the ribbon — leaving a visible sliver of text in the exported
 * image (report: "I see text on the image"). Reduced to 4px: still guards
 * against cutting flush (the purpose of the comment above), but doesn't
 * pull the boundary back far enough to re-enter the already-correctly-
 * detected decoration.
 */
const PADDING_PX = 4;
/**
 * [discovered during implementation] MUST match `MIN_ABSOLUTE_PX` in
 * `finalize.ts` (deliberately NOT imported from there — `finalize.ts`
 * imports from `classify.ts`/`extract.ts`, not the other way around, to
 * avoid a cycle). Without this lower bound, a legitimately small (but
 * genuine) illustration after cropping (e.g. a small NPC portrait) could
 * fall below the threshold that `finalizeImages` uses to reject
 * ACCIDENTALLY small fragments as 'decoration' — exactly the mechanism
 * meant to guard against junk icons would accidentally reject the very
 * thing this flag was meant to reveal. Measured directly: a ~70x78px
 * portrait, after `PADDING_PX` alone, fell below 100px in width and reverted
 * to 'decoration'.
 */
const MIN_OUTPUT_SIZE_PX = 100;
/** If the detected content is less than this share of the total area, the whole image is probably "boring" (a detection bug or a genuinely blank page) — safer to crop NOTHING than to return a nonsensically small snippet. */
const MIN_KEPT_FRACTION = 0.02;
/** If the crop removed less than this share of the area, it's not worth it — the page is probably filled with content almost to the edge (e.g. a spread), NOT margin to remove. */
const MIN_TRIMMED_FRACTION = 0.01;

/**
 * Share of pixels along a line (row OR column — `indexOf(i)` supplies the
 * RGBA byte offset of the i-th pixel on this line, `count` is its length)
 * within `COLOR_TOLERANCE` of THAT line's OWN average color (0..1). Shared
 * implementation for `rowCoverage`/`colCoverage` — the only difference
 * between a row and a column is how the pixels are traversed.
 */
function coverageAlongLine(rgba: Uint8ClampedArray, count: number, indexOf: (i: number) => number): number {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < count; i++) {
    const idx = indexOf(i);
    r += rgba[idx]!;
    g += rgba[idx + 1]!;
    b += rgba[idx + 2]!;
  }
  const mr = r / count;
  const mg = g / count;
  const mb = b / count;
  let matches = 0;
  for (let i = 0; i < count; i++) {
    const idx = indexOf(i);
    if (Math.abs(rgba[idx]! - mr) <= COLOR_TOLERANCE && Math.abs(rgba[idx + 1]! - mg) <= COLOR_TOLERANCE && Math.abs(rgba[idx + 2]! - mb) <= COLOR_TOLERANCE) {
      matches++;
    }
  }
  return matches / count;
}

/** Share of pixels in row `y` within `COLOR_TOLERANCE` of that row's OWN average color (0..1). */
function rowCoverage(rgba: Uint8ClampedArray, width: number, y: number): number {
  return coverageAlongLine(rgba, width, (x) => (y * width + x) * 4);
}

/** Share of pixels in column `x` within `COLOR_TOLERANCE` of that column's OWN average color (0..1). */
function colCoverage(rgba: Uint8ClampedArray, width: number, height: number, x: number): number {
  return coverageAlongLine(rgba, height, (y) => (y * width + x) * 4);
}

/**
 * Number of leading elements of `coverages` that can be trimmed — steps
 * forward until the MOVING AVERAGE of a `windowSize` window starting at the
 * current position drops below `threshold` (see the file header). Called
 * ONCE normally (trimming from the start) and ONCE on the REVERSED array
 * (trimming from the end) — one mechanism instead of two symmetric copies.
 */
function countTrimmableFromStart(coverages: Float64Array, windowSize: number, threshold: number): number {
  const n = coverages.length;
  const w = Math.min(windowSize, n);
  if (w === 0) return 0;
  let sum = 0;
  for (let i = 0; i < w; i++) sum += coverages[i]!;
  let trimmed = 0;
  for (let i = 0; i + w <= n; i++) {
    if (sum / w < threshold) break;
    trimmed = i + 1;
    if (i + w < n) sum += coverages[i + w]! - coverages[i]!;
  }
  return trimmed;
}

function reverseArray(arr: Float64Array): Float64Array {
  const out = new Float64Array(arr.length);
  for (let i = 0; i < arr.length; i++) out[i] = arr[arr.length - 1 - i]!;
  return out;
}

/** Expands [lo,hi] symmetrically to at least `minSize` length, clamped to [0,totalSize-1]. */
function expandToMinSize(lo: number, hi: number, totalSize: number, minSize: number): [number, number] {
  const len = hi - lo + 1;
  if (len >= minSize) return [lo, hi];
  const growEach = Math.ceil((minSize - len) / 2);
  let newLo = lo - growEach;
  let newHi = hi + growEach;
  if (newLo < 0) {
    newHi += -newLo;
    newLo = 0;
  }
  if (newHi > totalSize - 1) {
    newLo -= newHi - (totalSize - 1);
    newHi = totalSize - 1;
  }
  return [Math.max(0, newLo), Math.min(totalSize - 1, newHi)];
}

/**
 * Detects the rectangle of "actual content" inside `image`, trimming boring
 * (uniform) margins from each edge. Returns `null` when cropping is NOT
 * warranted (see `MIN_KEPT_FRACTION`/`MIN_TRIMMED_FRACTION` above) — the
 * caller then uses the original image unchanged.
 */
export function detectContentBounds(image: DecodedImage): PixelBounds | null {
  const { width, height, rgba } = image;
  if (width < 8 || height < 8) return null;

  const rowCoverages = new Float64Array(height);
  for (let y = 0; y < height; y++) rowCoverages[y] = rowCoverage(rgba, width, y);
  const colCoverages = new Float64Array(width);
  for (let x = 0; x < width; x++) colCoverages[x] = colCoverage(rgba, width, height, x);

  const topTrim = countTrimmableFromStart(rowCoverages, WINDOW_PX, WINDOW_COVERAGE_THRESHOLD);
  const bottomTrim = countTrimmableFromStart(reverseArray(rowCoverages), WINDOW_PX, WINDOW_COVERAGE_THRESHOLD);
  const leftTrim = countTrimmableFromStart(colCoverages, WINDOW_PX, WINDOW_COVERAGE_THRESHOLD);
  const rightTrim = countTrimmableFromStart(reverseArray(colCoverages), WINDOW_PX, WINDOW_COVERAGE_THRESHOLD);

  let top = topTrim;
  let bottom = height - 1 - bottomTrim;
  let left = leftTrim;
  let right = width - 1 - rightTrim;

  // [safeguard] If trimming "ate" the entire dimension (nothing survived as
  // distinct content — the whole canvas uniform), do NOT apply
  // `expandToMinSize` below: stretching a degenerate point to
  // `MIN_OUTPUT_SIZE_PX` would "find" content where there REALLY is none.
  // Return `null` right away, before padding/expansion can mask this.
  if (top >= bottom || left >= right) return null;

  top = Math.max(0, top - PADDING_PX);
  left = Math.max(0, left - PADDING_PX);
  bottom = Math.min(height - 1, bottom + PADDING_PX);
  right = Math.min(width - 1, right + PADDING_PX);

  [top, bottom] = expandToMinSize(top, bottom, height, MIN_OUTPUT_SIZE_PX);
  [left, right] = expandToMinSize(left, right, width, MIN_OUTPUT_SIZE_PX);

  const w = right - left + 1;
  const h = bottom - top + 1;
  const totalArea = width * height;
  const keptFraction = (w * h) / totalArea;
  if (keptFraction < MIN_KEPT_FRACTION) return null;
  if (1 - keptFraction < MIN_TRIMMED_FRACTION) return null;

  return { x: left, y: top, width: w, height: h };
}

/** Cuts `bounds` out of `image` into a NEW RGBA buffer (does not modify `image` in place). */
export function cropDecodedImage(image: DecodedImage, bounds: PixelBounds): DecodedImage {
  const out = new Uint8ClampedArray(bounds.width * bounds.height * 4);
  for (let row = 0; row < bounds.height; row++) {
    const srcStart = ((bounds.y + row) * image.width + bounds.x) * 4;
    const destStart = row * bounds.width * 4;
    out.set(image.rgba.subarray(srcStart, srcStart + bounds.width * 4), destStart);
  }
  return { width: bounds.width, height: bounds.height, rgba: out };
}

/** A pixel this opaque at most is transparent (the empty margin of a cut-out, not its soft edge). */
const TRANSPARENT_MAX_ALPHA = 8;
/** Transparent margins are cut off when they take this share of the picture at least (a pixel's fringe is left alone). */
const TRANSPARENT_MARGIN_MIN_SHARE = 0.02;

/**
 * `image` without the rows and columns along its edges that are wholly transparent (a cut-out stored on a canvas larger
 * than itself: offered, it shows as a frame of nothing round the picture); `null` when they take less than
 * `TRANSPARENT_MARGIN_MIN_SHARE` of it, or when nothing of it is opaque.
 */
export function trimTransparentMargins(image: DecodedImage): DecodedImage | null {
  const { width, height, rgba } = image;
  const opaqueRow = (y: number): boolean => {
    for (let x = 0; x < width; x++) if (rgba[(y * width + x) * 4 + 3]! > TRANSPARENT_MAX_ALPHA) return true;
    return false;
  };
  let top = 0;
  while (top < height && !opaqueRow(top)) top++;
  if (top === height) return null;
  let bottom = height - 1;
  while (bottom > top && !opaqueRow(bottom)) bottom--;
  const opaqueColumn = (x: number): boolean => {
    for (let y = top; y <= bottom; y++) if (rgba[(y * width + x) * 4 + 3]! > TRANSPARENT_MAX_ALPHA) return true;
    return false;
  };
  let left = 0;
  while (left < width && !opaqueColumn(left)) left++;
  let right = width - 1;
  while (right > left && !opaqueColumn(right)) right--;
  const kept = (right - left + 1) * (bottom - top + 1);
  if (kept > (1 - TRANSPARENT_MARGIN_MIN_SHARE) * width * height) return null;
  return cropDecodedImage(image, { x: left, y: top, width: right - left + 1, height: bottom - top + 1 });
}

/** A pixel this dark at most (luminance) belongs to a dark surround. */
const SURROUND_MAX_LUMINANCE = 90;
/** A line along an edge is part of the surround when this share of it is dark at least (a mark printed on the ground takes some). */
const SURROUND_LINE_DARK_SHARE = 0.75;
/** The lines past the surround are the paper when this share of them is dark at most. */
const PAPER_LINE_MAX_DARK_SHARE = 0.2;
/** ...and their mean luminance this at least: light paper, not a picture merely past the dark threshold. */
const PAPER_MIN_LUMINANCE = 115;
/** The wholly dark lines along an edge take this share of the picture's depth there at least (a hairline is not a surround)... */
const SURROUND_MIN_DEPTH_SHARE = 0.008;
/** ...and the surround, to the paper, this share at most (a dark sky at the top of a picture goes deeper). */
const SURROUND_MAX_DEPTH_SHARE = 0.06;
/** From the last wholly dark line to the paper is this share of the depth at most: the edge of a sheet, not a picture growing lighter. */
const SURROUND_EDGE_MAX_SPAN_SHARE = 0.02;
/**
 * A render of the page's region may show a hairline of white past the page's edge (a raster placed a little past the page), its last
 * line blended into the ground: lines along the edge lighter than the surround, this share of the depth at most, are passed over first.
 */
const PAST_PAGE_MAX_DEPTH_SHARE = 0.01;
/** A surround runs along this many sides at least (one dark band is a part of the picture, not what it lies on). */
const SURROUND_MIN_SIDES = 2;

/**
 * `image` without the dark surround round the sheet it shows: a page painted as a sheet of paper lying on a dark ground (a leather
 * folder, a desk), the ground showing as a dark band along two sides or more that ends at the sheet's edge. `null` when there is none.
 */
export function trimDarkSurround(image: DecodedImage): DecodedImage | null {
  const sheet = darkSurroundBounds(image);
  return sheet === null ? null : cropDecodedImage(image, sheet);
}

/** The bounds of the sheet within the dark surround round it (see `trimDarkSurround`); `null` when there is none. */
export function darkSurroundBounds(image: DecodedImage): PixelBounds | null {
  const { width, height, rgba } = image;
  const luminance = (x: number, y: number): number => {
    const at = (y * width + x) * 4;
    return 0.3 * rgba[at]! + 0.59 * rgba[at + 1]! + 0.11 * rgba[at + 2]!;
  };
  const dark = (x: number, y: number): boolean => luminance(x, y) <= SURROUND_MAX_LUMINANCE && rgba[(y * width + x) * 4 + 3]! > TRANSPARENT_MAX_ALPHA;
  const rowLightness = (y: number): number => {
    let sum = 0;
    for (let x = 0; x < width; x++) sum += luminance(x, y);
    return sum / width;
  };
  const columnLightness = (x: number): number => {
    let sum = 0;
    for (let y = 0; y < height; y++) sum += luminance(x, y);
    return sum / height;
  };
  const rowShare = (y: number): number => {
    let n = 0;
    for (let x = 0; x < width; x++) if (dark(x, y)) n++;
    return n / width;
  };
  const columnShare = (x: number): number => {
    let n = 0;
    for (let y = 0; y < height; y++) if (dark(x, y)) n++;
    return n / height;
  };
  /**
   * How deep the surround goes along one side: `paper` where the sheet's light paper starts, `edge` where the dark band gives way
   * to the least dark line after it (the sheet's edge where the picture on it runs dark to it); 0 for both when there is no band.
   */
  const depthOf = (depth: number, shareAt: (i: number) => number, lightnessAt: (i: number) => number): { paper: number; edge: number } => {
    const none = { paper: 0, edge: 0 };
    const maxDepth = Math.floor(depth * SURROUND_MAX_DEPTH_SHARE);
    let i = 0;
    while (i < depth * PAST_PAGE_MAX_DEPTH_SHARE && lightnessAt(i) > SURROUND_MAX_LUMINANCE) i++;
    const start = i;
    while (i < maxDepth && shareAt(i) >= SURROUND_LINE_DARK_SHARE) i++;
    if (i - start < depth * SURROUND_MIN_DEPTH_SHARE || i >= maxDepth) return none;
    const lastDark = i;
    const spanEnd = Math.min(maxDepth, lastDark + Math.ceil(depth * SURROUND_EDGE_MAX_SPAN_SHARE));
    let edge = lastDark;
    let least = Infinity;
    for (let at = lastDark; at < spanEnd; at++) {
      const share = shareAt(at);
      if (share < least) {
        least = share;
        edge = at;
      }
      if (share <= PAPER_LINE_MAX_DARK_SHARE) return { paper: lightnessAt(at) >= PAPER_MIN_LUMINANCE ? at : 0, edge: at };
    }
    return { paper: 0, edge };
  };
  const sides = [
    depthOf(height, rowShare, rowLightness),
    depthOf(height, (i) => rowShare(height - 1 - i), (i) => rowLightness(height - 1 - i)),
    depthOf(width, columnShare, columnLightness),
    depthOf(width, (i) => columnShare(width - 1 - i), (i) => columnLightness(width - 1 - i)),
  ];
  // The surround is told by the paper past it along two sides; along the others, a dark band of the same kind is cut at its edge.
  if (sides.filter((side) => side.paper > 0).length < SURROUND_MIN_SIDES) return null;
  const [top, bottom, left, right] = sides.map((side) => side.edge) as [number, number, number, number];
  return { x: left, y: top, width: width - left - right, height: height - top - bottom };
}

/** A picture laid over this share at least of a side of another, from that side's edge, covers that side. */
const COVERED_SIDE_MIN_SPAN = 0.9;
/** A line of a picture is blank when light (mean luminance) and plain (luminance spread) at most so, its outermost share at each end left out (a print's frame). */
const COVERED_BLANK_MIN_MEAN = 200;
const COVERED_BLANK_MAX_STDDEV = 15;
const COVERED_LINE_END_SHARE = 0.05;
/** The blank lines from the covered edge inwards make this share of the covered part at least, and what is left this share of the picture. */
const COVERED_MIN_BLANK_SHARE = 0.5;
const COVERED_MIN_KEPT = 0.3;

/**
 * A photo print whose blank part the page covers with another picture laid over it (two prints, one over the lower half of the other, which is
 * white there): `image` (the picture as the page shows it over `box`, y up) without that part. `covers` are the boxes of the pictures painted
 * over it. On a side that one of them covers all along, the lines of the picture from that edge inwards that are blank are cut off, when they
 * make most of the covered part. `null` when no side is so cut.
 */
export function withoutBlankUnderCover(image: DecodedImage, box: Rect, covers: readonly Rect[]): DecodedImage | null {
  const bw = box.maxX - box.minX;
  const bh = box.maxY - box.minY;
  if (bw <= 0 || bh <= 0) return null;
  const { width: W, height: H, rgba } = image;
  // Whether the row (or column) `i` is blank.
  const blank = (horizontal: boolean, i: number): boolean => {
    const len = horizontal ? W : H;
    const from = Math.floor(COVERED_LINE_END_SHARE * len);
    let n = 0;
    let sum = 0;
    let sumSq = 0;
    for (let a = from; a < len - from; a++) {
      const at = ((horizontal ? i * W + a : a * W + i) * 4);
      if (rgba[at + 3]! < 128) continue;
      const l = 0.299 * rgba[at]! + 0.587 * rgba[at + 1]! + 0.114 * rgba[at + 2]!;
      n++;
      sum += l;
      sumSq += l * l;
    }
    if (n === 0) return true;
    const mean = sum / n;
    return mean >= COVERED_BLANK_MIN_MEAN && Math.sqrt(Math.max(0, sumSq / n - mean * mean)) <= COVERED_BLANK_MAX_STDDEV;
  };
  // From the covered edge inwards, the blank lines (the outermost few, a print's frame, passed over): where the picture's own content begins.
  const blankTo = (horizontal: boolean, edge: number, dir: 1 | -1, covered: number): number | null => {
    const skip = Math.floor(COVERED_LINE_END_SHARE * covered);
    let i = edge + dir * skip;
    while (dir === 1 ? i < edge + covered : i > edge - covered) {
      if (!blank(horizontal, i)) break;
      i += dir;
    }
    return Math.abs(i - edge) >= COVERED_MIN_BLANK_SHARE * covered ? i : null;
  };
  const keep = { x0: 0, y0: 0, x1: W, y1: H };
  for (const c of covers) {
    const spanX = (Math.min(c.maxX, box.maxX) - Math.max(c.minX, box.minX)) / bw;
    const spanY = (Math.min(c.maxY, box.maxY) - Math.max(c.minY, box.minY)) / bh;
    // Over the bottom (page y up: from minY), the top, the left or the right, across that side all the way.
    if (spanX >= COVERED_SIDE_MIN_SPAN && c.minY <= box.minY && c.maxY > box.minY && c.maxY < box.maxY) {
      const to = blankTo(true, H - 1, -1, Math.round(((c.maxY - box.minY) / bh) * H));
      if (to !== null) keep.y1 = Math.min(keep.y1, to + 1);
    }
    if (spanX >= COVERED_SIDE_MIN_SPAN && c.maxY >= box.maxY && c.minY < box.maxY && c.minY > box.minY) {
      const to = blankTo(true, 0, 1, Math.round(((box.maxY - c.minY) / bh) * H));
      if (to !== null) keep.y0 = Math.max(keep.y0, to);
    }
    if (spanY >= COVERED_SIDE_MIN_SPAN && c.minX <= box.minX && c.maxX > box.minX && c.maxX < box.maxX) {
      const to = blankTo(false, 0, 1, Math.round(((c.maxX - box.minX) / bw) * W));
      if (to !== null) keep.x0 = Math.max(keep.x0, to);
    }
    if (spanY >= COVERED_SIDE_MIN_SPAN && c.maxX >= box.maxX && c.minX < box.maxX && c.minX > box.minX) {
      const to = blankTo(false, W - 1, -1, Math.round(((box.maxX - c.minX) / bw) * W));
      if (to !== null) keep.x1 = Math.min(keep.x1, to + 1);
    }
  }
  if (keep.x0 === 0 && keep.y0 === 0 && keep.x1 === W && keep.y1 === H) return null;
  if (keep.x1 <= keep.x0 || keep.y1 <= keep.y0 || (keep.x1 - keep.x0) * (keep.y1 - keep.y0) < COVERED_MIN_KEPT * W * H) return null;
  return cropDecodedImage(image, { x: keep.x0, y: keep.y0, width: keep.x1 - keep.x0, height: keep.y1 - keep.y0 });
}

/** A pixel of a chapter's title band is black: below this luminance. */
export const TITLE_BAND_MAX_LUMINANCE = 30;
/** A row of the band is this share black at least. */
export const TITLE_BAND_ROW_MIN_BLACK = 0.7;
/** The title lies in this lower share of the picture at most, and the picture keeps this share of its height at least. */
export const TITLE_BAND_MAX_DEPTH = 0.45;
/** Within the band, rows that are not black (the thin rules and the emblem over the title) run for this share of the picture's height at most. */
export const TITLE_BAND_MAX_GAP = 0.02;
/** A row of the band's flat core (the solid fill the title is set on) is this share black at least... */
export const TITLE_BAND_FLAT_MIN_BLACK = 0.98;
/** ...and its luminance spreads this much at most (a dark picture's foot, black too, keeps its texture). */
export const TITLE_BAND_FLAT_MAX_SPREAD = 4;
/** The band ends in a torn edge on the paper: the picture's last row is this share paper at least (light, or see-through)... */
export const TITLE_BAND_FOOT_MIN_PAPER = 0.8;
/** ...a pixel being paper from this luminance. */
export const TITLE_BAND_PAPER_MIN_LUMINANCE = 150;

/**
 * `image` without the black band of a chapter's title at its foot (an opening picture over the band the title is set on, its torn edge on the
 * paper below): the rows from the top of the band down, the band found from the title's rows (`titleTop`, `titleBottom`, from the top of the
 * image) up to the last row that is mostly black. `null` when the title does not lie on such a band in the lower part of the picture.
 */
export function withoutTitleBandAtFoot(image: DecodedImage, titleTop: number, titleBottom: number): DecodedImage | null {
  const { width: W, height: H, rgba } = image;
  if (titleTop < (1 - TITLE_BAND_MAX_DEPTH) * H || titleBottom <= titleTop || titleTop >= H) return null;
  // A dark picture running to its foot (a spread's night scene with a title over it) is no band on the paper.
  let paper = 0;
  for (let x = 0; x < W; x++) {
    const i = ((H - 1) * W + x) * 4;
    if (rgba[i + 3]! < 128 || 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]! >= TITLE_BAND_PAPER_MIN_LUMINANCE) paper++;
  }
  if (paper < TITLE_BAND_FOOT_MIN_PAPER * W) return null;
  const rowStats = (y: number): { black: number; spread: number } => {
    let black = 0;
    let sum = 0;
    let sumSq = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const luminance = 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
      if (rgba[i + 3]! >= 128 && luminance < TITLE_BAND_MAX_LUMINANCE) black++;
      sum += luminance;
      sumSq += luminance * luminance;
    }
    const mean = sum / W;
    return { black: black / W, spread: Math.sqrt(Math.max(0, sumSq / W - mean * mean)) };
  };
  const flatRow = (y: number): boolean => {
    const { black, spread } = rowStats(y);
    return black >= TITLE_BAND_FLAT_MIN_BLACK && spread <= TITLE_BAND_FLAT_MAX_SPREAD;
  };
  // The title is set on the band's solid fill: going up from it the rows are flat black, but for the thin rules and the emblem over the title
  // (a gap of a few rows).
  const maxGap = Math.max(3, Math.round(TITLE_BAND_MAX_GAP * H));
  let top = -1;
  let gap = 0;
  for (let y = Math.floor(titleTop) - 1; y >= 0 && gap <= maxGap; y--) {
    if (flatRow(y)) {
      top = y;
      gap = 0;
    } else gap++;
  }
  if (top < 0 || Math.floor(titleTop) - top < maxGap) return null;
  // Over the fill the picture fades into the band: rows still mostly black belong to it.
  while (top > 0 && rowStats(top - 1).black >= TITLE_BAND_ROW_MIN_BLACK) top--;
  if (top < (1 - TITLE_BAND_MAX_DEPTH) * H * 0.5) return null;
  return cropDecodedImage(image, { x: 0, y: 0, width: W, height: top });
}
