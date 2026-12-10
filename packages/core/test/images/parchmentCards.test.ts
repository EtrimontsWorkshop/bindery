import { describe, expect, it } from 'vitest';
import { findParchmentCards } from '../../src/images/parchmentCards.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

const PAPER: [number, number, number] = [232, 236, 238];
const PARCHMENT: [number, number, number] = [212, 208, 196];
const INK: [number, number, number] = [40, 36, 34];

/** A page of cool paper with warm cards on it, lines of dark text across each card. */
function page(width: number, height: number, cards: { x: number; y: number; w: number; h: number }[]): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, c: [number, number, number]): void => {
    const i = (y * width + x) * 4;
    rgba[i] = c[0];
    rgba[i + 1] = c[1];
    rgba[i + 2] = c[2];
    rgba[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y, PAPER);
  for (const card of cards) {
    for (let y = card.y; y < card.y + card.h; y++) {
      for (let x = card.x; x < card.x + card.w; x++) {
        const line = (y - card.y) % 12 >= 8 && (y - card.y) % 12 < 11 && x > card.x + 8 && x < card.x + card.w - 8;
        paint(x, y, line ? INK : PARCHMENT);
      }
    }
  }
  return { width, height, rgba };
}

describe('findParchmentCards', () => {
  it('finds each warm card on the cool paper of the page, its lines of text and all', () => {
    const cards = findParchmentCards(page(400, 500, [{ x: 30, y: 40, w: 150, h: 120 }, { x: 220, y: 300, w: 150, h: 160 }]));
    expect(cards).toHaveLength(2);
    expect(cards[0]).toMatchObject({ x: 30, y: 40 });
    expect(cards[0]!.width).toBeGreaterThanOrEqual(148);
    expect(cards[1]!.height).toBeGreaterThanOrEqual(158);
  });

  it('tells apart two cards that touch at their corners', () => {
    const cards = findParchmentCards(page(400, 500, [{ x: 30, y: 40, w: 160, h: 140 }, { x: 186, y: 176, w: 160, h: 150 }]));
    expect(cards).toHaveLength(2);
  });

  it('cuts apart two cards laid one above the other, a dark hook bridging the gap between them', () => {
    const image = page(400, 500, [{ x: 100, y: 40, w: 200, h: 180 }, { x: 100, y: 224, w: 200, h: 200 }]);
    // The hook: a dark bar across the gap, near the right edge of the cards.
    for (let y = 200; y < 245; y++) {
      for (let x = 250; x < 262; x++) {
        const i = (y * 400 + x) * 4;
        image.rgba[i] = 60;
        image.rgba[i + 1] = 62;
        image.rgba[i + 2] = 64;
      }
    }
    const cards = findParchmentCards(image);
    expect(cards).toHaveLength(2);
    expect(cards[0]!.y + cards[0]!.height).toBeLessThanOrEqual(224);
    expect(cards[1]!.y).toBeGreaterThanOrEqual(220);
  });

  it('keeps one card whole when a dark drawing crosses half of it', () => {
    const image = page(400, 500, [{ x: 100, y: 40, w: 200, h: 300 }]);
    // Between two of its (solid, painted) lines of text.
    for (let y = 184; y < 192; y++) {
      for (let x = 100; x < 200; x++) {
        const i = (y * 400 + x) * 4;
        image.rgba[i] = 50;
        image.rgba[i + 1] = 50;
        image.rgba[i + 2] = 50;
      }
    }
    expect(findParchmentCards(image)).toHaveLength(1);
  });

  it('finds nothing on a page of plain paper', () => {
    expect(findParchmentCards(page(400, 500, []))).toHaveLength(0);
  });
});
