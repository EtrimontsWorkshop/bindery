import { describe, expect, it } from 'vitest';
import { findSheetAroundPrint, findTopSheetByItsLines } from '../../src/images/topSheetOfStack.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

const WIDTH = 700;
const HEIGHT = 900;
const CX = 350;
const CY = 460;
/** The top sheet's half width and half height, in its own frame. */
const HALF_W = 250;
const HALF_H = 330;

type Box = { x0: number; y0: number; x1: number; y1: number };

/** Into the frame of a sheet turned `deg` clockwise about the middle: u along its lines, v across them. */
function frame(x: number, y: number, deg: number): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [(x - CX) * Math.cos(t) + (y - CY) * Math.sin(t), -(x - CX) * Math.sin(t) + (y - CY) * Math.cos(t)];
}

/** Out of that frame, back to the page's pixels. */
function fromFrame(u: number, v: number, deg: number): [number, number] {
  const t = (deg * Math.PI) / 180;
  return [CX + u * Math.cos(t) - v * Math.sin(t), CY + u * Math.sin(t) + v * Math.cos(t)];
}

/**
 * A stack on a light page: a sheet under, turned the other way and a little larger, and the top sheet turned `deg`, lines of print on it. The
 * page's words: the envelope of each line of print, in pixels.
 */
function stack(deg: number): { image: DecodedImage; words: Box[] } {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const lineAt = (v: number): boolean => v > -HALF_H + 40 && v < HALF_H - 40 && ((v + HALF_H) % 28) < 6;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      let lum = 196 + ((x * 7 + y * 3) % 6);
      const [bu, bv] = frame(x, y, -deg);
      if (Math.abs(bu) <= HALF_W + 30 && Math.abs(bv) <= HALF_H + 25) lum = 214 + ((x + y * 5) % 5);
      const [u, v] = frame(x, y, deg);
      if (Math.abs(u) <= HALF_W && Math.abs(v) <= HALF_H) lum = Math.abs(u) <= HALF_W - 40 && lineAt(v) ? 60 : 236 + ((x * 3 + y) % 4);
      rgba.set([lum, lum, lum - 6, 255], (y * WIDTH + x) * 4);
    }
  }
  const words: Box[] = [];
  for (let v = -HALF_H + 40; v < HALF_H - 40; v++) {
    if (!lineAt(v) || lineAt(v - 1)) continue;
    const corners = [fromFrame(-(HALF_W - 40), v, deg), fromFrame(HALF_W - 40, v, deg), fromFrame(HALF_W - 40, v + 6, deg), fromFrame(-(HALF_W - 40), v + 6, deg)];
    words.push({ x0: Math.min(...corners.map((c) => c[0])), x1: Math.max(...corners.map((c) => c[0])), y0: Math.min(...corners.map((c) => c[1])), y1: Math.max(...corners.map((c) => c[1])) });
  }
  return { image: { width: WIDTH, height: HEIGHT, rgba }, words };
}

describe('findSheetAroundPrint', () => {
  it('finds the edges of the top sheet of a stack round its print, at the turn of its text', () => {
    const { image, words } = stack(4);
    const sheet = findSheetAroundPrint(image, 4, words);
    expect(sheet).not.toBeNull();
    const want = [fromFrame(-HALF_W, -HALF_H, 4), fromFrame(HALF_W, -HALF_H, 4), fromFrame(HALF_W, HALF_H, 4), fromFrame(-HALF_W, HALF_H, 4)];
    sheet!.corners.forEach((c, i) => {
      expect(Math.abs(c.x - want[i]![0])).toBeLessThanOrEqual(8);
      expect(Math.abs(c.y - want[i]![1])).toBeLessThanOrEqual(8);
    });
  });

  it('leaves print set upright, and print with no edge round it', () => {
    const { image, words } = stack(4);
    expect(findSheetAroundPrint(image, 0.5, words)).toBeNull();
    const plain: DecodedImage = { width: WIDTH, height: HEIGHT, rgba: new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(230) };
    expect(findSheetAroundPrint(plain, 4, words)).toBeNull();
  });
});

/**
 * A stack whose print is drawn into its pixels: a sheet under, turned the other way and larger, with lines of words of its own, and the top
 * sheet turned `deg`, lines of words on it (dark dashes, gaps between them).
 */
function drawnStack(deg: number): DecodedImage {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const words = (u: number, v: number, half: number): boolean => {
    const row = (v + 1000) % 24;
    return Math.abs(u) <= half - 30 && row >= 4 && row < 10 && (Math.floor((u + 1000) / 9) * 7) % 11 < 8;
  };
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      let lum = 150 + ((x * 7 + y * 3) % 9);
      const [bu, bv] = frame(x, y, -3);
      if (Math.abs(bu) <= 320 && Math.abs(bv) <= 420) lum = words(bu, bv, 320) ? 50 : 214;
      const [u, v] = frame(x, y, deg);
      if (Math.abs(u) <= HALF_W && Math.abs(v) <= HALF_H) lum = Math.abs(v) <= HALF_H - 30 && words(u, v, HALF_W) ? 40 : 238;
      rgba.set([lum, lum, lum - 4, 255], (y * WIDTH + x) * 4);
    }
  }
  return { width: WIDTH, height: HEIGHT, rgba };
}

describe('findTopSheetByItsLines', () => {
  it('finds the top sheet of a stack by the turn of the lines drawn on it, and its edges round them', () => {
    const sheet = findTopSheetByItsLines(drawnStack(5));
    expect(sheet).not.toBeNull();
    const want = [fromFrame(-HALF_W, -HALF_H, 5), fromFrame(HALF_W, -HALF_H, 5), fromFrame(HALF_W, HALF_H, 5), fromFrame(-HALF_W, HALF_H, 5)];
    sheet!.corners.forEach((c, i) => {
      expect(Math.abs(c.x - want[i]![0])).toBeLessThanOrEqual(10);
      expect(Math.abs(c.y - want[i]![1])).toBeLessThanOrEqual(10);
    });
  });

  it('leaves a sheet laid upright, and a page without lines of print', () => {
    expect(findTopSheetByItsLines(drawnStack(0.5))).toBeNull();
    const plain: DecodedImage = { width: WIDTH, height: HEIGHT, rgba: new Uint8ClampedArray(WIDTH * HEIGHT * 4).fill(230) };
    expect(findTopSheetByItsLines(plain)).toBeNull();
  });
});

/**
 * A sheet of print turned `deg` on a white page, running off its right and bottom edges, with a photograph (dark, in a white frame) laid
 * upright over its left part. The photograph's outline, a little inside its frame, is returned with it.
 */
function sheetUnderPhoto(deg: number): { image: DecodedImage; cover: { corners: { x: number; y: number }[] }; sheetTop: number } {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const sheetTop = -250;
  const words = (u: number, v: number): boolean => {
    const row = (v + 1000) % 22;
    return u > -200 && v > sheetTop + 40 && row >= 4 && row < 10 && (Math.floor((u + 1000) / 9) * 7) % 11 < 8;
  };
  const photo = { x0: 40, y0: 200, x1: 330, y1: 640 };
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      let lum = 250;
      const [u, v] = frame(x, y, deg);
      if (u >= -260 && v >= sheetTop) lum = words(u, v) ? 45 : 222;
      if (x >= photo.x0 && x < photo.x1 && y >= photo.y0 && y < photo.y1) {
        const inner = x >= photo.x0 + 14 && x < photo.x1 - 14 && y >= photo.y0 + 14 && y < photo.y1 - 14;
        lum = inner ? 30 + ((x * 13 + y * 7) % 60) : 248;
      }
      rgba.set([lum, lum, lum - 4, 255], (y * WIDTH + x) * 4);
    }
  }
  const cover = {
    corners: [
      { x: photo.x0 + 24, y: photo.y0 + 24 },
      { x: photo.x1 - 24, y: photo.y0 + 24 },
      { x: photo.x1 - 24, y: photo.y1 - 24 },
      { x: photo.x0 + 24, y: photo.y1 - 24 },
    ],
  };
  return { image: { width: WIDTH, height: HEIGHT, rgba }, cover, sheetTop };
}

describe('findTopSheetByItsLines beside a photograph', () => {
  it('finds the sheet a photograph lies on by its lines, along its top edge, running off the page', () => {
    const { image, cover, sheetTop } = sheetUnderPhoto(8);
    const sheet = findTopSheetByItsLines(image, cover);
    expect(sheet).not.toBeNull();
    const [tl, tr] = sheet!.corners;
    expect((Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI).toBeCloseTo(8, 0);
    expect(Math.abs(frame(tl.x, tl.y, 8)[1] - sheetTop)).toBeLessThanOrEqual(10);
    expect(tr.x).toBeGreaterThan(WIDTH - 60);
  });

  it('leaves a page with no lines of print beside the photograph', () => {
    const { image, cover } = sheetUnderPhoto(8);
    const plain: DecodedImage = { width: WIDTH, height: HEIGHT, rgba: new Uint8ClampedArray(image.rgba) };
    for (let p = 0; p < WIDTH * HEIGHT; p++) {
      const x = p % WIDTH;
      const y = Math.floor(p / WIDTH);
      if (!(x >= 40 && x < 330 && y >= 200 && y < 640)) plain.rgba.set([236, 236, 232, 255], p * 4);
    }
    expect(findTopSheetByItsLines(plain, cover)).toBeNull();
  });
});

describe('findTopSheetByItsLines read from all of the raster', () => {
  it('finds a top sheet that runs off two sides of the page by the lines of all of it, when the middle tells nothing', () => {
    const { image, sheetTop } = sheetUnderPhoto(8);
    const sheet = findTopSheetByItsLines(image);
    expect(sheet).not.toBeNull();
    const [tl, tr] = sheet!.corners;
    expect((Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI).toBeCloseTo(8, 0);
    expect(Math.abs(frame(tl.x, tl.y, 8)[1] - sheetTop)).toBeLessThanOrEqual(10);
  });
});
