import { describe, expect, it } from 'vitest';
import { findBookOrnaments, isFrameStrip, isOneColourOrnament, measureInkStyle } from '../../src/images/bookOrnaments.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

/** A white picture with `share` of its rows inked in `[r, g, b]`. */
function picture(width: number, height: number, ink: [number, number, number], share: number): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  const inked = Math.round(height * share);
  for (let y = 0; y < inked; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      rgba[i] = ink[0];
      rgba[i + 1] = ink[1];
      rgba[i + 2] = ink[2];
    }
  }
  return { width, height, rgba };
}

const RED: [number, number, number] = [200, 40, 40];
const SEPIA: [number, number, number] = [120, 100, 90];

describe('measureInkStyle', () => {
  it('measures how much of a picture is ink, how saturated and of which hue', () => {
    const style = measureInkStyle(picture(100, 100, RED, 0.2))!;
    expect(style.inkShare).toBeCloseTo(0.2, 1);
    expect(style.saturation).toBeCloseTo(0.8, 1);
    expect(Math.min(style.hue, 360 - style.hue)).toBeLessThan(2);
    expect(style.concentration).toBeCloseTo(1, 2);
  });

  it('is null for a blank picture', () => {
    expect(measureInkStyle(picture(10, 10, RED, 0))).toBeNull();
  });
});

describe('isOneColourOrnament / isFrameStrip', () => {
  it('takes a sparse saturated red drawing for an ornament, not a sepia one or one filled with colour', () => {
    expect(isOneColourOrnament(measureInkStyle(picture(100, 100, RED, 0.2))!)).toBe(true);
    expect(isOneColourOrnament(measureInkStyle(picture(100, 100, SEPIA, 0.2))!)).toBe(false);
    expect(isOneColourOrnament(measureInkStyle(picture(100, 100, RED, 0.8))!)).toBe(false);
  });

  it('takes a long sparsely inked strip in one colour for a strip of a frame', () => {
    expect(isFrameStrip(measureInkStyle(picture(30, 120, SEPIA, 0.1))!, 30, 120)).toBe(true);
    expect(isFrameStrip(measureInkStyle(picture(60, 150, SEPIA, 0.1))!, 60, 150)).toBe(false); // a tall picture, 2.5 times as tall
  });
});

describe('findBookOrnaments', () => {
  const of = (image: DecodedImage) => ({ style: measureInkStyle(image), width: image.width, height: image.height });

  it('hides the ornaments in the colour that six of the book share, and the strips of its frames with them', () => {
    const book = [...Array.from({ length: 6 }, () => of(picture(100, 80, RED, 0.2))), of(picture(100, 100, SEPIA, 0.4)), of(picture(12, 240, SEPIA, 0.1)), of(picture(30, 120, RED, 0.1))];
    expect([...findBookOrnaments(book)].sort()).toEqual([0, 1, 2, 3, 4, 5, 7, 8]);
  });

  it('leaves a long thin sketch in pale sepia (a spear) beside them: a pale strip is a frame only as a thin line', () => {
    const book = [...Array.from({ length: 6 }, () => of(picture(100, 80, RED, 0.2))), of(picture(30, 120, SEPIA, 0.1)), of(picture(120, 25, SEPIA, 0.1))];
    expect([...findBookOrnaments(book)].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('hides a pale strip hanging from the page\'s margin with them: a pendant of the frame', () => {
    const book = [...Array.from({ length: 6 }, () => of(picture(100, 80, RED, 0.2))), { ...of(picture(30, 120, SEPIA, 0.1)), edgeGap: 0.01 }, { ...of(picture(30, 120, SEPIA, 0.1)), edgeGap: 0.3 }];
    expect([...findBookOrnaments(book)].sort()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('leaves the large sketches in the one colour of its ornaments: illustrations of a fifth of the page or more are no ornaments', () => {
    const sketches = Array.from({ length: 6 }, () => ({ ...of(picture(100, 80, RED, 0.2)), pageShare: 0.3 }));
    const caps = Array.from({ length: 6 }, () => ({ ...of(picture(100, 80, RED, 0.2)), pageShare: 0.02 }));
    expect(findBookOrnaments(sketches).size).toBe(0);
    expect([...findBookOrnaments([...sketches, ...caps])].sort((a, b) => a - b)).toEqual([6, 7, 8, 9, 10, 11]);
  });

  it('counts the pieces of one picture cut apart on its page as one picture: a sword in four pieces and two more are no style of the book', () => {
    const at = (page: number, minY: number) => ({ ...of(picture(100, 80, RED, 0.2)), page, box: { minX: 300, maxX: 340, minY, maxY: minY + 120 } });
    const sword = [at(56, 100), at(125, 100), at(125, 220), at(125, 340), at(125, 460), at(128, 100)];
    expect(findBookOrnaments(sword).size).toBe(0);
    // Two flourishes of one page stand apart: each counts.
    const flourishes = [at(5, 100), at(5, 400), at(6, 100), at(6, 400), at(7, 100), at(8, 100), at(8, 400)];
    expect(findBookOrnaments(flourishes).size).toBe(7);
  });

  it('leaves a book with a few red pictures (a seal, a logo) as it is, and its strips too', () => {
    const book = [...Array.from({ length: 3 }, () => of(picture(100, 80, RED, 0.2))), of(picture(30, 120, SEPIA, 0.1))];
    expect(findBookOrnaments(book).size).toBe(0);
  });
});
