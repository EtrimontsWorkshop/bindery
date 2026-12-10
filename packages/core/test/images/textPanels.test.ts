import { describe, expect, it } from 'vitest';
import { findTextPanels } from '../../src/images/textPanels.js';
import type { DecodedImage } from '../../src/images/normalizeDecodedImage.js';

const PAPER = 248;
const PANEL = 230;
const RIM = 190;
const INK = 40;

interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A page of light paper: columns of text set on it, and panels a shade darker with a darker rim, text in them too. */
function page(width: number, height: number, panels: Area[], columns: Area[] = []): DecodedImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const paint = (x: number, y: number, v: number): void => {
    const i = (y * width + x) * 4;
    rgba[i] = v;
    rgba[i + 1] = v + 4;
    rgba[i + 2] = v + 2;
    rgba[i + 3] = 255;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) paint(x, y, PAPER);
  const text = (a: Area): void => {
    // Lines of letters: short dark strokes with gaps between them.
    for (let y = a.y; y < a.y + a.h; y++) {
      if ((y - a.y) % 14 >= 6) continue;
      for (let x = a.x; x < a.x + a.w; x++) if ((x - a.x) % 5 < 2) paint(x, y, INK);
    }
  };
  for (const p of panels) {
    for (let y = p.y; y < p.y + p.h; y++) {
      for (let x = p.x; x < p.x + p.w; x++) {
        const rim = x - p.x < 4 || p.x + p.w - 1 - x < 4 || y - p.y < 4 || p.y + p.h - 1 - y < 4;
        paint(x, y, rim ? RIM : PANEL);
      }
    }
    text({ x: p.x + 20, y: p.y + 20, w: p.w - 40, h: p.h - 40 });
  }
  for (const c of columns) text(c);
  return { width, height, rgba };
}

describe('findTextPanels', () => {
  it('finds a panel a shade darker than the page, text inside it', () => {
    const panels = findTextPanels(page(700, 900, [{ x: 100, y: 300, w: 400, h: 250 }]));
    expect(panels).toHaveLength(1);
    expect(Math.abs(panels[0]!.x - 100)).toBeLessThanOrEqual(12);
    expect(Math.abs(panels[0]!.width - 400)).toBeLessThanOrEqual(24);
  });

  it('finds no panel in a column of text set on the paper itself', () => {
    expect(findTextPanels(page(700, 900, [], [{ x: 80, y: 80, w: 250, h: 700 }]))).toHaveLength(0);
  });

  it('tells apart two panels side by side, the paper between them', () => {
    const panels = findTextPanels(page(900, 900, [{ x: 60, y: 200, w: 360, h: 300 }, { x: 460, y: 200, w: 360, h: 300 }]));
    expect(panels).toHaveLength(2);
  });
});
