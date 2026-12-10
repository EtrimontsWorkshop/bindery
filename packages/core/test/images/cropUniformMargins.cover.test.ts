import { describe, expect, it } from 'vitest';
import { withoutBlankUnderCover } from '../../src/images/cropUniformMargins.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

/** A print 200 x 300 px: a photo over its upper `photoRows`, white paper below, a thin grey frame round it. */
function print(photoRows: number): DecodedImage {
  const W = 200;
  const H = 300;
  const rgba = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const frame = x < 3 || y < 3 || x >= W - 3 || y >= H - 3;
      const lum = frame ? 150 : y < photoRows ? 40 + ((x * 7 + y * 13) % 120) : 245;
      rgba.set([lum, lum, lum, 255], (y * W + x) * 4);
    }
  }
  return { width: W, height: H, rgba };
}

// The print over (100, 100)-(300, 400) pt on the page (y up); another laid over its lower half, nearly as wide.
const BOX = { minX: 100, minY: 100, maxX: 300, maxY: 400 };
const LOWER = { minX: 104, minY: 20, maxX: 296, maxY: 250 };

describe('withoutBlankUnderCover', () => {
  it('cuts off the blank part of a print that a picture laid over it covers, keeping its photo whole', () => {
    const cut = withoutBlankUnderCover(print(170), BOX, [LOWER]);
    expect(cut).not.toBeNull();
    expect(cut!.width).toBe(200);
    expect(cut!.height).toBeGreaterThanOrEqual(170);
    expect(cut!.height).toBeLessThanOrEqual(175);
  });

  it('leaves a print whose covered part is a picture, and one covered across a part of its side only', () => {
    expect(withoutBlankUnderCover(print(290), BOX, [LOWER])).toBeNull();
    expect(withoutBlankUnderCover(print(170), BOX, [{ ...LOWER, maxX: 200 }])).toBeNull();
  });
});
