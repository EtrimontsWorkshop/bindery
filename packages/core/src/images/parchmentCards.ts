import type { DecodedImage } from './normalizeDecodedImage.js';
import type { PixelRect } from './picturesOnGround.js';

/**
 * Cards of parchment painted on a page (the notes of a book's characters, a box of text on a torn sheet with a seal on its edge), found in a
 * render of the page by their colour: a book whose pages are stored as grids of rasters paints its cards into those rasters, cut along the
 * grid, not along the cards, so neither the rasters nor the page's text tell where a card begins. The parchment is warm (its red channel
 * above its blue), the paper of the page round it neutral or cool. Measured on one book: parchment 185/183/173 to 227/226/218 (red above blue
 * by 8 to 12), the page's paper 212/215/216 to 250/253/253 (blue above red).
 */

/** A pixel is parchment when it is this light at least (its brightest channel) ... */
const PARCHMENT_MIN_VALUE = 120;
/** ... its red channel above its blue by this much at least ... */
const PARCHMENT_MIN_WARMTH = 6;
/** ... and its red and green within this of each other (a red seal, a green leaf are no parchment). */
const PARCHMENT_MAX_RED_GREEN = 12;
/** The gaps of a card's grain and the lines of its text are closed across this share of the image's long side. */
const CLOSE_SHARE = 0.004;
/** A card covers this share of the image at least. */
const CARD_MIN_SHARE = 0.01;
/** A card fills this share of its box at least (a rectangle with torn edges); less is two cards touching at their corners ... */
const CARD_MIN_FILL = 0.85;
/** ... cut apart by wearing the blob away by up to this many pixels, until it falls into pieces that fill their boxes this well. */
const SPLIT_MAX_ERODE_PX = 12;
const SPLIT_MIN_FILL = 0.8;

function boxFilter(src: Uint8Array, w: number, h: number, r: number, grow: boolean): Uint8Array {
  // A square structuring element, applied along rows and then along columns (separable).
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    const row = y * w;
    // Count of set pixels in the window [x - r, x + r] along the row.
    for (let x = 0; x <= Math.min(w - 1, r); x++) run += src[row + x]!;
    for (let x = 0; x < w; x++) {
      const span = Math.min(w - 1, x + r) - Math.max(0, x - r) + 1;
      tmp[row + x] = grow ? (run > 0 ? 1 : 0) : run === span && x - r >= 0 && x + r < w ? 1 : 0;
      if (x + r + 1 < w) run += src[row + x + r + 1]!;
      if (x - r >= 0) run -= src[row + x - r]!;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y <= Math.min(h - 1, r); y++) run += tmp[y * w + x]!;
    for (let y = 0; y < h; y++) {
      const span = Math.min(h - 1, y + r) - Math.max(0, y - r) + 1;
      out[y * w + x] = grow ? (run > 0 ? 1 : 0) : run === span && y - r >= 0 && y + r < h ? 1 : 0;
      if (y + r + 1 < h) run += tmp[(y + r + 1) * w + x]!;
      if (y - r >= 0) run -= tmp[(y - r) * w + x]!;
    }
  }
  return out;
}

interface Blob extends PixelRect {
  pixels: number;
  fill: number;
}

function blobsOf(mask: Uint8Array, w: number, h: number, minPixels: number): Blob[] {
  const seen = new Uint8Array(w * h);
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || seen[start]) continue;
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let pixels = 0;
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const p = stack.pop()!;
      const x = p % w;
      const y = (p - x) / w;
      pixels++;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[p - 1] && !seen[p - 1]) { seen[p - 1] = 1; stack.push(p - 1); }
      if (x < w - 1 && mask[p + 1] && !seen[p + 1]) { seen[p + 1] = 1; stack.push(p + 1); }
      if (y > 0 && mask[p - w] && !seen[p - w]) { seen[p - w] = 1; stack.push(p - w); }
      if (y < h - 1 && mask[p + w] && !seen[p + w]) { seen[p + w] = 1; stack.push(p + w); }
    }
    if (pixels < minPixels) continue;
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;
    blobs.push({ x: minX, y: minY, width, height, pixels, fill: pixels / (width * height) });
  }
  return blobs;
}

/** The parchment cards on a render of a page, as boxes in its pixels (see the comment above). */
export function findParchmentCards(image: DecodedImage, options: { minPartShare?: number } = {}): PixelRect[] {
  const { width: w, height: h, rgba } = image;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = rgba[i * 4]!;
    const g = rgba[i * 4 + 1]!;
    const b = rgba[i * 4 + 2]!;
    if (rgba[i * 4 + 3]! > 16 && Math.max(r, g, b) >= PARCHMENT_MIN_VALUE && r - b >= PARCHMENT_MIN_WARMTH && Math.abs(r - g) <= PARCHMENT_MAX_RED_GREEN) mask[i] = 1;
  }
  const close = Math.max(1, Math.round(Math.max(w, h) * CLOSE_SHARE));
  const closed = boxFilter(boxFilter(mask, w, h, close, true), w, h, close, false);
  // The lines of the card's text are holes in it: everything the page's paper does not reach from the image's edge is card.
  const outside = new Uint8Array(w * h);
  const stack: number[] = [];
  const reach = (p: number): void => {
    if (!closed[p] && !outside[p]) {
      outside[p] = 1;
      stack.push(p);
    }
  };
  for (let x = 0; x < w; x++) {
    reach(x);
    reach((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    reach(y * w);
    reach(y * w + w - 1);
  }
  while (stack.length > 0) {
    const p = stack.pop()!;
    const x = p % w;
    if (x > 0) reach(p - 1);
    if (x < w - 1) reach(p + 1);
    if (p >= w) reach(p - w);
    if (p + w < w * h) reach(p + w);
  }
  const filled = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) filled[i] = outside[i] ? 0 : 1;
  // Thin bridges between cards (a seal reaching from one to the next) are cut.
  const opened = boxFilter(boxFilter(filled, w, h, close, false), w, h, close, true);
  const minPixels = CARD_MIN_SHARE * w * h;
  const cards: PixelRect[] = [];
  for (const blob of blobsOf(opened, w, h, minPixels)) {
    if (blob.fill >= CARD_MIN_FILL) {
      cards.push({ x: blob.x, y: blob.y, width: blob.width, height: blob.height });
      continue;
    }
    // Two cards touching at their corners: worn away until they come apart into rectangles.
    const within = new Uint8Array(w * h);
    for (let y = blob.y; y < blob.y + blob.height; y++) for (let x = blob.x; x < blob.x + blob.width; x++) within[y * w + x] = opened[y * w + x]!;
    for (let r = 2; r <= SPLIT_MAX_ERODE_PX; r += 2) {
      const parts = blobsOf(boxFilter(within, w, h, r, false), w, h, minPixels);
      if (parts.length >= 2 && parts.every((p) => p.fill >= SPLIT_MIN_FILL)) {
        for (const p of parts) {
          const x0 = Math.max(0, p.x - r);
          const y0 = Math.max(0, p.y - r);
          cards.push({ x: x0, y: y0, width: Math.min(w, p.x + p.width + r) - x0, height: Math.min(h, p.y + p.height + r) - y0 });
        }
        break;
      }
    }
  }
  const minPart = options.minPartShare ?? VALLEY_MIN_PART_SHARE;
  return cards.flatMap((card) => splitAtValleys(mask, rgba, w, card, SPLIT_MAX_DEPTH, minPart)).filter((c) => Math.min(c.width, c.height) >= SLIVER_MAX_SHARE * Math.max(w, h));
}

/**
 * Two cards laid edge to edge (one above the other, or side by side), the gap between them bridged by a seal or a hook on the edge of one: the
 * gap is closed into one blob that fills its box. In the warmth of the pixels themselves it is a valley: a row (or column) in the middle of the
 * card that is hardly parchment at all (measured: 0.00-0.04 of it across the gap between two cards or between a card and a warm map above it;
 * 0.51 at least inside one card of pale parchment, a drawing of bottles over half its width the lowest), the valley's sides where it rises
 * over VALLEY_EDGE_SHARE again.
 */
const VALLEY_MAX_SHARE = 0.05;
const VALLEY_EDGE_SHARE = 0.2;
/**
 * The valley lies this share of the card's side away from its ends at least: a render of one card with a margin round it holds a strip of the
 * next card too, its gap near the end (a torn edge is no valley: half of its lines are parchment still).
 */
const VALLEY_MIN_END_SHARE = 0.03;
/**
 * A cut is made only when one part at least is mostly warm (this share of its pixels at least), and only such a part is cut again: a map drawn
 * on warm paper has valleys of its own between its streets, and a card of darker parchment is warm only in patches.
 */
const VALLEY_SPLIT_MIN_WARM = 0.6;
const SPLIT_MAX_DEPTH = 3;
/**
 * Both parts of a cut are this share of the card's side at least (measured: 0.22-0.52 for two cards laid edge to edge; 0.02-0.19 for a strip of
 * a panel that is no card), a part of a few pixels apart (the page's paper at a torn edge, trimmed). A render of one card with a margin round it
 * is cut with no such bound (its strip of the next card is narrow), its parts sorted out by the caller.
 */
const VALLEY_MIN_PART_SHARE = 0.2;
/** ... and this share of the image's long side (the lowest card measured: 0.074 of it; the halves of a band of a heading cut in two: 0.034-0.046). */
const VALLEY_MIN_PART_IMAGE_SHARE = 0.06;
const VALLEY_EDGE_TRIM_PX = 3;
/** What a cut leaves at a card's edge thinner than this share of the image's long side is a sliver of paper, dropped. */
const SLIVER_MAX_SHARE = 0.01;
/**
 * A valley is a gap when this share of it at least is the page's paper (light and not warm: measured 0.76-0.97 between two cards; 0.00-0.35
 * in the band of a card's title or the shaded rows of a table on it), or is dark over this share of the card's side at least (the frame of a
 * map above a card: dark 0.63 over 0.013 of it; a rule under a title is 0.004 of it).
 */
const GAP_PAPER_MIN_VALUE = 200;
const GAP_MIN_PAPER_SHARE = 0.5;
const GAP_DARK_MIN_WIDTH_SHARE = 0.01;

function splitAtValleys(mask: Uint8Array, rgba: Uint8Array | Uint8ClampedArray, w: number, card: PixelRect, depth: number, minPart: number): PixelRect[] {
  if (depth <= 0) return [card];
  const x1 = card.x + card.width;
  const y1 = card.y + card.height;
  const rowShare = (y: number): number => {
    let n = 0;
    for (let x = card.x; x < x1; x++) n += mask[y * w + x]!;
    return n / card.width;
  };
  const colShare = (x: number): number => {
    let n = 0;
    for (let y = card.y; y < y1; y++) n += mask[y * w + x]!;
    return n / card.height;
  };
  // The run of hardly warm lines round the lowest one in the middle of the card, or null.
  const valley = (from: number, to: number, share: (i: number) => number): [number, number] | null => {
    const margin = Math.floor((to - from) * VALLEY_MIN_END_SHARE);
    let lowest = -1;
    let lowestShare = VALLEY_MAX_SHARE;
    for (let i = from + margin; i < to - margin; i++) {
      const s = share(i);
      if (s <= lowestShare) {
        lowestShare = s;
        lowest = i;
      }
    }
    if (lowest < 0) return null;
    let a = lowest;
    let b = lowest;
    while (a - 1 > from && share(a - 1) < VALLEY_EDGE_SHARE) a--;
    while (b + 1 < to - 1 && share(b + 1) < VALLEY_EDGE_SHARE) b++;
    return [a, b];
  };
  // What a valley is made of: the page's paper (a gap between two cards), or a dark band as wide as a frame (the border of a map); not the grey
  // of a title's band, a rule under it or the shaded rows of a table on the card.
  const isGap = (from: number, to: number, alongRows: boolean): boolean => {
    let paper = 0;
    let dark = 0;
    let all = 0;
    for (let i = from; i <= to; i++) {
      const [a0, a1] = alongRows ? [card.x, x1] : [card.y, y1];
      for (let j = a0; j < a1; j++) {
        const p = (alongRows ? i * w + j : j * w + i) * 4;
        const top = Math.max(rgba[p]!, rgba[p + 1]!, rgba[p + 2]!);
        if (top < PARCHMENT_MIN_VALUE) dark++;
        else if (top >= GAP_PAPER_MIN_VALUE && rgba[p]! - rgba[p + 2]! < PARCHMENT_MIN_WARMTH) paper++;
        all++;
      }
    }
    const side = alongRows ? card.height : card.width;
    return paper >= GAP_MIN_PAPER_SHARE * all || (dark >= GAP_MIN_PAPER_SHARE * all && to - from + 1 >= GAP_DARK_MIN_WIDTH_SHARE * side);
  };
  let rows = valley(card.y, y1, rowShare);
  if (rows !== null && !isGap(rows[0], rows[1], true)) rows = null;
  let cols = rows === null ? valley(card.x, x1, colShare) : null;
  if (cols !== null && !isGap(cols[0], cols[1], false)) cols = null;
  if (rows === null && cols === null) return [card];
  const parts: PixelRect[] =
    rows !== null
      ? [
          { x: card.x, y: card.y, width: card.width, height: rows[0] - card.y },
          { x: card.x, y: rows[1] + 1, width: card.width, height: y1 - rows[1] - 1 },
        ]
      : [
          { x: card.x, y: card.y, width: cols![0] - card.x, height: card.height },
          { x: cols![1] + 1, y: card.y, width: x1 - cols![1] - 1, height: card.height },
        ];
  const isWarm = (p: PixelRect): boolean => {
    let warm = 0;
    for (let y = p.y; y < p.y + p.height; y++) for (let x = p.x; x < p.x + p.width; x++) warm += mask[y * w + x]!;
    return warm >= VALLEY_SPLIT_MIN_WARM * p.width * p.height;
  };
  const kept = parts.filter((p) => p.width > 0 && p.height > 0);
  // A strip cut off is no card: a white row of a table on a panel, the band of its heading, its lower border.
  const side = rows !== null ? card.height : card.width;
  const across = (p: PixelRect): number => (rows !== null ? p.height : p.width);
  const minAcross = Math.max(minPart * side, minPart > 0 ? VALLEY_MIN_PART_IMAGE_SHARE * Math.max(w, rgba.length / 4 / w) : 0);
  if (kept.some((p) => across(p) > VALLEY_EDGE_TRIM_PX && across(p) < minAcross)) return [card];
  // A card of patchy parchment has no part mostly warm: its "valley" is one of its patches.
  if (!kept.some(isWarm)) return [card];
  return kept.flatMap((p) => (isWarm(p) ? splitAtValleys(mask, rgba, w, p, depth - 1, minPart) : [p]));
}
