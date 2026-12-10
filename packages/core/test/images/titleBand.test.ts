import { describe, expect, it } from 'vitest';
import { withoutTitleBandAtFoot } from '../../src/images/cropUniformMargins.js';

/** A picture 100 x 200: a mid-grey scene down to row `bandTop`, black below it (textured by `footTexture`), with a thin white rule at row `rule` (or none) and paper from row `paperFrom`. */
function opening(bandTop: number, rule = -1, footTexture = 0, paperFrom = 190): { width: number; height: number; rgba: Uint8ClampedArray } {
  const width = 100;
  const height = 200;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = y >= paperFrom ? 235 : y === rule ? 250 : y < bandTop ? 120 + ((x * 7 + y * 3) % 60) : 10 + ((x * 13 + y * 5) % (footTexture + 1));
      const i = (y * width + x) * 4;
      rgba[i] = v;
      rgba[i + 1] = v;
      rgba[i + 2] = v;
      rgba[i + 3] = 255;
    }
  }
  return { width, height, rgba };
}

describe('withoutTitleBandAtFoot', () => {
  it('cuts an opening picture above the black band its title is set on, past a thin rule over the title', () => {
    const cut = withoutTitleBandAtFoot(opening(130, 148), 150, 170);
    expect(cut?.height).toBe(130);
    expect(cut?.width).toBe(100);
  });

  it('leaves a picture whose title does not lie on a black band', () => {
    expect(withoutTitleBandAtFoot(opening(200), 150, 170)).toBeNull();
  });

  it('leaves a dark picture whose foot is black but keeps its texture', () => {
    expect(withoutTitleBandAtFoot(opening(130, -1, 18), 150, 170)).toBeNull();
  });

  it('leaves a dark picture running black to its foot, with no paper under the band', () => {
    expect(withoutTitleBandAtFoot(opening(130, 148, 0, 200), 150, 170)).toBeNull();
  });

  it('leaves a picture whose title lies high in it', () => {
    expect(withoutTitleBandAtFoot(opening(30), 50, 70)).toBeNull();
  });
});
