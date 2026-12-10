import { describe, expect, it } from 'vitest';
import { findSingleCardOnGround } from '../../src/images/singleCardOnGround.js';
import { differingShare } from '../../src/images/extractUnit.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

const WIDTH = 600;
const HEIGHT = 840;
const PAPER: [number, number, number] = [247, 242, 231];

function page(paint: (x: number, y: number) => [number, number, number] | null): DecodedImage {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const [r, g, b] = paint(x, y) ?? PAPER;
      const at = (y * WIDTH + x) * 4;
      rgba[at] = r;
      rgba[at + 1] = g;
      rgba[at + 2] = b;
      rgba[at + 3] = 255;
    }
  }
  return { width: WIDTH, height: HEIGHT, rgba };
}

/** The book's frame: a dark band along each edge of the page. */
const frame = (x: number, y: number): [number, number, number] | null => (x < 12 || y < 12 || x >= WIDTH - 12 || y >= HEIGHT - 12 ? [40, 50, 90] : null);

describe('findSingleCardOnGround', () => {
  it('finds a faintly yellowed sheet on white paper, its margins hardly darker than the paper', () => {
    const image = page((x, y) => {
      const f = frame(x, y);
      if (f) return f;
      // The paper 247,242,231; the sheet 8 to 9 darker in each channel.
      if (x >= 80 && x < 520 && y >= 140 && y < 700) return y % 24 < 4 && x > 100 && x < 500 ? [50, 40, 30] : [239, 233, 222];
      return null;
    });
    const sheet = findSingleCardOnGround(image)!;
    expect(sheet).not.toBeNull();
    expect(Math.abs(sheet.x - 80)).toBeLessThanOrEqual(6);
    expect(Math.abs(sheet.x + sheet.width - 520)).toBeLessThanOrEqual(6);
  });

  it('finds a sheet of tan paper laid upright on the page, with lines of print on it', () => {
    const image = page((x, y) => {
      const f = frame(x, y);
      if (f) return f;
      if (x >= 80 && x < 520 && y >= 140 && y < 700) return y % 24 < 4 && x > 100 && x < 500 ? [50, 40, 30] : [228, 210, 175];
      return null;
    });
    const sheet = findSingleCardOnGround(image)!;
    expect(sheet).not.toBeNull();
    expect(Math.abs(sheet.x - 80)).toBeLessThanOrEqual(6);
    expect(Math.abs(sheet.y - 140)).toBeLessThanOrEqual(6);
    expect(Math.abs(sheet.x + sheet.width - 520)).toBeLessThanOrEqual(6);
    expect(Math.abs(sheet.y + sheet.height - 700)).toBeLessThanOrEqual(6);
  });

  it('leaves a page of plain paper, a sheet running off the page, and a small card', () => {
    expect(findSingleCardOnGround(page(frame))).toBeNull();
    const offEdge = page((x, y) => (x >= 80 && x < 520 && y < 700 ? [228, 210, 175] : frame(x, y)));
    expect(findSingleCardOnGround(offEdge)).toBeNull();
    const small = page((x, y) => frame(x, y) ?? (x >= 250 && x < 350 && y >= 380 && y < 460 ? [228, 210, 175] : null));
    expect(findSingleCardOnGround(small)).toBeNull();
  });
});

describe('differingShare', () => {
  const sheet = (w: number, h: number, ink: (x: number, y: number) => boolean) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgba.set(ink(x, y) ? [40, 30, 20, 255] : [235, 228, 215, 255], (y * w + x) * 4);
    return { width: w, height: h, rgba };
  };
  it('tells the writing the page draws over a blank sheet of its raster, whatever their sizes', () => {
    const blank = sheet(100, 140, () => false);
    const written = sheet(300, 420, (x, y) => y % 30 < 6 && x > 30 && x < 270);
    expect(differingShare(written, blank)).toBeGreaterThan(0.1);
  });
  it('finds the sheet alike in the render when nothing is drawn over it', () => {
    expect(differingShare(sheet(300, 420, () => false), sheet(100, 140, () => false))).toBe(0);
  });
});
