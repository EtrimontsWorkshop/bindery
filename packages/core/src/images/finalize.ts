import { EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD, type ImageClassification } from './classify.js';
import type { ExtractSource } from './extract.js';
import type { GridDetectionResult } from './detectGrid.js';
import type { DecodedImage } from './normalizeDecodedImage.js';
import type { Rect } from '../geometry.js';
import type { ImageEntry } from '../inventory/imageRegistry.js';
import type { Diagnostic } from '../text/types.js';

/**
 * Deduplication and target classification. Only AFTER decoding is `contentHash` available — we
 * use it to (1) close correlation beyond what positional correlation caught, (2) deduplicate the
 * final list, (3) the `scene`/`handout`/`portrait` heuristics (defaults — profiles override
 * them).
 *
 * `crypto.subtle` (Web Crypto) is used deliberately instead of `node:crypto` — a web-platform
 * standard ALSO available in Node (>=20), so it works identically in the browser and in tests
 * (the same pattern as `OffscreenCanvas`).
 *
 * This function DELIBERATELY does not accept a raw `DecodedImage` (48MB for a 4000x3000 image) —
 * only an already-computed `contentHash` + dimensions + an arbitrary "payload" (typically
 * already-encoded WebP/PNG bytes, far smaller). The orchestrator computes the hash and encodes
 * EVERY image separately, immediately after decode, and frees the raw pixels BEFORE moving to
 * the next one — only THEN (once all raw buffers no longer exist) does it call `finalizeImages`
 * on the lightweight metadata list. Without this separation (computing the hash INSIDE
 * finalize, on the whole list at once) ALL of the document's decoded images would have to be
 * kept in memory simultaneously — exactly what the memory budget forbids (a 1.2 GB RAM budget:
 * twenty such images at once is 1 GB).
 */

export type ImageTargetKind = 'scene' | 'handout' | 'portrait' | 'unknown';

/**
 * Absolute size below which an image is SUSPECTED of being too small to be
 * useful content — a value taken from a reference spec ("reject
 * intrinsicWidth < 100 || intrinsicHeight < 100"), NEVER verified against
 * real material. Checked HERE (after decode), not in `classify.ts` — see the
 * comment there for why (pdf.js doesn't reveal intrinsicWidth/Height before
 * resolving the object).
 *
 * The
 * reclassification below used to land DIRECTLY in `decoration`, OVERRIDING
 * even the STRONGEST `content` signal (e.g. `Z1-large-relative-area`,
 * confidence 0.9) — with no calibration evidence and no chance for review.
 * A genuine small portrait/icon (e.g. 95x95px) would silently end up in
 * decoration, exactly the same bug pattern as
 * `EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD` (see `classify.ts`) — unlike
 * the "flat texture" reclassification below (`FLAT_TEXTURE_STDDEV_THRESHOLD`),
 * which operates EXCLUSIVELY on an already-weak `content` signal
 * (`confidence < FLAT_TEXTURE_RECLASSIFY_MAX_CONFIDENCE`), this rule had NO
 * such safeguard at all. Fix: it now lands in `undecided` (visible in the
 * review screen, with a `Diagnostic` `IMAGE_TOO_SMALL_UNDECIDED` in
 * `buildImageExtraction.ts`), not `decoration`.
 */
const MIN_ABSOLUTE_PX = 100;
/** Confidence for the "too small" -> `undecided` reclassification — the same level as other single, not-confirmed-by-a-second-signal signals (see `Z13-extreme-aspect-ratio-undecided` in `classify.ts`), NOT `RECLASSIFIED_CONFIDENCE` (0.9) used by the actual hard reclassifications below. */
const TOO_SMALL_UNDECIDED_CONFIDENCE = 0.4;

/**
 * Relative area (and even bbox aspect ratio) do NOT
 * reliably distinguish a genuine illustration from a FLAT BACKGROUND TEXTURE
 * (e.g. a uniform "paper"/"parchment" used as decorative page background) —
 * observed directly on a real rulebook AFTER deploying
 * `MEDIUM_AREA_NO_EVIDENCE_THRESHOLD` in `classify.ts`: two flat background
 * textures (area 0.193 and 0.279 of the page — WITHIN the genuine-content
 * range of 0.116-0.257) were falsely classified as `content`. The standard
 * deviation of pixel luminance AFTER decode distinguishes them
 * unambiguously: measured textures = 2.33 and 13.16, genuine content (6
 * images) = 40.75-81.20 — a clean gap. This signal needs ALREADY-decoded
 * pixels (like `MIN_ABSOLUTE_PX` above), so it's computed by the CALLER
 * (the orchestrator, `buildImageExtraction.ts`) and passed in as a ready
 * number — `finalize.ts` doesn't hold a raw `DecodedImage` (see the comment
 * about the memory budget).
 */
// Lowered from 20: a map of a land in muted colours (terrain under a wash of tan) measured 19.8, still far above the textures.
const FLAT_TEXTURE_STDDEV_THRESHOLD = 16;

/**
 * The "flat texture" reclassification below
 * only applies to entries with a WEAK `content` signal — exactly as it was
 * calibrated (both cases in the `FLAT_TEXTURE_STDDEV_THRESHOLD` comment are
 * `Z2-moderate-area-no-mask-evidence`, confidence 0.5). Observed directly on
 * a real quick-start PDF: a
 * black-line-on-white-background drawn map (an investigator's map,
 * `Z1-large-relative-area`, confidence 0.9 — a STRONG, unambiguous
 * geometric signal) has a low luminance standard deviation for EXACTLY THE
 * SAME reason as a flat parchment texture (a dominant light background, a
 * sparse dark line) — the reclassification unconditionally overrode a
 * strong signal with a weak, single-signal pixel heuristic, losing an
 * actual handout. Threshold = the same "content below this threshold starts
 * unchecked in the review screen" boundary used elsewhere in this file (see
 * `ClassifiedImage.confidence` in `classify.ts`) — not a new, independent
 * value.
 */
const FLAT_TEXTURE_RECLASSIFY_MAX_CONFIDENCE = 0.6;

/**
 * [User request] A SINGLE-COLOR image (e.g. a blank white rectangle, with at
 * most tiny deviations from it — anti-aliasing, compression noise) is never
 * useful content, so it is hidden from the auto-detected image list. This is
 * NOT the "flat texture" heuristic above (`FLAT_TEXTURE_STDDEV_THRESHOLD`,
 * a luminance spread that a line-art map on a white page also has): it asks
 * how many pixels are within `UNIFORM_COLOR_TOLERANCE` (per channel, out of
 * 255) of the image's average color. A sparse line map has a few percent of
 * ink pixels far from white, so it stays well below the fraction required
 * here; a truly blank image is at ~100%. Anything hidden this way can still
 * be recovered with "Select & cut" on the page preview.
 */
const UNIFORM_COLOR_TOLERANCE = 12;
const UNIFORM_COLOR_MIN_FRACTION = 0.995;

/**
 * SMOOTH BACKGROUND images — a paper/parchment texture or a
 * page-background wash: a soft vignette with only faint blotches, no edges,
 * no lines, no shapes. Not single-colored (so `UNIFORM_COLOR_*` misses it: a
 * vignette spreads the color) and with too high a luminance spread for
 * `FLAT_TEXTURE_STDDEV_THRESHOLD`, which also only ever touched weak
 * `content` (never `undecided`) and sat close to its limit on real material
 * (17.5 measured against the threshold 20).
 *
 * Two gradient measures on the decoded pixels (composited over white, so
 * artwork drawn in the alpha channel — pencil sketches — still counts):
 * - COARSE: the image reduced to ~256 blocks on its long side, mean absolute
 *   difference of neighboring blocks' luminance. Averaging blocks removes
 *   compression noise, so it doesn't depend on how noisy the source JPEG is.
 * - FINE: mean absolute luminance difference of neighboring pixels.
 * Measured on all 58 images extracted from a real published adventure PDF:
 * the 15 paper/background images have coarse
 * 1.24-2.40 and fine 0.51-1.03; every genuine illustration (portraits, maps,
 * monsters, a faint pencil sketch on an alpha channel) has coarse >= 4.34
 * (fine >= 1.22). An image is hidden only when BOTH are below their
 * thresholds (about the midpoint of the gap in coarse, 1.5x the highest
 * background in fine), so a real image would have to be smooth at both scales
 * at once.
 */
const SMOOTH_BACKGROUND_COARSE_MAX = 3.2;
const SMOOTH_BACKGROUND_FINE_MAX = 1.5;
/**
 * A painted portrait or a night scene is as smooth as a paper background at both scales (measured on a real starter set:
 * the dark painted portraits have coarse 2.14-2.80 and fine 0.99-1.39, inside the range of the backgrounds), but it has a figure:
 * its luminance spread over the visible pixels is 34-56, the washes and panels of the same book are 20-22. A smooth image
 * with a spread this high is a picture.
 */
const SMOOTH_BACKGROUND_MAX_STDDEV = 30;
/**
 * A dark picture that is smooth and monochrome (a figure in red light, a room lit by one lamp, a smoky street) is as smooth as a wash
 * at both scales, because its gradients are small in absolute terms, and has a spread of 17-27. Measured on a real rulebook and a
 * starter set: seven such pictures, among them a page-wide illustration and portraits, had a mean luminance of 40-63 and a spread
 * of 17.7-26.6, while the washes and sheets that the rule exists for are light (mean 207-254), or flat (spread below 15). A dark smooth
 * image that is not flat is a picture.
 */
const SMOOTH_BACKGROUND_DARK_MEAN_MAX = 100;
const SMOOTH_BACKGROUND_DARK_PICTURE_MIN_STDDEV = 15;
/**
 * A further case of the same kind, on the coarse gradient alone (paper grain raises the FINE
 * gradient to 1.7-3.4, which is why the rule above misses it). Measured on a real rulebook:
 * - A page-sized image that is still undecided (`maxRelativeArea >= 0.9`) and smooth at the coarse scale
 *   (< 3.2) is a sheet of paper: the six such images have coarse 1.86-1.97 and fine 2.9-3.4, while the
 *   page-sized illustrations (the cover, a full-page picture) have coarse >= 4.36 (7.2 and 7.9 for those two).
 *   The fine limit only keeps out a grainy, high-contrast picture.
 */
const LARGE_SMOOTH_MIN_AREA = 0.9;
const LARGE_SMOOTH_COARSE_MAX = 3.2;
const LARGE_SMOOTH_FINE_MAX = 4.0;
/**
 * A page-sized night scene is as smooth as a sheet of paper at the coarse scale, but it has a subject: the two halves of a
 * misty town across a spread measure coarse 3.34 and 2.34, and a luminance spread over the visible pixels of 41.9 and 33.7,
 * while the sheets of paper and the washes of the books measured are 20-22. A smooth page-sized image with a spread this
 * high is a picture (the same limit as for a smooth background).
 */
const LARGE_SMOOTH_MAX_STDDEV = 30;
/**
 * The exception above is for scenes, not for a white page with a few dark shapes on it: a sheet that is light over its visible
 * pixels (a decorative blot, a stamp on paper) has a high spread only because of those shapes. Measured on a real rulebook: the
 * eight such sheets have a mean luminance of 235-246 and 90%-94% white pixels; the pictures the exception is for, 18-149.
 */
const LARGE_SMOOTH_LIGHT_MEAN_LUMINANCE = 200;
/**
 * SPARSE PROPS — a paperclip, a pin, a scrap: a small cut-out whose pixels are mostly transparent. Measured on
 * a real rulebook: the five paperclips have 10%-17% opaque pixels (alpha above 16); every small picture that
 * is worth importing — an emblem, a skull — is opaque everywhere, and the sparse images that are not small
 * (smoke, a splatter, dice) are 13%-24% opaque but cover 12%-37% of the page.
 */
const SPARSE_PROP_MAX_OPAQUE_FRACTION = 0.3;
const SPARSE_PROP_MAX_AREA = 0.05;
/**
 * DRAWN OBJECTS — a sword, a spear, a bow cut out on a transparent ground: as long and narrow, or as sparse, as a divider or a paperclip, but painted in
 * strong contrast (the luminance spread of the visible pixels is 64 or more: measured 65-88 on five weapons of two books, against 20-33 for the pale
 * dividers of another and 38-61 for the paperclips and scraps of four more). A divider is opaque from edge to edge or pale; an object has gaps in it.
 */
const DRAWN_OBJECT_MIN_STDDEV = 64;
const DRAWN_OBJECT_MAX_OPAQUE_FRACTION = 0.8;
/**
 * A page of drawn objects (a rack of weapons, a row of tools, a page of item cards): one with at least `DRAWN_OBJECT_RACK_MIN_COUNT` drawn objects painted in
 * strong contrast, or with at least `OBJECT_PAGE_MIN_COUNT` cut-out pictures of at least `OBJECT_PAGE_MIN_AREA` of the page whose contrast is `OBJECT_PAGE_MIN_STDDEV`
 * or more. The pictures beside them that are cut out the same way (a staff of wrapped wood, a bow strung with one thin line, a roll of tape, a pistol: measured 54, 63, 52 and 28,
 * against 77 for the spears beside them) are drawn objects too, not dividers or paperclips. Measured on 31 PDFs, the pages with three such cut-outs are two
 * pages of objects; the pages with one or two are paperclips and scraps.
 */
const DRAWN_OBJECT_RACK_MIN_COUNT = 2;
const DRAWN_OBJECT_RACK_MIN_STDDEV = 50;
/** On a page of cut-out objects (not merely of two drawn ones) the pictures beside them are objects at a lower contrast still. */
const OBJECT_PAGE_SIBLING_MIN_STDDEV = 20;
const OBJECT_PAGE_MIN_STDDEV = 30;
const OBJECT_PAGE_MIN_COUNT = 3;
const OBJECT_PAGE_MIN_AREA = 0.025;
/**
 * A picture with next to no visible pixels, whatever its size: a glow, a spark or a wisp of smoke painted as a separate layer over
 * an illustration, in a raster of the illustration's size. Measured on 18 real books: the two such layers have 0.4% and 0.8% opaque
 * pixels; the sparsest picture of every other book has 3.1%.
 */
const NEARLY_EMPTY_MAX_OPAQUE_FRACTION = 0.02;
/**
 * LIGHT PAPER SHEETS — a torn scrap or a sheet of paper under a handout, whose content (a crest, a note) is drawn
 * on it as vector graphics: an opaque, light, smooth texture. Measured on a real quick-start set: the two scraps are
 * opaque everywhere, mean luminance 212, luminance spread 16, gradients 3.5-3.8; the scraps under the text of a second
 * book are 80%-95% opaque (torn edges), mean luminance 177, spread 9-13, gradients 2.5-3.4. The dark illustrations of
 * other books that are as smooth (portraits, night scenes) have a mean luminance of 48-88, and no other undecided
 * picture of six books is light, opaque and flat. Luminance is taken over the visible pixels only. Only for an image nobody classified: a map drawn in black lines on a white
 * sheet is judged by the earlier signals.
 */
const PAPER_SHEET_MIN_OPAQUE_FRACTION = 0.8;
const PAPER_SHEET_MIN_MEAN_LUMINANCE = 150;
const PAPER_SHEET_MAX_STDDEV = 20;
const PAPER_SHEET_MAX_GRADIENT = 4.2;
/**
 * BLACK SHAPES — a torn black edge, a shadow, a smear of ink: a raster whose visible pixels are all black. Measured on
 * a real rulebook: the 14 black strips along the page edges have 46%-75% visible pixels, all of them black; the
 * cut-out pictures of five books are never black at 98% of their visible pixels.
 */
/**
 * NIGHT SCENES — a picture over the whole page, painted almost black (a town at night, a figure against the dark): as smooth as
 * a sheet of paper, mostly dark pixels, and of a spread below that of the dark pictures above, yet a picture. Measured on a real
 * rulebook: the 13 such pages have a mean luminance of 7-59 and a luminance spread of 7.2-29 over a page that is one colour at 18%-82%;
 * the black backgrounds of the same book, flat black (spread 0.5-0.9, one colour at 97%-98%). Such a page is none of a smooth
 * background, a smooth sheet or a black shape. Not so a dark page background of the same tones whose middle is even (see
 * `computeCentreDetail`): the night scenes measure 5.9-23 in their middle; the dark vignettes, a starry sky and a frame of tentacles
 * round a blank middle of four other books, 1.0-3.1; a grey mist laid under a page's text is light (a mean of 94).
 */
export const NIGHT_SCENE_MIN_AREA = 0.9;
const NIGHT_SCENE_MAX_MEAN_LUMINANCE = 75;
const NIGHT_SCENE_MIN_CENTRE_DETAIL = 4.5;
const NIGHT_SCENE_MIN_STDDEV = 5;
const BLACK_SHAPE_MIN_OPAQUE_FRACTION = 0.3;
const BLACK_SHAPE_MIN_DARK_SHARE = 0.98;
/** A pixel whose every channel is at or below this counts as black in `computeDarkOpaqueShare`. */
const DARK_CHANNEL_MAX = 40;
/**
 * WHITE SHAPES — a strip or a patch whose visible pixels are all white: it cannot be seen on a page, and on a scene it
 * is a blank. Measured on a real rulebook: a 28x73 px white raster cut from a strip under a page-wide clip; the
 * pictures of five books are never white at 98% of their visible pixels.
 */
const WHITE_SHAPE_MIN_OPAQUE_FRACTION = 0.3;
const WHITE_SHAPE_MIN_SHARE = 0.98;
/** A pixel whose every channel is at or above this counts as white in `computeWhiteOpaqueShare`. */
const WHITE_CHANNEL_MIN = 240;
/** Long-side block count for the coarse measure. */
const SMOOTHNESS_COARSE_BLOCKS = 256;
/** Images with a shorter side below this are too small to judge as "smooth" — never hidden by this rule. */
const SMOOTHNESS_MIN_SIDE_PX = 16;

/** "High resolution" (`scene`) — the longer edge. To be verified during calibration against real documents. */
const SCENE_MIN_LONG_EDGE_PX = 1200;
/** "Medium resolution" (`handout`). */
const HANDOUT_MIN_LONG_EDGE_PX = 400;
const SCENE_ASPECT_MIN = 0.5;
const SCENE_ASPECT_MAX = 2.2;
/** "Small" (`portrait`) — upper bound on the longer edge. */
const PORTRAIT_MAX_LONG_EDGE_PX = 400;
const PORTRAIT_ASPECT_MIN = 0.6;
const PORTRAIT_ASPECT_MAX = 1.1;

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/**
 * A hash of the image's content (dimensions + RGBA pixels) — NOT a hash of
 * the PDF file or the objId, just the actual decoded content. Called BY THE
 * CALLER (the orchestrator) on EACH image separately, immediately after
 * decode — see the comment at the top of the file.
 */
export async function computeContentHash(image: DecodedImage): Promise<string> {
  const header = new Uint8Array(8);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, image.width);
  headerView.setUint32(4, image.height);
  const combined = new Uint8Array(header.length + image.rgba.length);
  combined.set(header, 0);
  combined.set(image.rgba, header.length);
  const digest = await crypto.subtle.digest('SHA-256', combined);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Standard deviation of pixel luminance (0-255) — the "flat texture" vs
 * "genuine illustration" signal, see `FLAT_TEXTURE_STDDEV_THRESHOLD`. One
 * pass, no allocation of an intermediate samples array (important for images
 * up to 4096x4096 = ~16M pixels). Called BY THE CALLER, same as
 * `computeContentHash`.
 */
export function computeLuminanceStdDev(image: DecodedImage): number {
  const { rgba, width, height } = image;
  const n = width * height;
  if (n === 0) return 0;
  let sum = 0;
  let sumSq = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    const lum = 0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]!;
    sum += lum;
    sumSq += lum * lum;
  }
  const mean = sum / n;
  const variance = Math.max(0, sumSq / n - mean * mean);
  return Math.sqrt(variance);
}

/** Standard deviation (0-255) of the luminance of the visible pixels (alpha above 16); 0 when nothing is visible. */
export function computeVisibleLuminanceStdDev(image: DecodedImage): number {
  const { rgba } = image;
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! <= 16) continue;
    const lum = 0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]!;
    n++;
    sum += lum;
    sumSq += lum * lum;
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sumSq / n - mean * mean));
}

/** The mean luminance (0-255) of the visible pixels (alpha above 16) — see `PAPER_SHEET_MIN_MEAN_LUMINANCE`. 0 when nothing is visible. */
export function computeVisibleMeanLuminance(image: DecodedImage): number {
  const { rgba } = image;
  let n = 0;
  let sum = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! <= 16) continue;
    n++;
    sum += 0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]!;
  }
  return n > 0 ? sum / n : 0;
}

/** The share (0-1) of the visible pixels (alpha above 16) that are white — see `WHITE_SHAPE_MIN_SHARE`. 0 when nothing is visible. */
export function computeWhiteOpaqueShare(image: DecodedImage): number {
  let visible = 0;
  let white = 0;
  const { rgba } = image;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! <= 16) continue;
    visible++;
    if (rgba[i]! >= WHITE_CHANNEL_MIN && rgba[i + 1]! >= WHITE_CHANNEL_MIN && rgba[i + 2]! >= WHITE_CHANNEL_MIN) white++;
  }
  return visible > 0 ? white / visible : 0;
}

/** The share (0-1) of the visible pixels (alpha above 16) that are black — see `BLACK_SHAPE_MIN_DARK_SHARE`. 0 when nothing is visible. */
/** The middle half of a picture is cut into this many blocks along its long edge... */
const CENTRE_DETAIL_BLOCKS = 40;
/**
 * How much the middle half of a picture shows: the luminance spread of the means of its blocks (a fortieth of the long edge each).
 * A subject (a street, a figure, a building against the night) changes from block to block; an even ground with its tones at the
 * edges (a dark vignette, a frame round a blank middle) or a fine spray over an even ground (stars) does not.
 */
export function computeCentreDetail(image: DecodedImage): number {
  const { width, height, rgba } = image;
  const block = Math.max(1, Math.floor(Math.max(width, height) / CENTRE_DETAIL_BLOCKS));
  const sample = Math.max(1, Math.floor(block / 8));
  const means: number[] = [];
  for (let by = Math.floor(height / 4); by + block <= Math.ceil((3 * height) / 4); by += block) {
    for (let bx = Math.floor(width / 4); bx + block <= Math.ceil((3 * width) / 4); bx += block) {
      let sum = 0;
      let n = 0;
      for (let y = by; y < by + block; y += sample) {
        for (let x = bx; x < bx + block; x += sample) {
          const i = (y * width + x) * 4;
          sum += 0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]!;
          n++;
        }
      }
      means.push(sum / n);
    }
  }
  if (means.length === 0) return 0;
  const mean = means.reduce((a, v) => a + v, 0) / means.length;
  return Math.sqrt(means.reduce((a, v) => a + (v - mean) * (v - mean), 0) / means.length);
}

export function computeDarkOpaqueShare(image: DecodedImage): number {
  let visible = 0;
  let dark = 0;
  const { rgba } = image;
  for (let i = 0; i < rgba.length; i += 4) {
    if (rgba[i + 3]! <= 16) continue;
    visible++;
    if (rgba[i]! <= DARK_CHANNEL_MAX && rgba[i + 1]! <= DARK_CHANNEL_MAX && rgba[i + 2]! <= DARK_CHANNEL_MAX) dark++;
  }
  return visible > 0 ? dark / visible : 0;
}

/**
 * The fraction (0-1) of pixels within `UNIFORM_COLOR_TOLERANCE` of the
 * image's average RGBA color — see `UNIFORM_COLOR_MIN_FRACTION`. Computed by
 * the caller right after decode, like `computeLuminanceStdDev`.
 */
export function computeUniformColorFraction(image: DecodedImage): number {
  const { rgba, width, height } = image;
  const n = width * height;
  if (n === 0) return 1;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    r += rgba[i]!;
    g += rgba[i + 1]!;
    b += rgba[i + 2]!;
    a += rgba[i + 3]!;
  }
  const mr = r / n;
  const mg = g / n;
  const mb = b / n;
  const ma = a / n;
  let close = 0;
  for (let p = 0; p < n; p++) {
    const i = p * 4;
    if (
      Math.abs(rgba[i]! - mr) <= UNIFORM_COLOR_TOLERANCE &&
      Math.abs(rgba[i + 1]! - mg) <= UNIFORM_COLOR_TOLERANCE &&
      Math.abs(rgba[i + 2]! - mb) <= UNIFORM_COLOR_TOLERANCE &&
      Math.abs(rgba[i + 3]! - ma) <= UNIFORM_COLOR_TOLERANCE
    ) {
      close++;
    }
  }
  return close / n;
}

export interface SmoothnessMetrics {
  /** Mean absolute luminance difference between neighboring blocks (image reduced to ~256 blocks on its long side); `Infinity` for images too small to measure. */
  coarseGradient: number;
  /** Mean absolute luminance difference between neighboring pixels. */
  fineGradient: number;
}

/** The fraction (0-1) of pixels whose alpha is above 16 — how much of the image is not transparent. See `SPARSE_PROP_MAX_OPAQUE_FRACTION`. */
export function computeOpaqueFraction(image: DecodedImage): number {
  const total = image.width * image.height;
  if (total <= 0) return 1;
  let opaque = 0;
  for (let i = 3; i < image.rgba.length; i += 4) if (image.rgba[i]! > 16) opaque++;
  return opaque / total;
}

/** See `SMOOTH_BACKGROUND_COARSE_MAX`. Luminance is composited over white so that content drawn in the alpha channel isn't ignored. */
export function computeSmoothnessMetrics(image: DecodedImage): SmoothnessMetrics {
  const { rgba, width, height } = image;
  if (width < 2 || height < 2) return { coarseGradient: Infinity, fineGradient: Infinity };
  const lum = new Float32Array(width * height);
  for (let p = 0; p < lum.length; p++) {
    const i = p * 4;
    const a = rgba[i + 3]! / 255;
    lum[p] = (0.3 * rgba[i]! + 0.59 * rgba[i + 1]! + 0.11 * rgba[i + 2]!) * a + 255 * (1 - a);
  }

  let fineSum = 0;
  let fineCount = 0;
  for (let y = 0; y < height - 1; y += 2) {
    for (let x = 0; x < width - 1; x += 2) {
      const v = lum[y * width + x]!;
      fineSum += Math.abs(v - lum[y * width + x + 1]!) + Math.abs(v - lum[(y + 1) * width + x]!);
      fineCount += 2;
    }
  }
  const fineGradient = fineCount > 0 ? fineSum / fineCount : Infinity;

  const k = Math.max(1, Math.round(Math.max(width, height) / SMOOTHNESS_COARSE_BLOCKS));
  const bw = Math.floor(width / k);
  const bh = Math.floor(height / k);
  if (Math.min(width, height) < SMOOTHNESS_MIN_SIDE_PX || bw < 3 || bh < 3) return { coarseGradient: Infinity, fineGradient };
  const blocks = new Float64Array(bw * bh);
  for (let y = 0; y < bh * k; y++) {
    const row = Math.floor(y / k) * bw;
    for (let x = 0; x < bw * k; x++) blocks[row + Math.floor(x / k)]! += lum[y * width + x]!;
  }
  const area = k * k;
  let coarseSum = 0;
  let coarseCount = 0;
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const v = blocks[y * bw + x]! / area;
      if (x + 1 < bw) {
        coarseSum += Math.abs(v - blocks[y * bw + x + 1]! / area);
        coarseCount++;
      }
      if (y + 1 < bh) {
        coarseSum += Math.abs(v - blocks[(y + 1) * bw + x]! / area);
        coarseCount++;
      }
    }
  }
  return { coarseGradient: coarseSum / coarseCount, fineGradient };
}

export interface CorrelationClosureResult {
  /** Entries already linked by positional correlation (`correlatedWith`, step 5/6). */
  closedByBBox: number;
  /**
   * Entries ADDITIONALLY linked EXCLUSIVELY by an identical `contentHash` —
   * positional correlation did NOT catch this (e.g. the same resource
   * embedded on the page at a different position/crop than its "canonical"
   * occurrence). MUST be SIGNIFICANTLY smaller than `closedByBBox`, otherwise
   * the U1 mechanism isn't working (step 7's DoD).
   */
  closedByHash: number;
  /** `objId` -> canonical `objId` after accounting for BOTH signals (bbox + hash). */
  canonicalObjIdByObjId: ReadonlyMap<string, string>;
}

/**
 * Closes correlation via `contentHash` where positional (bbox) correlation
 * missed it — two entries with the same content hash are the same resource,
 * regardless of position. ALSO returns a count of what was already closed by
 * bbox, to compare the effectiveness of both mechanisms (it reports how
 * many such cases were found).
 */
export function closeCorrelationByHash(entries: readonly { entry: ImageEntry; contentHash: string }[]): CorrelationClosureResult {
  const bboxCanonicalOf = (e: ImageEntry): string => e.correlatedWith ?? e.objId ?? '';
  const closedByBBox = entries.filter(({ entry }) => entry.correlatedWith !== undefined).length;

  const entriesByBBoxCanonical = new Map<string, ImageEntry[]>();
  const byHash = new Map<string, Set<string>>();
  for (const { entry, contentHash } of entries) {
    if (entry.objId === null) continue; // inline: no objId, nothing to correlate
    const bboxCanonical = bboxCanonicalOf(entry);
    const arr = entriesByBBoxCanonical.get(bboxCanonical) ?? [];
    arr.push(entry);
    entriesByBBoxCanonical.set(bboxCanonical, arr);

    const set = byHash.get(contentHash) ?? new Set<string>();
    set.add(bboxCanonical);
    byHash.set(contentHash, set);
  }

  const totalOccurrences = (bboxCanonical: string): number =>
    (entriesByBBoxCanonical.get(bboxCanonical) ?? []).reduce((sum, e) => sum + e.occurrences.length, 0);

  // bboxCanonical -> new canonical AFTER closing via hash.
  const canonicalRemap = new Map<string, string>();
  let closedByHash = 0;
  for (const bboxCanonicalSet of byHash.values()) {
    if (bboxCanonicalSet.size <= 1) continue; // bbox already closed this (or only one canonical in this hash group)
    const keys = [...bboxCanonicalSet];
    // Canonical = the most TOTAL occurrences; ties broken by key (determinism, independent of input order).
    const canonical = keys.sort((a, b) => totalOccurrences(b) - totalOccurrences(a) || a.localeCompare(b))[0]!;
    for (const key of keys) {
      if (key === canonical) continue;
      canonicalRemap.set(key, canonical);
      closedByHash += (entriesByBBoxCanonical.get(key) ?? []).length;
    }
  }

  const canonicalObjIdByObjId = new Map<string, string>();
  for (const { entry } of entries) {
    if (entry.objId === null) continue;
    const bboxCanonical = bboxCanonicalOf(entry);
    const remapped = canonicalRemap.get(bboxCanonical);
    if (remapped) canonicalObjIdByObjId.set(entry.objId, remapped);
  }

  return { closedByBBox, closedByHash, canonicalObjIdByObjId };
}

export interface TargetKindInput {
  width: number;
  height: number;
  classification: ImageClassification;
  /** Whether there's a `statblock` or `heading` semantic block nearby (same page, step 6). */
  nearStatblockOrHeading: boolean;
}

/**
 * DEFAULT heuristics — profiles override them. Check
 * order matters: `portrait` (small + proximity) is more specific than
 * `scene`/`handout` (resolution only), so it's checked first, so that a
 * small portrait near a statblock isn't caught by the more general
 * `handout` rule.
 */
export function classifyTargetKind(input: TargetKindInput): ImageTargetKind {
  if (input.classification !== 'content') return 'unknown';
  const longEdge = Math.max(input.width, input.height);
  const aspect = input.width / input.height;

  if (input.nearStatblockOrHeading && longEdge <= PORTRAIT_MAX_LONG_EDGE_PX && aspect >= PORTRAIT_ASPECT_MIN && aspect <= PORTRAIT_ASPECT_MAX) {
    return 'portrait';
  }
  if (longEdge >= SCENE_MIN_LONG_EDGE_PX && aspect >= SCENE_ASPECT_MIN && aspect <= SCENE_ASPECT_MAX) {
    return 'scene';
  }
  if (longEdge >= HANDOUT_MIN_LONG_EDGE_PX) {
    return 'handout';
  }
  return 'unknown';
}

/**
 * An entry ready for finalization — WITHOUT the raw `DecodedImage` (see the
 * comment at the top of the file about the memory budget). `payload` is
 * whatever the caller wants to carry through to the final result (typically
 * `EncodedImage` from `encodeImage.ts`, already-compressed WebP/PNG bytes) —
 * `finalizeImages` itself doesn't know or need to know what `payload` is.
 */
export interface PreparedEntryForFinalize<TPayload> {
  entry: ImageEntry;
  classification: ImageClassification;
  /** See `ClassifiedImage.confidence` in `classify.ts`. */
  confidence: number;
  extractSource: ExtractSource;
  contentHash: string;
  width: number;
  height: number;
  /** See `computeLuminanceStdDev`/`FLAT_TEXTURE_STDDEV_THRESHOLD`. Optional — no value skips the "flat texture" reclassification (e.g. in unit tests with no real pixels). */
  luminanceStdDev?: number;
  /** A render of the page's layout with at least 15% of its box covered by page text, on a plain raster (see `isTextPanelBook`). Optional — no value leaves the picture out of the rule. */
  textPanelCandidate?: boolean;
  /** The raw look of a render of a panel of text that may be tinted (see `repeatedPanelLooks`). */
  textPanelLook?: { stdDev: number; saturation: number; mean: number; coverage: number; textOnCenter: boolean };
  /** The raster of a panel candidate: its pixel size and look. Panels of the layout are the same raster on every page that has one (see `repeatedTextPanelKeys`). */
  textPanelKey?: string;
  /** The page's text covers most of the render and of its middle (see `TEXT_FILLS_BOX_MIN_COVERAGE`): a box of text whatever the raster under it looks like. */
  textFillsBox?: boolean;
  /** The picture is a plain card of light paper that the page's text lies on (see `buildImageExtraction.ts`): a box of text however little of it the text covers. */
  textOnPaperCard?: boolean;
  /** The picture is a card or box of text (it is a `decoration` for that reason only): the review can offer it on request, see `CIFImage.holdsText`. */
  holdsText?: boolean;
  /** Where the page shows the picture, when that is not its entry's first placement: a picture put together from pieces covers the box of them all, not
   * the place of the piece that stands for it. See `placedOnPage`. */
  placement?: { page: number; bbox: Rect };
  /** See `computeWhiteOpaqueShare`. Optional — no value skips the "white shape" rule. */
  whiteOpaqueShare?: number;
  /** See `computeDarkOpaqueShare`. Optional — no value skips the "black shape" rule. */
  darkOpaqueShare?: number;
  /** See `computeCentreDetail`. Measured only for a picture over the whole page; no value: not a night scene. */
  centreDetail?: number;
  /** See `computeVisibleMeanLuminance`. Optional — no value skips the "light paper sheet" rule. */
  meanLuminance?: number;
  /** See `computeVisibleLuminanceStdDev`. Optional — no value skips the "light paper sheet" rule. */
  visibleLuminanceStdDev?: number;
  /** See `computeUniformColorFraction`. Optional — no value skips the "single-color image" rule (e.g. in unit tests with no real pixels). */
  uniformColorFraction?: number;
  /** See `computeSmoothnessMetrics`. Optional — no value skips the "smooth background" rule (e.g. in unit tests with no real pixels). */
  smoothness?: SmoothnessMetrics;
  /** See `computeOpaqueFraction` and `SPARSE_PROP_MAX_OPAQUE_FRACTION`. Optional — no value skips the "sparse prop" rule. */
  opaqueFraction?: number;
  /** See `detectGrid.ts` — a grid auto-detection suggestion, `undefined` when not computed (e.g. tests) or when `detectGrid` found no periodicity. */
  suggestedGrid?: GridDetectionResult;
  payload: TPayload;
}

export interface FinalizedImage<TPayload> {
  entry: ImageEntry;
  classification: ImageClassification;
  /** See `ClassifiedImage.confidence` in `classify.ts`. */
  confidence: number;
  extractSource: ExtractSource;
  contentHash: string;
  width: number;
  height: number;
  targetKind: ImageTargetKind;
  luminanceStdDev?: number;
  uniformColorFraction?: number;
  smoothness?: SmoothnessMetrics;
  suggestedGrid?: GridDetectionResult;
  /** See `PreparedEntryForFinalize.holdsText`. */
  holdsText?: boolean;
  /** See `PreparedEntryForFinalize.placement`. */
  placement?: { page: number; bbox: Rect };
  payload: TPayload;
}

/** The placement of a picture that lies at `box` on `page` and is made of more than its entry's raster (pieces laid or rendered together), when
 * that is not where its entry is first placed; `undefined` when it is (see `PreparedEntryForFinalize.placement`). */
export function placementOnPage(entry: ImageEntry, page: number, box: Rect): { page: number; bbox: Rect } | undefined {
  const first = entry.occurrences[0];
  // Its raster shown on an earlier page already (a picture across a spread, put together on the second page too): it lies where it is first shown.
  if (first !== undefined && first.page < page) return undefined;
  const same = first !== undefined && first.page === page && first.bbox.minX === box.minX && first.bbox.minY === box.minY && first.bbox.maxX === box.maxX && first.bbox.maxY === box.maxY;
  return same ? undefined : { page, bbox: box };
}

/** The page and the box where the page shows a picture: its own placement, else its entry's first one. */
export function placedOnPage(image: { entry: ImageEntry; placement?: { page: number; bbox: Rect } }): { page: number; bbox: Rect } | undefined {
  return image.placement ?? image.entry.occurrences[0];
}

export interface FinalizeResult<TPayload> {
  images: FinalizedImage<TPayload>[];
  correlationClosedByBBox: number;
  correlationClosedByHash: number;
  duplicatesRemoved: number;
}


/**
 * PANELS OF TEXT — a book whose layout is made of boxes of text (sidebars, lists, boxes of rules) on plain panels has them rendered with their text, one picture
 * for each. Measured on 30 PDFs: such books have panels in 34%-74% of the pictures offered, books of handouts (documents of the story, forms, notes) in at most
 * 19%, and the books whose handouts were approved one by one in 0%-5%. In a book of the first kind the panels are the layout, not pictures.
 */
const TEXT_PANEL_BOOK_MIN_SHARE = 0.25;
const TEXT_PANEL_BOOK_MIN_COUNT = 10;

/** Whether `candidates` panels among `offered` pictures make a book whose layout is panels of text. */
export function isBookOfTextPanels(candidates: number, offered: number): boolean {
  return candidates >= TEXT_PANEL_BOOK_MIN_COUNT && offered > 0 && candidates / offered >= TEXT_PANEL_BOOK_MIN_SHARE;
}

/** The rasters (see `PreparedEntryForFinalize.textPanelKey`) that more than one panel of the book is made of: a sidebar of the layout is repeated, a handout is not. */
export function repeatedTextPanelKeys(panels: readonly Pick<PreparedEntryForFinalize<unknown>, 'textPanelKey'>[]): Set<string> {
  const counts = new Map<string, number>();
  for (const d of panels) if (d.textPanelKey !== undefined) counts.set(d.textPanelKey, (counts.get(d.textPanelKey) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count >= 2).map(([key]) => key));
}

/** Two looks of panels are of one style when they differ by at most this much (luminance spread, saturation, mean luminance). */
const PANEL_STYLE_MAX_STDDEV_DIFF = 5;
const PANEL_STYLE_MAX_SATURATION_DIFF = 7;
const PANEL_STYLE_MAX_MEAN_DIFF = 9;
/** A look is the look of the layout when this many other panels of the book have it: the cards of a layout come in a few styles, each used again and again. */
const PANEL_STYLE_MIN_OTHERS = 5;
/** A smooth panel on which the page's text covers this share of its box, with text on its middle (a note, a letter, a sidebar), is a box of text whatever its look. A cut-out that the text wraps around is not: the text lies beside it. */
const PANEL_DOMINANT_TEXT_COVERAGE = 0.5;
/** The same with less text, but only on a light panel (paper): a map or a picture with its labels is darker. Measured: letters, notes and forms 190-232, a labelled map 139. */
const PANEL_PAPER_TEXT_COVERAGE = 0.25;
const PANEL_PAPER_MIN_MEAN = 170;

/** The panels whose look is shared by at least `PANEL_STYLE_MIN_OTHERS` other panels of the book. */
export function repeatedPanelLooks<T extends Pick<PreparedEntryForFinalize<unknown>, 'textPanelLook'>>(panels: readonly T[]): Set<T> {
  const looks = panels.filter((d): d is T & { textPanelLook: NonNullable<T['textPanelLook']> } => d.textPanelLook !== undefined);
  const repeated = new Set<T>();
  for (const d of looks) {
    const others = looks.filter((o) => o !== d && Math.abs(o.textPanelLook.stdDev - d.textPanelLook.stdDev) <= PANEL_STYLE_MAX_STDDEV_DIFF && Math.abs(o.textPanelLook.saturation - d.textPanelLook.saturation) <= PANEL_STYLE_MAX_SATURATION_DIFF && Math.abs(o.textPanelLook.mean - d.textPanelLook.mean) <= PANEL_STYLE_MAX_MEAN_DIFF).length;
    if (others >= PANEL_STYLE_MIN_OTHERS) repeated.add(d);
  }
  return repeated;
}

/** Whether a picture is a drawn object by the strict measure (see `DRAWN_OBJECT_MIN_STDDEV`). */
export function isDrawnObjectPicture(d: Pick<PreparedEntryForFinalize<unknown>, 'visibleLuminanceStdDev' | 'opaqueFraction'>): boolean {
  return d.visibleLuminanceStdDev !== undefined && d.visibleLuminanceStdDev >= DRAWN_OBJECT_MIN_STDDEV && d.opaqueFraction !== undefined && d.opaqueFraction < DRAWN_OBJECT_MAX_OPAQUE_FRACTION;
}

/** The pages of drawn objects (see `DRAWN_OBJECT_RACK_MIN_COUNT`), each with the contrast from which a picture beside the objects is one too, from the pictures that were extracted. */
export function pagesOfDrawnObjects(pictures: readonly Pick<PreparedEntryForFinalize<unknown>, 'entry' | 'visibleLuminanceStdDev' | 'opaqueFraction'>[]): Map<number, number> {
  const strict = new Map<number, number>();
  const cutOuts = new Map<number, number>();
  for (const d of pictures) {
    const page = d.entry.occurrences[0]?.page;
    if (page === undefined) continue;
    if (isDrawnObjectPicture(d)) strict.set(page, (strict.get(page) ?? 0) + 1);
    const isCutOut = d.opaqueFraction !== undefined && d.opaqueFraction < DRAWN_OBJECT_MAX_OPAQUE_FRACTION && d.visibleLuminanceStdDev !== undefined && d.visibleLuminanceStdDev >= OBJECT_PAGE_MIN_STDDEV;
    if (isCutOut && d.entry.maxRelativeArea >= OBJECT_PAGE_MIN_AREA) cutOuts.set(page, (cutOuts.get(page) ?? 0) + 1);
  }
  const pages = new Map<number, number>();
  for (const [page, n] of strict) if (n >= DRAWN_OBJECT_RACK_MIN_COUNT) pages.set(page, DRAWN_OBJECT_RACK_MIN_STDDEV);
  for (const [page, n] of cutOuts) if (n >= OBJECT_PAGE_MIN_COUNT) pages.set(page, OBJECT_PAGE_SIBLING_MIN_STDDEV);
  return pages;
}

/**
 * Whether an extracted image is one that is hidden from the auto-detected list outright, whatever the earlier signals
 * said: a single color (blank), a smooth paper/page background, a sparse cut-out prop, or a long narrow strip
 * (typically a frame/border/divider). `EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD` is applied to the DECODED size
 * here, on top of the bbox-based rules in `classify.ts` (which only ever made such strips `undecided`, so they
 * still cluttered the list). Recoverable via "Select & cut" on the page preview. Exported so that the extraction
 * can see, before it is done with a unit, that the picture it took would be hidden.
 */
export function isNeverWorthReviewing(
  d: Pick<PreparedEntryForFinalize<unknown>, 'classification' | 'entry' | 'width' | 'height' | 'uniformColorFraction' | 'smoothness' | 'opaqueFraction' | 'visibleLuminanceStdDev' | 'meanLuminance' | 'darkOpaqueShare' | 'whiteOpaqueShare' | 'centreDetail'>,
  /** On a page of drawn objects (see `DRAWN_OBJECT_RACK_MIN_COUNT`): the contrast from which a picture is a drawn object, which is lower there. */
  rackMinStdDev?: number,
): boolean {
  if (d.classification !== 'content' && d.classification !== 'undecided') return false;
  const isUniformColor = d.uniformColorFraction !== undefined && d.uniformColorFraction >= UNIFORM_COLOR_MIN_FRACTION;
  const isNightScene = d.entry.maxRelativeArea >= NIGHT_SCENE_MIN_AREA && d.meanLuminance !== undefined && d.meanLuminance < NIGHT_SCENE_MAX_MEAN_LUMINANCE && d.visibleLuminanceStdDev !== undefined && d.visibleLuminanceStdDev >= NIGHT_SCENE_MIN_STDDEV && d.centreDetail !== undefined && d.centreDetail >= NIGHT_SCENE_MIN_CENTRE_DETAIL;
  const shortEdge = Math.min(d.width, d.height);
  const isDrawnObject = d.visibleLuminanceStdDev !== undefined && d.visibleLuminanceStdDev >= (rackMinStdDev ?? DRAWN_OBJECT_MIN_STDDEV) && d.opaqueFraction !== undefined && d.opaqueFraction < DRAWN_OBJECT_MAX_OPAQUE_FRACTION;
  const isLongAndNarrow = !isDrawnObject && shortEdge > 0 && Math.max(d.width, d.height) / shortEdge >= EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD;
  const isSmoothBackground =
    !isNightScene &&
    d.smoothness !== undefined &&
    d.smoothness.coarseGradient < SMOOTH_BACKGROUND_COARSE_MAX &&
    d.smoothness.fineGradient < SMOOTH_BACKGROUND_FINE_MAX &&
    (d.visibleLuminanceStdDev === undefined || d.visibleLuminanceStdDev < SMOOTH_BACKGROUND_MAX_STDDEV) &&
    !(d.meanLuminance !== undefined && d.meanLuminance < SMOOTH_BACKGROUND_DARK_MEAN_MAX && d.visibleLuminanceStdDev !== undefined && d.visibleLuminanceStdDev >= SMOOTH_BACKGROUND_DARK_PICTURE_MIN_STDDEV);
  const isLargeSmoothSheet =
    !isNightScene &&
    d.classification === 'undecided' &&
    d.entry.maxRelativeArea >= LARGE_SMOOTH_MIN_AREA &&
    d.smoothness !== undefined &&
    d.smoothness.coarseGradient < LARGE_SMOOTH_COARSE_MAX &&
    d.smoothness.fineGradient < LARGE_SMOOTH_FINE_MAX &&
    (d.visibleLuminanceStdDev === undefined || d.visibleLuminanceStdDev < LARGE_SMOOTH_MAX_STDDEV || (d.meanLuminance !== undefined && d.meanLuminance >= LARGE_SMOOTH_LIGHT_MEAN_LUMINANCE));
  const isSparseProp =
    !isDrawnObject && d.classification === 'undecided' && d.opaqueFraction !== undefined && d.opaqueFraction < SPARSE_PROP_MAX_OPAQUE_FRACTION && d.entry.maxRelativeArea < SPARSE_PROP_MAX_AREA;
  const isLightPaperSheet =
    d.classification === 'undecided' &&
    d.opaqueFraction !== undefined &&
    d.opaqueFraction >= PAPER_SHEET_MIN_OPAQUE_FRACTION &&
    d.meanLuminance !== undefined &&
    d.meanLuminance >= PAPER_SHEET_MIN_MEAN_LUMINANCE &&
    d.visibleLuminanceStdDev !== undefined &&
    d.visibleLuminanceStdDev < PAPER_SHEET_MAX_STDDEV &&
    d.smoothness !== undefined &&
    d.smoothness.coarseGradient < PAPER_SHEET_MAX_GRADIENT &&
    d.smoothness.fineGradient < PAPER_SHEET_MAX_GRADIENT;
  const isNearlyEmpty = d.opaqueFraction !== undefined && d.opaqueFraction < NEARLY_EMPTY_MAX_OPAQUE_FRACTION;
  const isBlackShape =
    !isNightScene &&
    d.opaqueFraction !== undefined &&
    d.opaqueFraction >= BLACK_SHAPE_MIN_OPAQUE_FRACTION &&
    d.darkOpaqueShare !== undefined &&
    d.darkOpaqueShare >= BLACK_SHAPE_MIN_DARK_SHARE;
  const isWhiteShape =
    d.opaqueFraction !== undefined &&
    d.opaqueFraction >= WHITE_SHAPE_MIN_OPAQUE_FRACTION &&
    d.whiteOpaqueShare !== undefined &&
    d.whiteOpaqueShare >= WHITE_SHAPE_MIN_SHARE;
  return isUniformColor || isLongAndNarrow || isSmoothBackground || isLargeSmoothSheet || isSparseProp || isNearlyEmpty || isLightPaperSheet || isBlackShape || isWhiteShape;
}

/**
 * Page-area share from which a picture needs the same pixels, not only the same size and place, to count as a
 * duplicate of another one. Positional correlation is a guess made before anything is decoded; for the small
 * repeats it was made for (frames, icons, headers) the guess is kept, but a picture of this size is a picture of
 * its own. Measured on a real map set: six full-page maps of one size share one position; on a real set of ready
 * characters: the portraits of four characters (10% of the page each) share one position and one size, one to a page.
 */
const POSITIONAL_DUPLICATE_MAX_AREA = 0.05;

/**
 * Final step: reclassification by absolute size (deferred from classification, see
 * `MIN_ABSOLUTE_PX`), closing correlation via hash, deduplication, target
 * classification. `prepared` MUST already be in deterministic order (e.g.
 * sorted by `objId` as in `imageRegistry.ts`) — the representative of each
 * duplicate group is the FIRST entry in that order. A pure (synchronous)
 * function — all the costly I/O (decode/hash/encode) has already happened
 * at the caller.
 */
export function finalizeImages<TPayload>(
  prepared: readonly PreparedEntryForFinalize<TPayload>[],
  nearStatblockOrHeadingByObjId: ReadonlySet<string>,
  // Optional — a caller with no need for diagnostics (e.g.
  // existing unit tests) gets exactly the behavior from before this flag.
  diagnostics: Diagnostic[] = [],
): FinalizeResult<TPayload> {
  // The "flat texture" reclassification below is a HARD,
  // unambiguous signal (a measured luminance stddev, applying EXCLUSIVELY to
  // already-weak `content` — see `FLAT_TEXTURE_RECLASSIFY_MAX_CONFIDENCE`) —
  // it gets high confidence, it does NOT inherit the old `content` confidence
  // from before the reclassification (already stale, since the
  // classification changed).
  const RECLASSIFIED_CONFIDENCE = 0.9;
  const rackPages = pagesOfDrawnObjects(prepared);
  const offeredCount = prepared.filter((d) => d.classification === 'content' || d.classification === 'undecided').length;
  const bookOfTextPanels = isBookOfTextPanels(prepared.filter((d) => d.textPanelCandidate === true).length, offeredCount);
  const repeatedPanels = repeatedTextPanelKeys(prepared);
  const repeatedStyles = repeatedPanelLooks(prepared);
  const reclassified = prepared.map((d) => {
    // [User request] Images that are never worth reviewing — a single color
    // (blank), a smooth paper/page background, or a long narrow strip (typically a frame/border/divider) —
    // are hidden from the auto-detected list outright, whatever the earlier
    // signals said. `EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD` is applied to
    // the DECODED size here, on top of the bbox-based rules in `classify.ts`
    // (which only ever made such strips `undecided`, so they still cluttered
    // the list). Recoverable via "Select & cut" on the page preview.
    // A box of text is hidden like any decoration, but marked: the review offers the marked pictures when asked.
    const isBoxOfText = (d.classification === 'content' || d.classification === 'undecided') && (d.textFillsBox === true || d.textOnPaperCard === true || (d.textPanelCandidate === true && bookOfTextPanels) || (d.textPanelKey !== undefined && repeatedPanels.has(d.textPanelKey)) || repeatedStyles.has(d) || (d.textPanelLook !== undefined && d.textPanelLook.textOnCenter && (d.textPanelLook.coverage >= PANEL_DOMINANT_TEXT_COVERAGE || (d.textPanelLook.coverage >= PANEL_PAPER_TEXT_COVERAGE && d.textPanelLook.mean >= PANEL_PAPER_MIN_MEAN))));
    if (isBoxOfText) {
      return { ...d, classification: 'decoration' as ImageClassification, confidence: RECLASSIFIED_CONFIDENCE, holdsText: true };
    }
    if (isNeverWorthReviewing(d, rackPages.get(d.entry.occurrences[0]?.page ?? -1))) {
      return { ...d, classification: 'decoration' as ImageClassification, confidence: RECLASSIFIED_CONFIDENCE };
    }
    if (d.classification === 'content' && (d.width < MIN_ABSOLUTE_PX || d.height < MIN_ABSOLUTE_PX)) {
      diagnostics.push({
        severity: 'info',
        code: 'IMAGE_TOO_SMALL_UNDECIDED',
        params: { width: d.width, height: d.height, threshold: MIN_ABSOLUTE_PX },
        pageNumber: d.entry.occurrences[0]?.page,
      });
      return { ...d, classification: 'undecided' as ImageClassification, confidence: TOO_SMALL_UNDECIDED_CONFIDENCE };
    }
    // A flat texture (e.g. a paper background) — area/aspect
    // ratio alone do NOT distinguish it from a genuine illustration, see the
    // comment on `FLAT_TEXTURE_STDDEV_THRESHOLD`. EXCLUSIVELY for a
    // WEAK `content` signal — see `FLAT_TEXTURE_RECLASSIFY_MAX_CONFIDENCE`.
    if (
      d.classification === 'content' &&
      d.confidence < FLAT_TEXTURE_RECLASSIFY_MAX_CONFIDENCE &&
      d.luminanceStdDev !== undefined &&
      d.luminanceStdDev < FLAT_TEXTURE_STDDEV_THRESHOLD
    ) {
      return { ...d, classification: 'decoration' as ImageClassification, confidence: RECLASSIFIED_CONFIDENCE };
    }
    return d;
  });

  const closure = closeCorrelationByHash(reclassified.map((d) => ({ entry: d.entry, contentHash: d.contentHash })));

  const canonicalKeyOf = new Map<ImageEntry, string>();
  reclassified.forEach((d, i) => {
    if (d.entry.objId === null) {
      canonicalKeyOf.set(d.entry, `__inline_${i}__`);
      return;
    }
    const afterHash = closure.canonicalObjIdByObjId.get(d.entry.objId);
    const canonical = afterHash ?? d.entry.correlatedWith ?? d.entry.objId;
    // Two pictures of this size at the same place are not duplicates unless their pixels say so: the maps
    // of a map set or the portraits of a set of characters, one to a page, all fill their place the same way.
    canonicalKeyOf.set(d.entry, d.entry.maxRelativeArea >= POSITIONAL_DUPLICATE_MAX_AREA ? `${canonical}|${d.contentHash}` : canonical);
  });

  const groups = new Map<string, typeof reclassified>();
  for (const d of reclassified) {
    const key = canonicalKeyOf.get(d.entry)!;
    const arr = groups.get(key) ?? [];
    arr.push(d);
    groups.set(key, arr);
  }

  let duplicatesRemoved = 0;
  const images: FinalizedImage<TPayload>[] = [];
  for (const group of groups.values()) {
    const representative = group[0]!;
    duplicatesRemoved += group.length - 1;
    const targetKind = classifyTargetKind({
      width: representative.width,
      height: representative.height,
      classification: representative.classification,
      nearStatblockOrHeading: representative.entry.objId !== null && nearStatblockOrHeadingByObjId.has(representative.entry.objId),
    });
    // A picture the page shows again further on (the same pixels from another raster) lies where it is first shown.
    const first = group.reduce((earliest, d) => ((placedOnPage(d)?.page ?? Infinity) < (placedOnPage(earliest)?.page ?? Infinity) ? d : earliest), representative);
    const shown = placedOnPage(first);
    const placement = first === representative ? representative.placement : shown === undefined ? undefined : placementOnPage(representative.entry, shown.page, shown.bbox);
    images.push({ ...representative, placement, targetKind });
  }

  return {
    images,
    correlationClosedByBBox: closure.closedByBBox,
    correlationClosedByHash: closure.closedByHash,
    duplicatesRemoved,
  };
}
