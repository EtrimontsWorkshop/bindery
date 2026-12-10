import { describe, expect, it } from 'vitest';
import { findLineDrawings, findRuleFrame } from '../../src/images/vectorFigures.js';
import { withLineDrawings, type ExtractionUnit } from '../../src/images/buildImageExtraction.js';
import { groundOfMap, isPageMap, LINE_DRAWING_REASON } from '../../src/images/extractionJoins.js';
import { isDrawingOverGround } from '../../src/images/extractUnit.js';
import type { ImageEntry } from '../../src/inventory/imageRegistry.js';
import type { VectorShape } from '../../src/inventory/vectorRegistry.js';
import type { Rect } from '../../src/geometry.js';

const PAGE: Rect = { minX: 0, minY: 0, maxX: 612, maxY: 791 };
const box = (minX: number, minY: number, maxX: number, maxY: number): Rect => ({ minX, minY, maxX, maxY });

/** The walls of a plan: `count` short strokes in a row of rows over `area`, each touching the next. */
function plan(area: Rect, count = 60): VectorShape[] {
  const columns = 10;
  const w = (area.maxX - area.minX) / columns;
  const rows = Math.ceil(count / columns);
  const h = (area.maxY - area.minY) / rows;
  return Array.from({ length: count }, (_, i) => {
    const x = area.minX + (i % columns) * w;
    const y = area.minY + Math.floor(i / columns) * h;
    return { page: 1, bbox: box(x, y, x + w + 1, y + h + 1), relativeArea: 0 };
  });
}

function unit(objId: string, bbox: Rect): ExtractionUnit {
  const entry = { objId, maxRelativeArea: ((bbox.maxX - bbox.minX) * (bbox.maxY - bbox.minY)) / (612 * 791), occurrences: [{ page: 1, bbox, index: 0 }] } as unknown as ImageEntry;
  return { representativeEntry: entry, memberEntries: [entry], page: 1, bbox, clusterMemberCount: 1, classification: 'undecided', confidence: 0.5, reason: 'test' };
}

describe('findLineDrawings', () => {
  it('finds a cluster of many touching lines as a drawing', () => {
    const drawings = findLineDrawings(plan(box(100, 100, 300, 400)), PAGE);
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.bbox).toEqual(box(100, 100, 301, 401));
  });

  it('takes in the straight walls along the axes, whose boxes have no height or no width', () => {
    // A grid of walls, every one a stroke of no thickness: horizontal ones of no height, vertical ones of no width.
    const walls: VectorShape[] = [];
    for (let i = 0; i < 25; i++) {
      walls.push({ page: 1, bbox: box(100 + (i % 5) * 40, 100 + Math.floor(i / 5) * 40, 140 + (i % 5) * 40, 100 + Math.floor(i / 5) * 40), relativeArea: 0 });
      walls.push({ page: 1, bbox: box(100 + (i % 5) * 40, 100 + Math.floor(i / 5) * 40, 100 + (i % 5) * 40, 140 + Math.floor(i / 5) * 40), relativeArea: 0 });
    }
    // Its doors and stairs: lines that are not straight along the axes.
    const doors: VectorShape[] = Array.from({ length: 20 }, (_, i) => ({ page: 1, bbox: box(100 + (i % 5) * 40, 110 + Math.floor(i / 5) * 40, 115 + (i % 5) * 40, 125 + Math.floor(i / 5) * 40), relativeArea: 0 }));
    const drawings = findLineDrawings([...walls, ...doors], PAGE);
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.lines).toHaveLength(70);
    // The same grid with nothing but straight rules is a table or a form: no drawing.
    expect(findLineDrawings(walls, PAGE)).toEqual([]);
  });

  it('does not take a few lines, or the rules of the layout, for a drawing', () => {
    expect(findLineDrawings(plan(box(100, 100, 300, 400), 20), PAGE)).toEqual([]);
    // Two plans joined only by a long straight rule of the page's frame stay two drawings.
    const rule: VectorShape = { page: 1, bbox: box(50, 450, 560, 450), relativeArea: 0 };
    const two = findLineDrawings([...plan(box(100, 300, 250, 449)), ...plan(box(350, 300, 500, 449)), rule], PAGE);
    expect(two).toHaveLength(2);
  });

  it('leaves out the lines mostly past the edge of the page', () => {
    const offPage = plan(box(-300, 100, -10, 400)).map((l) => ({ ...l, bbox: { ...l.bbox, maxX: l.bbox.maxX + 12 } }));
    expect(findLineDrawings(offPage, PAGE)).toEqual([]);
  });
});

describe('withLineDrawings', () => {
  it('replaces the tiles a plan is drawn over by one unit, its region the drawing and the tile it covers for the most part, and hides the bare tiles it left', () => {
    const lower = unit('lower', box(64, 162, 385, 526));
    const upper = unit('upper', box(64, 523, 548, 669));
    const out = withLineDrawings([lower, upper], plan(box(89, 177, 368, 595)), new Map([[1, PAGE]]));
    const drawings = out.filter((u) => u.reason === 'Z23-line-drawing-on-pictures');
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.bbox).toEqual(box(64, 162, 385, 596));
    expect(drawings[0]!.classification).toBe('content');
    // The upper tile is covered by less than half: it stays, as a tile to hide when it is a bare texture.
    expect(out.filter((u) => u.reason === 'Z23-tile-beside-line-drawing').map((u) => u.representativeEntry!.objId)).toEqual(['upper']);
  });

  it('keeps a drawing on each tile when each has one of its own, though their lines touch', () => {
    const top = unit('top', box(65, 192, 548, 669));
    const bottom = unit('bottom', box(198, 31, 538, 194));
    const out = withLineDrawings([top, bottom], [...plan(box(80, 200, 540, 650)), ...plan(box(210, 40, 330, 205))], new Map([[1, PAGE]]));
    expect(out.filter((u) => u.reason === 'Z23-line-drawing-on-pictures')).toHaveLength(2);
  });

  it('takes the whole sheet a plan is drawn on when the rest of it carries lines too (an upper floor too small to be a drawing by itself)', () => {
    const sheet = unit('sheet', box(70, 43, 556, 447));
    // The ground floor (a drawing) over half the sheet, and beside it a separate cluster of 30 strokes, apart from it, too few to be a drawing.
    const lines = [...plan(box(94, 57, 372, 401)), ...plan(box(400, 150, 540, 400), 30), ...plan(box(400, 60, 540, 120), 30)];
    const out = withLineDrawings([sheet], lines, new Map([[1, PAGE]]));
    const drawings = out.filter((u) => u.reason === 'Z23-line-drawing-on-pictures');
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.bbox).toEqual(box(70, 43, 556, 447));
    expect(out.filter((u) => u.reason === 'Z23-tile-beside-line-drawing')).toEqual([]);
  });

  it('takes a map drawn in filled shapes over a sheet as a drawing, with the sheet as its ground; a few shapes leave the sheet as it is', () => {
    const sheet = unit('sheet', box(70, 43, 556, 447));
    const out = withLineDrawings([sheet], [], new Map([[1, PAGE]]), undefined, plan(box(94, 57, 540, 430), 60));
    const drawings = out.filter((u) => u.reason === 'Z23-line-drawing-on-pictures');
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.bbox).toEqual(box(70, 43, 556, 447));
    expect(withLineDrawings([sheet], [], new Map([[1, PAGE]]), undefined, plan(box(94, 57, 540, 430), 30))).toEqual([sheet]);
  });

  it('takes the whole sheet a plan lies on, though the plan covers less than half of it', () => {
    const sheet = unit('sheet', box(68, 491, 554, 782));
    const out = withLineDrawings([sheet], plan(box(158, 505, 465, 721)), new Map([[1, PAGE]]));
    const drawings = out.filter((u) => u.reason === 'Z23-line-drawing-on-pictures');
    expect(drawings).toHaveLength(1);
    expect(drawings[0]!.bbox).toEqual(box(68, 491, 554, 782));
    expect(out.filter((u) => u.reason === 'Z23-tile-beside-line-drawing')).toEqual([]);
  });

  it('leaves the units without lines on them as they are', () => {
    const photo = unit('photo', box(100, 100, 300, 300));
    expect(withLineDrawings([photo], plan(box(350, 400, 550, 700)), new Map([[1, PAGE]]))).toEqual([photo]);
  });
});

describe('findRuleFrame', () => {
  const CARD_PAGE: Rect = { minX: 0, minY: 0, maxX: 612, maxY: 397 };
  const rule = (minX: number, minY: number, maxX: number, maxY: number) => ({ bbox: box(minX, minY, maxX, maxY) });

  it('finds the frame of rules a card is drawn in: rules of one width at its top and bottom, between two vertical rules', () => {
    const frame = findRuleFrame([rule(39, 45, 573, 45), rule(39, 266, 573, 266), rule(39, 349, 593, 349), rule(40, -9, 40, 405), rule(573, -9, 573, 405), rule(-9, 383, 621, 383)], CARD_PAGE);
    expect(frame).toEqual(box(39, 45, 573, 349));
  });

  it('finds none without the vertical rules, or for a rule or two of a layout', () => {
    expect(findRuleFrame([rule(39, 45, 573, 45), rule(39, 349, 573, 349)], CARD_PAGE)).toBeNull();
    expect(findRuleFrame([rule(39, 45, 573, 45), rule(40, -9, 40, 405), rule(573, -9, 573, 405)], CARD_PAGE)).toBeNull();
    expect(findRuleFrame([rule(39, 45, 200, 45), rule(39, 349, 200, 349), rule(39, 0, 39, 397), rule(200, 0, 200, 397)], CARD_PAGE)).toBeNull();
  });
});

describe('groundOfMap', () => {
  // Fourteen drawings over a city's plan: quarters and parks, each found on a raster of its own.
  const quarters = Array.from({ length: 14 }, (_, i) => box(40 + (i % 7) * 75, 100 + Math.floor(i / 7) * 300, 110 + (i % 7) * 75, 220 + Math.floor(i / 7) * 300));
  const paper = PAGE;
  const frame = box(10, 40, 602, 760);
  const upperPart = box(0, 380, 612, 760);

  it('takes the largest layer short of the paper that the drawings lie on for the map', () => {
    expect(groundOfMap(quarters, [paper, upperPart, frame], PAGE)).toEqual(frame);
  });

  it('measures a drawing running off the page by what of it lies on the page', () => {
    const offEdge = [...quarters.slice(1), box(-30, 100, 60, 220)];
    expect(groundOfMap(offEdge, [paper, box(0, 40, 612, 760)], PAGE)).toEqual(box(0, 40, 612, 760));
  });

  it('takes the whole page for a map printed to its edges, its ground running off the page on three sides', () => {
    expect(groundOfMap(quarters, [box(-150, 90, 760, 1000)], PAGE)).toEqual(PAGE);
  });

  it('finds none in a few drawings', () => {
    expect(groundOfMap(quarters.slice(0, 5), [paper, frame], PAGE)).toBeNull();
  });

  it('finds none when the drawings lie on no one layer but the paper of the page', () => {
    expect(groundOfMap(quarters, [paper, box(0, 380, 612, 791), box(0, 0, 612, 300)], PAGE)).toBeNull();
  });
});

describe('isDrawingOverGround', () => {
  it('takes a blueprint with a few words of the page in a corner for a drawing over its ground', () => {
    expect(isDrawingOverGround(LINE_DRAWING_REASON, 0.1, 0.05, false)).toBe(true);
    expect(isDrawingOverGround(LINE_DRAWING_REASON, 0.14, 0, false)).toBe(true);
  });

  it('leaves a frame of the layout drawn over a panel with more of the page text on it, or with text on its middle, as before', () => {
    expect(isDrawingOverGround(LINE_DRAWING_REASON, 0.25, 0.1, false)).toBe(false);
    expect(isDrawingOverGround(LINE_DRAWING_REASON, 0.15, 0.5, false)).toBe(false);
  });

  it('leaves a piece of a picture in layers, another picture of the page lying on it, as before', () => {
    expect(isDrawingOverGround(LINE_DRAWING_REASON, 0.1, 0, true)).toBe(false);
  });

  it('applies only to drawings of lines over a picture', () => {
    expect(isDrawingOverGround('Z1-large-relative-area', 0.1, 0, false)).toBe(false);
  });
});

describe('isPageMap', () => {
  const page: Rect = { minX: 0, minY: 0, maxX: 600, maxY: 840 };
  const street = (x: number, y: number): Rect => ({ minX: x, minY: y, maxX: x + 20, maxY: y + 2 });
  it('takes a plan whose streets run over the whole page for the map of the page', () => {
    // 15 columns from the left edge to the right, 20 rows from the top to the bottom.
    const lines = Array.from({ length: 300 }, (_, i) => street((i % 15) * 41.4, Math.floor(i / 15) * 44));
    expect(isPageMap({ bbox: { minX: -10, minY: -10, maxX: 610, maxY: 850 }, lines }, page)).toBe(true);
  });
  it('leaves a map in a frame whose grid, with the rules and tabs of the page, spans the page but reaches its top not at all', () => {
    const grid = Array.from({ length: 300 }, (_, i) => street(20 + (i % 15) * 38, 70 + Math.floor(i / 15) * 36));
    const tab = Array.from({ length: 8 }, (_, i) => ({ minX: 0, minY: 100 + i * 60, maxX: 30, maxY: 140 + i * 60 }));
    const rules = Array.from({ length: 8 }, (_, i) => ({ minX: i * 75, minY: 830, maxX: i * 75 + 75, maxY: 840 }));
    const lines = [...grid, ...tab, ...rules];
    expect(isPageMap({ bbox: { minX: 0, minY: 70, maxX: 600, maxY: 840 }, lines }, page)).toBe(false);
  });
  it('leaves an ornament of lines framing the page, and a drawing of too few lines', () => {
    const frame = Array.from({ length: 300 }, (_, i) => (i % 2 === 0 ? street((i * 2) % 580, i % 4 === 0 ? 2 : 830) : { minX: i % 4 === 1 ? 2 : 590, minY: (i * 3) % 820, maxX: (i % 4 === 1 ? 2 : 590) + 2, maxY: ((i * 3) % 820) + 20 }));
    expect(isPageMap({ bbox: page, lines: frame }, page)).toBe(false);
    const few = Array.from({ length: 150 }, (_, i) => street((i % 15) * 40, Math.floor(i / 15) * 84));
    expect(isPageMap({ bbox: page, lines: few }, page)).toBe(false);
  });
  it('takes a map printed within a margin all round the page, and leaves a half of a spread map that runs off both its sides', () => {
    // A landscape sheet, the map's lines from 36 points in from each edge to 36 points in from the other.
    const sheet: Rect = { minX: 0, minY: 0, maxX: 1190, maxY: 842 };
    const framed = Array.from({ length: 300 }, (_, i) => street(36 + (i % 15) * 77, 36 + Math.floor(i / 15) * 40));
    expect(isPageMap({ bbox: { minX: 36, minY: 28, maxX: 1190, maxY: 842 }, lines: framed }, sheet)).toBe(true);
    // A half of a map across a spread: its lines run off the gutter and the outer edge, its top and foot within the margin.
    const half = Array.from({ length: 300 }, (_, i) => street((i % 15) * 41.4, 40 + Math.floor(i / 15) * 38));
    expect(isPageMap({ bbox: { minX: 0, minY: 40, maxX: 600, maxY: 800 }, lines: half }, page)).toBe(false);
  });
});
