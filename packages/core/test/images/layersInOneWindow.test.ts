import { describe, expect, it } from 'vitest';
import { joinLayersInOneWindow, LAYERS_IN_ONE_WINDOW_REASON } from '../../src/images/layersInOneWindow.js';
import type { ClassifiedImage } from '../../src/images/classify.js';
import type { ExtractionUnit } from '../../src/images/extractionTypes.js';
import type { ImageEntry } from '../../src/inventory/imageRegistry.js';
import type { Rect } from '../../src/geometry.js';

const box = (minX: number, minY: number, maxX: number, maxY: number): Rect => ({ minX, minY, maxX, maxY });
const page = box(0, 0, 600, 840);
const pageBoxByPage = new Map([[1, page]]);
/** A rounded frame of 40 points round `b`. */
const frame = (b: Rect): number[] => Array.from({ length: 40 }, (_, i) => [i % 4 < 2 ? b.minX : b.maxX, i % 4 === 0 || i % 4 === 3 ? b.minY : b.maxY]).flat();
const layer = (objId: string, bbox: Rect, window: Rect | undefined): ImageEntry =>
  ({ objId, occurrences: [{ page: 1, bbox, index: 0, ...(window !== undefined ? { clip: { paths: [[frame(window)]], ctm: [1, 0, 0, 1, 0, 0], coverage: 0.5 } } : {}) }] }) as unknown as ImageEntry;
const classified = (entries: ImageEntry[], classification: ClassifiedImage['classification'] = 'decoration'): ClassifiedImage[] => entries.map((entry) => ({ entry, classification, reason: 'x', confidence: 0.5 }) as unknown as ClassifiedImage);
const unitOf = (entry: ImageEntry, classification: ExtractionUnit['classification'] = 'undecided'): ExtractionUnit => ({
  representativeEntry: entry,
  memberEntries: [entry],
  page: 1,
  bbox: entry.occurrences[0]!.bbox,
  clusterMemberCount: 1,
  classification,
  confidence: 0.5,
  reason: 'y',
});

describe('joinLayersInOneWindow', () => {
  const map = box(17, 61, 578, 781);
  // The bands of a map, each running past its frame on the page and beyond the page: its water, its parks, its streets.
  const bands = [box(-193, -57, 626, 495), box(-129, 221, 618, 742), box(-50, 212, 652, 788), box(-186, -43, 672, 867), box(-73, 145, 623, 383), box(-27, 471, 623, 651)];
  const scraps = [box(-27, 259, 145, 414), box(303, 343, 623, 479), box(129, 20, 370, 504)];
  const layers = [...bands, ...scraps].map((b, i) => layer(`l${i}`, b, map));

  it('takes the layers of a map cut by one frame as the map, the frame its box', () => {
    const units = layers.slice(0, 4).map((e) => unitOf(e));
    const other = unitOf(layer('other', box(20, 790, 100, 830), undefined), 'content');
    const joined = joinLayersInOneWindow([...units, other], classified(layers), pageBoxByPage);
    expect(joined).toHaveLength(2);
    const whole = joined.find((u) => u.reason === LAYERS_IN_ONE_WINDOW_REASON)!;
    expect(whole.bbox).toEqual(map);
    expect(whole.classification).toBe('content');
    // Its members are all nine layers, the ones without a unit of their own too.
    expect(whole.memberEntries).toHaveLength(9);
    expect(joined).toContain(other);
  });

  it('takes in a picture lying mostly within the frame (a roof poking past its edge), and leaves one lying mostly outside it', () => {
    const units = layers.map((e) => unitOf(e));
    const poking = unitOf(layer('poking', box(500, 300, 590, 400), undefined));
    const outside = unitOf(layer('outside', box(520, 300, 640, 400), undefined));
    const joined = joinLayersInOneWindow([...units, poking, outside], classified(layers), pageBoxByPage);
    expect(joined).toHaveLength(2);
    expect(joined.find((u) => u.reason === LAYERS_IN_ONE_WINDOW_REASON)!.memberEntries).toContain(poking.representativeEntry);
    expect(joined).toContain(outside);
  });

  it('leaves alone a few pictures in one frame, pictures laid within their frame, and a clip to the page itself', () => {
    const few = layers.slice(0, 7);
    expect(joinLayersInOneWindow(few.map((e) => unitOf(e)), classified(few), pageBoxByPage).every((u) => u.reason === 'y')).toBe(true);
    const within = Array.from({ length: 9 }, (_, i) => layer(`w${i}`, box(20 + i * 60, 100, 70 + i * 60, 160), map));
    expect(joinLayersInOneWindow(within.map((e) => unitOf(e)), classified(within), pageBoxByPage).every((u) => u.reason === 'y')).toBe(true);
    const onPage = bands.concat(scraps).map((b, i) => layer(`p${i}`, b, page));
    expect(joinLayersInOneWindow(onPage.map((e) => unitOf(e)), classified(onPage), pageBoxByPage).every((u) => u.reason === 'y')).toBe(true);
  });
});
