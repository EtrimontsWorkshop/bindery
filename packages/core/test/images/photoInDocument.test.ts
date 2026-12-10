import { describe, expect, it } from 'vitest';
import { findPhotoInDocument } from '../../src/images/photoInDocument.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

const W = 900;
const H = 1200;

/** A page of light paper with `lines` lines of letter-sized marks of one height, from `fromY` down, in the columns `fromX`..`toX`. */
function document(lines = 30, fromX = 40, toX = 860): DecodedImage {
  const rgba = new Uint8ClampedArray(W * H * 4).fill(240);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  const image = { width: W, height: H, rgba };
  for (let line = 0; line < lines; line++) {
    for (let x = fromX; x + 6 <= toX; x += 20) paint(image, x, 60 + line * 36, 6, 12, () => 20);
  }
  return image;
}

function paint(image: DecodedImage, x: number, y: number, w: number, h: number, level: (px: number, py: number) => number): void {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) { const v = level(xx, yy); const i = (yy * image.width + xx) * 4; image.rgba[i] = v; image.rgba[i + 1] = v; image.rgba[i + 2] = v; }
}

/** A photograph's tones: a smooth gradient with a pattern over it, dark enough to stand out from the paper. */
const photoTones = (x: number, y: number): number => 40 + ((x + y) % 120) + (Math.floor(x / 25) % 2) * 30;

describe('findPhotoInDocument', () => {
  it('finds a photograph laid on a page of documents', () => {
    const page = document();
    paint(page, 500, 600, 300, 350, photoTones);
    const box = findPhotoInDocument(page)!;
    expect(box).not.toBeNull();
    // Within a cell or two of the grid and the blur around it.
    expect(Math.abs(box.x - 500)).toBeLessThan(30);
    expect(Math.abs(box.y - 600)).toBeLessThan(30);
    expect(Math.abs(box.width - 300)).toBeLessThan(60);
    expect(Math.abs(box.height - 350)).toBeLessThan(60);
  });

  it('gives the turned outline of a photograph laid askew, a strip of tape over its corner, and none for one laid upright', () => {
    const page = document();
    // A photograph 300 x 360 turned by 6 degrees about (650, 780), a cream strip of tape over its top left corner.
    const t = (6 * Math.PI) / 180;
    for (let y = 500; y < 1060; y++) {
      for (let x = 400; x < 900; x++) {
        const u = (x - 650) * Math.cos(t) + (y - 780) * Math.sin(t);
        const v = -(x - 650) * Math.sin(t) + (y - 780) * Math.cos(t);
        if (Math.abs(u) > 150 || Math.abs(v) > 180) continue;
        const i = (y * W + x) * 4;
        const tape = Math.abs(u + 150) < 40 && Math.abs(v + 180) < 25;
        const tone = photoTones(x, y);
        page.rgba.set(tape ? [232, 214, 170] : [tone, tone, tone], i);
      }
    }
    const found = findPhotoInDocument(page)!;
    expect(found).not.toBeNull();
    expect(found.quad).toBeDefined();
    const [tl, tr, , bl] = found.quad!.corners;
    // Turned as the photograph is, about as large, within a cell or two of the grid.
    expect((Math.atan2(tr.y - tl.y, tr.x - tl.x) * 180) / Math.PI).toBeCloseTo(6, 0);
    expect(Math.hypot(tr.x - tl.x, tr.y - tl.y)).toBeGreaterThan(270);
    expect(Math.hypot(tr.x - tl.x, tr.y - tl.y)).toBeLessThanOrEqual(305);
    expect(Math.hypot(bl.x - tl.x, bl.y - tl.y)).toBeGreaterThan(330);
    expect(Math.hypot(bl.x - tl.x, bl.y - tl.y)).toBeLessThanOrEqual(365);
    const upright = document();
    paint(upright, 500, 600, 300, 350, photoTones);
    expect(findPhotoInDocument(upright)!.quad).toBeUndefined();
  });

  it('finds none in a page of documents alone, nor in a flat black bar (a redaction)', () => {
    expect(findPhotoInDocument(document())).toBeNull();
    const redacted = document();
    paint(redacted, 300, 400, 400, 200, () => 10);
    expect(findPhotoInDocument(redacted)).toBeNull();
  });

  it('finds none when what is left is not a page of documents (a picture with a few labels)', () => {
    const picture = document(4);
    paint(picture, 100, 300, 700, 700, photoTones);
    expect(findPhotoInDocument(picture)).toBeNull();
  });
});
