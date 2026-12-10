import { describe, expect, it } from 'vitest';
import { composePage, figuresFadedAtPageSide, isCardAgainstPicture, isFadedFigureStrip, paintShareIn, isCutByTiles, isPageOfTiles, paintedOverInPaper, paperColourAround, picturesPaintedOnPage, regionClearOfEdgeRules, trimAwayFrom } from '../../src/images/paintedOnTiles.js';
import type { Rect } from '../../src/geometry.js';

const page: Rect = { minX: 0, minY: 0, maxX: 400, maxY: 500 };

/** A page laid together at 1 px/pt: light bluish paper, with `paint` setting the colour of a pixel (x, y from the top) or leaving it paper. */
function view(paint: (x: number, y: number) => [number, number, number] | null): { width: number; height: number; rgba: Uint8ClampedArray } {
  const width = 400;
  const height = 500;
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y) ?? [236, 243, 241];
      const i = (y * width + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return { width, height, rgba };
}

const inside = (x: number, y: number, x0: number, y0: number, x1: number, y1: number): boolean => x >= x0 && x < x1 && y >= y0 && y < y1;

describe('isPageOfTiles', () => {
  it('finds a page stored whole as a grid of tiles', () => {
    const grid = [0, 1].flatMap((i) => [0, 1, 2].map((j) => ({ minX: i * 200, maxX: (i + 1) * 200, minY: j * 170, maxY: Math.min(500, (j + 1) * 170) })));
    expect(isPageOfTiles(grid, page)).toBe(true);
  });

  it('finds one on a background of the whole page with a picture in tiles over it', () => {
    expect(isPageOfTiles([page, { minX: 0, maxX: 200, minY: 0, maxY: 150 }, { minX: 200, maxX: 400, minY: 0, maxY: 150 }], page)).toBe(true);
  });

  it('finds none in a background with one picture over it', () => {
    expect(isPageOfTiles([page, { minX: 50, maxX: 300, minY: 50, maxY: 250 }], page)).toBe(false);
  });

  it('finds none in tiles that leave much of the page uncovered', () => {
    expect(isPageOfTiles([{ minX: 0, maxX: 200, minY: 0, maxY: 200 }, { minX: 200, maxX: 400, minY: 0, maxY: 200 }], page)).toBe(false);
  });
});

describe('isCutByTiles', () => {
  // Two tiles side by side over the page's background, the seam at x = 200 (rows from the top: PDF y 250–500 is rows 0–250).
  const tiles = [page, { minX: 0, maxX: 200, minY: 250, maxY: 500 }, { minX: 200, maxX: 400, minY: 250, maxY: 500 }].map((box) => ({ box, density: 4 }));

  it('finds a picture whose paint runs across the seam of two tiles cut', () => {
    const v = view((x, y) => (inside(x, y, 100, 50, 300, 200) ? [40, 35, 30] : null));
    expect(isCutByTiles(v, { minX: 100, maxX: 300, minY: 300, maxY: 450 }, tiles, page)).toBe(true);
  });

  it('finds two pictures of their own set side by side, the paper between them at the seam, not cut', () => {
    const v = view((x, y) => (inside(x, y, 100, 50, 190, 200) || inside(x, y, 210, 50, 300, 200) ? [40, 35, 30] : null));
    expect(isCutByTiles(v, { minX: 100, maxX: 300, minY: 300, maxY: 450 }, tiles, page)).toBe(false);
  });

  it('finds a picture against a raster stored otherwise (a panel of the page beside it) not cut', () => {
    const v = view((x, y) => (inside(x, y, 100, 50, 300, 200) ? [40, 35, 30] : null));
    const otherwise = [tiles[0]!, tiles[1]!, { ...tiles[2]!, density: 2.5 }];
    expect(isCutByTiles(v, { minX: 100, maxX: 300, minY: 300, maxY: 450 }, otherwise, page)).toBe(false);
  });

  it('finds one within a single tile whole (the background under it is no tile of it)', () => {
    const v = view((x, y) => (inside(x, y, 20, 50, 180, 200) ? [40, 35, 30] : null));
    expect(isCutByTiles(v, { minX: 20, maxX: 180, minY: 300, maxY: 450 }, tiles, page)).toBe(false);
  });
});

describe('picturesPaintedOnPage', () => {
  it('finds a dark scene and a coloured drawing as two pictures', () => {
    const v = view((x, y) => (inside(x, y, 40, 300, 360, 480) ? [40, 35, 30] : inside(x, y, 60, 40, 180, 160) && (x + y) % 6 < 3 ? [200, 120, 40] : null));
    const found = picturesPaintedOnPage(v, page).sort((a, b) => b.maxY - a.maxY);
    expect(found).toHaveLength(2);
    expect(found[0]!.minX).toBeCloseTo(60, -1);
    expect(found[0]!.maxY).toBeCloseTo(460, -1);
    expect(found[1]!.minY).toBeCloseTo(20, -1);
    expect(found[1]!.maxX).toBeCloseTo(360, -1);
  });

  it('takes the grey pillar and mist along the edge, and a card of parchment, for the page', () => {
    const v = view((x, y) => {
      if (x < 40) return [150 + (y % 40), 165 + (y % 40), 168 + (y % 40)];
      if (inside(x, y, 150, 100, 350, 300)) return x < 153 || x >= 347 || y < 103 || y >= 297 ? [120, 80, 40] : [238, 228, 205];
      return null;
    });
    expect(picturesPaintedOnPage(v, page)).toEqual([]);
  });

  it('takes the dark carving at the very edge for the pillar, not a picture', () => {
    const v = view((x, y) => (inside(x, y, 0, 100, 25, 200) && (x * y) % 5 === 0 ? [60, 70, 75] : null));
    expect(picturesPaintedOnPage(v, page)).toEqual([]);
  });

  it('leaves a page painted whole to how the page is taken otherwise', () => {
    expect(picturesPaintedOnPage(view(() => [50, 60, 40]), page)).toEqual([]);
  });
});

describe('composePage', () => {
  it('lays the tiles over one another in their order, each over its own box', () => {
    const solid = (w: number, h: number, c: number, a = 255) => ({ width: w, height: h, rgba: new Uint8ClampedArray(w * h * 4).map((_, i) => (i % 4 === 3 ? a : c)) });
    const out = composePage(
      [
        { image: solid(10, 10, 200), box: { minX: 0, minY: 0, maxX: 400, maxY: 500 }, index: 0 },
        { image: solid(4, 4, 20), box: { minX: 0, minY: 400, maxX: 100, maxY: 500 }, index: 1 },
      ],
      page,
    );
    expect(out.width).toBe(400);
    expect(out.height).toBe(500);
    expect(out.rgba[(10 * 400 + 10) * 4]).toBe(20);
    expect(out.rgba[(300 * 400 + 300) * 4]).toBe(200);
  });

  it('mirrors back a tile the page paints mirrored', () => {
    // Top row dark, bottom row light: painted upside down, the dark row lies at the foot of its box.
    const rows = { width: 1, height: 2, rgba: new Uint8ClampedArray([10, 10, 10, 255, 240, 240, 240, 255]) };
    const out = composePage([{ image: rows, box: { minX: 0, minY: 0, maxX: 400, maxY: 500 }, index: 0, flipY: true }], page);
    expect(out.rgba[(10 * 400 + 10) * 4]).toBe(240);
    expect(out.rgba[(490 * 400 + 10) * 4]).toBe(10);
  });
});

describe('isCardAgainstPicture', () => {
  const portraitAndCard: Rect = { minX: 56, minY: 137, maxX: 316, maxY: 685 };

  it('takes a card of text lying within the picture for a card, no tile of it', () => {
    expect(isCardAgainstPicture({ minX: 80, minY: 137, maxX: 316, maxY: 374 }, portraitAndCard, 0.6)).toBe(true);
  });

  it('keeps a piece of a card under a medallion at its corner as a tile', () => {
    expect(isCardAgainstPicture({ minX: 526, minY: 455, maxX: 559, maxY: 670 }, { minX: 509, minY: 646, maxX: 581, maxY: 718 }, 0.6)).toBe(false);
  });

  it('keeps a tile of the picture with little of the page text on it', () => {
    expect(isCardAgainstPicture({ minX: 80, minY: 137, maxX: 316, maxY: 374 }, portraitAndCard, 0.1)).toBe(false);
  });
});

describe('trimAwayFrom', () => {
  const picture: Rect = { minX: 50, minY: 50, maxX: 330, maxY: 400 };

  it('cuts the picture back from a strip of a card along its top', () => {
    expect(trimAwayFrom(picture, { minX: 70, minY: 370, maxX: 320, maxY: 410 }, 0.15)).toEqual({ ...picture, maxY: 370 });
  });

  it('cuts it back from a tab at its side', () => {
    expect(trimAwayFrom(picture, { minX: 310, minY: 200, maxX: 360, maxY: 260 }, 0.15)).toEqual({ ...picture, maxX: 310 });
  });

  it('leaves it when every side would lose too much (a card in its corner, deep into it)', () => {
    expect(trimAwayFrom(picture, { minX: 40, minY: 250, maxX: 200, maxY: 410 }, 0.15)).toBeNull();
  });

  it('leaves a picture the piece does not touch as it is', () => {
    expect(trimAwayFrom(picture, { minX: 400, minY: 0, maxX: 500, maxY: 100 }, 0.15)).toEqual(picture);
  });
});

describe('regionClearOfEdgeRules', () => {
  const picture: Rect = { minX: 0, minY: 0, maxX: 400, maxY: 300 };

  it('cuts the picture below the foot of a box laid over its top', () => {
    expect(regionClearOfEdgeRules(picture, [{ minX: 80, minY: 280, maxX: 290, maxY: 284 }])).toEqual({ minX: 0, minY: 0, maxX: 400, maxY: 280 });
  });

  it('cuts it at a rule down its side', () => {
    expect(regionClearOfEdgeRules(picture, [{ minX: 10, minY: 40, maxX: 14, maxY: 260 }])).toEqual({ minX: 14, minY: 0, maxX: 400, maxY: 300 });
  });

  it('leaves a rule deep in the picture, a short one and one outside it', () => {
    const rules: Rect[] = [
      { minX: 80, minY: 150, maxX: 290, maxY: 154 },
      { minX: 80, minY: 290, maxX: 120, maxY: 293 },
      { minX: 80, minY: 310, maxX: 290, maxY: 314 },
    ];
    expect(regionClearOfEdgeRules(picture, rules)).toBeNull();
  });

  it('leaves a thick piece at its edge', () => {
    expect(regionClearOfEdgeRules(picture, [{ minX: 80, minY: 270, maxX: 290, maxY: 295 }])).toBeNull();
  });
});

/** An image `w` x `h` filled by `colour(x, y)`. */
function filled(w: number, h: number, colour: (x: number, y: number) => [number, number, number]): { width: number; height: number; rgba: Uint8ClampedArray } {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = colour(x, y);
      const i = (y * w + x) * 4;
      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = 255;
    }
  }
  return { width: w, height: h, rgba };
}

describe('paperColourAround', () => {
  it('reads the paper from the page about the picture, not from the picture', () => {
    // A page 100 x 100 of paper (240, 238, 230), its lower half a picture of light sky (200, 220, 250).
    const view = filled(100, 100, (_x, y) => (y >= 50 ? [200, 220, 250] : [240, 238, 230]));
    expect(paperColourAround(view, { minX: 0, minY: 0, maxX: 100, maxY: 100 }, { minX: 0, minY: 0, maxX: 100, maxY: 50 })).toEqual([240, 238, 230]);
  });

  it('finds none on a dark page', () => {
    const view = filled(10, 10, () => [30, 30, 30]);
    expect(paperColourAround(view, { minX: 0, minY: 0, maxX: 10, maxY: 10 }, { minX: 0, minY: 0, maxX: 5, maxY: 5 })).toBeNull();
  });
});

describe('paintedOverInPaper', () => {
  const region: Rect = { minX: 0, minY: 0, maxX: 100, maxY: 50 };
  const paper: [number, number, number] = [248, 250, 249];

  it('paints over a card unlike the paper in the corner of the picture', () => {
    // A dark picture 100 x 50 with a light grey-blue card in its top-left corner (PDF: x 0..40, y 30..50).
    const image = filled(100, 50, (x, y) => (x < 40 && y < 20 ? [200, 210, 225] : [40, 40, 50]));
    const out = paintedOverInPaper(image, region, [{ minX: 0, minY: 30, maxX: 40, maxY: 50 }], paper);
    expect(out).not.toBeNull();
    expect(Array.from(out!.rgba.slice(0, 3))).toEqual(paper);
    const outside = (30 * 100 + 60) * 4;
    expect(Array.from(out!.rgba.slice(outside, outside + 3))).toEqual([40, 40, 50]);
  });

  it('leaves a box of the paper itself and a box mostly of the picture', () => {
    const onPaper = filled(100, 50, (x, y) => (x < 40 && y < 20 ? [248, 250, 249] : [40, 40, 50]));
    expect(paintedOverInPaper(onPaper, region, [{ minX: 0, minY: 30, maxX: 40, maxY: 50 }], paper)).toBeNull();
    const dark = filled(100, 50, () => [40, 40, 50]);
    expect(paintedOverInPaper(dark, region, [{ minX: 0, minY: 30, maxX: 40, maxY: 50 }], paper)).toBeNull();
  });
});

describe('figuresFadedAtPageSide', () => {
  const grey: [number, number, number] = [160, 170, 178];
  const parchment: [number, number, number] = [200, 185, 165];

  it('finds a pale figure standing down the page side, with an arm held out into the margin', () => {
    const v = view((x, y) => (inside(x, y, 340, 20, 400, 480) || inside(x, y, 310, 200, 340, 230) ? grey : null));
    const [figure, ...rest] = figuresFadedAtPageSide(v, page);
    expect(rest).toEqual([]);
    expect(figure!.minX).toBeGreaterThanOrEqual(300);
    expect(figure!.minX).toBeLessThanOrEqual(312);
    expect(figure!.maxX).toBe(400);
    expect(figure!.maxY - figure!.minY).toBeGreaterThan(440);
  });

  it('finds one on the left side too', () => {
    const v = view((x, y) => (inside(x, y, 0, 0, 50, 500) ? grey : null));
    expect(figuresFadedAtPageSide(v, page)).toHaveLength(1);
  });

  it('finds none in a short figure, a card of parchment at the side, paint, or a wide band', () => {
    expect(figuresFadedAtPageSide(view((x, y) => (inside(x, y, 340, 100, 400, 300) ? grey : null)), page)).toEqual([]);
    expect(figuresFadedAtPageSide(view((x, y) => (inside(x, y, 340, 0, 400, 500) ? parchment : null)), page)).toEqual([]);
    expect(figuresFadedAtPageSide(view((x, y) => (inside(x, y, 340, 0, 400, 500) ? [40, 40, 40] : null)), page)).toEqual([]);
    expect(figuresFadedAtPageSide(view((x, y) => (inside(x, y, 200, 0, 400, 500) ? grey : null)), page)).toEqual([]);
  });
});

describe('isFadedFigureStrip', () => {
  const grey: [number, number, number] = [160, 170, 178];
  const paper: [number, number, number] = [235, 238, 240];

  it('takes a strip of pale figure on paper for the figure', () => {
    expect(isFadedFigureStrip(filled(40, 200, (x) => (x < 20 ? grey : paper)))).toBe(true);
  });

  it('does not take a picture: paint over it, or paper alone', () => {
    expect(isFadedFigureStrip(filled(40, 200, (x, y) => (y < 40 ? [150, 30, 30] : x < 20 ? grey : paper)))).toBe(false);
    expect(isFadedFigureStrip(filled(40, 200, () => paper))).toBe(false);
  });
});

describe('paintShareIn', () => {
  it('measures the paint within a box of the page', () => {
    const v = view((x, y) => (inside(x, y, 0, 0, 100, 100) ? [40, 40, 40] : [160, 170, 178]));
    expect(paintShareIn(v, page, { minX: 0, minY: 400, maxX: 100, maxY: 500 })).toBeCloseTo(1, 1);
    expect(paintShareIn(v, page, { minX: 200, minY: 0, maxX: 400, maxY: 500 })).toBe(0);
  });
});
