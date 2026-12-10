import { rectArea, rectIntersection, type Rect } from '../geometry.js';
import type { ImageEntry } from '../inventory/imageRegistry.js';
import { clipPathBBox } from '../inventory/clipPaths.js';
import type { ClassifiedImage } from './classify.js';
import { confidenceForReason } from './classify.js';
import type { ExtractionUnit } from './extractionTypes.js';

/**
 * A PICTURE PAINTED IN LAYERS SHOWN THROUGH ONE WINDOW — a map built of dozens of rasters (its water, its parks, its streets, the shadows of
 * its labels), each running far past the map's frame and all cut by the same clip, the frame. Each layer alone is a band or a scrap of the
 * map; the map is what the window shows. Measured on one book: two maps of 29 layers each, every one cut by the same rounded frame of 40
 * points (561x720 pt on a page of 597x842), most of them reaching past it by tens of points.
 */
export const LAYERS_IN_ONE_WINDOW_REASON = 'Z36-layers-in-one-window';
/** The window shows a picture painted in layers when this many rasters of the page (masks not counted) are cut by it at least. */
const LAYERED_WINDOW_MIN_LAYERS = 8;
/** ...and at least this share of them reach past it by more than `LAYER_PAST_WINDOW_PT` (layers laid within a frame are pictures of their own). */
const LAYERED_WINDOW_MIN_PAST_SHARE = 0.5;
const LAYER_PAST_WINDOW_PT = 2;
/** A picture of the page lies within the window, and is a part of what it shows, when at least this share of its box does. */
const LAYER_WITHIN_WINDOW_MIN_SHARE = 0.8;
/** ...and the window covers at least this share of the page, and less than `LAYERED_WINDOW_MAX_PAGE_SHARE` of it (a clip to the page itself frames nothing). */
const LAYERED_WINDOW_MIN_PAGE_SHARE = 0.2;
const LAYERED_WINDOW_MAX_PAGE_SHARE = 0.95;
/** Windows are the same when their boxes agree to this many points and their outlines have as many points. */
const SAME_WINDOW_PT = 1;

/** The box of the first clip that cuts `entry` on `page` and the number of points of its outline, or `undefined` when nothing cuts it. */
function windowOf(entry: ImageEntry, page: number): { box: Rect; points: number } | undefined {
  const path = entry.occurrences.find((o) => o.page === page)?.clip?.paths[0];
  if (path === undefined) return undefined;
  const box = clipPathBBox(path);
  if (box === null) return undefined;
  return { box, points: path.reduce((n, polygon) => n + polygon.length / 2, 0) };
}

/**
 * The units of the pictures painted in layers through one window (see `LAYERS_IN_ONE_WINDOW_REASON`): on each such page, the units whose
 * picture is one of the layers give way to one unit of the window's box. The other units are returned as they were.
 */
export function joinLayersInOneWindow(units: readonly ExtractionUnit[], classified: readonly ClassifiedImage[], pageBoxByPage: ReadonlyMap<number, Rect>): ExtractionUnit[] {
  const layersByPage = new Map<number, { entry: ImageEntry; window: { box: Rect; points: number } }[]>();
  for (const c of classified) {
    if (c.classification === 'mask') continue;
    for (const occ of c.entry.occurrences) {
      const window = windowOf(c.entry, occ.page);
      if (window === undefined) continue;
      const list = layersByPage.get(occ.page) ?? [];
      if (!list.some((l) => l.entry === c.entry)) list.push({ entry: c.entry, window });
      layersByPage.set(occ.page, list);
    }
  }
  let result = [...units];
  for (const [page, layers] of layersByPage) {
    const pageBox = pageBoxByPage.get(page);
    if (pageBox === undefined || rectArea(pageBox) <= 0) continue;
    const same = (a: { box: Rect; points: number }, b: { box: Rect; points: number }): boolean =>
      a.points === b.points && Math.abs(a.box.minX - b.box.minX) <= SAME_WINDOW_PT && Math.abs(a.box.minY - b.box.minY) <= SAME_WINDOW_PT && Math.abs(a.box.maxX - b.box.maxX) <= SAME_WINDOW_PT && Math.abs(a.box.maxY - b.box.maxY) <= SAME_WINDOW_PT;
    const done = new Set<ImageEntry>();
    for (const layer of layers) {
      if (done.has(layer.entry)) continue;
      const group = layers.filter((l) => same(l.window, layer.window));
      for (const l of group) done.add(l.entry);
      const window = rectIntersection(layer.window.box, pageBox);
      if (window === null || group.length < LAYERED_WINDOW_MIN_LAYERS) continue;
      const pageShare = rectArea(window) / rectArea(pageBox);
      if (pageShare < LAYERED_WINDOW_MIN_PAGE_SHARE || pageShare >= LAYERED_WINDOW_MAX_PAGE_SHARE) continue;
      const w = layer.window.box;
      const past = group.filter(({ entry }) => {
        const b = entry.occurrences.find((o) => o.page === page)!.bbox;
        return b.minX < w.minX - LAYER_PAST_WINDOW_PT || b.minY < w.minY - LAYER_PAST_WINDOW_PT || b.maxX > w.maxX + LAYER_PAST_WINDOW_PT || b.maxY > w.maxY + LAYER_PAST_WINDOW_PT;
      });
      if (past.length < LAYERED_WINDOW_MIN_PAST_SHARE * group.length) continue;
      const inGroup = new Set(group.map((l) => l.entry));
      // The units of the layers, and the pictures laid within the frame, or mostly within it (its legend, its title, a roof poking past its edge):
      // what the window shows of them is the map.
      const within = (b: Rect): boolean => {
        const shared = rectIntersection(b, w);
        return shared !== null && rectArea(b) > 0 && rectArea(shared) >= LAYER_WITHIN_WINDOW_MIN_SHARE * rectArea(b);
      };
      const joined = result.filter((u) => u.page === page && u.representativeEntry !== null && (inGroup.has(u.representativeEntry) || u.memberEntries.some((m) => inGroup.has(m)) || within(u.bbox)));
      // Its picture is the largest of those offered.
      const offered = joined.filter((u) => u.classification === 'content' || u.classification === 'undecided');
      if (offered.length === 0) continue;
      const representative = offered.reduce((a, b) => (rectArea(a.bbox) >= rectArea(b.bbox) ? a : b)).representativeEntry!;
      // Its members are all its layers, and what else is joined: the render is as sharp as the finest of them.
      const members = [...new Set([...joined.flatMap((u) => [...u.memberEntries]), ...group.map((l) => l.entry)])];
      const unit: ExtractionUnit = {
        representativeEntry: representative,
        memberEntries: members,
        page,
        bbox: window,
        clusterMemberCount: members.length,
        classification: 'content',
        confidence: confidenceForReason(LAYERS_IN_ONE_WINDOW_REASON),
        reason: LAYERS_IN_ONE_WINDOW_REASON,
      };
      const gone = new Set(joined);
      result = [...result.filter((u) => !gone.has(u)), unit];
    }
  }
  return result;
}
