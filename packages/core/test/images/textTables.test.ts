import { describe, expect, it } from 'vitest';
import { hasRowOfRuledCells, isTableOfText } from '../../src/images/textTables.js';
import type { Rect } from '../../src/geometry.js';

const H = 10;
const box: Rect = { minX: 0, minY: 0, maxX: 400, maxY: 400 };

/** Words of one line at `y`, each `width` wide, `gap` apart, from `x`. */
function line(y: number, x: number, count: number, width: number, gap: number): Rect[] {
  return Array.from({ length: count }, (_, i) => ({ minX: x + i * (width + gap), maxX: x + i * (width + gap) + width, minY: y, maxY: y + H }));
}

describe('isTableOfText', () => {
  it('finds no table in lines of prose, their words a space apart', () => {
    const words = [0, 1, 2, 3, 4, 5].flatMap((i) => line(350 - i * 14, 10, 8, 40, 3));
    expect(isTableOfText(words, box)).toBe(false);
  });

  it('finds no table in a box of prose set in two columns', () => {
    const words = [0, 1, 2, 3, 4, 5].flatMap((i) => [...line(350 - i * 14, 10, 4, 40, 3), ...line(350 - i * 14, 210, 4, 40, 3)]);
    expect(isTableOfText(words, box)).toBe(false);
  });

  it('finds a block of statistics by its row of characteristics', () => {
    const words = [...line(350, 10, 12, 18, 12), ...line(336, 10, 12, 18, 12), ...[0, 1, 2, 3].flatMap((i) => line(300 - i * 14, 10, 8, 40, 3))];
    expect(isTableOfText(words, box)).toBe(true);
  });

  it('finds no table in prose laid a quarter turned, its lines running down the page', () => {
    // Each line a tall narrow box (pdf.js joins a turned line's words), lines side by side, some broken where a word ends.
    const words = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [
      { minX: 20 + i * 14, maxX: 20 + i * 14 + 11, minY: 20, maxY: i % 3 === 0 ? 120 : 300 },
      ...(i % 3 === 0 ? [{ minX: 20 + i * 14, maxX: 20 + i * 14 + 11, minY: 140, maxY: 300 }] : []),
    ]);
    expect(isTableOfText(words, box)).toBe(false);
  });

  it('finds a table of three columns', () => {
    const words = [0, 1, 2, 3, 4].flatMap((i) => [...line(350 - i * 14, 10, 2, 30, 3), ...line(350 - i * 14, 150, 1, 40, 0), ...line(350 - i * 14, 260, 3, 30, 3)]);
    expect(isTableOfText(words, box)).toBe(true);
  });
});

/** A light image with letters (short dark strokes in lines) and rows of cells ruled by thin vertical lines across it. */
function drawn(rows: number[], cellHeight: number): { width: number; height: number; rgba: Uint8ClampedArray } {
  const width = 300;
  const height = 400;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(240);
  const dark = (x: number, y: number): void => {
    const i = (y * width + x) * 4;
    rgba[i] = rgba[i + 1] = rgba[i + 2] = 40;
  };
  // Lines of letters: strokes 7 pixels tall every 4 pixels.
  const ruled = (y: number): boolean => rows.some((top) => y >= top - 4 && y < top + cellHeight + 4);
  for (let y0 = 20; y0 < height - 20; y0 += 14) for (let x = 20; x < width - 20; x += 4) for (let y = y0; y < y0 + 7; y++) if (!ruled(y)) dark(x, y);
  for (const top of rows) for (let k = 0; k <= 10; k++) for (let y = top; y < top + cellHeight; y++) dark(15 + k * 27, y);
  return { width, height, rgba };
}

describe('hasRowOfRuledCells', () => {
  it('finds the two ruled rows of a scheme over its text, one under the other', () => {
    expect(hasRowOfRuledCells(drawn([40, 72], 30))).toBe(true);
  });

  it('finds no scheme in one row of tall strokes side by side (a line of capitals)', () => {
    expect(hasRowOfRuledCells(drawn([40], 30))).toBe(false);
  });

  it('finds none in text alone', () => {
    expect(hasRowOfRuledCells(drawn([], 30))).toBe(false);
  });

  it('finds no scheme in a form ruled row under row', () => {
    expect(hasRowOfRuledCells(drawn([20, 70, 120, 170, 220], 30))).toBe(false);
  });
});
