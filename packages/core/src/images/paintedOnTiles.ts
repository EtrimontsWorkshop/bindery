import { rectArea, rectIntersection, type Rect } from '../geometry.js';
import type { DecodedImage } from './normalizeDecodedImage.js';

/**
 * A page stored whole as rasters (its paper, the mist and the carved pillar along its edge, and the pictures of the page painted into a grid of
 * tiles over it or into the paper's own tiles), with only its text drawn over them: the tiles cut the pictures wherever the grid runs, and none
 * of them is a picture by itself. Laid together from their own pixels, the page shows its pictures as the dark or coloured places on light,
 * greyish paper; each one that lies on two tiles or more is taken whole from the tiles under it.
 */
export const PAINTED_ON_TILES_REASON = 'Z31-picture-painted-on-page-tiles';

/** A raster of the page's grid covers at least this share of the page (smaller ones, a line of text or a rule, are not tiles). */
export const PAGE_TILE_MIN_SHARE = 0.01;
/** The tiles cover this share of the page at least: the page is stored whole in them. */
export const PAGE_OF_TILES_MIN_COVER = 0.97;
/** A raster that covers this share of the page by itself is the page's background, no tile of a picture. */
export const PAGE_BACKGROUND_MIN_SHARE = 0.9;
/** A picture is cut when at least two tiles (not the page's background) each hold this share of its box. */
export const CUT_PIECE_MIN_SHARE = 0.1;
/** Paint within this many points on both sides of a tile's edge runs across it. */
export const SEAM_SIDE_PT = 3;
/** A picture's paint runs across a tile's edge along this share of the edge within it, and this many points at least. */
export const SEAM_MIN_CROSSED_SHARE = 0.1;
export const SEAM_MIN_CROSSED_PT = 10;
/** Two tiles meet edge to edge when their edges are this close (pt). */
export const SEAM_EDGE_TOLERANCE_PT = 1.5;
/** The pieces of one raster cut into tiles are stored at one density: within this share of each other (two rasters of their own differ more). */
export const SEAM_MAX_DENSITY_DIFFERENCE = 0.1;

/**
 * A pixel of a picture: darker than this (the pillar and the mist along the page's edge never are, measured at 125 and lighter) or more
 * coloured than `PAINT_MIN_CHROMA` (the paper and its cards of parchment are 30 at most). The pictures of two books: their ink at 20 to 100,
 * their colours well over 45.
 */
export const PAINT_MAX_LUMINANCE = 110;
export const PAINT_MIN_CHROMA = 45;
/** The page is read in cells of this many points; a cell is painted when this share of its pixels is. */
export const PAINT_CELL_PT = 4;
export const PAINT_CELL_MIN_SHARE = 0.15;
/** Painted cells this many cells apart are one picture (the strokes of a drawing, the figures of one scene). */
export const PAINT_JOIN_CELLS = 3;
/** A picture covers this share of the page at least (a stamp or an emblem is 0.02). */
export const PAINTED_MIN_PAGE_SHARE = 0.01;
/**
 * Of its box, this share at least is painted. The edges of a card of parchment and a thin hook drawn on the page are 0.03 to 0.05; the
 * sketches of portraits 0.15, scenes 0.4 and more.
 */
export const PAINTED_MIN_INK_SHARE = 0.12;
/**
 * A picture laid together from the tiles is painted over this share of its box at least to be read by its pixels alone, not by the render of
 * its place with the page's text round it (a figure: 0.34). The frame of a table drawn in the tiles is mostly paper (dark bars: 0.16).
 */
export const PAINTED_DENSE_MIN_SHARE = 0.25;
/** A place over this share of the page is the page painted whole (a full-page picture, a dark page): left to how the page is taken otherwise. */
export const PAINTED_MAX_PAGE_SHARE = 0.8;
/** A place within this share of the page's width from its side edge is the pillar's dark carving there, not a picture. */
export const PAINTED_EDGE_BAND_SHARE = 0.08;

/** Whether the pixel at `i` (RGBA) is paint (see `PAINT_MAX_LUMINANCE`). */
function isPaint(rgba: Uint8ClampedArray, i: number): boolean {
  if (rgba[i + 3]! < 128) return false;
  const r = rgba[i]!;
  const g = rgba[i + 1]!;
  const b = rgba[i + 2]!;
  return 0.299 * r + 0.587 * g + 0.114 * b < PAINT_MAX_LUMINANCE || Math.max(r, g, b) - Math.min(r, g, b) > PAINT_MIN_CHROMA;
}

/** The share of `region` (PDF points) that is paint (see `isPaint`) in `view`, laid over `pageBox` (rows from the top). */
export function paintShareIn(view: DecodedImage, pageBox: Rect, region: Rect): number {
  const { width: W, height: H, rgba } = view;
  const sx = W / Math.max(1e-6, pageBox.maxX - pageBox.minX);
  const sy = H / Math.max(1e-6, pageBox.maxY - pageBox.minY);
  const x0 = Math.max(0, Math.floor((region.minX - pageBox.minX) * sx));
  const x1 = Math.min(W, Math.ceil((region.maxX - pageBox.minX) * sx));
  const y0 = Math.max(0, Math.floor((pageBox.maxY - region.maxY) * sy));
  const y1 = Math.min(H, Math.ceil((pageBox.maxY - region.minY) * sy));
  let paint = 0;
  let seen = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      seen++;
      if (isPaint(rgba, (y * W + x) * 4)) paint++;
    }
  }
  return seen > 0 ? paint / seen : 0;
}

/**
 * Whether the page is stored whole as rasters (see `PAINTED_ON_TILES_REASON`): the boxes of its rasters (PDF points) cover it, and two of them
 * at least are tiles, not the page's background (the paper of a page under a picture stored in tiles over it).
 */
export function isPageOfTiles(boxes: readonly Rect[], pageBox: Rect): boolean {
  const pageArea = rectArea(pageBox);
  if (pageArea <= 0) return false;
  const tiles = boxes.map((b) => rectIntersection(b, pageBox)).filter((b): b is Rect => b !== null && rectArea(b) >= PAGE_TILE_MIN_SHARE * pageArea);
  if (tiles.filter((b) => rectArea(b) < PAGE_BACKGROUND_MIN_SHARE * pageArea).length < 2) return false;
  // The covered area, on a grid of the tiles' own edges.
  const xs = [...new Set(tiles.flatMap((b) => [b.minX, b.maxX]))].sort((a, b) => a - b);
  const ys = [...new Set(tiles.flatMap((b) => [b.minY, b.maxY]))].sort((a, b) => a - b);
  let covered = 0;
  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < ys.length; j++) {
      const cx = (xs[i]! + xs[i + 1]!) / 2;
      const cy = (ys[j]! + ys[j + 1]!) / 2;
      if (tiles.some((b) => cx >= b.minX && cx <= b.maxX && cy >= b.minY && cy <= b.maxY)) covered += (xs[i + 1]! - xs[i]!) * (ys[j + 1]! - ys[j]!);
    }
  }
  return covered >= PAGE_OF_TILES_MIN_COVER * pageArea;
}

/** Rasters laid over one another (source over, in the order of `index`, a mirrored one mirrored back) on the page box at `pxPerPt` (nearest pixel): the page without its text. */
export function composePage(pieces: readonly { image: DecodedImage; box: Rect; index: number; flipX?: boolean; flipY?: boolean }[], pageBox: Rect, pxPerPt = 1): DecodedImage {
  const width = Math.max(1, Math.round((pageBox.maxX - pageBox.minX) * pxPerPt));
  const height = Math.max(1, Math.round((pageBox.maxY - pageBox.minY) * pxPerPt));
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (const p of [...pieces].sort((a, b) => a.index - b.index)) {
    const x0 = (p.box.minX - pageBox.minX) * pxPerPt;
    const y0 = (pageBox.maxY - p.box.maxY) * pxPerPt;
    const w = (p.box.maxX - p.box.minX) * pxPerPt;
    const h = (p.box.maxY - p.box.minY) * pxPerPt;
    if (w <= 0 || h <= 0) continue;
    for (let y = Math.max(0, Math.floor(y0)); y < Math.min(height, Math.ceil(y0 + h)); y++) {
      const ry = Math.min(p.image.height - 1, Math.max(0, Math.floor(((y + 0.5 - y0) * p.image.height) / h)));
      const sy = p.flipY === true ? p.image.height - 1 - ry : ry;
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(width, Math.ceil(x0 + w)); x++) {
        const rx = Math.min(p.image.width - 1, Math.max(0, Math.floor(((x + 0.5 - x0) * p.image.width) / w)));
        const sx = p.flipX === true ? p.image.width - 1 - rx : rx;
        const si = (sy * p.image.width + sx) * 4;
        const di = (y * width + x) * 4;
        const a = p.image.rgba[si + 3]! / 255;
        const under = rgba[di + 3]! / 255;
        const out = a + under * (1 - a);
        if (out <= 0) continue;
        for (let c = 0; c < 3; c++) rgba[di + c] = (p.image.rgba[si + c]! * a + rgba[di + c]! * under * (1 - a)) / out;
        rgba[di + 3] = out * 255;
      }
    }
  }
  return { width, height, rgba };
}

/** The pictures painted on a page laid together from its tiles (`view` spans `pageBox`, rows from the top): their boxes, in PDF points. */
export function picturesPaintedOnPage(view: DecodedImage, pageBox: Rect): Rect[] {
  const { width: W, height: H, rgba } = view;
  const pageW = pageBox.maxX - pageBox.minX;
  const pageH = pageBox.maxY - pageBox.minY;
  if (W <= 0 || H <= 0 || pageW <= 0 || pageH <= 0) return [];
  const painted = new Uint8Array(W * H);
  for (let i = 0; i < W * H; i++) if (isPaint(rgba, i * 4)) painted[i] = 1;
  const cellPx = Math.max(1, Math.round((PAINT_CELL_PT * W) / pageW));
  const CW = Math.ceil(W / cellPx);
  const CH = Math.ceil(H / cellPx);
  const cells = new Uint8Array(CW * CH);
  for (let cy = 0; cy < CH; cy++) {
    for (let cx = 0; cx < CW; cx++) {
      let n = 0;
      let all = 0;
      for (let y = cy * cellPx; y < Math.min(H, (cy + 1) * cellPx); y++) {
        for (let x = cx * cellPx; x < Math.min(W, (cx + 1) * cellPx); x++) {
          all++;
          n += painted[y * W + x]!;
        }
      }
      if (n >= PAINT_CELL_MIN_SHARE * all) cells[cy * CW + cx] = 1;
    }
  }
  // Grown by the join distance, so that the strokes of one picture touch.
  const grown = new Uint8Array(CW * CH);
  for (let cy = 0; cy < CH; cy++) {
    for (let cx = 0; cx < CW; cx++) {
      if (!cells[cy * CW + cx]) continue;
      for (let y = Math.max(0, cy - PAINT_JOIN_CELLS); y <= Math.min(CH - 1, cy + PAINT_JOIN_CELLS); y++) for (let x = Math.max(0, cx - PAINT_JOIN_CELLS); x <= Math.min(CW - 1, cx + PAINT_JOIN_CELLS); x++) grown[y * CW + x] = 1;
    }
  }
  const seen = new Uint8Array(CW * CH);
  const out: Rect[] = [];
  for (let start = 0; start < CW * CH; start++) {
    if (!grown[start] || seen[start]) continue;
    seen[start] = 1;
    const queue = [start];
    let x0 = CW;
    let y0 = CH;
    let x1 = -1;
    let y1 = -1;
    let paintedCells = 0;
    while (queue.length > 0) {
      const p = queue.pop()!;
      const x = p % CW;
      const y = (p - x) / CW;
      // The box is the painted cells' (the growth only joins them).
      if (cells[p]) {
        paintedCells++;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
      for (const q of [x > 0 ? p - 1 : -1, x < CW - 1 ? p + 1 : -1, y > 0 ? p - CW : -1, y < CH - 1 ? p + CW : -1]) {
        if (q < 0 || !grown[q] || seen[q]) continue;
        seen[q] = 1;
        queue.push(q);
      }
    }
    if (paintedCells === 0) continue;
    const px0 = x0 * cellPx;
    const px1 = Math.min(W, (x1 + 1) * cellPx);
    const py0 = y0 * cellPx;
    const py1 = Math.min(H, (y1 + 1) * cellPx);
    const boxShare = ((px1 - px0) * (py1 - py0)) / (W * H);
    if (boxShare < PAINTED_MIN_PAGE_SHARE || boxShare > PAINTED_MAX_PAGE_SHARE) continue;
    if (px1 <= PAINTED_EDGE_BAND_SHARE * W || px0 >= (1 - PAINTED_EDGE_BAND_SHARE) * W) continue;
    let ink = 0;
    for (let y = py0; y < py1; y++) for (let x = px0; x < px1; x++) ink += painted[y * W + x]!;
    if (ink < PAINTED_MIN_INK_SHARE * (px1 - px0) * (py1 - py0)) continue;
    out.push({ minX: pageBox.minX + (px0 / W) * pageW, maxX: pageBox.minX + (px1 / W) * pageW, minY: pageBox.maxY - (py1 / H) * pageH, maxY: pageBox.maxY - (py0 / H) * pageH });
  }
  return out;
}

/**
 * A pixel of a faded figure at the page's side (the carved pillar, a statue with a raven, painted pale down the page's margin): a grey lighter
 * than paint and darker than this (the paper and its mist 205 and lighter, the figure 120 to 200), with no more colour than paint has, and not
 * warmer than this (blue less red; the cards of parchment are -10 to -25, the figure 5 to 25).
 */
export const FADED_MAX_LUMINANCE = 200;
export const FADED_MIN_COOLNESS = -5;
/** A cell is faded when this share of its pixels is. */
export const FADED_CELL_MIN_SHARE = 0.5;
/** A column of cells is of the figure when this share of its cells is faded; the figure's columns run on from the page's side. */
export const FADED_COLUMN_MIN_SHARE = 0.3;
/** The figure runs along this share of the page's height at least, in a band this share of its width at most (a column, not a picture). */
export const FADED_MIN_HEIGHT_SHARE = 0.5;
export const FADED_MAX_WIDTH_SHARE = 0.3;
export const FADED_MIN_WIDTH_PT = 16;

function isFaded(rgba: Uint8ClampedArray, i: number): boolean {
  if (rgba[i + 3]! < 128) return false;
  const r = rgba[i]!;
  const g = rgba[i + 1]!;
  const b = rgba[i + 2]!;
  const l = 0.299 * r + 0.587 * g + 0.114 * b;
  return l >= PAINT_MAX_LUMINANCE && l < FADED_MAX_LUMINANCE && Math.max(r, g, b) - Math.min(r, g, b) <= PAINT_MIN_CHROMA && b - r >= FADED_MIN_COOLNESS;
}

/** A raster of a faded figure stands at the page's side, this many times taller than wide at least (a strip of the pillar stored whole). */
export const FADED_STRIP_MIN_ASPECT = 2.5;
/** Its pixels are faded (see `isFaded`) this share at least, and the rest the paper but for this share (no paint: a picture over it). */
export const FADED_STRIP_MIN_SHARE = 0.25;
export const FADED_STRIP_MAX_PAINT_SHARE = 0.02;

/**
 * A raster of a faded figure at the page's side stored on its own (not in the page's tiles): pale grey and paper only, no paint (see
 * `figuresFadedAtPageSide`). Its box is judged by the caller (at the page's side, a strip).
 */
export function isFadedFigureStrip(image: DecodedImage): boolean {
  const { rgba, width, height } = image;
  let faded = 0;
  let paint = 0;
  let seen = 0;
  for (let i = 0; i < width * height * 4; i += 4) {
    if (rgba[i + 3]! < 128) continue;
    seen++;
    if (isFaded(rgba, i)) {
      faded++;
      continue;
    }
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    if (0.299 * r + 0.587 * g + 0.114 * b < FADED_MAX_LUMINANCE || Math.max(r, g, b) - Math.min(r, g, b) > PAINT_MIN_CHROMA) paint++;
  }
  return seen > 0 && faded >= FADED_STRIP_MIN_SHARE * seen && paint <= FADED_STRIP_MAX_PAINT_SHARE * seen;
}

/**
 * The faded figures painted down a side of a page laid together from its tiles (`view` spans `pageBox`, rows from the top): too pale for paint
 * (see `isFaded`), standing in the page's margin from its edge, the height of the page or most of it. Their boxes, in PDF points.
 */
export function figuresFadedAtPageSide(view: DecodedImage, pageBox: Rect): Rect[] {
  const { width: W, height: H, rgba } = view;
  const pageW = pageBox.maxX - pageBox.minX;
  const pageH = pageBox.maxY - pageBox.minY;
  if (W <= 0 || H <= 0 || pageW <= 0 || pageH <= 0) return [];
  const cellPx = Math.max(1, Math.round((PAINT_CELL_PT * 2 * W) / pageW));
  const CW = Math.ceil(W / cellPx);
  const CH = Math.ceil(H / cellPx);
  const cells = new Uint8Array(CW * CH);
  for (let cy = 0; cy < CH; cy++) {
    for (let cx = 0; cx < CW; cx++) {
      let n = 0;
      let all = 0;
      for (let y = cy * cellPx; y < Math.min(H, (cy + 1) * cellPx); y++) {
        for (let x = cx * cellPx; x < Math.min(W, (cx + 1) * cellPx); x++) {
          all++;
          if (isFaded(rgba, (y * W + x) * 4)) n++;
        }
      }
      if (n >= FADED_CELL_MIN_SHARE * all) cells[cy * CW + cx] = 1;
    }
  }
  const columnShare = (cx: number): number => {
    let n = 0;
    for (let cy = 0; cy < CH; cy++) n += cells[cy * CW + cx]!;
    return n / CH;
  };
  const out: Rect[] = [];
  for (const fromRight of [false, true]) {
    const columns: number[] = [];
    for (let k = 0; k < CW; k++) {
      const cx = fromRight ? CW - 1 - k : k;
      if (columnShare(cx) < FADED_COLUMN_MIN_SHARE) break;
      columns.push(cx);
    }
    if (columns.length === 0) continue;
    const c0 = Math.min(...columns);
    const c1 = Math.max(...columns);
    const px0 = c0 * cellPx;
    const px1 = Math.min(W, (c1 + 1) * cellPx);
    const widthPt = ((px1 - px0) / W) * pageW;
    if (widthPt < FADED_MIN_WIDTH_PT || px1 - px0 > FADED_MAX_WIDTH_SHARE * W) continue;
    // Its rows: from the first to the last whose cells within the band are faded by the column's share.
    let r0 = -1;
    let r1 = -1;
    for (let cy = 0; cy < CH; cy++) {
      let n = 0;
      for (let cx = c0; cx <= c1; cx++) n += cells[cy * CW + cx]!;
      if (n < FADED_COLUMN_MIN_SHARE * (c1 - c0 + 1)) continue;
      if (r0 < 0) r0 = cy;
      r1 = cy;
    }
    if (r0 < 0) continue;
    const py0 = r0 * cellPx;
    const py1 = Math.min(H, (r1 + 1) * cellPx);
    if (py1 - py0 < FADED_MIN_HEIGHT_SHARE * H) continue;
    // And out from the band as far as the figure reaches on any of its rows (an arm, a coil held out into the margin), over a cell's gap.
    let inner = fromRight ? c0 : c1;
    for (let cy = r0; cy <= r1; cy++) {
      let reach = fromRight ? c0 : c1;
      for (let cx = reach; fromRight ? cx >= 0 : cx < CW; cx += fromRight ? -1 : 1) {
        const next = cx + (fromRight ? -1 : 1);
        if (cells[cy * CW + cx]) reach = cx;
        else if (next < 0 || next >= CW || !cells[cy * CW + next]) break;
      }
      inner = fromRight ? Math.min(inner, reach) : Math.max(inner, reach);
    }
    const ex0 = fromRight ? inner * cellPx : px0;
    const ex1 = fromRight ? px1 : Math.min(W, (inner + 1) * cellPx);
    if (ex1 - ex0 > FADED_MAX_WIDTH_SHARE * W) continue;
    out.push({ minX: pageBox.minX + (ex0 / W) * pageW, maxX: pageBox.minX + (ex1 / W) * pageW, minY: pageBox.maxY - (py1 / H) * pageH, maxY: pageBox.maxY - (py0 / H) * pageH });
  }
  return out;
}

/** The page's text covers this share of a raster at least: a card of the text (a letter on parchment, a seal on a card). */
export const CARD_OF_TEXT_MIN_COVERAGE = 0.3;
/** ... and it is a card set against a picture, no tile of it, when this share of it lies within the picture. */
export const CARD_AGAINST_PICTURE_MIN_INSIDE = 0.8;

/**
 * Whether a raster of the page is a card of its text set against a picture painted on the page (a card of parchment under a portrait), no tile
 * of the picture: it lies within the picture, mostly under the page's text. A piece of a card that a medallion lies over at its corner is a tile
 * of the medallion.
 */
export function isCardAgainstPicture(tile: Rect, region: Rect, textCoverageOfTile: number): boolean {
  return rectArea(rectIntersection(tile, region) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 }) >= CARD_AGAINST_PICTURE_MIN_INSIDE * rectArea(tile) && textCoverageOfTile >= CARD_OF_TEXT_MIN_COVERAGE;
}

/**
 * `region` cut back from one of its sides so that it no longer overlaps `piece` (a card of the page's text at the picture's edge), from the side
 * that loses least, when that loses at most `maxLoss` of it; `null` when no side does (a card in the middle of a side stays in the picture).
 */
export function trimAwayFrom(region: Rect, piece: Rect, maxLoss: number): Rect | null {
  if (rectIntersection(region, piece) === null) return region;
  const area = rectArea(region);
  const cuts: Rect[] = [];
  if (piece.minY > region.minY) cuts.push({ ...region, maxY: piece.minY });
  if (piece.maxY < region.maxY) cuts.push({ ...region, minY: piece.maxY });
  if (piece.maxX < region.maxX) cuts.push({ ...region, minX: piece.maxX });
  if (piece.minX > region.minX) cuts.push({ ...region, maxX: piece.minX });
  const kept = cuts.filter((c) => c.maxX > c.minX && c.maxY > c.minY && area - rectArea(c) <= maxLoss * area).sort((a, b) => rectArea(b) - rectArea(a));
  return kept[0] ?? null;
}

/** A raster's box and its pixels per point. */
export interface TileBox {
  readonly box: Rect;
  readonly density: number;
}

/**
 * Whether a picture painted on the page lies cut on the tiles: two tiles (not the page's background) each holding `CUT_PIECE_MIN_SHARE` of it
 * meet edge to edge within it, stored alike (pixel densities within `SEAM_MAX_DENSITY_DIFFERENCE`, the pieces of one raster cut up), and its
 * paint runs on across their seam (see `SEAM_MIN_CROSSED_SHARE`). Pictures of their own set side by side (a row of small pictures) have the
 * paper between them; a picture against a panel of the page beside it is another raster, stored otherwise.
 */
export function isCutByTiles(view: DecodedImage, region: Rect, tiles: readonly TileBox[], pageBox: Rect): boolean {
  const regionArea = rectArea(region);
  if (regionArea <= 0) return false;
  const pieces = tiles.filter((t) => rectArea(t.box) < PAGE_BACKGROUND_MIN_SHARE * rectArea(pageBox) && rectArea(rectIntersection(t.box, region) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 }) >= CUT_PIECE_MIN_SHARE * regionArea);
  if (pieces.length < 2) return false;
  const { width: W, height: H } = view;
  const sx = W / (pageBox.maxX - pageBox.minX);
  const sy = H / (pageBox.maxY - pageBox.minY);
  const px = (x: number): number => Math.round((x - pageBox.minX) * sx);
  const py = (y: number): number => Math.round((pageBox.maxY - y) * sy);
  const paintNear = (x0: number, x1: number, y0: number, y1: number): boolean => {
    for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) for (let x = Math.max(0, x0); x <= Math.min(W - 1, x1); x++) if (isPaint(view.rgba, (y * W + x) * 4)) return true;
    return false;
  };
  const side = Math.max(1, Math.round(SEAM_SIDE_PT * sx));
  const crossed = (count: number, length: number): boolean => length > 0 && count >= Math.max(SEAM_MIN_CROSSED_PT * sx, SEAM_MIN_CROSSED_SHARE * length);
  const alike = (a: TileBox, b: TileBox): boolean => Math.abs(a.density - b.density) <= SEAM_MAX_DENSITY_DIFFERENCE * Math.max(a.density, b.density);
  for (const a of pieces) {
    for (const b of pieces) {
      if (a === b || !alike(a, b)) continue;
      // b to the right of a: the seam at a's right edge, along what they share of their height within the picture.
      if (Math.abs(a.box.maxX - b.box.minX) <= SEAM_EDGE_TOLERANCE_PT && a.box.maxX > region.minX + SEAM_SIDE_PT && a.box.maxX < region.maxX - SEAM_SIDE_PT) {
        const e = px(a.box.maxX);
        const from = py(Math.min(a.box.maxY, b.box.maxY, region.maxY));
        const to = py(Math.max(a.box.minY, b.box.minY, region.minY));
        let count = 0;
        for (let y = from; y < to; y++) if (paintNear(e - side, e - 1, y, y) && paintNear(e + 1, e + side, y, y)) count++;
        if (crossed(count, to - from)) return true;
      }
      // b under a: the seam at a's foot.
      if (Math.abs(a.box.minY - b.box.maxY) <= SEAM_EDGE_TOLERANCE_PT && a.box.minY > region.minY + SEAM_SIDE_PT && a.box.minY < region.maxY - SEAM_SIDE_PT) {
        const e = py(a.box.minY);
        const from = px(Math.max(a.box.minX, b.box.minX, region.minX));
        const to = px(Math.min(a.box.maxX, b.box.maxX, region.maxX));
        let count = 0;
        for (let x = from; x < to; x++) if (paintNear(x, x, e - side, e - 1) && paintNear(x, x, e + 1, e + side)) count++;
        if (crossed(count, to - from)) return true;
      }
    }
  }
  return false;
}

/** A rule laid over a picture's edge is this thin at most, as a share of the picture's side across it... */
export const EDGE_RULE_MAX_THICKNESS = 0.03;
/** ...runs along this share of the picture's side at least... */
export const EDGE_RULE_MIN_LENGTH = 0.4;
/** ...and lies this near the picture's edge at most, as a share of the picture's side across it. */
export const EDGE_RULE_MAX_DEPTH = 0.1;

/**
 * The picture's region cut at a thin rule laid over it near one of its edges: the foot of a box (its rule, studded) that overlaps the top of a
 * picture pieced of tiles, the band past it being the box's and the page's, not the picture's. `null` when no such rule lies on it.
 */
export function regionClearOfEdgeRules(region: Rect, rules: readonly Rect[]): Rect | null {
  const width = region.maxX - region.minX;
  const height = region.maxY - region.minY;
  if (width <= 0 || height <= 0) return null;
  let { minX, minY, maxX, maxY } = region;
  for (const r of rules) {
    const w = r.maxX - r.minX;
    const h = r.maxY - r.minY;
    const insideX = r.minX >= region.minX - 1 && r.maxX <= region.maxX + 1;
    const insideY = r.minY >= region.minY - 1 && r.maxY <= region.maxY + 1;
    if (!insideX || !insideY) continue;
    if (h <= EDGE_RULE_MAX_THICKNESS * height && w >= EDGE_RULE_MIN_LENGTH * width) {
      if (region.maxY - r.maxY <= EDGE_RULE_MAX_DEPTH * height) maxY = Math.min(maxY, r.minY);
      else if (r.minY - region.minY <= EDGE_RULE_MAX_DEPTH * height) minY = Math.max(minY, r.maxY);
    } else if (w <= EDGE_RULE_MAX_THICKNESS * width && h >= EDGE_RULE_MIN_LENGTH * height) {
      if (region.maxX - r.maxX <= EDGE_RULE_MAX_DEPTH * width) maxX = Math.min(maxX, r.minX);
      else if (r.minX - region.minX <= EDGE_RULE_MAX_DEPTH * width) minX = Math.max(minX, r.maxX);
    }
  }
  if (minX === region.minX && minY === region.minY && maxX === region.maxX && maxY === region.maxY) return null;
  return { minX, minY, maxX, maxY };
}

/** A pixel of the page is its paper's from this luminance: the paper is the most frequent light colour of the page about the picture. */
export const PAPER_MIN_LUMINANCE = 180;

/**
 * The colour of the page's paper in `view` (the page laid together from its tiles, spanning `pageBox`, rows from the top): the most frequent light
 * colour of the page outside `region` (PDF points), averaged. `null` when the page about the picture has no light colour.
 */
export function paperColourAround(view: DecodedImage, pageBox: Rect, region: Rect): [number, number, number] | null {
  const { width: W, height: H, rgba } = view;
  const sx = W / Math.max(1e-6, pageBox.maxX - pageBox.minX);
  const sy = H / Math.max(1e-6, pageBox.maxY - pageBox.minY);
  const rx0 = (region.minX - pageBox.minX) * sx;
  const rx1 = (region.maxX - pageBox.minX) * sx;
  const ry0 = (pageBox.maxY - region.maxY) * sy;
  const ry1 = (pageBox.maxY - region.minY) * sy;
  const bins = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x >= rx0 && x < rx1 && y >= ry0 && y < ry1) continue;
      const i = (y * W + x) * 4;
      if (rgba[i + 3]! < 128) continue;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      if (0.299 * r + 0.587 * g + 0.114 * b < PAPER_MIN_LUMINANCE) continue;
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
      const bin = bins.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
      bin.n++;
      bin.r += r;
      bin.g += g;
      bin.b += b;
      bins.set(key, bin);
    }
  }
  let best: { n: number; r: number; g: number; b: number } | null = null;
  for (const bin of bins.values()) if (best === null || bin.n > best.n) best = bin;
  return best === null ? null : [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)];
}

/** A card's box is painted over when this share of it shows light in the picture at least (the card itself; a box mostly of the picture is left). */
export const PAPER_PATCH_MIN_LIGHT_SHARE = 0.6;
/** ...and its light differs from the paper's colour this much on average (largest channel difference) at least: a card, not the paper itself. */
export const PAPER_PATCH_MIN_CARD_DIFFERENCE = 10;

/**
 * `image` (the picture of `region`, PDF points, rows from the top) with `boxes` painted over, opaque, in `rgb`: those that show a light card
 * unlike the paper (see `PAPER_PATCH_MIN_LIGHT_SHARE`, `PAPER_PATCH_MIN_CARD_DIFFERENCE`). `null` when none does.
 */
export function paintedOverInPaper(image: DecodedImage, region: Rect, boxes: readonly Rect[], rgb: readonly [number, number, number]): DecodedImage | null {
  const { width: W, height: H } = image;
  const sx = W / Math.max(1e-6, region.maxX - region.minX);
  const sy = H / Math.max(1e-6, region.maxY - region.minY);
  const rgba = new Uint8ClampedArray(image.rgba);
  let painted = false;
  for (const box of boxes) {
    const x0 = Math.max(0, Math.floor((box.minX - region.minX) * sx));
    const x1 = Math.min(W, Math.ceil((box.maxX - region.minX) * sx));
    const y0 = Math.max(0, Math.floor((region.maxY - box.maxY) * sy));
    const y1 = Math.min(H, Math.ceil((region.maxY - box.minY) * sy));
    let light = 0;
    let off = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        const r = image.rgba[i]!;
        const g = image.rgba[i + 1]!;
        const b = image.rgba[i + 2]!;
        if (image.rgba[i + 3]! < 128 || 0.299 * r + 0.587 * g + 0.114 * b < PAPER_MIN_LUMINANCE) continue;
        light++;
        off += Math.max(Math.abs(r - rgb[0]), Math.abs(g - rgb[1]), Math.abs(b - rgb[2]));
      }
    }
    // (a box of the paper itself, with text on it, is no card: it would only paint the picture over where the picture runs into it)
    if (light < PAPER_PATCH_MIN_LIGHT_SHARE * (x1 - x0) * (y1 - y0) || off < PAPER_PATCH_MIN_CARD_DIFFERENCE * light) continue;
    painted = true;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        rgba[i] = rgb[0];
        rgba[i + 1] = rgb[1];
        rgba[i + 2] = rgb[2];
        rgba[i + 3] = 255;
      }
    }
  }
  return painted ? { width: W, height: H, rgba } : null;
}
