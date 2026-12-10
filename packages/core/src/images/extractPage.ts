import { CO_MEMBER_SIGNIFICANT_AREA } from './strategy.js';
import type { Diagnostic } from '../text/types.js';
import { rectArea, rectIntersection, unionRect, unitSquareBBox, type Rect } from '../geometry.js';
import type { ImageEntry } from '../inventory/imageRegistry.js';
import { LARGE_TRANSLUCENT_PANEL_REASON, confidenceForReason, isTranslucentEverywhere, maxBleedOverhangPt, type ClassifiedImage, type ImageClassification } from './classify.js';
import { detectGrid } from './detectGrid.js';
import type { EncodedImage, ImageEncoder } from './encodeImage.js';
import { looksLikeWhiteWash } from './blankSheet.js';
import type { DecodedImage } from './normalizeDecodedImage.js';
import { dropLeftColumns, dropRightColumns, stitchHorizontally } from './stitchHorizontally.js';
import { halvesContinueAcrossSeam } from './spreadSeam.js';
import { isBareDarkTexture } from './panelBackdrop.js';
import { connectedGroups, placedMasksOverlap, type OpaqueMask, type PlacedMask } from './opaqueOverlap.js';
import { isShapedClip } from '../inventory/clipPaths.js';
import { extractDirect, probeMaskRectangularity, probeInkMask, probeOpaqueMask, probeRawLook, probeOpaqueFraction, waitForObjects, type PdfPageForExtract } from './extract.js';
import { computeContentHash, isNeverWorthReviewing, placementOnPage, type PreparedEntryForFinalize } from './finalize.js';
import type { RegionRenderer } from './regionRenderer.js';
import type { BuildImageExtractionOptions, ExtractionUnit, PageState, RunTally } from './extractionTypes.js';
import { alternativeRepresentatives, checkAborted, syntheticVectorOnlyEntry } from './extractionUnits.js';
import { findDrawingsOnGround, findPicturesOnGround, type PixelRect } from './picturesOnGround.js';
import { findParchmentCards } from './parchmentCards.js';
import { findTextPanels } from './textPanels.js';
import { drawnShareOutsideWords, hasRowOfRuledCells, isTableOfText } from './textTables.js';
import { measureRasterText } from './rasterText.js';
import { cropDecodedImage, withoutTitleBandAtFoot } from './cropUniformMargins.js';
import { LAYERS_IN_ONE_WINDOW_REASON } from './layersInOneWindow.js';
import { findSheetsSideBySide, sheetMatrix, SHEETS_SIDE_BY_SIDE_REASON } from './sheetsSideBySide.js';
import { rasterMatrixOfPainting } from './extractUnit.js';
import { PAINTED_ON_TILES_REASON, PAGE_BACKGROUND_MIN_SHARE, PAGE_TILE_MIN_SHARE, composePage, figuresFadedAtPageSide, isCardAgainstPicture, isCutByTiles, isPageOfTiles, PAINTED_MIN_INK_SHARE, paintShareIn, paintedOverInPaper, paperColourAround, picturesPaintedOnPage, regionClearOfEdgeRules, trimAwayFrom } from './paintedOnTiles.js';
import { CARD_ITEM_MIN_AREA, CUT_OUT_MAX_OPAQUE_FRACTION, EDGE_DOCUMENT_REASON, EDGE_FIGURE_MIN_STDDEV, EDGE_FIGURE_REASON, EDGE_PRINT_MAX_OVERHANG_PT, INDEPENDENT_IMAGE_AREA_THRESHOLD, LARGE_CUT_OUT_MAX_OPAQUE_SHARE, SILHOUETTE_MAX_RECTANGULARITY, UNDER_PICTURES_MIN_AREA, isLabelledPicture, isSmallCardOfText, opaqueShare, textCoverage } from './extractionLooks.js';
import { ASLANT_HALF_EDGE_TOLERANCE_PT, ASLANT_HALF_MAX_WORD_COVERAGE, ASLANT_HALF_MIN_WIDTH_PT, ASLANT_HALF_REASON, COVERED_BY_LATER_REASON, FRAME_AROUND_PICTURE_MIN_INSIDE_SHARE, OVERLAY_OF_PICTURE_MIN_SAME_BOX, OVERLAY_OF_PICTURE_MIN_TRANSPARENT_SHARE, transparentShare, GRID_PICTURE_REASON, LINE_DRAWING_REASON, groundOfMap, LINE_DRAWING_REMAINDER_REASON, SPREAD_COMPANION_REASON, SPREAD_HALF_MIN_VISIBLE_SHARE, SPREAD_MIRROR_PIECE_MAX_INSIDE_SHARE, SPREAD_MIRROR_PIECE_MIN_INSIDE_SHARE, SPREAD_STRIP_MAX_WIDTH_SHARE, isEmptyWithin, looksLikeDocumentImage, visibleShareOf, isTextPageBesidePicture } from './extractionJoins.js';

/** A half on a facing page is cut to the page's edge at the gutter when it runs past it by this many points at most (a margin of the cut, not a picture running on). */
const GUTTER_TRIM_MAX_PT = 6;
/** ...and only when its image has the shape of its box on the page (taken whole from its raster, not cropped), within this share. */
const GUTTER_TRIM_MAX_ASPECT_DIFFERENCE = 0.01;
/** ...and joined so only when the drawing changes across the gutter this many times as much as it does within each half at most (see `halvesContinueAcrossSeam`). */
const GUTTER_TRIM_MAX_JUMP_FACTOR = 1.2;
/** Share of a right half's box that page text covers from which, rendered beside a left half taken raw, it is joined by its own pixels too. */
const RIGHT_RENDER_MIN_TEXT_COVERAGE = 0.05;
/**
 * A picture cut from the right page of a spread is the shaded rows of a table with this many lines of print, this share of strongly coloured
 * pixels and this share of its edges along the axes (measured: 4 lines, 0.29, 0.91; the photographs and drawings cut beside it: colour 0.002 at
 * most, axes 0.51-0.80).
 */
/** A half of a spread is a page of text beside a picture page only when it spans this share of its page's width (see `isTextPageBesidePicture`). */
const SPREAD_TEXT_PAGE_MIN_WIDTH_SHARE = 0.9;
/**
 * Two halves are laid side by side only when neither image lies across its box on the page (wide where the box is tall, or tall where it is
 * wide) by more than this factor of the box's width to its height: a half turned upright to read its text (a column of a map whose names run
 * up the page) is no longer the half that meets the other. Measured on one book: such a column, 172x756 pt on the page, turned to 4.4 times as
 * wide as tall; halves cut at the gutter differ by a few percent, and a strip of a picture at the gutter is narrower than its box but not across it.
 */
const SPREAD_HALF_MAX_ASPECT_FACTOR = 2;
const SPREAD_CUT_TABLE_MIN_LINES = 3;
const SPREAD_CUT_TABLE_MIN_COLOUR_SHARE = 0.1;
const SPREAD_CUT_TABLE_MIN_AXIS_SHARE = 0.85;
/** ... and a sheet of the page's own text when its words cover this share of it (the pictures cut beside: 0.1 at most). */
const SPREAD_CUT_MAX_WORD_COVERAGE = 0.2;
import { CLIPPED_PIECES_REASON, showsWholeBox, INK_BOX_MARGIN_PT, INK_BOX_MAX_WORD_COVERAGE, INK_BOX_MIN_KEPT_SHARE, INK_BOX_MIN_PAPER_LUMINANCE, INK_BOX_MIN_WORD_COVERAGE, RENDERED_PIECE_MIN_INSIDE_SHARE, SLICED_PICTURE_REASON, SLICE_MARGIN_PT, type TileSource, areMosaicTiles, areSeamedTiles, clearOfCrossingText, meetEdgeToEdge, isSquareTurn, rowsClearOfText, shownBoxOfSlices, visibleWindow } from './extractionPieces.js';

/**
 * What processing a page's units reads: the plan of the run (see `planExtraction.ts`), the run's shared state
 * (`tally`), and the page's own tools and state built by `buildImageExtraction.ts` when it opens the page.
 */
export interface PageScope {
  readonly spreadRightOf: Map<ExtractionUnit, ExtractionUnit>;
  readonly spreadRightHalves: Set<ExtractionUnit>;
  readonly splitBlendedByInk: (u: ExtractionUnit) => Promise<ExtractionUnit[] | null>;
  readonly idOnThisPage: (entry: ImageEntry) => string | null;
  readonly pageNumber: number;
  readonly pageState: PageState;
  readonly page: PdfPageForExtract & {    cleanup(): void;};
  readonly textBlockBoxesByPage: ReadonlyMap<number, readonly Rect[]>;
  readonly headingBlockBoxesByPage: ReadonlyMap<number, readonly Rect[]>;
  readonly maskedObjIds: ReadonlySet<string>;
  readonly unitOfMembers: (u: ExtractionUnit, members: readonly ImageEntry[], boxes: readonly Rect[]) => ExtractionUnit;
  readonly opts: BuildImageExtractionOptions;
  readonly unitsByPage: Map<number, ExtractionUnit[]>;
  readonly halfKey: (u: ExtractionUnit) => string | null;
  readonly aslantLeftKeys: Set<string>;
  readonly renderer: RegionRenderer;
  readonly targetLongEdgePx: number;
  readonly signal: AbortSignal | undefined;
  readonly aslantRightKeys: Set<string>;
  readonly aslantRightKeyOf: Map<string, string>;
  readonly pageBoxByPage: Map<number, Rect>;
  readonly aslantRowsOf: Map<string, {    minY: number;    maxY: number;}>;
  readonly pageUnits: ExtractionUnit[];
  readonly tally: RunTally;
  readonly isRightHalf: (u: ExtractionUnit) => boolean;
  readonly isLeftHalf: (u: ExtractionUnit) => boolean;
  readonly onProgress: ((done: number, total: number) => void) | undefined;
  readonly maskHoldersByTarget: Map<string, ImageEntry[]>;
  readonly extractUnit: (plannedUnit: ExtractionUnit) => Promise<PreparedEntryForFinalize<EncodedImage>>;
  readonly piecedOrigin: Map<ExtractionUnit, ExtractionUnit>;
  readonly compositeOfPieces: (u: ExtractionUnit) => Promise<DecodedImage | null>;
  readonly uprightOfTurnedPieces: (u: ExtractionUnit) => Promise<DecodedImage | null>;
  readonly photoCuts: PreparedEntryForFinalize<EncodedImage>[];
  readonly encoder: ImageEncoder;
  readonly imageByItem: WeakMap<object, DecodedImage>;
  readonly ownImageByItem: WeakMap<object, DecodedImage>;
  readonly classified: ClassifiedImage[];
  readonly tossedPropItems: WeakSet<object>;
  readonly prepared: PreparedEntryForFinalize<EncodedImage>[];
  readonly rawRasterOf: (u: ExtractionUnit) => Promise<DecodedImage | null>;
  readonly diagnostics: Diagnostic[];
}

/**
 * A piece of a picture shown in a frame of its own belongs with another raster of the unit whose box covers this share of the smaller of
 * their two boxes, whatever its frame shows (a strip of a picture's border cut down to a line by its frame). Measured on one book: the
 * strips of a frame 0.72-0.97 within the picture's tiles; a piece of a sword cut along the wrap of the text 0.007 within the portrait beside it.
 */
const FRAMED_PIECE_MIN_SHARED_SHARE = 0.25;
/** An existing unit lies on a picture painted on the page's tiles when this share of it is within the picture. */
const PAINTED_COVERS_UNIT_MIN_SHARE = 0.5;
/** A unit whose box is this much the picture's already takes it whole (the picture is a raster of its own, laid over the tiles). */
const PAINTED_SAME_BOX_MIN_IOU = 0.8;
/** A unit holds a picture whole when this share of the picture lies in its box, a box at most this many times the picture's. */
const PAINTED_HELD_MIN_SHARE = 0.9;
const PAINTED_HELD_MAX_GROWTH = 2.5;
/**
 * A unit of several rasters (tiles of the page taken together) holds a picture whole when this share of the picture lies in its box, and
 * the box reaches past the picture over this share of the picture's area at most. One reaching further holds more than the picture: the
 * page's text beside it or under it (a render taken for a box of text), or the paper and the carving at the page's side (measured: 0.24 and
 * more); the picture is taken by itself then. (A single raster is the picture's own, its box larger by the clear ground round the object it
 * shows.) Of two portraits side by side, read as one picture, the unit of one holds most (0.89) and reaches past little (0.07): it stays.
 */
const PAINTED_TILES_HELD_MIN_SHARE = 0.85;
const PAINTED_TILES_MAX_BEYOND = 0.15;
/** A half of a picture across a spread is on two pages; a raster on more is the book's paper. */
const PAINTED_HALF_MAX_PAGES = 2;
/** A raster of the page's layout (a card of its text, an ornament of many pages) under a picture painted on the tiles is left out of it when smaller than this share of the picture; the picture's own tiles are larger (measured: 0.38 and more, the cards and rules at its edge 0.03 to 0.15). */
const PAINTED_LAYOUT_PIECE_MAX_SHARE = 0.25;
/** ... and the picture is cut back from such a piece when it loses at most this share of its box by it (a strip of a card along its top: 0.12). */
const PAINTED_TRIM_MAX_LOSS = 0.15;
/** A tile lies on the picture when this share of it does: it leaves the units that took it. */
const PAINTED_TILE_MIN_SHARE = 0.4;
/** A raster smaller than a tile is part of the picture when this share of it lies within the picture. */
const PAINTED_SMALL_RASTER_MIN_INSIDE = 0.8;
/** The page's text covers this share of a place at least: a card of the text (a letter on parchment, a seal on a card), not a picture. */
const PAINTED_MAX_TEXT_COVERAGE = 0.3;

/**
 * The pictures painted on a page stored whole as tiles (see `PAINTED_ON_TILES_REASON`): each taken whole, from the tiles under it, in place of
 * the units that cut it (the tiles it lies on, offered or hidden one by one).
 */
async function cutPicturesPaintedOnTiles(scope: PageScope): Promise<void> {
  const { classified, pageNumber, pageBoxByPage, pageUnits, idOnThisPage, page, renderer, targetLongEdgePx, signal, textBlockBoxesByPage, maskedObjIds, isLeftHalf, isRightHalf, spreadRightOf, spreadRightHalves } = scope;
  const pageBox = pageBoxByPage.get(pageNumber);
  if (pageBox === undefined) return;
  const pageArea = rectArea(pageBox);
  const tiles = classified.flatMap((c) =>
    c.entry.isMaskLayer || c.entry.maxRelativeArea < PAGE_TILE_MIN_SHARE ? [] : c.entry.occurrences.filter((o) => o.page === pageNumber && o.placement?.rotated !== true && rectArea(o.bbox) >= PAGE_TILE_MIN_SHARE * pageArea).map((o) => ({ entry: c.entry, occ: o })),
  );
  if (!isPageOfTiles(tiles.map((t) => t.occ.bbox), pageBox)) return;
  // A raster cut out by a mask is not laid together by its own pixels (the page's layers of masked shapes, a picture's soft edge).
  if (tiles.some((t) => t.entry.objId !== null && maskedObjIds.has(t.entry.objId))) return;
  const pieces: { image: DecodedImage; box: Rect; index: number; flipX?: boolean; flipY?: boolean }[] = [];
  for (const t of tiles) {
    const id = idOnThisPage(t.entry);
    if (id === null) return;
    const raw = await extractDirect(page, id, t.occ.bbox, renderer, { targetLongEdgePx, signal }, pageNumber);
    if (raw.source === 'region-render') return;
    pieces.push({ image: raw.image, box: t.occ.bbox, index: t.occ.index, flipX: t.occ.placement?.flipX, flipY: t.occ.placement?.flipY });
  }
  const shared = (a: Rect, b: Rect): number => rectArea(rectIntersection(a, b) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 });
  const iou = (a: Rect, b: Rect): number => shared(a, b) / Math.max(1e-9, rectArea(a) + rectArea(b) - shared(a, b));
  const tileBoxes = tiles.map((t, i) => ({ box: t.occ.bbox, density: pieces[i]!.image.width / Math.max(1e-6, t.occ.bbox.maxX - t.occ.bbox.minX) }));
  const tileEntries = new Set(tiles.map((t) => t.entry));
  const view = composePage(pieces, pageBox);
  // A unit that holds nearly all of a picture in a box not much larger takes it whole already (a picture in tiles joined, with its margins).
  // Not one whose box beyond the picture is the page's text (a render of the picture with the column of text under it, taken for a box of text).
  const textBeyond = (u: ExtractionUnit, region: Rect): number => {
    const inter = rectIntersection(u.bbox, region);
    const beyond = rectArea(u.bbox) - (inter === null ? 0 : rectArea(inter));
    if (beyond <= 0) return 0;
    const texts = textBlockBoxesByPage.get(pageNumber);
    return (textCoverage(u.bbox, texts) * rectArea(u.bbox) - (inter === null ? 0 : textCoverage(inter, texts) * rectArea(inter))) / beyond;
  };
  const takesWhole = (u: ExtractionUnit, region: Rect): boolean => {
    if (textBeyond(u, region) >= PAINTED_MAX_TEXT_COVERAGE) return false;
    const held = shared(u.bbox, region);
    if (u.memberEntries.length > 1) return held >= PAINTED_TILES_HELD_MIN_SHARE * rectArea(region) && rectArea(u.bbox) - held <= PAINTED_TILES_MAX_BEYOND * rectArea(region);
    return iou(u.bbox, region) >= PAINTED_SAME_BOX_MIN_IOU || (held >= PAINTED_HELD_MIN_SHARE * rectArea(region) && rectArea(u.bbox) <= PAINTED_HELD_MAX_GROWTH * rectArea(region));
  };
  const isHalf = (u: ExtractionUnit): boolean => isLeftHalf(u) || isRightHalf(u) || spreadRightOf.has(u) || spreadRightHalves.has(u);
  // A faded figure down the page's side (too pale for paint: the height of the page, cut by every row of tiles it crosses) is the page's
  // design, not a picture: neither it nor the pieces of it the tiles cut are taken (the units of the page's tiles lying mostly on it, with no
  // picture painted in them: a portrait or a coin in a tile at the page's side is still offered).
  // (Nor an object cut out of its ground, laid over the page in a raster of its own: a hook, a skull, a portrait in a medallion.)
  const cutOut = new Set(tiles.filter((_, i) => transparentShareOf(pieces[i]!.image) > FADED_PIECE_MAX_TRANSPARENT_SHARE).map((t) => t.entry));
  for (const figure of figuresFadedAtPageSide(view, pageBox)) {
    for (let i = pageUnits.length - 1; i >= 0; i--) {
      const u = pageUnits[i]!;
      if (u.memberEntries.length > 0 && u.memberEntries.every((m) => tileEntries.has(m) && !cutOut.has(m)) && shared(u.bbox, figure) >= PAINTED_COVERS_UNIT_MIN_SHARE * rectArea(u.bbox) && paintShareIn(view, pageBox, u.bbox) < PAINTED_MIN_INK_SHARE) pageUnits.splice(i, 1);
    }
  }
  for (const found of picturesPaintedOnPage(view, pageBox)) {
    let region = found;
    // One tile holds it (a picture of its own raster): taken as it was. So is one a unit takes whole already, and a card of the page's text.
    // A card of the page's text set against the picture is no tile of it (see `isCardAgainstPicture`).
    const tilesOfPicture = tileBoxes.filter((t) => !isCardAgainstPicture(t.box, region, textCoverage(t.box, textBlockBoxesByPage.get(pageNumber))));
    if (!isCutByTiles(view, region, tilesOfPicture, pageBox) || pageUnits.some((u) => takesWhole(u, region)) || textCoverage(region, textBlockBoxesByPage.get(pageNumber)) >= PAINTED_MAX_TEXT_COVERAGE) continue;
    // Nor is a half of a picture across a spread taken apart: it is joined to its other half. (The book's paper, the same raster on many
    // pages, taken for a half says nothing of the picture; nor does a page of text, its own paper taken for a half.)
    if (pageUnits.some((u) => isHalf(u) && shared(u.bbox, region) > 0 && (u.representativeEntry?.pageRefs.length ?? 0) <= PAINTED_HALF_MAX_PAGES && textCoverage(u.bbox, textBlockBoxesByPage.get(pageNumber)) < PAINTED_MAX_TEXT_COVERAGE)) continue;
    // Not a small piece of the page's layout at the picture's edge: a card of its text (a corner of the parchment over the picture, a tab at the
    // page's side) or an ornament printed on other pages too (the rule of the page's header).
    const ofLayout = (t: (typeof tiles)[number]): boolean =>
      rectArea(t.occ.bbox) < PAINTED_LAYOUT_PIECE_MAX_SHARE * rectArea(region) && (textCoverage(t.occ.bbox, textBlockBoxesByPage.get(pageNumber)) >= PAINTED_MAX_TEXT_COVERAGE || t.entry.pageRefs.length > PAINTED_HALF_MAX_PAGES);
    // The picture is cut back from such a piece at its edge when it loses little by it (see `PAINTED_TRIM_MAX_LOSS`); one it cannot be cut back
    // from stays in it, as the page shows it.
    // A card of the page's text it cannot be cut back from (deep in its corner) is painted over in the paper's colour: the page shows the picture
    // torn off on the paper there.
    const cards: Rect[] = [];
    for (const t of tiles.filter((x) => shared(x.occ.bbox, region) > 0 && ofLayout(x))) {
      const trimmed = trimAwayFrom(region, t.occ.bbox, PAINTED_TRIM_MAX_LOSS);
      if (trimmed !== null) region = trimmed;
      else if (textCoverage(t.occ.bbox, textBlockBoxesByPage.get(pageNumber)) >= PAINTED_MAX_TEXT_COVERAGE) cards.push(t.occ.bbox);
    }
    // And from a thin rule laid over it near its edge (the foot of a box over the top of the picture): the band past it is the box's.
    const rules = classified.flatMap((c) => (c.entry.isMaskLayer || tileEntries.has(c.entry) ? [] : c.entry.occurrences.filter((o) => o.page === pageNumber && o.placement === undefined && textCoverage(o.bbox, textBlockBoxesByPage.get(pageNumber)) < PAINTED_MAX_TEXT_COVERAGE).map((o) => o.bbox)));
    region = regionClearOfEdgeRules(region, rules) ?? region;
    const under = tiles.filter((t) => shared(t.occ.bbox, region) > 0).sort((a, b) => shared(b.occ.bbox, region) - shared(a.occ.bbox, region));
    // With the small rasters that lie within it (a strip of tape over the picture, where the tiles under it are cut out).
    const within: ImageEntry[] = [];
    for (const c of classified) {
      const occ = c.entry.occurrences.find((o) => o.page === pageNumber);
      // (A patch behind a line of the page's text, painted with a clip of its own, is no part of the picture: laid without its clip it shows black.)
      if (c.entry.isMaskLayer || tileEntries.has(c.entry) || occ === undefined || textCoverage(occ.bbox, textBlockBoxesByPage.get(pageNumber)) >= PAINTED_MAX_TEXT_COVERAGE || occ.placement !== undefined || rectArea(occ.bbox) <= 0 || shared(occ.bbox, region) < PAINTED_SMALL_RASTER_MIN_INSIDE * rectArea(occ.bbox)) continue;
      // Only one the picture can be laid together with (its own pixels at hand).
      const id = idOnThisPage(c.entry);
      if (id !== null && (await extractDirect(page, id, occ.bbox, renderer, { targetLongEdgePx, signal }, pageNumber)).source !== 'region-render') within.push(c.entry);
    }
    const members = [...new Set([...under.map((t) => t.entry), ...within])];
    // The tiles that lie mostly on the picture leave the units that took them (a unit of the whole grid, offering its tiles one by one).
    const onPicture = new Set(tiles.filter((t) => shared(t.occ.bbox, region) >= PAINTED_TILE_MIN_SHARE * rectArea(t.occ.bbox)).map((t) => t.entry));
    // The picture stands for the tile of it that lies most on it and that no other unit keeps (pictures of one raster are one picture to the
    // book's list), never the page's background.
    const representative = under.find((t) => onPicture.has(t.entry) && rectArea(t.occ.bbox) < PAGE_BACKGROUND_MIN_SHARE * pageArea)?.entry;
    if (representative === undefined) continue;
    for (let i = pageUnits.length - 1; i >= 0; i--) {
      const u = pageUnits[i]!;
      // (a picture found before on the page keeps the tiles it shares with this one)
      if (u.reason === PAINTED_ON_TILES_REASON) continue;
      if (shared(u.bbox, region) >= PAINTED_COVERS_UNIT_MIN_SHARE * rectArea(u.bbox)) {
        pageUnits.splice(i, 1);
        continue;
      }
      const kept = u.memberEntries.filter((m) => !onPicture.has(m));
      if (kept.length === u.memberEntries.length) continue;
      if (kept.length === 0) {
        pageUnits.splice(i, 1);
        continue;
      }
      const boxes = kept.map((m) => m.occurrences.find((o) => o.page === pageNumber)?.bbox).filter((r): r is Rect => r !== undefined);
      const representativeEntry = u.representativeEntry !== null && kept.includes(u.representativeEntry) ? u.representativeEntry : kept.reduce((best, m) => (m.maxRelativeArea > best.maxRelativeArea ? m : best));
      pageUnits[i] = { ...u, representativeEntry, memberEntries: kept, clusterMemberCount: kept.length, bbox: boxes.length > 0 ? boxes.reduce((r, x) => unionRect(r, x)) : u.bbox };
    }
    const patches = cards.map((c) => rectIntersection(c, region)).filter((r): r is Rect => r !== null && rectArea(r) > 0);
    const paper = patches.length > 0 ? paperColourAround(view, pageBox, region) : null;
    pageUnits.push({
      representativeEntry: representative,
      memberEntries: [representative, ...members.filter((m) => m !== representative)],
      page: pageNumber,
      bbox: region,
      clusterMemberCount: members.length,
      classification: 'content',
      confidence: confidenceForReason(PAINTED_ON_TILES_REASON),
      reason: PAINTED_ON_TILES_REASON,
      ...(paper !== null ? { paperPatches: { boxes: patches, rgb: paper } } : {}),
      paintShare: paintShareIn(view, pageBox, region),
    });
  }
}

/** A piece of the page's tiles with more of its raster transparent than this is an object cut out of its ground, not a piece of the page. */
const FADED_PIECE_MAX_TRANSPARENT_SHARE = 0.05;

function transparentShareOf(image: DecodedImage): number {
  const n = image.width * image.height;
  let clear = 0;
  for (let i = 3; i < n * 4; i += 4) if (image.rgba[i]! < 128) clear++;
  return n > 0 ? clear / n : 0;
}

/** A unit lies on a map when this share of it lies within the map: it leaves for the map. */
const MAP_COVERS_UNIT_MIN_SHARE = 0.5;

/**
 * A map drawn over a ground as large as the page (see `groundOfMap`; `withLineDrawings` leaves the page's background alone): the line drawings
 * found on its rasters, each a unit of its own, are pieces of the one map. They give way to the map, rendered whole over its ground.
 */
function takeMapDrawnOverGround(scope: PageScope): void {
  const { classified, pageNumber, pageBoxByPage, pageUnits } = scope;
  const pageBox = pageBoxByPage.get(pageNumber);
  if (pageBox === undefined) return;
  const drawings = pageUnits.filter((u) => u.reason === LINE_DRAWING_REASON).map((u) => u.bbox);
  const layers = classified.flatMap((c) => c.entry.occurrences.filter((o) => o.page === pageNumber).map((o) => o.bbox));
  const region = groundOfMap(drawings, layers, pageBox);
  if (region === null) return;
  const shared = (a: Rect, b: Rect): number => rectArea(rectIntersection(a, b) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 });
  const members = new Set<ImageEntry>();
  for (let i = pageUnits.length - 1; i >= 0; i--) {
    const u = pageUnits[i]!;
    // (what of a unit lies on the page: a raster running off the page is the map's own ground)
    const shown = rectIntersection(u.bbox, pageBox);
    if (shown === null || rectArea(shown) > rectArea(region) || shared(shown, region) < MAP_COVERS_UNIT_MIN_SHARE * rectArea(shown)) continue;
    for (const m of u.memberEntries) members.add(m);
    pageUnits.splice(i, 1);
  }
  // The map stands for the largest of its own rasters (no mask), which no unit left on the page keeps.
  const representative = [...members].filter((m) => !m.isMaskLayer).sort((x, y) => y.maxRelativeArea - x.maxRelativeArea)[0];
  if (representative === undefined) return;
  pageUnits.push({ representativeEntry: representative, memberEntries: [representative, ...[...members].filter((m) => m !== representative)], page: pageNumber, bbox: region, clusterMemberCount: members.size, classification: 'content', confidence: confidenceForReason(LINE_DRAWING_REASON), reason: LINE_DRAWING_REASON });
}

/** The box of a polygon (flat x/y pairs), or undefined when there is none. */
function polygonBounds(polygon: readonly number[] | undefined): Rect | undefined {
  if (polygon === undefined || polygon.length < 6) return undefined;
  const xs = polygon.filter((_, i) => i % 2 === 0);
  const ys = polygon.filter((_, i) => i % 2 === 1);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/**
 * Stage 1 of a page — which units to extract and in what order: a unit whose pictures do not overlap in what
 * they show is split, the halves of a picture across a spread are recognised, and the units are put in the order
 * that lets one use what another has rendered.
 */
async function planUnitsOfPage(scope: PageScope) {
  const { spreadRightOf, spreadRightHalves, splitBlendedByInk, idOnThisPage, pageNumber, pageState, page, textBlockBoxesByPage, maskedObjIds, unitOfMembers, opts, unitsByPage, halfKey, aslantLeftKeys, renderer, targetLongEdgePx, signal, aslantRightKeys, aslantRightKeyOf, pageBoxByPage, aslantRowsOf, pageUnits, tally } = scope;
  const splitByVisiblePixels = async (u: ExtractionUnit): Promise<ExtractionUnit[]> => {
    // A line drawing is one picture whatever rasters it lies on (see `withLineDrawings`); so are the pieces that stand for a half of a picture
    // across a spread (see `SPREAD_COMPANION_REASON`).
    if (u.memberEntries.length < 2 || u.representativeEntry === null || u.reason === LINE_DRAWING_REASON || u.reason === SPREAD_COMPANION_REASON || spreadRightOf.has(u) || spreadRightHalves.has(u)) return [u];
    const byInk = await splitBlendedByInk(u);
    if (byInk !== null) return byInk;
    const pieces: ExtractionUnit[] = [];
    let rest = u;
    const wash = u.representativeEntry;
    const washId = idOnThisPage(wash);
    const washBox = wash.occurrences.find((o) => o.page === pageNumber)?.bbox;
    if (wash.objId !== null && washId !== null && washBox !== undefined && wash.maxRelativeArea >= UNDER_PICTURES_MIN_AREA) {
      if (pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [washId], pageState.settleBudgetMs);
      const washLook = await probeRawLook(page, washId);
      // A white mist, or a plain card of paper the page's text lies on: what the small pictures of the unit lie on, not a picture of the unit.
      const isCardOfText = isSmallCardOfText(wash.maxRelativeArea, washLook, await probeOpaqueFraction(page, washId), textCoverage(washBox, textBlockBoxesByPage.get(pageNumber)));
      const others = u.memberEntries.filter((m) => m !== wash);
      // A card of text that has only cut-out objects (on a transparent ground) lying on it: the cards of items, not a note with a photo pinned to it.
      let onlyCutOuts = isCardOfText && others.every((m) => m.maxRelativeArea >= CARD_ITEM_MIN_AREA);
      for (const m of onlyCutOuts ? others : []) {
        const memberId = idOnThisPage(m);
        if (memberId === null) { onlyCutOuts = false; break; }
        if (pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [memberId], pageState.settleBudgetMs);
        const opaque = await probeOpaqueFraction(page, memberId);
        if (opaque === null || opaque >= CUT_OUT_MAX_OPAQUE_FRACTION) { onlyCutOuts = false; break; }
      }
      if ((looksLikeWhiteWash(washLook) && !maskedObjIds.has(wash.objId)) || onlyCutOuts) {
        const otherBoxes = others.map((m) => m.occurrences.find((o) => o.page === pageNumber)?.bbox).filter((b): b is Rect => b !== undefined);
        if (others.length > 0 && otherBoxes.length === others.length) {
          const card = unitOfMembers(u, [wash], [washBox]);
          // The card the text lies on is not a picture of the page: it is hidden, and the pictures that lay on it are offered.
          pieces.push(onlyCutOuts ? { ...card, classification: 'decoration' } : card);
          rest = unitOfMembers(u, others, otherBoxes);
        }
      }
    }
    if (rest.memberEntries.length < 2) return [...pieces, rest];
    const placed: { entry: ImageEntry; item: PlacedMask; framed: boolean }[] = [];
    for (const member of rest.memberEntries) {
      const own = member.occurrences.find((o) => o.page === pageNumber);
      const memberId = idOnThisPage(member);
      const large = member.maxRelativeArea >= INDEPENDENT_IMAGE_AREA_THRESHOLD;
      if (own === undefined || memberId === null || member.objId === null || maskedObjIds.has(member.objId) || isTranslucentEverywhere(member)) return [...pieces, rest];
      // A picture in a frame, turned or blended is taken for opaque all over its box: its pixels are not mapped.
      if (own.clip !== undefined || own.placement?.rotated === true || own.blended === true) {
        if (large) return [...pieces, rest];
        // ...over the part of its box its frame shows (a piece of a picture cut along the wrap of the page's text reaches no further than its frame).
        const frame = own.placement?.rotated === true ? undefined : polygonBounds(visibleWindow(member, pageNumber));
        const shown = frame === undefined ? null : rectIntersection(own.bbox, frame);
        placed.push({ entry: member, framed: true, item: { box: shown ?? own.bbox, flipX: false, flipY: false, mask: { width: 1, height: 1, opaque: new Uint8Array([1]) } } });
        continue;
      }
      if (pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [memberId], pageState.settleBudgetMs);
      const mask = await probeOpaqueMask(page, memberId);
      if (mask === null) return [...pieces, rest];
      // A large picture is a picture of its own; it is told apart from the others by its pixels only when it is cut out of a transparent ground
      // (items drawn on nothing, their boxes overlapping where their drawings do not).
      if (large && opaqueShare(mask) >= LARGE_CUT_OUT_MAX_OPAQUE_SHARE) return [...pieces, rest];
      placed.push({ entry: member, framed: false, item: { box: own.bbox, flipX: own.placement?.flipX === true, flipY: own.placement?.flipY === true, mask } });
    }
    // The tiles of one picture lie edge to edge: their visible pixels hardly overlap, but they are not separate pictures.
    // A tile clipped round the corner of a box of text laid over the picture's edge is a tile all the same (see `showsWholeBox`).
    // So is a tile cut by a frame of its own shape (a picture in tiles, cut along the wrap of the page's text): its raster still meets the next at a seam.
    const asFramedTile = (p: (typeof placed)[number]): boolean => {
      const own = p.entry.occurrences.find((o) => o.page === pageNumber);
      if (own === undefined || own.blended === true) return false;
      // (A tile stored sideways and turned upright by a quarter turn, not tilted, fills its box as an upright one does.)
      if (own.placement?.rotated === true) return own.clip === undefined && own.placement.quarterTurns !== undefined && isSquareTurn(own.ctm);
      return showsWholeBox(p.entry, pageNumber) || visibleWindow(p.entry, pageNumber) !== undefined;
    };
    const rasterBox = (p: (typeof placed)[number]): Rect => p.entry.occurrences.find((o) => o.page === pageNumber)?.bbox ?? p.item.box;
    const tileOf = (p: (typeof placed)[number]): TileSource | undefined => ((p.framed && !asFramedTile(p)) || p.entry.intrinsicWidth === null || p.entry.intrinsicHeight === null ? undefined : { box: rasterBox(p), pixelWidth: p.entry.intrinsicWidth, pixelHeight: p.entry.intrinsicHeight });
    const groups = connectedGroups(placed.length, (i, j) => {
      if (placedMasksOverlap(placed[i]!.item, placed[j]!.item)) return true;
      if (placed[i]!.framed || placed[j]!.framed) {
        const ri = rasterBox(placed[i]!);
        const rj = rasterBox(placed[j]!);
        const both = rectIntersection(ri, rj);
        if (both !== null && rectArea(both) >= FRAMED_PIECE_MIN_SHARED_SHARE * Math.min(rectArea(ri), rectArea(rj))) return true;
      }
      const a = tileOf(placed[i]!);
      const b = tileOf(placed[j]!);
      // (Small pieces of one picture meet edge to edge at densities of their own: a portrait stored as three pieces, none a picture by itself.)
      const small = (k: number): boolean => placed[k]!.entry.maxRelativeArea < CO_MEMBER_SIGNIFICANT_AREA;
      return a !== undefined && b !== undefined && (areSeamedTiles(a, b) || (small(i) && small(j) && meetEdgeToEdge(a.box, b.box)));
    });
    if (groups.length < 2) return [...pieces, rest];
    return [...pieces, ...groups.map((indices) => unitOfMembers(u, indices.map((i) => placed[i]!.entry), indices.map((i) => placed[i]!.item.box)))];
  };
  const shownBoxOf = async (members: readonly ImageEntry[]): Promise<Rect | null> => {
    const masks = new Map<string, OpaqueMask>();
    for (const m of members) {
      const memberId = idOnThisPage(m);
      if (memberId === null || m.objId === null) continue;
      if (pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [memberId], pageState.settleBudgetMs);
      // A raster with a transparent edge has no paper to tell its ink from: what it shows is where it is not transparent.
      const mask = (await probeInkMask(page, memberId)) ?? (await probeOpaqueMask(page, memberId));
      if (mask !== null) masks.set(m.objId, mask);
    }
    return shownBoxOfSlices(members, pageNumber, masks);
  };
  // Pictures drawn on white paper, laid one over the other, are rendered together from the page; where the white of a raster reaches over
  // the page's text (a table above the drawings, the page number beside them), the render would carry that text. The render is cut to
  // what the drawings show (inked against the paper of their edges), when that leaves the text out.
  const clearOfTextByInk = async (u: ExtractionUnit): Promise<ExtractionUnit> => {
    const words = opts.wordBoxesByPage?.get(pageNumber);
    if (u.memberEntries.length < 2 || u.representativeEntry === null) return u;
    if (!u.memberEntries.every((m) => {
      const own = m.occurrences.find((o) => o.page === pageNumber);
      return own !== undefined && own.clip === undefined && own.placement?.rotated !== true && own.blended !== true;
    })) return u;
    // A card of text (the page's words over much of it) is not drawings beside the text: it is left whole.
    if (textCoverage(u.bbox, words) > INK_BOX_MAX_WORD_COVERAGE || textCoverage(u.bbox, words) < INK_BOX_MIN_WORD_COVERAGE) return u;
    // Drawings on light paper, or cut out of a transparent ground; on a dark ground (a cover), the ink is not told from the paper of the edge.
    const repId = idOnThisPage(u.representativeEntry);
    const ink = repId === null ? null : await probeInkMask(page, repId);
    if (ink !== null && (ink.paperLuminance ?? 0) < INK_BOX_MIN_PAPER_LUMINANCE) return u;
    const shown = await shownBoxOf(u.memberEntries);
    if (shown === null) return u;
    const padded = { minX: shown.minX - INK_BOX_MARGIN_PT, minY: shown.minY - INK_BOX_MARGIN_PT, maxX: shown.maxX + INK_BOX_MARGIN_PT, maxY: shown.maxY + INK_BOX_MARGIN_PT };
    const cut = rectIntersection(padded, u.bbox);
    if (cut === null || textCoverage(cut, words) >= textCoverage(u.bbox, words) || rectArea(cut) < INK_BOX_MIN_KEPT_SHARE * rectArea(u.bbox)) return u;
    // A word still across its side (the page number beside the drawings) is cut off as well; not one across its foot or head (a caption), which
    // would take the edge of the drawing with it.
    return { ...u, bbox: clearOfCrossingText(cut, words ?? [], 'sides') };
  };
  // (The page's words cover this share of each sheet at least.)
  const SHEET_MIN_WORD_COVERAGE = 0.3;
  // Sheets laid side by side in one raster, each with the page's text over it, are taken each by itself (see `SHEETS_SIDE_BY_SIDE_REASON`).
  const sheetsOfRaster = async (u: ExtractionUnit): Promise<ExtractionUnit[] | null> => {
    const rep = u.representativeEntry;
    if (rep === null || u.memberEntries.length !== 1 || (u.classification !== 'content' && u.classification !== 'undecided')) return null;
    const paintings = rep.occurrences.filter((o) => o.page === pageNumber);
    const repId = idOnThisPage(rep);
    if (paintings.length !== 1 || paintings[0]!.blended === true || repId === null) return null;
    if (pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [repId], pageState.settleBudgetMs);
    const mask = await probeOpaqueMask(page, repId);
    const sheets = mask === null ? null : findSheetsSideBySide(mask);
    if (mask === null || sheets === null) return null;
    const raster = rasterMatrixOfPainting(paintings[0]!);
    const units = sheets.map((sheet) => {
      const matrix = sheetMatrix(raster, sheet, mask.width, mask.height);
      const box = unitSquareBBox(matrix);
      return { ...u, bbox: rectIntersection(box, u.bbox) ?? box, reason: SHEETS_SIDE_BY_SIDE_REASON, sheetMatrix: matrix };
    });
    // Sheets the page writes on, each of them (a picture of two parts, its text in its own pixels, is one picture).
    const words = opts.wordBoxesByPage?.get(pageNumber);
    return units.every((x) => textCoverage(x.bbox, words) >= SHEET_MIN_WORD_COVERAGE) ? units : null;
  };
  const slicedBoxes: Rect[] = [];
  for (const planned of unitsByPage.get(pageNumber) ?? []) {
    const key = halfKey(planned);
    // A card of text laid aslant across the spread (its text in its own pixels) is no half of a picture: the pair is let go.
    if (key !== null && aslantLeftKeys.has(key) && planned.representativeEntry !== null) {
      const repId = idOnThisPage(planned.representativeEntry);
      const raw = repId === null ? null : await extractDirect(page, repId, planned.bbox, renderer, { targetLongEdgePx, signal }, pageNumber);
      if (raw === null || raw.source === 'region-render' || looksLikeDocumentImage(raw.image)) {
        aslantRightKeys.delete(aslantRightKeyOf.get(key)!);
        aslantLeftKeys.delete(key);
      }
    }
    if (key !== null && (aslantLeftKeys.has(key) || aslantRightKeys.has(key)) && planned.memberEntries.length === 1) {
      const pageBox = pageBoxByPage.get(pageNumber);
      const shown = await shownBoxOf(planned.memberEntries);
      const isLeftKey = aslantLeftKeys.has(key);
      // What a half shows: the left one runs from within its page to the gutter, the right one from the gutter to within its page, and the
      // page's words lie on little of it. A picture across a whole page (the page's background) or a card of text is no half.
      const showsHalf =
        pageBox !== undefined &&
        shown !== null &&
        textCoverage(shown, opts.wordBoxesByPage?.get(pageNumber)) <= ASLANT_HALF_MAX_WORD_COVERAGE &&
        (isLeftKey
          ? shown.maxX >= pageBox.maxX - ASLANT_HALF_EDGE_TOLERANCE_PT && shown.minX > pageBox.minX + ASLANT_HALF_EDGE_TOLERANCE_PT
          : shown.minX <= pageBox.minX + ASLANT_HALF_EDGE_TOLERANCE_PT && shown.maxX < pageBox.maxX - ASLANT_HALF_EDGE_TOLERANCE_PT);
      if (!showsHalf) {
        if (isLeftKey) aslantRightKeys.delete(aslantRightKeyOf.get(key)!);
        aslantLeftKeys.delete(key);
        aslantRightKeys.delete(key);
      }
    }
    if (key !== null && (aslantLeftKeys.has(key) || aslantRightKeys.has(key)) && planned.memberEntries.length === 1) {
      const pageBox = pageBoxByPage.get(pageNumber);
      const shown = await shownBoxOf(planned.memberEntries);
      if (pageBox !== undefined && shown !== null) {
        const isLeft = aslantLeftKeys.has(key);
        // The left half's rows are cut clear of the page's text set over one end of them (a column ending on the faded mist of a scene): the
        // right half takes the same rows.
        const rows = isLeft ? rowsClearOfText({ minX: Math.max(pageBox.minX, shown.minX), minY: shown.minY, maxX: pageBox.maxX, maxY: shown.maxY }, textBlockBoxesByPage.get(pageNumber) ?? []) : (aslantRowsOf.get(key) ?? { minY: shown.minY, maxY: shown.maxY });
        if (isLeft) aslantRowsOf.set(aslantRightKeyOf.get(key)!, rows);
        // The right half ends where the page's text begins in those rows (the column set beside the end of the picture).
        const firstWordX = (opts.wordBoxesByPage?.get(pageNumber) ?? []).filter((w) => w.minY < rows.maxY && w.maxY > rows.minY && w.minX < shown.maxX).reduce((min, w) => Math.min(min, w.minX), Infinity);
        const rightEnd = Math.min(pageBox.maxX, shown.maxX, firstWordX > pageBox.minX + ASLANT_HALF_MIN_WIDTH_PT ? firstWordX - 1 : Infinity);
        const bbox = isLeft ? { minX: Math.max(pageBox.minX, shown.minX), minY: rows.minY, maxX: pageBox.maxX, maxY: rows.maxY } : { minX: pageBox.minX, minY: rows.minY, maxX: rightEnd, maxY: rows.maxY };
        pageUnits.push({ ...planned, bbox, reason: ASLANT_HALF_REASON });
        continue;
      }
    }
    // A picture painted in layers through one window is the window: not split again by the pixels of its layers.
    if (planned.reason === LAYERS_IN_ONE_WINDOW_REASON) {
      pageUnits.push(planned);
      continue;
    }
    if (planned.reason === GRID_PICTURE_REASON) {
      pageUnits.push({ ...planned, bbox: clearOfCrossingText(planned.bbox, textBlockBoxesByPage.get(pageNumber) ?? []) });
      continue;
    }
    const sheets = planned.reason !== SLICED_PICTURE_REASON && planned.reason !== CLIPPED_PIECES_REASON ? await sheetsOfRaster(planned) : null;
    if (sheets !== null) {
      pageUnits.push(...sheets);
      continue;
    }
    if (planned.reason !== SLICED_PICTURE_REASON && planned.reason !== CLIPPED_PIECES_REASON) {
      for (const u of await splitByVisiblePixels(planned)) pageUnits.push(await clearOfTextByInk(u));
      continue;
    }
    const shown = await shownBoxOf(planned.memberEntries);
    const pageBox = pageBoxByPage.get(pageNumber);
    const padded = shown === null ? null : { minX: shown.minX - SLICE_MARGIN_PT, minY: shown.minY - SLICE_MARGIN_PT, maxX: shown.maxX + SLICE_MARGIN_PT, maxY: shown.maxY + SLICE_MARGIN_PT };
    const box = padded === null ? planned.bbox : pageBox === undefined ? padded : (rectIntersection(padded, pageBox) ?? padded);
    pageUnits.push({ ...planned, bbox: box });
    if (padded !== null) slicedBoxes.push(box);
  }
  // A slice of the picture grouped apart from it (cut out along a line of the page's text, where its raster is blank) is part of it:
  // laid on the picture, it shows nothing outside the picture's box. Rendered, it would be the text and the edge of the picture.
  for (let i = pageUnits.length - 1; i >= 0 && slicedBoxes.length > 0; i--) {
    const u = pageUnits[i]!;
    if (u.reason === SLICED_PICTURE_REASON || u.reason === CLIPPED_PIECES_REASON || u.memberEntries.length === 0 || !u.memberEntries.every((m) => isShapedClip(m.occurrences.find((o) => o.page === pageNumber)?.clip))) continue;
    const onPicture = slicedBoxes.filter((box) => rectIntersection(box, u.bbox) !== null);
    if (onPicture.length === 0) continue;
    const shown = await shownBoxOf(u.memberEntries);
    if (shown === null || onPicture.some((box) => box.minX <= shown.minX && box.minY <= shown.minY && box.maxX >= shown.maxX && box.maxY >= shown.maxY)) pageUnits.splice(i, 1);
  }
  await cutPicturesPaintedOnTiles(scope);
  takeMapDrawnOverGround(scope);
  // What a unit is judged against: the sheets looked at once more at the page's edge (see `EDGE_DOCUMENT_REASON`) are hidden ones, not pictures painted over others.
  pageState.neighbourUnits = pageUnits.filter((u) => u.reason !== EDGE_DOCUMENT_REASON);
  // A unit split into its pictures is more units to extract: the total grows with them, so the progress never runs past it.
  tally.total += pageUnits.length - (unitsByPage.get(pageNumber)?.length ?? 0);
  const rightPieceOf = new Map<ExtractionUnit, ExtractionUnit>();
  for (const [leftUnit, rightUnit] of spreadRightOf) if (leftUnit.page === pageNumber && rightUnit.page === pageNumber) rightPieceOf.set(leftUnit, rightUnit);
  const rightPieces = new Set(rightPieceOf.values());
  const orderedUnits = pageUnits.flatMap((u) => (rightPieces.has(u) ? [] : rightPieceOf.has(u) ? [u, rightPieceOf.get(u)!] : [u]));
  const renderedBoxesByPage = new Map<number, { box: Rect; members: Rect[] }[]>();

  return { orderedUnits, renderedBoxesByPage };
}

/**
 * Stage 2 of a page — extracting the units in that order and recording each: the halves of a spread are joined
 * with their other half, pieces are composed, progress is reported, and a unit that fails is diagnosed without
 * stopping the page.
 */
async function extractUnitsOfPage(scope: PageScope, state: Awaited<ReturnType<typeof planUnitsOfPage>>): Promise<void> {
  const { signal, tally, isRightHalf, isLeftHalf, onProgress, maskHoldersByTarget, idOnThisPage, pageState, page, extractUnit, piecedOrigin, pageNumber, compositeOfPieces, uprightOfTurnedPieces, photoCuts, encoder, opts, imageByItem, ownImageByItem, classified, pageBoxByPage, tossedPropItems, prepared, rawRasterOf, diagnostics, renderer, textBlockBoxesByPage, headingBlockBoxesByPage } = scope;
  const { orderedUnits, renderedBoxesByPage } = state;
  // The items prepared from here on are this page's (`prepared` holds those of the pages before it too).
  const firstOfPage = prepared.length;
  // The renders offered on this page with their boxes, and the box of a right half rendered over its left half's box mirrored (see `isLabelledPicture`).
  const offeredRenders: { item: PreparedEntryForFinalize<EncodedImage>; box: Rect }[] = [];
  let mirroredBox: Rect | null = null;
  let mirroredItem: PreparedEntryForFinalize<EncodedImage> | null = null;
  // The renders of this page that hold text, with their boxes (see `hideTextRendersWithinRenders`).
  const textRenders: { item: PreparedEntryForFinalize<EncodedImage>; box: Rect }[] = [];
  // The renders of line drawings on the page and the pictures offered on it, with the place in the paint order of what they stand for (see `hidePicturesUnderDrawings`).
  const drawingRenders: { box: Rect; index: number }[] = [];
  const offeredItems: { item: PreparedEntryForFinalize<EncodedImage>; box: Rect; index: number }[] = [];
  for (const plannedUnit of orderedUnits) {
    checkAborted(signal);
    // The right half of a picture across the spread whose left half waits is no stain to look at once more: it is joined to its left half.
    const edgeRightHalf = plannedUnit.reason === EDGE_FIGURE_REASON && ((tally.pendingLeftHalf !== null && isRightHalf(plannedUnit)) || isLeftHalf(plannedUnit));
    // A companion stands only for a half: without its other half waiting (or to come), it is the hidden picture it was.
    if (plannedUnit.reason === SPREAD_COMPANION_REASON && !(isLeftHalf(plannedUnit) || (tally.pendingLeftHalf !== null && isRightHalf(plannedUnit)))) {
      tally.done++;
      onProgress?.(tally.done, tally.total);
      continue;
    }
    if (plannedUnit.reason === EDGE_FIGURE_REASON && !edgeRightHalf) {
      const rep = plannedUnit.representativeEntry;
      const maskIds = rep?.objId ? (maskHoldersByTarget.get(rep.objId) ?? []).map(idOnThisPage).filter((id): id is string => id !== null) : [];
      if (maskIds.length > 0 && pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, maskIds, pageState.settleBudgetMs);
      const rectangularity = maskIds.length > 0 ? await probeMaskRectangularity(page, maskIds[0]!) : null;
      if (rectangularity === null || rectangularity >= SILHOUETTE_MAX_RECTANGULARITY) {
        tally.done++;
        onProgress?.(tally.done, tally.total);
        continue;
      }
    }
    // A tile of a picture's ground that a line drawing left (see `withLineDrawings`): a bare texture is no picture.
    if (plannedUnit.reason === LINE_DRAWING_REMAINDER_REASON && plannedUnit.representativeEntry !== null) {
      const remainderId = idOnThisPage(plannedUnit.representativeEntry);
      if (remainderId !== null && pageState.settleBudgetMs > 0) pageState.settleBudgetMs -= await waitForObjects(page, [remainderId], pageState.settleBudgetMs);
      const remainderLook = remainderId !== null ? await probeRawLook(page, remainderId) : null;
      if (remainderLook !== null && isBareDarkTexture(remainderLook)) {
        tally.done++;
        onProgress?.(tally.done, tally.total);
        continue;
      }
    }
    try {
      // The picture a unit stands for may turn out to be one that is hidden from the list as a background or
      // a prop (a faded vignette painted over the illustration it frames): then the next picture of
      // consequence in the unit gets its turn, instead of the whole unit vanishing.
      const candidates = [plannedUnit, ...alternativeRepresentatives(plannedUnit)];
      pageState.edgeFigureStdDev = undefined;
      let item = await extractUnit(piecedOrigin.get(plannedUnit) ?? candidates[0]!);
      const ownBoxes = plannedUnit.memberEntries.map((m) => m.occurrences.find((o) => o.page === pageNumber)?.bbox).filter((b): b is Rect => b !== undefined);
      let piecedOf = piecedOrigin.has(plannedUnit) || plannedUnit.reason === PAINTED_ON_TILES_REASON
        ? await compositeOfPieces(plannedUnit)
        : plannedUnit.reason === CLIPPED_PIECES_REASON && ownBoxes.length > 0
          ? await compositeOfPieces({ ...plannedUnit, bbox: ownBoxes.reduce((acc, b) => unionRect(acc, b)) })
          : await uprightOfTurnedPieces(plannedUnit);
      if (piecedOf !== null && plannedUnit.paperPatches !== undefined) piecedOf = paintedOverInPaper(piecedOf, plannedUnit.bbox, plannedUnit.paperPatches.boxes, plannedUnit.paperPatches.rgb) ?? piecedOf;
      // An opening picture over the black band of the chapter's title is offered without the band (see `withoutTitleBandAtFoot`).
      if (piecedOf !== null && plannedUnit.bbox.maxY > plannedUnit.bbox.minY) {
        const sy = piecedOf.height / (plannedUnit.bbox.maxY - plannedUnit.bbox.minY);
        for (const title of headingBlockBoxesByPage.get(pageNumber) ?? []) {
          if (title.minX < plannedUnit.bbox.minX || title.maxX > plannedUnit.bbox.maxX || title.minY < plannedUnit.bbox.minY || title.maxY > plannedUnit.bbox.maxY) continue;
          const cut = withoutTitleBandAtFoot(piecedOf, (plannedUnit.bbox.maxY - title.maxY) * sy, (plannedUnit.bbox.maxY - title.minY) * sy);
          if (cut !== null) {
            piecedOf = cut;
            break;
          }
        }
      }
      if (piecedOf !== null) {
        // Laid together from its pieces, the picture lies where all of them do.
        const piecedBox = plannedUnit.reason === CLIPPED_PIECES_REASON && ownBoxes.length > 0 && !piecedOrigin.has(plannedUnit) ? ownBoxes.reduce((acc, b) => unionRect(acc, b)) : plannedUnit.bbox;
        const placement = placementOnPage(item.entry, pageNumber, piecedBox);
        item = { ...item, placement, width: piecedOf.width, height: piecedOf.height, contentHash: await computeContentHash(piecedOf), suggestedGrid: detectGrid(piecedOf) ?? undefined, payload: await encoder.encode(piecedOf, { format: opts.outputFormat, quality: opts.outputQuality }) };
        imageByItem.set(item, piecedOf);
        ownImageByItem.set(item, piecedOf);
      }
      // A frame painted over a picture and transparent within (see `isEmptyWithin`): the picture it frames, taken for covered by it (or taken
      // into one unit with it, the frame standing for both), is offered in its stead.
      const framed = item.extractSource !== 'region-render' && (item.classification === 'content' || item.classification === 'undecided') && piecedOf === null ? imageByItem.get(item) : undefined;
      // So is the picture under a layer of it painted over it again (see `OVERLAY_OF_PICTURE_MIN_TRANSPARENT_SHARE`): the same raster size, on the same box.
      const repBox = item.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
      const overlaid =
        framed !== undefined && repBox !== undefined && transparentShare(framed) >= OVERLAY_OF_PICTURE_MIN_TRANSPARENT_SHARE
          ? classified.find((c) => {
              if (c.entry === item.entry || c.reason !== COVERED_BY_LATER_REASON || c.entry.intrinsicWidth !== item.entry.intrinsicWidth || c.entry.intrinsicHeight !== item.entry.intrinsicHeight) return false;
              const box = c.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
              const shared = box === undefined ? null : rectIntersection(box, repBox);
              return box !== undefined && shared !== null && rectArea(shared) >= OVERLAY_OF_PICTURE_MIN_SAME_BOX * Math.max(rectArea(box), rectArea(repBox));
            })
          : undefined;
      const overlaidBox = overlaid?.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
      if (overlaid !== undefined && overlaidBox !== undefined) {
        const under = await extractUnit({ ...plannedUnit, representativeEntry: overlaid.entry, memberEntries: [overlaid.entry], bbox: overlaidBox, clusterMemberCount: 1 });
        if (!isNeverWorthReviewing(under)) item = under;
      } else if (framed !== undefined && isEmptyWithin(framed)) {
        const within = classified.filter((c) => {
          // Taken for covered, or taken with the frame into one unit of which the frame stands for the whole.
          if (c.entry === item.entry || !(c.reason === COVERED_BY_LATER_REASON || (plannedUnit.memberEntries.includes(c.entry) && c.classification !== 'decoration' && c.classification !== 'mask'))) return false;
          const box = c.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
          const shared = box === undefined ? null : rectIntersection(box, plannedUnit.bbox);
          return box !== undefined && shared !== null && rectArea(box) > 0 && rectArea(shared) >= FRAME_AROUND_PICTURE_MIN_INSIDE_SHARE * rectArea(box);
        });
        const picture = within.sort((a, b) => b.entry.maxRelativeArea - a.entry.maxRelativeArea)[0];
        const pictureBox = picture?.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
        if (picture !== undefined && pictureBox !== undefined) {
          const inside = await extractUnit({ ...plannedUnit, representativeEntry: picture.entry, memberEntries: [picture.entry], bbox: pictureBox, clusterMemberCount: 1 });
          if (!isNeverWorthReviewing(inside)) item = inside;
        }
      }
      // A piece of a picture left out of that picture's unit (a strip of a drawing), lying within the render of a region offered before it on the
      // page and set edge to edge with one of the rasters of that render (see `areMosaicTiles`): the render shows it already, in its place in the picture.
      // A picture merely lying within a rendered region (a logo in a frame) is a picture of its own.
      const isOffered = (c: string): boolean => c === 'content' || c === 'undecided';
      if (item.extractSource !== 'region-render' && isOffered(item.classification) && item.holdsText !== true && plannedUnit.memberEntries.length === 1) {
        const box = plannedUnit.bbox;
        const shown = (renderedBoxesByPage.get(pageNumber) ?? []).some((r) => {
          const shared = rectIntersection(box, r.box);
          return shared !== null && rectArea(box) > 0 && rectArea(shared) >= RENDERED_PIECE_MIN_INSIDE_SHARE * rectArea(box) && r.members.some((m) => areMosaicTiles(box, m));
        });
        if (shown) item = { ...item, classification: 'decoration' };
      }
      if (item.extractSource === 'region-render' && isOffered(item.classification) && item.holdsText !== true) offeredRenders.push({ item, box: plannedUnit.bbox });
      if (item.extractSource === 'region-render' && item.holdsText === true) textRenders.push({ item, box: plannedUnit.bbox });
      const repIndex = plannedUnit.representativeEntry?.occurrences.find((o) => o.page === pageNumber)?.index;
      if (repIndex !== undefined && plannedUnit.reason === LINE_DRAWING_REASON && item.extractSource === 'region-render') drawingRenders.push({ box: plannedUnit.bbox, index: repIndex });
      else if (repIndex !== undefined && isOffered(item.classification) && item.holdsText !== true) offeredItems.push({ item, box: plannedUnit.bbox, index: repIndex });
      if (item.extractSource === 'region-render' && isOffered(item.classification) && item.holdsText !== true) renderedBoxesByPage.set(pageNumber, [...(renderedBoxesByPage.get(pageNumber) ?? []), { box: plannedUnit.bbox, members: plannedUnit.memberEntries.map((m) => m.occurrences.find((o) => o.page === pageNumber)?.bbox).filter((b): b is Rect => b !== undefined) }]);
      if (plannedUnit.reason === EDGE_FIGURE_REASON && !edgeRightHalf && (item.extractSource === 'region-render' || (pageState.edgeFigureStdDev ?? 0) < EDGE_FIGURE_MIN_STDDEV)) {
        tally.done++;
        onProgress?.(tally.done, tally.total);
        continue;
      }
      // Judged by its own pixels: a render of its region would show the page's text around it. Kept when it is a document, or a print (a
      // photograph, a postcard) that is not plain paper and that nothing found to hide.
      const edgePrint =
        item.classification !== 'decoration' &&
        (pageState.edgeFigureStdDev ?? 0) >= EDGE_FIGURE_MIN_STDDEV &&
        plannedUnit.representativeEntry !== null &&
        maxBleedOverhangPt(plannedUnit.representativeEntry, pageBoxByPage) <= EDGE_PRINT_MAX_OVERHANG_PT;
      if (plannedUnit.reason === EDGE_DOCUMENT_REASON && (item.extractSource === 'region-render' || !(item.holdsText || edgePrint))) {
        tally.done++;
        onProgress?.(tally.done, tally.total);
        continue;
      }
      for (let i = 1; i < candidates.length && isNeverWorthReviewing(item) && !tossedPropItems.has(item); i++) {
        const alternative = await extractUnit(candidates[i]!);
        if (!isNeverWorthReviewing(alternative)) item = alternative;
      }
      const isPanelHalf = plannedUnit.reason === LARGE_TRANSLUCENT_PANEL_REASON;
      // A panel half is joined when a drawing was found on it. Any other half is joined when it is the left one and is offered; the right
      // half may be a picture that is not offered by itself (a trailing wisp of the drawing, mostly transparent): it still belongs to the left one.
      const halfImage = isPanelHalf ? pageState.lastPanelImage : (imageByItem.get(item) ?? null);
      // A left half that is the figure at the page's edge waits for its offered right half all the same (see `EDGE_FIGURE_REASON`).
      // A left half waits for its right half whether or not it is offered by itself (a strip at the gutter hidden as an ornament): joined, the
      // picture is offered as its right half is; not joined, it is listed as it was.
      const offered = isPanelHalf || !isNeverWorthReviewing(item) || isLeftHalf(plannedUnit);
      // The left half of a picture across a spread waits through the rest of its page for the right half on the next one.
      if (tally.pendingLeftHalf !== null && plannedUnit.page > tally.pendingLeftHalf.page + 1) {
        if (!tally.pendingLeftHalf.companion) prepared.push(tally.pendingLeftHalf.item);
        tally.pendingLeftHalf = null;
      }
      if (halfImage !== null && offered && isLeftHalf(plannedUnit)) {
        if (tally.pendingLeftHalf !== null && !tally.pendingLeftHalf.companion) prepared.push(tally.pendingLeftHalf.item);
        // A left half of pieces (a companion that stands for them) is joined from their own pixels, as a right one is, not from a render of its box.
        const leftImage = plannedUnit.reason === SPREAD_COMPANION_REASON && plannedUnit.memberEntries.length > 1 ? ((await compositeOfPieces(plannedUnit)) ?? halfImage) : halfImage;
        tally.pendingLeftHalf = { item, image: leftImage, page: plannedUnit.page, isPanel: isPanelHalf, box: plannedUnit.bbox, companion: plannedUnit.reason === SPREAD_COMPANION_REASON, raw: isPanelHalf ? null : await rawRasterOf(plannedUnit) };
      } else if (tally.pendingLeftHalf !== null && isRightHalf(plannedUnit) && (halfImage !== null || plannedUnit.reason === SPREAD_COMPANION_REASON)) {
        // Two pages of the book painted as rasters of their own and paired as a spread, the left one found to be the page's paper with
        // pictures on it (cut out and offered by themselves): the right one, taken only to go with it, is the same kind of page, and the
        // pictures on its paper are cut out too (see `picturesOnGround.ts`).
        const leftPage = tally.pendingLeftHalf.page;
        if (plannedUnit.reason === SPREAD_COMPANION_REASON && tally.pendingLeftHalf.item.classification === 'decoration' && photoCuts.some((c) => c.entry.occurrences[0]?.page === leftPage)) {
          const raw = await rawRasterOf(plannedUnit);
          const found = raw === null ? null : (findPicturesOnGround(raw) ?? findDrawingsOnGround(raw));
          const box = plannedUnit.bbox;
          const pageBox = pageBoxByPage.get(pageNumber);
          for (const r of raw === null || found === null ? [] : found) {
            const cutBox: Rect = {
              minX: box.minX + (r.x / raw!.width) * (box.maxX - box.minX),
              maxX: box.minX + ((r.x + r.width) / raw!.width) * (box.maxX - box.minX),
              maxY: box.maxY - (r.y / raw!.height) * (box.maxY - box.minY),
              minY: box.maxY - ((r.y + r.height) / raw!.height) * (box.maxY - box.minY),
            };
            // A sheet the page writes its own text on (a letter in a handwriting font): what is cut is the bare paper without it.
            if (textCoverage(cutBox, opts.wordBoxesByPage?.get(pageNumber)) > SPREAD_CUT_MAX_WORD_COVERAGE) continue;
            const cut = cropDecodedImage(raw!, r);
            // Lines of print in rows of flat colour ruled along the axes, none of them long: the shaded rows of a table drawn on the page, not a
            // picture (the grain of a photograph reads as a few short lines too, but neither coloured nor ruled) and not a document (long lines).
            const print = measureRasterText(cut);
            if (print.lines >= SPREAD_CUT_TABLE_MIN_LINES && print.longLines === 0 && print.colourShare >= SPREAD_CUT_TABLE_MIN_COLOUR_SHARE && print.axisShare >= SPREAD_CUT_TABLE_MIN_AXIS_SHARE) continue;
            photoCuts.push({
              entry: syntheticVectorOnlyEntry(pageNumber, cutBox, pageBox !== undefined && rectArea(pageBox) > 0 ? rectArea(cutBox) / rectArea(pageBox) : 0),
              classification: 'undecided',
              confidence: confidenceForReason('Z1-no-strong-signal'),
              extractSource: 'objs',
              contentHash: await computeContentHash(cut),
              width: cut.width,
              height: cut.height,
              payload: await encoder.encode(cut, { format: opts.outputFormat, quality: opts.outputQuality }),
            });
          }
        }
        // (A right half with no picture of its own, a paper or a panel with no drawing found on it laid over the page, leaves the left half waiting for its own.)
        // Two halves cut with a margin overlap on the page: the right one shows again the columns the left one ends with.
        const overlapPt = tally.pendingLeftHalf.page === plannedUnit.page ? tally.pendingLeftHalf.box.maxX - plannedUnit.bbox.minX : 0;
        // A right half that the page writes over (the labels and a paragraph laid on a map) is joined by its own pixels, when they go on from
        // a left half that is a picture; a left half that is a box of text (a page of documents beside a picture) is a page of its own.
        // A right half rendered with the page's text over it (a map's labels, a legend: this share of its box at least) beside a left half taken
        // from its own pixels: its own pixels too, so that the two go on into each other (the map without its labels, as the left half is).
        const rightRenderedBesideRaw =
          !isPanelHalf && item.holdsText !== true && item.extractSource === 'region-render' && tally.pendingLeftHalf.item.extractSource !== 'region-render' && !tally.pendingLeftHalf.isPanel && tally.pendingLeftHalf.page + 1 === plannedUnit.page && textCoverage(plannedUnit.bbox, textBlockBoxesByPage.get(plannedUnit.page)) >= RIGHT_RENDER_MIN_TEXT_COVERAGE;
        const ownRight = plannedUnit.reason === SPREAD_COMPANION_REASON && plannedUnit.memberEntries.length > 1 ? await compositeOfPieces(plannedUnit) : item.holdsText === true && !isPanelHalf ? (ownImageByItem.get(item) ?? null) : rightRenderedBesideRaw ? ((await rawRasterOf(plannedUnit)) ?? halfImage) : halfImage;
        const rightHalf = ownRight !== null && overlapPt > 0 && plannedUnit.bbox.maxX > plannedUnit.bbox.minX ? dropLeftColumns(ownRight, (overlapPt * ownRight.width) / (plannedUnit.bbox.maxX - plannedUnit.bbox.minX)) : ownRight;
        const eitherHoldsText = tally.pendingLeftHalf.item.holdsText === true;
        // Two rasters of one height in pixels, placed at one height on the facing pages, were cut from one raster: where the drawing is thin
        // line art with next to nothing at the gutter, a blank seam joins them as it does two pieces on one page.
        const leftEntry = tally.pendingLeftHalf.item.entry;
        const rightEntry = plannedUnit.representativeEntry;
        // Only when one of them is a strip at the gutter: two pictures of their own on facing pages, each with a white margin at the gutter, may be
        // of one size too.
        const stripAtGutter = (box: Rect, page: number): boolean => {
          const pageBox = pageBoxByPage.get(page);
          return pageBox !== undefined && box.maxX - box.minX <= SPREAD_STRIP_MAX_WIDTH_SHARE * (pageBox.maxX - pageBox.minX);
        };
        const cutFromOne =
          (stripAtGutter(tally.pendingLeftHalf.box, tally.pendingLeftHalf.page) || stripAtGutter(plannedUnit.bbox, plannedUnit.page)) &&
          rightEntry !== null &&
          leftEntry.intrinsicHeight !== null &&
          leftEntry.intrinsicHeight === rightEntry.intrinsicHeight &&
          Math.abs(tally.pendingLeftHalf.box.minY - plannedUnit.bbox.minY) <= 1 &&
          Math.abs(tally.pendingLeftHalf.box.maxY - plannedUnit.bbox.maxY) <= 1;
        // Cut from one raster, the two are joined from their whole rasters: what was offered of each may be cropped to its visible part.
        const rightRaw = cutFromOne && tally.pendingLeftHalf.raw ? await rawRasterOf(plannedUnit) : null;
        // A left half rendered with the page's text over it (a map with its labels): the right half as the page shows it, over the left half's box
        // mirrored, and neither with what its render shows past the page's edge at the gutter (white beyond the page).
        const leftPending = tally.pendingLeftHalf;
        const leftPageBox = pageBoxByPage.get(leftPending.page);
        const rightPageBox = pageBoxByPage.get(plannedUnit.page);
        const leftRenderedWithText = leftPending.item.extractSource === 'region-render' && !leftPending.isPanel && !isPanelHalf && leftPending.page + 1 === plannedUnit.page && isLabelledPicture(leftPending.box, textBlockBoxesByPage.get(leftPending.page));
        let mirror: { left: DecodedImage; right: DecodedImage; box: Rect } | null = null;
        if (leftRenderedWithText && leftPageBox !== undefined && rightPageBox !== undefined) {
          const leftShown = { ...leftPending.box, minX: Math.max(leftPending.box.minX, leftPageBox.minX), maxX: Math.min(leftPending.box.maxX, leftPageBox.maxX) };
          const box: Rect = { minX: rightPageBox.minX, maxX: Math.min(rightPageBox.maxX, rightPageBox.minX + (leftShown.maxX - leftShown.minX)), minY: Math.max(rightPageBox.minY, leftShown.minY), maxY: Math.min(rightPageBox.maxY, leftShown.maxY) };
          const boxWidth = leftPending.box.maxX - leftPending.box.minX;
          const past = leftPending.box.maxX - leftPageBox.maxX;
          const left = past > 0 && boxWidth > 0 ? dropRightColumns(leftPending.image, Math.ceil((past * leftPending.image.width) / boxWidth)) : leftPending.image;
          if (box.maxX > box.minX && box.maxY > box.minY) {
            const right = await renderer.renderRegion(page, box, { targetLongEdgePx: Math.max(left.width, left.height), signal });
            mirror = { left, right, box };
          }
        }
        const [joinLeftWhole, joinRightWhole] = mirror !== null ? [mirror.left, mirror.right] : rightRaw && tally.pendingLeftHalf.raw && rightRaw.height === tally.pendingLeftHalf.raw.height ? [tally.pendingLeftHalf.raw, rightRaw] : [tally.pendingLeftHalf.image, rightHalf];
        // A transparent half (the empty margin of a masked picture beside a picture of the facing one) adds nothing to the picture: it is not joined.
        const drawn = (image: DecodedImage): boolean => visibleShareOf(image) >= SPREAD_HALF_MIN_VISIBLE_SHARE;
        const seamOptions = { blankSeamJoins: tally.pendingLeftHalf.page === plannedUnit.page || cutFromOne };
        const wholeContinue = joinRightWhole !== null && drawn(joinLeftWhole) && drawn(joinRightWhole) && halvesContinueAcrossSeam(joinLeftWhole, joinRightWhole, seamOptions);
        // Halves on facing pages taken from their own pixels, each running a little past the gutter (into the other page, which does not show it),
        // are compared a few columns apart at their edges, and a drawing that goes on across the gutter seems to jump there. When they do not go
        // on into each other so, what lies past each page's edge is cut off and they are compared, and joined, where the pages meet: then only
        // when the drawing changes across the gutter no more than it does within each half (two pictures that meet there jump more).
        const pastGutter = (image: DecodedImage, box: Rect, columnsPt: number): number => {
          const boxWidth = box.maxX - box.minX;
          const boxHeight = box.maxY - box.minY;
          if (columnsPt <= 0 || boxWidth <= 0 || boxHeight <= 0 || Math.abs(image.width / image.height - boxWidth / boxHeight) > GUTTER_TRIM_MAX_ASPECT_DIFFERENCE * (boxWidth / boxHeight)) return 0;
          const columns = Math.round((columnsPt * image.width) / boxWidth);
          return columns < image.width / 2 ? columns : 0;
        };
        const ownPixels =
          !wholeContinue &&
          joinRightWhole !== null &&
          mirror === null &&
          leftPending.page + 1 === plannedUnit.page &&
          leftPageBox !== undefined &&
          rightPageBox !== undefined &&
          (leftPending.item.extractSource !== 'region-render' || leftPending.companion === true) &&
          (item.extractSource !== 'region-render' || plannedUnit.reason === SPREAD_COMPANION_REASON);
        const leftPast = ownPixels ? pastGutter(joinLeftWhole, leftPending.box, Math.min(leftPending.box.maxX - leftPageBox.maxX, GUTTER_TRIM_MAX_PT)) : 0;
        const rightPast = ownPixels ? pastGutter(joinRightWhole, plannedUnit.bbox, Math.min(rightPageBox.minX - plannedUnit.bbox.minX, GUTTER_TRIM_MAX_PT)) : 0;
        const trimmedLeft = leftPast > 0 ? dropRightColumns(joinLeftWhole, leftPast) : joinLeftWhole;
        const trimmedRight = joinRightWhole !== null && rightPast > 0 ? dropLeftColumns(joinRightWhole, rightPast) : joinRightWhole;
        const trimmedContinue = leftPast + rightPast > 0 && trimmedRight !== null && drawn(trimmedLeft) && drawn(trimmedRight) && halvesContinueAcrossSeam(trimmedLeft, trimmedRight, { ...seamOptions, maxJumpFactor: GUTTER_TRIM_MAX_JUMP_FACTOR, jumpAllowance: 0 });
        const [joinLeft, joinRight] = trimmedContinue ? [trimmedLeft, trimmedRight] : [joinLeftWhole, joinRightWhole];
        // (Each half as it lies on its page: see `SPREAD_HALF_MAX_ASPECT_FACTOR`.)
        // A half placed in a box that runs past its page (a spread drawn as one raster on each page) shows only what lies within the page.
        const shapedAsOnPage = (image: DecodedImage, placed: Rect, pageBox: Rect | undefined): boolean => {
          const box = pageBox === undefined ? placed : (rectIntersection(placed, pageBox) ?? placed);
          const boxAspect = (box.maxX - box.minX) / (box.maxY - box.minY);
          const imageAspect = image.width / image.height;
          if (!(boxAspect > 0 && imageAspect > 0)) return false;
          return imageAspect > 1 === boxAspect > 1 || Math.abs(Math.log(imageAspect / boxAspect)) <= Math.log(SPREAD_HALF_MAX_ASPECT_FACTOR);
        };
        // A picture page facing a page of text on one continuous ground: two pages, not one picture (see `isTextPageBesidePicture`).
        const facingPages = !isPanelHalf && !leftPending.isPanel && leftPending.page + 1 === plannedUnit.page && joinRight !== null;
        const leftTextCoverage = facingPages ? textCoverage(leftPending.box, textBlockBoxesByPage.get(leftPending.page)) : 0;
        const rightTextCoverage = facingPages ? textCoverage(plannedUnit.bbox, textBlockBoxesByPage.get(plannedUnit.page)) : 0;
        // Only when the picture page is offered by itself: a half that is listed only through its other half (a hidden strip, a companion)
        // would be lost with the join.
        const listedAlone = (half: { classification: ImageClassification }, companion: boolean): boolean => !companion && (half.classification === 'content' || half.classification === 'undecided') && !isNeverWorthReviewing(half as never);
        // The page of text is the page's paper, across its whole width: a picture that runs over from the left page and fades out under the
        // right page's text (three quarters of its width) is the rest of the picture.
        const rightSpansPage = rightPageBox !== undefined && rightPageBox.maxX > rightPageBox.minX && (Math.min(plannedUnit.bbox.maxX, rightPageBox.maxX) - Math.max(plannedUnit.bbox.minX, rightPageBox.minX)) / (rightPageBox.maxX - rightPageBox.minX) >= SPREAD_TEXT_PAGE_MIN_WIDTH_SHARE;
        const rightIsTextPage = facingPages && joinRight !== null && rightSpansPage && listedAlone(leftPending.item, leftPending.companion === true) && isTextPageBesidePicture(rightTextCoverage, leftTextCoverage, joinRight);
        // Only this way round. The mirror case (text on the left page, the picture on the right) was measured too: all four such spreads
        // of the labelled books were wanted joined, and in two of them the right half is not listed by itself, so splitting lost the picture.
        const leftIsTextPage = false as boolean;
        if (rightIsTextPage || leftIsTextPage) {
          // The picture page is listed as it was; the page of text is that page's ground under its text, not a picture.
          const asGround = <T extends { classification: ImageClassification }>(half: T): T => ({ ...half, classification: 'decoration' });
          if (!leftPending.companion) prepared.push(leftIsTextPage ? asGround(leftPending.item) : leftPending.item);
          if (plannedUnit.reason !== SPREAD_COMPANION_REASON) prepared.push(rightIsTextPage ? asGround(item) : item);
        } else if (joinRight !== null && !eitherHoldsText && shapedAsOnPage(joinLeft, leftPending.box, leftPageBox) && shapedAsOnPage(joinRight, mirror?.box ?? plannedUnit.bbox, rightPageBox) && tally.pendingLeftHalf.isPanel === isPanelHalf && (isPanelHalf || wholeContinue || trimmedContinue)) {
          const joined = stitchHorizontally(joinLeft, joinRight);
          const joinedPayload = await encoder.encode(joined, { format: opts.outputFormat, quality: opts.outputQuality });
          // The picture is offered as the half that was: a left half that was hidden (a strip at the gutter, a stain at the page's edge) takes
          // the judgement of its right half.
          // The look of the picture (the measures that hide a narrow strip or a blank sheet) is the larger half's, not a strip's at the gutter.
          const isOffered = (c: string): boolean => c === 'content' || c === 'undecided';
          const larger = joinLeft.width * joinLeft.height >= joinRight.width * joinRight.height ? tally.pendingLeftHalf.item : item;
          const judged = !isOffered(tally.pendingLeftHalf.item.classification) && isOffered(item.classification) && !isNeverWorthReviewing(item) ? { classification: item.classification, confidence: item.confidence } : { classification: tally.pendingLeftHalf.item.classification, confidence: tally.pendingLeftHalf.item.confidence };
          // It lies where its left half does, on the first of the two pages.
          const joinedItem = { ...larger, entry: tally.pendingLeftHalf.item.entry, placement: tally.pendingLeftHalf.item.placement, extractSource: tally.pendingLeftHalf.item.extractSource, ...judged, width: joined.width, height: joined.height, contentHash: await computeContentHash(joined), suggestedGrid: detectGrid(joined) ?? undefined, payload: joinedPayload };
          prepared.push(joinedItem);
          if (mirror !== null) {
            mirroredBox = mirror.box;
            mirroredItem = joinedItem;
          }
          // The right half as the page shows it, with its text, stays among the images with text.
          if (item.holdsText === true) prepared.push(item);
        } else {
          // A companion that did not go on into its other half stays the hidden picture it was: not listed.
          if (!tally.pendingLeftHalf.companion) prepared.push(tally.pendingLeftHalf.item);
          if (plannedUnit.reason !== SPREAD_COMPANION_REASON) prepared.push(item);
        }
        tally.pendingLeftHalf = null;
      } else if (plannedUnit.reason !== SPREAD_COMPANION_REASON) {
        prepared.push(item);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      diagnostics.push({
        severity: 'error',
        code: 'IMAGE_EXTRACTION_FAILED',
        params: { objId: plannedUnit.representativeEntry?.objId ?? '(vector-region)', error: err instanceof Error ? err.message : String(err) },
        pageNumber,
      });
    }
    tally.done++;
    onProgress?.(tally.done, tally.total);
  }
  // Pieces of a picture joined from a right half rendered over the mirrored box: the joined picture shows them (see `SPREAD_MIRROR_PIECE_MIN_INSIDE_SHARE`).
  const pageBoxHere = pageBoxByPage.get(pageNumber);
  if (mirroredBox !== null && pageBoxHere !== undefined) {
    for (const { item, box } of offeredRenders) {
      const shown = rectIntersection(box, pageBoxHere);
      if (item === mirroredItem || item.holdsText === true || shown === null || rectArea(shown) <= 0) continue;
      const inside = rectIntersection(shown, mirroredBox);
      const share = inside === null ? 0 : rectArea(inside) / rectArea(shown);
      if (share >= SPREAD_MIRROR_PIECE_MIN_INSIDE_SHARE && share < SPREAD_MIRROR_PIECE_MAX_INSIDE_SHARE) item.classification = 'decoration';
    }
  }
  // Cards of parchment that the page paints into a grid of rasters (see `parchmentCards.ts`): the boxes of text rendered from the rasters are
  // pieces of them, cut along the grid. A card with such pieces on it is rendered whole, along its own edges, and stands for them.
  if (pageBoxHere !== undefined && textRenders.some((r) => r.item.extractSource === 'region-render')) await renderParchmentCards(scope, textRenders, pageBoxHere);
  await hideTablesOfText(scope, firstOfPage);
  hideTextRendersWithinRenders([...offeredRenders, ...textRenders]);
  if (pageBoxHere !== undefined) hidePicturesUnderDrawings(offeredItems, drawingRenders, pageBoxHere);
}

/**
 * Tables and blocks of statistics are imported as text (by a later stage, not as images): an image of the page's text set as a table (see
 * `textTables.ts`) is hidden.
 */
/** An image this share of its page at most is a table when its text is one (measured: blocks of statistics 0.10-0.35 of the page). */
const TABLE_IMAGE_MAX_PAGE_SHARE = 0.5;

/** A table is hidden unless drawn over this share of a render of it (this long, pixels) outside its words: a picture with it (see `textTables.ts`). */
const TABLE_MAX_DRAWN_SHARE = 0.02;
const TABLE_CHECK_LONG_EDGE_PX = 400;
/** An image whose words read as no table is looked at this long (pixels) for ruled cells (see `hasRowOfRuledCells`). */
const RULED_CHECK_LONG_EDGE_PX = 900;

async function hideTablesOfText(scope: PageScope, firstOfPage: number): Promise<void> {
  const { prepared, pageNumber, opts, pageBoxByPage, renderer, page, signal } = scope;
  const words = opts.wordBoxesByPage?.get(pageNumber) ?? [];
  const pageBox = pageBoxByPage.get(pageNumber);
  if (pageBox === undefined) return;
  // This page's items only: a raster repeated on several pages is judged on the page it was taken from, not on another one it also lies on.
  for (const item of prepared.slice(firstOfPage)) {
    if (item.holdsText !== true) continue;
    const box = item.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
    // A whole page, or a large part of one, holding a table among its text and pictures (a diagram of portraits, a page of a monster) stays.
    if (box === undefined || rectArea(box) > TABLE_IMAGE_MAX_PAGE_SHARE * rectArea(pageBox)) continue;
    if (isTableOfText(words, box)) {
      const view = await renderer.renderRegion(page, box, { targetLongEdgePx: TABLE_CHECK_LONG_EDGE_PX, signal });
      if (drawnShareOutsideWords(view, box, words) > TABLE_MAX_DRAWN_SHARE) continue;
    } else {
      // A table drawn rather than set (its words not among the page's, or too few to read as one): its ruled cells seen in a render of it.
      const view = await renderer.renderRegion(page, box, { targetLongEdgePx: RULED_CHECK_LONG_EDGE_PX, signal });
      if (!hasRowOfRuledCells(view)) continue;
    }
    item.classification = 'decoration';
    item.holdsText = false;
  }
}

/** The long side (pixels) of the render of a page that its parchment cards are looked for on. */
const CARD_SCAN_LONG_EDGE_PX = 700;
/**
 * The render of the whole page finds the cards only roughly: drawn this small, a raster the page turns a quarter (the sheet of a card) is
 * misplaced by pdf.js (measured: shifted 20 pt across a neighbouring card below a scale of about 2, in place above it). Each card is rendered
 * again with this share of its sides round it, at this scale (pixels per point), and its edges taken from there: the cards it shows that lie on the rough one
 * for this share of theirs at least, put together.
 */
const CARD_REFINE_MARGIN_SHARE = 0.12;
const CARD_REFINE_SCALE = 3;
const CARD_REFINE_MIN_OVERLAP = 0.5;
/** The long side (pixels) of the render of a page that its panels of text are looked for on. */
const PANEL_SCAN_LONG_EDGE_PX = 1000;
/** A panel lying on a card of parchment for this share of the smaller of the two is that card. */
const PANEL_MAX_CARD_SHARE = 0.5;
/** A card covers this share of the page at most: a page painted as one parchment is no card on it. */
const CARD_MAX_PAGE_SHARE = 0.6;
/**
 * The cards together cover this share of the page at most: on a page of warm paper the columns of its text are "parchment" too (measured: the
 * cards of one book 0.31-0.40 of their pages).
 */
const CARDS_MAX_PAGE_SHARE = 0.5;
/** A box of text rendered from the page's rasters is a piece of a card when this share of it at least lies on the card ... */
const CARD_PIECE_MIN_INSIDE = 0.6;
/** ... reaching this many of its edges at least (within this share of its side) ... */
const CARD_PIECE_MIN_EDGES = 2;
const CARD_EDGE_TOLERANCE_SHARE = 0.04;
/**
 * ... unless it shows the card already: one piece over this share of the card, and of its own box too (a piece larger than the card shows the
 * page round it: a line of the page's text above it) unless it is a sheet taken whole and turned upright, its picture's aspect changed by this
 * factor at least from its box's (measured: 2.3 for a notebook turned upright; 1.0-1.3 for pieces of cards cut along a grid).
 */
const CARD_WHOLE_MIN_SHARE = 0.95;
const CARD_TURNED_MIN_ASPECT_CHANGE = 1.6;
/**
 * A piece holding the whole card that the card fills less than this share of is a panel of its own with the warm card in its middle (a letter
 * with its margins, a framed box of text with a column of warm paper: the card 0.60-0.79 of the piece), kept whole; between this and
 * CARD_WHOLE_MIN_SHARE it is the card with a strip of the page round it (a line of the page's text above it: 0.87-0.92), rendered anew.
 */
const CARD_IN_PANEL_MAX_SHARE = 0.8;
/** ... unless it covers this share of another card of the page, but not all of it. */
const CARD_PANEL_MAX_OTHER_SHARE = 0.2;

async function renderParchmentCards(scope: PageScope, textRenders: readonly { item: PreparedEntryForFinalize<EncodedImage>; box: Rect }[], pageBox: Rect): Promise<void> {
  const { page, renderer, signal, pageNumber, prepared, encoder, opts, targetLongEdgePx } = scope;
  // The boxes of text rendered from the rasters, and the renders of the rasters hidden as pieces of the page's paper.
  const hiddenRenders = prepared
    .filter((item) => item.extractSource === 'region-render' && item.classification === 'decoration' && item.holdsText !== true && !textRenders.some((r) => r.item === item))
    .flatMap((item) => {
      const box = item.entry.occurrences.find((o) => o.page === pageNumber)?.bbox;
      return box === undefined ? [] : [{ item, box }];
    });
  const pieces = [...textRenders.filter((r) => r.item.extractSource === 'region-render' && r.item.holdsText === true), ...hiddenRenders];
  if (pieces.length === 0) return;
  const view = await renderer.renderRegion(page, pageBox, { targetLongEdgePx: CARD_SCAN_LONG_EDGE_PX, signal });
  let found = findParchmentCards(view);
  if (found.reduce((sum, c) => sum + c.width * c.height, 0) > CARDS_MAX_PAGE_SHARE * view.width * view.height) found = [];
  // Panels are looked for only on a page stored as a grid of rasters (a box of text that is a raster of its own is whole already).
  const neighbours = gridNeighboursOf(scope);
  const onGrid = pieces.some((r) => neighbours(r.box) >= GRID_TILE_MIN_NEIGHBOURS);
  const panelView = onGrid ? await renderer.renderRegion(page, pageBox, { targetLongEdgePx: PANEL_SCAN_LONG_EDGE_PX, signal }) : null;
  const toPage = (c: PixelRect, region: Rect, image: { width: number; height: number }): Rect => {
    const w = region.maxX - region.minX;
    const h = region.maxY - region.minY;
    return {
      minX: region.minX + (c.x / image.width) * w,
      maxX: region.minX + ((c.x + c.width) / image.width) * w,
      maxY: region.maxY - (c.y / image.height) * h,
      minY: region.maxY - ((c.y + c.height) / image.height) * h,
    };
  };
  // Cards of parchment, and panels of text (see `textPanels.ts`) that are no card already, each found again close up by the same finder.
  const cardsFound = found.map((c) => ({ rough: toPage(c, pageBox, view), find: (image: DecodedImage) => findParchmentCards(image, { minPartShare: 0 }) }));
  const panelsFound = (panelView === null ? [] : findTextPanels(panelView))
    .map((c) => toPage(c, pageBox, panelView!))
    .filter((panel) =>
      cardsFound.every(({ rough }) => {
        const shared = rectIntersection(panel, rough);
        return shared === null || rectArea(shared) < PANEL_MAX_CARD_SHARE * Math.min(rectArea(panel), rectArea(rough));
      }),
    )
    .map((rough) => ({ rough, find: findTextPanels }));
  const candidates = [...cardsFound, ...panelsFound];
  const roughCards = candidates.map((c) => c.rough);
  for (const { rough, find } of candidates) {
    if (rectArea(rough) > CARD_MAX_PAGE_SHARE * rectArea(pageBox)) continue;
    // Its edges measured again on a render of the card and its surroundings alone (see CARD_REFINE_MARGIN_SHARE).
    const marginX = CARD_REFINE_MARGIN_SHARE * (rough.maxX - rough.minX);
    const marginY = CARD_REFINE_MARGIN_SHARE * (rough.maxY - rough.minY);
    const around: Rect = {
      minX: Math.max(pageBox.minX, rough.minX - marginX),
      maxX: Math.min(pageBox.maxX, rough.maxX + marginX),
      minY: Math.max(pageBox.minY, rough.minY - marginY),
      maxY: Math.min(pageBox.maxY, rough.maxY + marginY),
    };
    const close = await renderer.renderRegion(page, around, { targetLongEdgePx: Math.round(CARD_REFINE_SCALE * Math.max(around.maxX - around.minX, around.maxY - around.minY)), signal });
    // Cut at every gap (the strip of a neighbouring card is narrow there), the parts lying on the rough card put together again.
    const parts = find(close)
      .map((r) => toPage(r, around, close))
      .filter((r) => {
        const shared = rectIntersection(r, rough);
        return shared !== null && rectArea(shared) >= CARD_REFINE_MIN_OVERLAP * rectArea(r);
      });
    const refined =
      parts.length === 0
        ? undefined
        : parts.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) }));
    const card = refined ?? rough;
    if (rectArea(card) > CARD_MAX_PAGE_SHARE * rectArea(pageBox)) continue;
    // A piece cut from the card along the grid reaches two of its edges at least; a box of text set within a column of warm paper reaches none.
    const nearX = CARD_EDGE_TOLERANCE_SHARE * (card.maxX - card.minX);
    const nearY = CARD_EDGE_TOLERANCE_SHARE * (card.maxY - card.minY);
    const edgesReached = (b: Rect): number => (b.minX <= card.minX + nearX ? 1 : 0) + (b.maxX >= card.maxX - nearX ? 1 : 0) + (b.minY <= card.minY + nearY ? 1 : 0) + (b.maxY >= card.maxY - nearY ? 1 : 0);
    const on = pieces.filter((r) => {
      const shared = rectIntersection(r.box, card);
      return shared !== null && rectArea(r.box) > 0 && rectArea(shared) >= CARD_PIECE_MIN_INSIDE * rectArea(r.box) && edgesReached(r.box) >= CARD_PIECE_MIN_EDGES;
    });
    if (on.length === 0) continue;
    const whole = on.some((r) => {
      const shared = rectIntersection(r.box, card);
      if (shared === null || rectArea(shared) < CARD_WHOLE_MIN_SHARE * rectArea(card)) return false;
      // The card itself, a panel the warm part of which is only its middle (a column of text inside a letter or a framed box), or a sheet taken
      // whole and turned upright (its picture's sides the other way round than its box's).
      const boxAspect = (r.box.maxX - r.box.minX) / (r.box.maxY - r.box.minY);
      const imageAspect = r.item.width / r.item.height;
      const cardShareOfPiece = rectArea(shared) / rectArea(r.box);
      // A piece reaching over part of another card of the page is no panel of its own: it was cut across the two along the grid. One holding
      // the other cards whole is a group of them shown together (the panels of one stat block, the two pages of an open notebook).
      const cutsAnother = roughCards.some((other) => {
        if (other === rough) return false;
        const over = rectIntersection(r.box, other);
        return over !== null && rectArea(over) >= CARD_PANEL_MAX_OTHER_SHARE * rectArea(other) && rectArea(over) < CARD_WHOLE_MIN_SHARE * rectArea(other);
      });
      return cardShareOfPiece >= CARD_WHOLE_MIN_SHARE || (cardShareOfPiece < CARD_IN_PANEL_MAX_SHARE && !cutsAnother) || Math.max(boxAspect / imageAspect, imageAspect / boxAspect) >= CARD_TURNED_MIN_ASPECT_CHANGE;
    });
    if (whole) continue;
    const image = await renderer.renderRegion(page, card, { targetLongEdgePx, signal });
    prepared.push({
      entry: syntheticVectorOnlyEntry(pageNumber, card, rectArea(card) / rectArea(pageBox)),
      classification: 'decoration',
      confidence: confidenceForReason('Z1-no-strong-signal'),
      extractSource: 'region-render',
      contentHash: await computeContentHash(image),
      width: image.width,
      height: image.height,
      payload: await encoder.encode(image, { format: opts.outputFormat, quality: opts.outputQuality }),
      holdsText: true,
    });
    for (const r of on) {
      r.item.classification = 'decoration';
      r.item.holdsText = false;
    }
  }
  if (panelView !== null) hidePlainPageTiles(pieces, roughCards, panelView, pageBox, neighbours);
}

/**
 * A box of text rendered from a raster of the page's grid that lies on no card and no panel, its region the page's own paper with its text set
 * on it for this share at least (light and neutral: measured 0.92-0.93 for a piece of a column of text; 0.71-0.85 for a piece holding a picture,
 * kept so that the picture is not lost; 0.80-0.82 for one holding a panel of text whose edges were not found), is a piece of the page, not a box
 * of text: hidden. A raster of the grid meets this many others of the page edge to edge at least (a card or a panel laid over the grid meets
 * none or one).
 */
const PLAIN_TILE_MIN_PAPER_SHARE = 0.88;
const PLAIN_TILE_PAPER_MIN_VALUE = 190;
const PLAIN_TILE_PAPER_MAX_SATURATION = 30;
/**
 * ... and is the page's own paper: its light pixels (this light at least) of the tone of the whole page's, within this (a panel of text or a
 * box laid on the page is a shade darker), crossed by fewer than this many long rules (a form, a table: rows ruled over this share of its
 * width, this dark or this coloured), and not framed by them above and below.
 */
const PLAIN_TILE_LIGHT_MIN = 150;
const PLAIN_TILE_MAX_TONE_DIFF = 5;
const PLAIN_TILE_MAX_RULES = 4;
const PLAIN_TILE_RULE_MIN_SHARE = 0.5;
const PLAIN_TILE_RULE_MAX_LIGHT = 160;
const PLAIN_TILE_RULE_MIN_SATURATION = 40;
/** Two rules this share of the box's height apart at least frame a document in it (a telegram, a handout), kept. */
const PLAIN_TILE_FRAME_MIN_SPAN_SHARE = 0.3;
/** Its pixels coloured (saturated as a coloured rule) for this share at most (measured: up to 0.008 for pieces of a column of text; 0.043 for a handout with a patterned border). */
const PLAIN_TILE_MAX_COLOURED_SHARE = 0.02;
const GRID_TILE_MIN_NEIGHBOURS = 2;
const GRID_TILE_MIN_PAGE_SHARE = 0.01;
const GRID_EDGE_TOLERANCE_PT = 1.5;
const GRID_EDGE_MIN_SHARED = 0.3;
/** A piece lies on a card or a panel when this share of it does. */
const PLAIN_TILE_MAX_ON_CARD = 0.3;

/** How many rasters of the page (every one, not only those taken; small ones such as a seal left out) meet a box edge to edge. */
function gridNeighboursOf(scope: PageScope): (box: Rect) => number {
  const { classified, pageNumber } = scope;
  const rasters = classified.filter((c) => c.entry.maxRelativeArea >= GRID_TILE_MIN_PAGE_SHARE).flatMap((c) => c.entry.occurrences.filter((o) => o.page === pageNumber).map((o) => o.bbox));
  const shared = (a0: number, a1: number, b0: number, b1: number): number => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
  return (box: Rect): number =>
    rasters.filter((r) => {
      if (Math.abs(r.minX - box.minX) < GRID_EDGE_TOLERANCE_PT && Math.abs(r.maxX - box.maxX) < GRID_EDGE_TOLERANCE_PT && Math.abs(r.minY - box.minY) < GRID_EDGE_TOLERANCE_PT && Math.abs(r.maxY - box.maxY) < GRID_EDGE_TOLERANCE_PT) return false;
      const sideBySide =
        (Math.abs(r.minX - box.maxX) < GRID_EDGE_TOLERANCE_PT || Math.abs(r.maxX - box.minX) < GRID_EDGE_TOLERANCE_PT) &&
        shared(r.minY, r.maxY, box.minY, box.maxY) > GRID_EDGE_MIN_SHARED * Math.min(r.maxY - r.minY, box.maxY - box.minY);
      const stacked =
        (Math.abs(r.minY - box.maxY) < GRID_EDGE_TOLERANCE_PT || Math.abs(r.maxY - box.minY) < GRID_EDGE_TOLERANCE_PT) &&
        shared(r.minX, r.maxX, box.minX, box.maxX) > GRID_EDGE_MIN_SHARED * Math.min(r.maxX - r.minX, box.maxX - box.minX);
      return sideBySide || stacked;
    }).length;
}

function hidePlainPageTiles(
  pieces: readonly { item: PreparedEntryForFinalize<EncodedImage>; box: Rect }[],
  cards: readonly Rect[],
  view: DecodedImage,
  pageBox: Rect,
  neighbours: (box: Rect) => number,
): void {
  const pageW = pageBox.maxX - pageBox.minX;
  const pageH = pageBox.maxY - pageBox.minY;
  // The tone of the page's own paper: the median of its light pixels.
  const lightMedian = (x0: number, x1: number, y0: number, y1: number): number => {
    const counts = new Uint32Array(256);
    let n = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * view.width + x) * 4;
        const l = Math.round((view.rgba[i]! + view.rgba[i + 1]! + view.rgba[i + 2]!) / 3);
        if (l < PLAIN_TILE_LIGHT_MIN) continue;
        counts[l]!++;
        n++;
      }
    }
    let seen = 0;
    for (let l = 0; l < 256; l++) {
      seen += counts[l]!;
      if (seen * 2 >= n) return l;
    }
    return 255;
  };
  const pagePaper = lightMedian(0, view.width, 0, view.height);
  const pixelsOf = (box: Rect): [number, number, number, number] => [
    Math.max(0, Math.floor(((box.minX - pageBox.minX) / pageW) * view.width)),
    Math.min(view.width, Math.ceil(((box.maxX - pageBox.minX) / pageW) * view.width)),
    Math.max(0, Math.floor(((pageBox.maxY - box.maxY) / pageH) * view.height)),
    Math.min(view.height, Math.ceil(((pageBox.maxY - box.minY) / pageH) * view.height)),
  ];
  // Rows crossed by a long rule, dark or coloured (a form, a table, the frame of a document): the longest such run of a row over half the box's
  // width.
  const ruleRows = (x0: number, x1: number, y0: number, y1: number): number[] => {
    const found: number[] = [];
    for (let y = y0; y < y1; y++) {
      let run = 0;
      let longest = 0;
      for (let x = x0; x < x1; x++) {
        const i = (y * view.width + x) * 4;
        const top = Math.max(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!);
        const low = Math.min(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!);
        if ((view.rgba[i]! + view.rgba[i + 1]! + view.rgba[i + 2]!) / 3 < PLAIN_TILE_RULE_MAX_LIGHT || top - low > PLAIN_TILE_RULE_MIN_SATURATION) run++;
        else run = 0;
        if (run > longest) longest = run;
      }
      if (longest >= PLAIN_TILE_RULE_MIN_SHARE * (x1 - x0)) found.push(y);
    }
    return found;
  };
  const isPageItself = (box: Rect): boolean => {
    const [x0, x1, y0, y1] = pixelsOf(box);
    if (lightMedian(x0, x1, y0, y1) < pagePaper - PLAIN_TILE_MAX_TONE_DIFF) return false;
    // Coloured over this share (a patterned border, a stamp): a document of its own, not black text on the page's paper.
    let coloured = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * view.width + x) * 4;
        if (Math.max(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!) - Math.min(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!) > PLAIN_TILE_RULE_MIN_SATURATION) coloured++;
      }
    }
    if (coloured >= PLAIN_TILE_MAX_COLOURED_SHARE * Math.max(1, (x1 - x0) * (y1 - y0))) return false;
    const rows = ruleRows(x0, x1, y0, y1);
    // A document framed by rules (a telegram, a handout with a border) is no piece of the page's column of text.
    const framed = rows.length >= 2 && rows[rows.length - 1]! - rows[0]! >= PLAIN_TILE_FRAME_MIN_SPAN_SHARE * (y1 - y0);
    return rows.length < PLAIN_TILE_MAX_RULES && !framed;
  };
  const paperShare = (box: Rect): number => {
    const x0 = Math.max(0, Math.floor(((box.minX - pageBox.minX) / pageW) * view.width));
    const x1 = Math.min(view.width, Math.ceil(((box.maxX - pageBox.minX) / pageW) * view.width));
    const y0 = Math.max(0, Math.floor(((pageBox.maxY - box.maxY) / pageH) * view.height));
    const y1 = Math.min(view.height, Math.ceil(((pageBox.maxY - box.minY) / pageH) * view.height));
    let paper = 0;
    let all = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * view.width + x) * 4;
        const top = Math.max(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!);
        const low = Math.min(view.rgba[i]!, view.rgba[i + 1]!, view.rgba[i + 2]!);
        all++;
        if (top >= PLAIN_TILE_PAPER_MIN_VALUE && top - low <= PLAIN_TILE_PAPER_MAX_SATURATION) paper++;
      }
    }
    return all > 0 ? paper / all : 0;
  };
  for (const { item, box } of pieces) {
    if (item.holdsText !== true) continue;
    const onCard = cards.some((card) => {
      const over = rectIntersection(box, card);
      return over !== null && rectArea(over) >= PLAIN_TILE_MAX_ON_CARD * rectArea(box);
    });
    if (onCard || neighbours(box) < GRID_TILE_MIN_NEIGHBOURS || paperShare(box) < PLAIN_TILE_MIN_PAPER_SHARE || !isPageItself(box)) continue;
    item.classification = 'decoration';
    item.holdsText = false;
  }
}

/**
 * A picture offered on the page that lies under a line drawing rendered there (a layer of a map that the map drawn on the page is painted over,
 * a map of the same land placed half off the page under it), for this share at least of its part on the page, and painted before the drawing's
 * raster: the drawing's render shows what of it is seen, so it is hidden rather than offered once more.
 */
export const UNDER_DRAWING_MIN_SHARE = 0.75;

export function hidePicturesUnderDrawings(items: readonly { item: Pick<PreparedEntryForFinalize<EncodedImage>, 'classification'>; box: Rect; index: number }[], drawings: readonly { box: Rect; index: number }[], pageBox: Rect): void {
  for (const { item, box, index } of items) {
    const shown = rectIntersection(box, pageBox);
    if (shown === null || rectArea(shown) <= 0) continue;
    const under = drawings.some((d) => {
      const shared = rectIntersection(shown, d.box);
      return d.index > index && shared !== null && rectArea(shared) >= UNDER_DRAWING_MIN_SHARE * rectArea(shown);
    });
    if (under) item.classification = 'decoration';
  }
}

/**
 * A render that holds text (a card or panel of text: marked so by its look, see `finalize`, or found so already) lying within another render
 * offered on the page, larger, or on about the same footprint (a map's inner layer, or the paper laid over it, rendered with the page's labels,
 * within or over the map on its card): the other render shows it already, with its text, so it is hidden rather than offered, or offered on
 * request, as well. A render that holds no text lying within another (an inset map in its frame) stays offered. Of two renders offered of about
 * the same region (each covering this share of the other at least), the first stays.
 */
export const TEXT_RENDER_SAME_PICTURE_MIN_SHARE = 0.8;

export function hideTextRendersWithinRenders(renders: readonly { item: Pick<PreparedEntryForFinalize<EncodedImage>, 'classification' | 'holdsText' | 'textFillsBox' | 'textOnPaperCard' | 'textPanelCandidate' | 'textPanelLook'>; box: Rect }[]): void {
  const isOffered = (c: string): boolean => c === 'content' || c === 'undecided';
  const covering = renders.filter(({ item }) => isOffered(item.classification) && item.holdsText !== true);
  for (const { item, box } of renders) {
    const found = item.holdsText === true;
    const marked = isOffered(item.classification) && (item.textFillsBox === true || item.textOnPaperCard === true || item.textPanelCandidate === true || item.textPanelLook?.textOnCenter === true);
    if ((!found && !marked) || rectArea(box) <= 0) continue;
    const shown = covering.some((r) => {
      if (r.item === item) return false;
      const shared = rectIntersection(box, r.box);
      if (shared === null) return false;
      const within = rectArea(r.box) > rectArea(box) && rectArea(shared) >= RENDERED_PIECE_MIN_INSIDE_SHARE * rectArea(box);
      const sameFootprint = rectArea(shared) >= RENDERED_PIECE_MIN_INSIDE_SHARE * rectArea(r.box) && rectArea(shared) >= TEXT_RENDER_SAME_PICTURE_MIN_SHARE * rectArea(box);
      return within || sameFootprint;
    });
    if (!shown) continue;
    item.classification = 'decoration';
    item.holdsText = undefined;
  }
  // Two renders of about the same region of the page (a map and the paper laid over it, each the representative of a unit of its own) show the
  // same thing: the first one offered stays, the others are hidden.
  const kept: Rect[] = [];
  for (const { item, box } of renders) {
    if (!isOffered(item.classification) || item.holdsText === true) continue;
    const same = kept.some((k) => {
      const shared = rectIntersection(box, k);
      return shared !== null && rectArea(shared) >= TEXT_RENDER_SAME_PICTURE_MIN_SHARE * rectArea(box) && rectArea(shared) >= TEXT_RENDER_SAME_PICTURE_MIN_SHARE * rectArea(k);
    });
    if (same) item.classification = 'decoration';
    else kept.push(box);
  }
}

/**
 * Processes the units of one page that is already open (its operator list fetched, its resources waited for): the
 * two stages above. This was the second half of the per-page loop of `buildImageExtraction.ts`; the statements are
 * unchanged.
 */
export async function processPageUnits(scope: PageScope): Promise<void> {
  const s0 = await planUnitsOfPage(scope);
  return extractUnitsOfPage(scope, s0);
}
