import { describe, expect, it } from 'vitest';
import { takeCard } from '../../src/images/cardsOnGround.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';
import { findPrintOnGround } from '../../src/images/printOnGround.js';

const WIDTH = 600;
const HEIGHT = 800;
const GROUND: [number, number, number] = [12, 60, 32];

/** A page of dark green felt, a print turned by `deg` laid on it: a white border round a photo of brown and blue, tape over two corners. */
function board(deg: number, withPrint = true): DecodedImage {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const t = (deg * Math.PI) / 180;
  const cx = 300;
  const cy = 420;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      // Mottled ground.
      let px: [number, number, number] = [GROUND[0] + ((x * 7 + y * 3) % 9), GROUND[1] + ((x + y * 5) % 13), GROUND[2] + ((x * 3 + y) % 7)];
      if (withPrint) {
        const u = (x - cx) * Math.cos(t) + (y - cy) * Math.sin(t);
        const v = -(x - cx) * Math.sin(t) + (y - cy) * Math.cos(t);
        if (Math.abs(u) <= 200 && Math.abs(v) <= 140) px = Math.abs(u) <= 188 && Math.abs(v) <= 128 ? (v < 0 ? [70, 90, 160] : [120, 80, 50]) : [246, 246, 244];
        // Tape over the top left and the bottom right corners, cream.
        if ((Math.abs(u + 190) <= 40 || Math.abs(u - 190) <= 40) && (Math.abs(v + 140) <= 14 || Math.abs(v - 140) <= 14) && Math.sign(u) === Math.sign(v)) px = [232, 214, 170];
      }
      rgba.set([...px, 255], (y * WIDTH + x) * 4);
    }
  }
  return { width: WIDTH, height: HEIGHT, rgba };
}

/**
 * A page of mottled cream paper, a print turned by `deg` laid on it and running off its right edge: a pure white border round a photo of
 * brown and orange; white specks on the paper above it (a note's highlights). `paper` sets the paper's tone.
 */
function paperPage(deg: number, paper = 226): DecodedImage {
  const rgba = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  const t = (deg * Math.PI) / 180;
  const cx = 360;
  const cy = 560;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const m = (x * 7 + y * 3) % 11;
      let px: [number, number, number] = [paper + 8 - m, paper + 3 - m, paper - m];
      // Specks of white on the paper, alone.
      if (y < 300 && x % 37 === 0 && y % 41 === 0) px = [252, 252, 252];
      const u = (x - cx) * Math.cos(t) + (y - cy) * Math.sin(t);
      const v = -(x - cx) * Math.sin(t) + (y - cy) * Math.cos(t);
      if (Math.abs(u) <= 280 && Math.abs(v) <= 170) px = Math.abs(u) <= 268 && Math.abs(v) <= 158 ? (u < 0 ? [70, 50, 40] : [220, 120, 50]) : [252, 252, 250];
      rgba.set([...px, 255], (y * WIDTH + x) * 4);
    }
  }
  return { width: WIDTH, height: HEIGHT, rgba };
}

describe('findPrintOnGround', () => {
  it('finds a print laid askew on light paper, over the page edge, and takes the photo within its border, straight', () => {
    const image = paperPage(-7);
    const print = findPrintOnGround(image);
    expect(print).not.toBeNull();
    const photo = takeCard(image, print!);
    // The photo is 536 x 316 within the border, less what runs off the raster on the right.
    expect(photo.width).toBeGreaterThan(330);
    expect(photo.width).toBeLessThanOrEqual(540);
    expect(photo.height).toBeGreaterThan(290);
    expect(photo.height).toBeLessThanOrEqual(320);
    // No white of the border and no paper in it.
    let off = 0;
    for (let at = 0; at < photo.rgba.length; at += 4) {
      const [r, g, b] = [photo.rgba[at]!, photo.rgba[at + 1]!, photo.rgba[at + 2]!];
      if (Math.min(r, g, b) > 200) off++;
    }
    expect(off / (photo.width * photo.height)).toBeLessThan(0.02);
  });

  it('leaves a print on paper as white as its border, and one laid upright', () => {
    expect(findPrintOnGround(paperPage(-7, 247))).toBeNull();
    expect(findPrintOnGround(paperPage(0))).toBeNull();
  });

  it('finds a print laid askew on a dark ground and takes the photo within its border, straight', () => {
    const image = board(6);
    const print = findPrintOnGround(image);
    expect(print).not.toBeNull();
    const photo = takeCard(image, print!);
    // The photo within the border: about 376 x 256, less what the tape at its edge takes off.
    expect(photo.width).toBeGreaterThan(330);
    expect(photo.width).toBeLessThanOrEqual(380);
    expect(photo.height).toBeGreaterThan(200);
    expect(photo.height).toBeLessThanOrEqual(260);
    // No white of the border and no green of the ground in it.
    let off = 0;
    for (let at = 0; at < photo.rgba.length; at += 4) {
      const [r, g, b] = [photo.rgba[at]!, photo.rgba[at + 1]!, photo.rgba[at + 2]!];
      if (Math.min(r, g, b) > 200 || (g > r + 20 && g > b + 10)) off++;
    }
    expect(off / (photo.width * photo.height)).toBeLessThan(0.02);
  });

  it('leaves a ground without a print, and a print laid upright', () => {
    expect(findPrintOnGround(board(0, false))).toBeNull();
    expect(findPrintOnGround(board(0))).toBeNull();
  });
});
