import { clipsShareCorner, isShapedClip, type ClipInfo } from '../inventory/clipPaths.js';
import type { Rect } from '../geometry.js';
import type { ImageEntry, ImageOccurrence } from '../inventory/imageRegistry.js';
import { computeMaskedObjIds } from './strategy.js';
import { fingerprintDistance } from '../inventory/contentFingerprint.js';

/**
 * Content/decoration/mask classification. Input: `ImageEntry[]` from the inventory pass (zero
 * decode). Operates EXCLUSIVELY on facts already gathered — does not decode here (the second
 * pass is a separate step).
 *
 * Signals in order of strength, with ONE documented exception: "absolute size" needs
 * intrinsicWidth/Height, which pdf.js only reveals when resolving the object
 * (`page.objs.get()`/`commonObjs.get()`) — the operator list (inventory pass) doesn't carry this
 * information, only the bbox in device space (after the CTM). Rejection by absolute size is
 * therefore applied AFTER decode, in `finalize.ts` — documented explicitly there, not silently
 * skipped.
 */

export type ImageClassification = 'content' | 'decoration' | 'mask' | 'undecided';

export interface ClassifiedImage {
  entry: ImageEntry;
  classification: ImageClassification;
  /** Which rule decided — debuggability, the same pattern as `matchedRuleId` in the semantic block builder. */
  reason: string;
  /**
   * Decision confidence (0-1), DERIVED from the strength of the
   * signal for the rule that decided (`reason`) — NOT a new, independent
   * model. The review screen (`packages/module`) uses it for the
   * default checkbox state: `content` with `confidence < 0.6` (the only such
   * case: `Z2-moderate-area-no-mask-evidence`, see the comment on that rule
   * — "moderate area + zero evidence" is the WEAKEST of the positive
   * signals) starts unchecked despite being classified `content`, same as
   * `undecided`. Values calibrated directly against the signal-strength
   * hierarchy already documented in this file's header ("Signals in order
   * of strength") — NOT a separate, new model.
   */
  confidence: number;
}

/**
 * Mapping from `reason` (a rule identifier from
 * `classifyImages`) to confidence (0-1) — see the comment on
 * `ClassifiedImage.confidence`. Hard evidence (group/opcode mask, print
 * bleed) = high confidence; `undecided` is by definition below 0.5
 * (conflicting or zero evidence); `Z2-moderate-area-no-mask-evidence` is the
 * only `content` case BELOW the 0.6 default-selection threshold — deliberately, it's
 * the weakest positive signal in the whole file.
 */
/** The reason of a blended picture that the page's text wraps around (see the Z9 rule). */
export const TEXT_BESIDE_BLENDED_REASON = 'Z9-text-beside-blended-picture';
/** The reason of a small picture under page text, offered for its pixels to be judged (see the Z9 rule). */
export const TEXT_OVER_SMALL_REASON = 'Z9-text-over-small-picture';
/**
 * The reason of a page-sized raster with the page's text on it that is the page's own, in a book whose other pages
 * share one background: a page of a diary, a letter, a report — a document the page shows, not the book's paper.
 * The extraction keeps it as a box of text, rendered with its text (see `FULL_PAGE_DOCUMENT_MIN_SHARED_PAGES`).
 */
export const FULL_PAGE_DOCUMENT_REASON = 'Z1-full-page-document';
/**
 * Share of a book's pages that one background raster, repeated across pages, must fill for the book to have a common
 * page background. In such a book, a page that has its own page-sized raster under its text is a document set apart
 * from the book's paper. Measured on one book: its background on 119 of 121 pages, and its own raster on the pages of
 * a diary and of letters (5), the credits and the cover. A book that gives every page its own background has no common
 * one, and none of its pages is taken for a document.
 */
const FULL_PAGE_DOCUMENT_MIN_SHARED_PAGES = 0.5;
/** Share of the page that a raster must fill to be a page's background (for `FULL_PAGE_DOCUMENT_MIN_SHARED_PAGES`). */
const PAGE_BACKGROUND_MIN_PAGE_SHARE = 0.9;
/**
 * Share of a page-sized raster that the page's words must cover for it to be a document written over (measured on the
 * pages of words, so a handwritten letter counts whatever role the layout gives its font): the diary and letter pages
 * of one book 0.3 and more; a cover or a chapter opening with its title over art far less.
 */
const FULL_PAGE_DOCUMENT_MIN_WORD_COVERAGE = 0.15;
/** The reason of a picture that the page's text wraps around without lying on it (see the Z9 rule). */
/** A picture the book repeats on many pages, without bleed off the page: a map shown again, or a plaque of the layout. */
export const REPEATED_NO_BLEED_REASON = 'Z11-repeated-no-bleed-evidence';
export const TEXT_WRAPS_AROUND_REASON = 'Z9-text-wraps-around-picture';
/**
 * Share of the middle of a picture that the page's WORDS may cover for the text over its box to be text that wraps
 * around it. The boxes of the layout blocks are rectangles: a column whose lines are cut short beside a portrait (set
 * between two columns, the text following its oval) has a box over the portrait, though no word lies on it. The words
 * are pdf.js's own text items (`InventoryResult.wordBoxesByPage`), not the layout's lines: on such a page the layout
 * glues the pieces of text on both sides of the picture into lines that run across it. Measured on 18 books: the 14
 * portraits of one book set into its text (block boxes over 0.15-1 of their middle, words over none of it), and three
 * pictures that text wraps around in three other books, came back; no picture of the 18 books was lost. The words of
 * a card or a note cover a good part of its middle.
 */
const TEXT_WRAPS_AROUND_MAX_WORD_COVERAGE = 0.03;
const TEXT_OVER_SMALL_MIN_AREA = 0.02;
const TEXT_OVER_SMALL_MAX_AREA = 0.1;

const CONFIDENCE_BY_REASON: Readonly<Record<string, number>> = {
  'Z1-mask-evidence-group': 0.95,
  'Z1-mask-evidence-opcode': 0.95,
  'Z1-full-bleed-background': 0.9,
  [FULL_PAGE_DOCUMENT_REASON]: 0.4,
  'Z1-large-relative-area': 0.9,
  'Z1-multi-page-correlated': 0.85,
  'Z2-strong-content-overrides-weak-geometry-evidence': 0.85,
  'Z9-high-body-text-coverage': 0.8,
  'Z2-moderate-area-no-mask-evidence': 0.5,
  'Z10-high-center-text-coverage': 0.35,
  [TEXT_BESIDE_BLENDED_REASON]: 0.35,
  [TEXT_OVER_SMALL_REASON]: 0.35,
  [TEXT_WRAPS_AROUND_REASON]: 0.4,
  // "Soft" versions of two former hard rules — ONE signal
  // (repetition or print bleed) without the other, independent
  // confirmation. Same confidence level as other single, conflicting
  // signals (`Z1-conflicting-geometry-mask-vs-large-area`).
  'Z11-repeated-no-bleed-evidence': 0.4,
  'Z12-bleeding-no-center-text-evidence': 0.4,
  'Z12-flush-no-center-text-evidence': 0.4,
  'Z2-vector-figure': 0.3,
  'Z12-bleeding-masked-cutout': 0.7,
  'Z12-bleeding-masked-large-picture': 0.4,
  'Z21-masked-silhouette-at-page-edge': 0.4,
  'Z21-masked-document-at-page-edge': 0.4,
  'Z25-repeated-on-page': 0.8,
  'Z27-picture-in-grid-tiles': 0.5,
  'Z28-aslant-half-across-spread': 0.5,
  'Z29-spread-companion': 0.5,
  'Z12-bleeding-translucent-overlay': 0.8,
  'Z12-bleeding-translucent-panel': 0.2,
  'Z15-small-masked-raster': 0.7,
  'Z16-tiny-undecided': 0.7,
  'Z17-covered-by-later-picture': 0.8,
  'Z31-fastener-over-picture-edge': 0.8,
  'Z32-window-of-book-design': 0.8,
  'Z33-lettering-over-cover': 0.8,
  'Z18-form-page-element': 0.7,
  'Z18-form-page-background': 0.7,
  'Z19-translucent-copy-of-picture': 0.8,
  'Z20-small-translucent-masked-raster': 0.8,
  'Z34-translucent-ground-under-picture': 0.8,
  'Z35-tape-over-picture-corner': 0.8,
  'Z22-page-background-under-content': 0.8,
  'Z23-masked-strip': 0.8,
  'Z24-small-bleeding-strip': 0.7,
  'Z25-translucent-masked-strip': 0.8,
  'Z1-conflicting-geometry-mask-vs-large-area': 0.4,
  'Z1-weak-geometry-mask-evidence': 0.3,
  'Z1-no-strong-signal': 0.2,
  // A single aspect-ratio signal ON ITS
  // OWN — no longer hard `decoration` (see the comment on
  // `EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD`), just `undecided`. Same
  // confidence as other single, not-confirmed-by-a-second-signal `undecided`
  // cases below (`Z12`/`Z1-conflicting`) — not `Z1-no-strong-signal` (0.2),
  // because the aspect ratio IS a real, just unconfirmed, signal.
  'Z13-extreme-aspect-ratio-undecided': 0.4,
  // Two INDEPENDENT signals together
  // (repetition ACROSS MULTIPLE pages + extreme bbox aspect ratio) — same
  // confidence as `Z1-multi-page-correlated` (repetition + print bleed),
  // because it's CONCEPTUALLY the same pattern, just with a different second
  // signal.
  'Z14-repeated-extreme-aspect-ratio': 0.85,
};
/** Default confidence for an unrecognized `reason` (e.g. a future rule with no entry) — a safe middle ground, since `< 0.6` ends up in the review screen anyway. */
const DEFAULT_CONFIDENCE = 0.5;

export function confidenceForReason(reason: string): number {
  return CONFIDENCE_BY_REASON[reason] ?? DEFAULT_CONFIDENCE;
}

/**
 * A resource present on >= this many CORRELATED pages (see `correlatedPageCount`) is a CANDIDATE
 * for decoration (see the call site — no longer a hard decision on its own). A decoration may
 * repeat on 40 pages, but without correlation the first occurrence of such a resource looks like
 * unique content.
 *
 * The starting value (2) was measured directly: `useful` with correlatedPages>=2: 22/133
 * (falsely caught — a region map referenced across several chapters, a repeated faction symbol).
 * `decoration` with correlatedPages>=2: 21/200 (correctly caught). Raising to >=5 gives 12/133
 * false positives (-45%) at the cost of only 19/200 true positives (-10%) — a clearly better
 * trade-off. Beyond 5 further gains are negligible (>=10 gives the same 12/133). The numbers come
 * from a one-off diagnostic script that is not maintained.
 */
const MULTI_PAGE_DECORATION_THRESHOLD = 5;

/**
 * Share of the page area above which an image is a content candidate (an image covering > 40%
 * of the page). To be verified during calibration.
 */
const LARGE_AREA_CONTENT_THRESHOLD = 0.4;

/**
 * Tolerance margin (in bbox/MediaBox units, usually pt) when checking
 * whether a bbox "extends" past the MediaBox — small, unavoidable CTM
 * rounding shouldn't falsely mark an image as print bleed. Small compared
 * to typical print bleed (usually >=9pt/3mm).
 */
const BLEED_TOLERANCE_PT = 1;

/**
 * A picture placed flush with the edge of the page is not a background spread over it: it reaches past the edge by a point or
 * two at one side or at two (a corner of the page) (a column of pictures with caption banners, a chapter opener with its title over the picture, a figure cut out beside
 * the text: 1.0-1.2 pt over), while print bleed is 3 mm (8.5 pt) and runs over the whole page. Such a picture of
 * less than 60% of the page is judged by its text coverage with a higher limit: a title or a banner covers the center of a picture up to 32% (measured
 * on 35 such pictures of 9 books), a sheet of paper with text on it, 35% and more. Whatever lies in between is left to the pixels of the picture.
 */
const FLUSH_PICTURE_MAX_OVERHANG_PT = 2;
const FLUSH_PICTURE_MAX_AREA = 0.7;
const FLUSH_PICTURE_TEXT_COVERAGE_DECORATION_THRESHOLD = 0.4;

/**
 * Length of the bbox's longer edge (in page pt, NOT source
 * pixels — this is already available at the inventory stage, without
 * decoding, unlike `MIN_ABSOLUTE_PX` in `finalize.ts`) above which we
 * consider an image "objectively large", regardless of its percentage share
 * of the page. Distinguishes a full-page illustration (typically 400-700pt
 * on the longer edge for Letter/A4 pages) from a small icon that happened to
 * land on a small page. Value to be calibrated against real documents — a
 * starting point, clearly below a typical illustration, so as not to reject
 * real content.
 */
const LARGE_ABSOLUTE_SIZE_PT = 300;

/**
 * A manual review identified genuine
 * content (in-world ads/illustrations from a real rulebook) classified `undecided`
 * with reason `Z1-no-strong-signal` — NOT `geometry`. The
 * real cause: `maxRelativeArea` below `LARGE_AREA_CONTENT_THRESHOLD` (0.4)
 * combined with a COMPLETE ABSENCE of any evidence (not just weak evidence)
 * either way. Absence of evidence ≠ evidence against — an image with a
 * moderate (not huge) area and zero masking evidence is STILL a stronger
 * content signal than no information at all. The threshold is calibrated
 * directly on two cases identified in that review (`img_p64_1`: 25.7% of the
 * page, `img_p9_3`: 11.6% of the page — both genuine content) AND on two
 * cases that DELIBERATELY remain `undecided` (`img_p18_1`/`img_p26_1`: 2.6%
 * of the page, genuinely small on the page despite rendering at a large
 * target resolution — small decorative/portrait elements shouldn't
 * automatically become `content` just because they ARE masked/clustered).
 * Set at 9% rather than 10% after a set of ready characters: the portraits of its four cards are the same photo format
 * placed at 9.99%-10.01% of the page, and a limit inside that spread made one of them `content` and the rest `undecided`.
 */
const MEDIUM_AREA_NO_EVIDENCE_THRESHOLD = 0.09;

/**
 * The ratio of the bbox's longer to shorter edge above which an image is SUSPECTED of being a
 * narrow section-divider strip (a line with a graphic motif under a heading/border) — observed
 * directly in a real quick-start PDF, p. 7: three variants of the same tentacle motif (962x84px
 * ~11.5:1, 962x86px ~11.3:1, 478x79px ~6.1:1).
 *
 * THIS CONSTANT ON ITS OWN was never calibrated directly against negative cases (a panoramic map
 * 3000x500, a vertical full-column illustration — both typical in RPG rulebooks, both would have
 * aspect ratios ABOVE the threshold=6). When this SOLE signal (`Z13`, below) decided
 * `decoration` outright, a threshold error was IRREVERSIBLE: the image was discarded BYPASSING
 * the review screen (a human never saw it — the same pattern already fixed for
 * `MULTI_PAGE_DECORATION_THRESHOLD`, but not applied here). The fix does NOT require calibrating
 * the constant itself — it removes the CONSEQUENCES of a threshold error: `Z13` (a single
 * occurrence, THIS signal ALONE) now lands in `undecided` (visible in the review screen, with a
 * `Diagnostic` `IMAGE_EXTREME_ASPECT_RATIO_UNDECIDED` in `buildImageExtraction.ts`), instead of
 * `decoration`. `Z14` (below, `correlatedPages>=5` TOGETHER with the aspect ratio) remains HARD
 * `decoration` — TWO independent signals converging together (repetition across multiple pages +
 * aspect ratio) is a different, stronger case than ONE signal alone, the same pattern as
 * `Z1-multi-page-correlated` (repetition + print bleed) right next to it — genuine content almost
 * never has BOTH these traits at once, so the regression with decorative strips repeated across
 * 6-23 pages still gets filtered out as `decoration` PRECISELY via `Z14`, despite the `Z13`
 * change.
 */
export const EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD = 6;

/**
 * Share of an image's bbox covered by FLOWING NARRATIVE TEXT from the text flow
 * (`semantic/blockBuilder.ts`) above which the image is background/decoration, not content — a
 * signal ORTHOGONAL to pixel statistics. A genuine illustration has at most a caption underneath
 * it (a narrow strip), a background has WHOLE paragraphs on top of it.
 *
 * [discovery, calibration on real documents] The text flow speaks of `body` blocks, but in the
 * target case the text on the image is classified as `caption`, not `body` — it is the same
 * flavor-text paragraph in a decorative font that rule Z9-caption-near-image correctly caught as
 * `caption` (near the image), NOT a bug. Genuine body-text-on-image and caption-text-on-image are
 * STRUCTURALLY the same signal ("there is real flowing text here, not just a caption under the
 * image") — which is why the caller passes bboxes of `body` AND `caption` blocks together (see
 * `extractImagesFromDocument.ts`), not just `body`. `sidebar`/`heading`/`table`/`marginalia` are
 * deliberately EXCLUDED: they're either too short to ever produce high coverage, or (sidebar)
 * legitimately occur INSIDE frames alongside genuine illustrations without marking them as
 * background.
 *
 * [discovery, manual visual review] A genuine illustration (an orc portrait in a real rulebook)
 * in a "text flows around the illustration in the same column" layout produced EXACTLY as high a
 * bbox coverage (~77%) as an actual background (~72%) — the bbox alone does NOT distinguish
 * "text OVER the image" from "text IN THE SAME column as an image with a generous/transparent
 * bbox margin" without decoding pixels (outside this file's architecture — zero decode, see the
 * header). Guard: the signal does NOT apply to images with a LARGE absolute size
 * (`hasLargeAbsoluteOccurrence`, the same threshold as
 * `Z2-strong-content-overrides-weak-geometry-evidence` above) — genuine portrait illustrations
 * tend to be large, and textured card backgrounds can also be large, but since they can't be
 * safely told apart, priority goes to NOT degrading genuine content (a human reviews it anyway on
 * the review screen). Cost: a handful of actual backgrounds >=300pt remain `content` — an
 * existing gap, not a regression.
 */
const TEXT_COVERAGE_DECORATION_THRESHOLD = 0.15;

/** Page-area share from which an opaque picture painted with a blend mode is offered although the page's text covers much of its box (the smallest such pictures are icons and bullets). */
const BLENDED_PICTURE_MIN_AREA = 0.03;

/**
 * Groups entries by CANONICAL objId (its own objId, unless `correlatedWith`
 * points to another — see `correlateImagesByBBox` in step 5/6) and returns,
 * for each entry, the NUMBER OF UNIQUE PAGES across the whole correlation
 * group — this is the right signal for classifying "a multi-page decoration"
 * (U1), not plain `entry.pageRefs.length`, which after objId splitting only
 * sees a fragment.
 */
function computeCorrelatedPageCounts(entries: readonly ImageEntry[]): Map<ImageEntry, number> {
  const canonicalKey = (e: ImageEntry): string => e.correlatedWith ?? e.objId ?? '';
  const pagesByCanonical = new Map<string, Set<number>>();
  for (const e of entries) {
    if (e.objId === null) continue; // inline entries have no objId to correlate on — handled separately, see below
    const key = canonicalKey(e);
    const pages = pagesByCanonical.get(key) ?? new Set<number>();
    for (const p of e.pageRefs) pages.add(p);
    pagesByCanonical.set(key, pages);
  }
  const result = new Map<ImageEntry, number>();
  for (const e of entries) {
    if (e.objId === null) {
      result.set(e, e.pageRefs.length);
      continue;
    }
    result.set(e, pagesByCanonical.get(canonicalKey(e))?.size ?? e.pageRefs.length);
  }
  return result;
}

/** How far (pt) the entry's occurrences reach past their page's MediaBox, at most; 0 when none does. */
export function maxBleedOverhangPt(entry: ImageEntry, pageBoxByPage: ReadonlyMap<number, Rect>): number {
  let max = 0;
  for (const occ of entry.occurrences) {
    const box = pageBoxByPage.get(occ.page);
    if (!box) continue;
    max = Math.max(max, box.minX - occ.bbox.minX, box.minY - occ.bbox.minY, occ.bbox.maxX - box.maxX, occ.bbox.maxY - box.maxY);
  }
  return max;
}

/** Whether ANY occurrence extends past its page's MediaBox — a print-bleed/background signal (F0). */
function hasBleedingOccurrence(entry: ImageEntry, pageBoxByPage: ReadonlyMap<number, Rect>): boolean {
  return entry.occurrences.some((occ) => {
    const pageBox = pageBoxByPage.get(occ.page);
    if (!pageBox) return false;
    return (
      occ.bbox.minX < pageBox.minX - BLEED_TOLERANCE_PT ||
      occ.bbox.minY < pageBox.minY - BLEED_TOLERANCE_PT ||
      occ.bbox.maxX > pageBox.maxX + BLEED_TOLERANCE_PT ||
      occ.bbox.maxY > pageBox.maxY + BLEED_TOLERANCE_PT
    );
  });
}

/** Whether every occurrence that reaches past the page does so at two sides at most and by at most `FLUSH_PICTURE_MAX_OVERHANG_PT`, and the picture is less than `FLUSH_PICTURE_MAX_AREA` of the page. */
function isFlushPicture(entry: ImageEntry, pageBoxByPage: ReadonlyMap<number, Rect>): boolean {
  if (entry.maxRelativeArea >= FLUSH_PICTURE_MAX_AREA) return false;
  for (const occ of entry.occurrences) {
    const box = pageBoxByPage.get(occ.page);
    if (!box) continue;
    const overhangs = [box.minX - occ.bbox.minX, box.minY - occ.bbox.minY, occ.bbox.maxX - box.maxX, occ.bbox.maxY - box.maxY].filter((o) => o > BLEED_TOLERANCE_PT);
    if (overhangs.length > 2 || overhangs.some((o) => o > FLUSH_PICTURE_MAX_OVERHANG_PT)) return false;
  }
  return true;
}

/** Opacity from which a picture counts as painted opaque (the PDF stores 1 as a value just under it at times). */
const OPAQUE_MIN_OPACITY = 0.95;

/** Whether the picture is painted fully opaque wherever it appears. */
function isPaintedOpaque(entry: ImageEntry): boolean {
  return entry.maxOpacity === undefined || entry.maxOpacity >= OPAQUE_MIN_OPACITY;
}

/**
 * A picture painted with a blend mode at less than full opacity (a sheet of aged paper multiplied over the page at 70%-90%) is a
 * texture of the page's design, whatever shape its mask has: an illustration is painted opaque.
 */
function isBlendedOverlay(entry: ImageEntry): boolean {
  return !isPaintedOpaque(entry) && entry.occurrences.some((o) => o.blended === true);
}

/** Whether ANY occurrence has a bbox longer edge >= the threshold — see `LARGE_ABSOLUTE_SIZE_PT`. */
function hasLargeAbsoluteOccurrence(entry: ImageEntry): boolean {
  return entry.occurrences.some((occ) => Math.max(occ.bbox.maxX - occ.bbox.minX, occ.bbox.maxY - occ.bbox.minY) >= LARGE_ABSOLUTE_SIZE_PT);
}

/** Whether ANY occurrence has a bbox aspect ratio >= the threshold — see `EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD`. */
function hasExtremeAspectRatioOccurrence(entry: ImageEntry): boolean {
  return entry.occurrences.some((occ) => {
    const w = occ.bbox.maxX - occ.bbox.minX;
    const h = occ.bbox.maxY - occ.bbox.minY;
    if (w <= 0 || h <= 0) return false;
    return Math.max(w, h) / Math.min(w, h) >= EXTREME_ASPECT_RATIO_DECORATION_THRESHOLD;
  });
}

/**
 * Share of the `bbox` area covered by the sum (without
 * subtracting overlap BETWEEN blocks — `body` blocks on the same page
 * practically never overlap, so this is a safe approximation, not a true
 * geometric union) of intersections with `body` blocks on THE SAME page.
 * Zero blocks on the page = 0.
 */
function computeTextCoverageRatio(bbox: Rect, page: number, bodyBoxesByPage: ReadonlyMap<number, readonly Rect[]>): number {
  const boxes = bodyBoxesByPage.get(page);
  if (!boxes || boxes.length === 0) return 0;
  const area = Math.max(0, bbox.maxX - bbox.minX) * Math.max(0, bbox.maxY - bbox.minY);
  if (area <= 0) return 0;
  let covered = 0;
  for (const b of boxes) {
    const ix = Math.max(0, Math.min(bbox.maxX, b.maxX) - Math.max(bbox.minX, b.minX));
    const iy = Math.max(0, Math.min(bbox.maxY, b.maxY) - Math.max(bbox.minY, b.minY));
    covered += ix * iy;
  }
  return Math.min(1, covered / area);
}

/** Page share from which a picture painted over a page's raster makes that page one of illustrations, not a document (see `hasPicturePaintedOver`). */
const PICTURE_ON_DOCUMENT_MIN_AREA = 0.05;
/**
 * ... and from which a picture blended into the page counts too (a sword multiplied into the parchment of a page of the book, a third of it); a
 * stain or a strip of tape blended over a letter is smaller.
 */
const BLENDED_PICTURE_ON_DOCUMENT_MIN_AREA = 0.15;

/**
 * Whether the page paints a picture of its own over this page-sized raster: an image painted after it, of at least
 * `PICTURE_ON_DOCUMENT_MIN_AREA` of the page (`BLENDED_PICTURE_ON_DOCUMENT_MIN_AREA` when it is blended into it), opaque, and without the page's text over its middle. Such a page is a page
 * of the book with its illustrations (offered by themselves), not a document; a stain or a corner ornament under the
 * text of a letter does not count.
 */
function hasPicturePaintedOver(entry: ImageEntry, entries: readonly ImageEntry[], bodyBoxesByPage: ReadonlyMap<number, readonly Rect[]>): boolean {
  return entry.occurrences.some((occ) =>
    entries.some((other) => {
      if (other === entry || other.objId === null || !isPaintedOpaque(other) || other.isMaskLayer) return false;
      return other.occurrences.some((o) => {
        if (o.page !== occ.page || o.index <= occ.index) return false;
        const pageArea = Math.max(0, occ.bbox.maxX - occ.bbox.minX) * Math.max(0, occ.bbox.maxY - occ.bbox.minY);
        const area = Math.max(0, o.bbox.maxX - o.bbox.minX) * Math.max(0, o.bbox.maxY - o.bbox.minY);
        if (pageArea <= 0 || area / pageArea < (o.blended === true ? BLENDED_PICTURE_ON_DOCUMENT_MIN_AREA : PICTURE_ON_DOCUMENT_MIN_AREA)) return false;
        return computeTextCoverageRatio(shrinkToCenter(o.bbox), o.page, bodyBoxesByPage) < TEXT_COVERAGE_DECORATION_THRESHOLD;
      });
    }),
  );
}

/**
 * Whether the book has a common page background: one raster, repeated on at least `MULTI_PAGE_DECORATION_THRESHOLD`
 * pages, that fills `PAGE_BACKGROUND_MIN_PAGE_SHARE` of at least `FULL_PAGE_DOCUMENT_MIN_SHARED_PAGES` of the pages.
 */
function computeHasCommonPageBackground(entries: readonly ImageEntry[], pageBoxByPage: ReadonlyMap<number, Rect>, correlatedPageCounts: ReadonlyMap<ImageEntry, number>): boolean {
  if (pageBoxByPage.size === 0) return false;
  const pages = new Set<number>();
  for (const entry of entries) {
    if ((correlatedPageCounts.get(entry) ?? entry.pageRefs.length) < MULTI_PAGE_DECORATION_THRESHOLD) continue;
    for (const occ of entry.occurrences) {
      const box = pageBoxByPage.get(occ.page);
      if (!box) continue;
      const pageArea = (box.maxX - box.minX) * (box.maxY - box.minY);
      const ix = Math.max(0, Math.min(occ.bbox.maxX, box.maxX) - Math.max(occ.bbox.minX, box.minX));
      const iy = Math.max(0, Math.min(occ.bbox.maxY, box.maxY) - Math.max(occ.bbox.minY, box.minY));
      if (pageArea > 0 && (ix * iy) / pageArea >= PAGE_BACKGROUND_MIN_PAGE_SHARE) pages.add(occ.page);
    }
  }
  return pages.size >= FULL_PAGE_DOCUMENT_MIN_SHARED_PAGES * pageBoxByPage.size;
}

/** Maximum text coverage ACROSS ALL occurrences — the same "any occurrence" pattern as `hasBleedingOccurrence`/`hasLargeAbsoluteOccurrence`. */
function maxTextCoverageRatio(entry: ImageEntry, bodyBoxesByPage: ReadonlyMap<number, readonly Rect[]>): number {
  let max = 0;
  for (const occ of entry.occurrences) {
    const ratio = computeTextCoverageRatio(occ.bbox, occ.page, bodyBoxesByPage);
    if (ratio > max) max = ratio;
  }
  return max;
}

/**
 * Shrinks the bbox to the central ~50% of its area (linear
 * scale 1/sqrt(2) around the center) — see `maxCenterTextCoverageRatio`.
 */
export function shrinkToCenter(bbox: Rect): Rect {
  const w = bbox.maxX - bbox.minX;
  const h = bbox.maxY - bbox.minY;
  const shrink = (1 - Math.SQRT1_2) / 2;
  return {
    minX: bbox.minX + w * shrink,
    maxX: bbox.maxX - w * shrink,
    minY: bbox.minY + h * shrink,
    maxY: bbox.maxY - h * shrink,
  };
}

/**
 * Text coverage of `body`/`caption` computed EXCLUSIVELY for
 * the central ~50% of the bbox area, not the whole bbox like
 * `maxTextCoverageRatio`. Resolves a gap in the whole-bbox signal (see the
 * comment on `TEXT_COVERAGE_DECORATION_THRESHOLD`): a genuine background
 * with a paragraph IN THE CENTER and a genuine illustration flowed around by
 * text AT THE EDGE produce NEARLY IDENTICAL coverage of the WHOLE bbox — these two cases are
 * distinguished by SPATIAL DISTRIBUTION, not amount: a background has text
 * IN THE MIDDLE, an illustration has a CLEAN center.
 *
 * Measured against a reference set (600 manually labeled images from 3
 * rulebooks, not in this repo): raised `content` classification precision
 * from 36% to 95% on that sample.
 */
function maxCenterTextCoverageRatio(entry: ImageEntry, bodyBoxesByPage: ReadonlyMap<number, readonly Rect[]>): number {
  let max = 0;
  for (const occ of entry.occurrences) {
    const ratio = computeTextCoverageRatio(shrinkToCenter(occ.bbox), occ.page, bodyBoxesByPage);
    if (ratio > max) max = ratio;
  }
  return max;
}

/**
 * Opacity at or below which an image that is translucent everywhere it is painted counts as a watermark or an
 * overlay. Measured on three real rulebooks: watermarks and overlays at 0.08-0.6, illustrations at 0.85-1.
 * The limit sits a little above 0.6 because PDF stores 0.6 as a 32-bit float, which reads back as 0.600006.
 */
const TRANSLUCENT_OVERLAY_MAX_OPACITY = 0.65;

/**
 * Whether the image is painted translucent everywhere it appears (see `TRANSLUCENT_OVERLAY_MAX_OPACITY`): a watermark or
 * a texture laid over the paper, not an illustration. Measured on two real rulebooks: watermarks sit at 8%-50% opacity,
 * the pictures printed opaque at 85%-100%.
 */
export function isTranslucentEverywhere(entry: ImageEntry): boolean {
  return entry.maxOpacity !== undefined && entry.maxOpacity <= TRANSLUCENT_OVERLAY_MAX_OPACITY;
}

/**
 * Page-area share from which a bleeding translucent image is a panel (a dark rectangle laid over the page's background, as wide
 * as a map) and not a watermark crest or a texture wash: measured on a real starter set, the map panels fill 71% of the page, the
 * crests and washes of the same book far less.
 */
const LARGE_TRANSLUCENT_PANEL_MIN_AREA = 0.3;
/**
 * A picture painted on one page both as it is and mirrored, below this share of the page, is an ornament of its layout
 * (the corners of a panel's frame, a strand of barbed wire along both edges). A picture repeated in one orientation (a
 * sheet of tokens to cut out) is not. Measured on two books: the corners of a frame 0.025, the strands 0.01-0.03.
 */
const REPEATED_ON_PAGE_MAX_AREA = 0.05;
const REPEATED_ON_PAGE_REASON = 'Z25-repeated-on-page';

/** Whether some page paints `entry` in two orientations (mirrored or turned against each other). */
function isMirroredOnOnePage(entry: ImageEntry): boolean {
  const orientations = new Map<number, Set<string>>();
  for (const o of entry.occurrences) {
    const key = `${o.placement?.flipX === true}${o.placement?.flipY === true}${o.placement?.rotated === true}`;
    orientations.set(o.page, (orientations.get(o.page) ?? new Set()).add(key));
  }
  return [...orientations.values()].some((keys) => keys.size >= 2);
}
/** Page-area share from which a bleeding picture that a mask cuts out is an illustration and not a scrap of the page's design. */
const LARGE_MASKED_CUTOUT_MIN_AREA = 0.3;
/** ...and below this: a masked picture that fills the page is the page's own background, as before. Measured on two books: a plan of a ship cut out by its frame 0.72; a sheet under a page of tables 0.77, the backgrounds more. */
const LARGE_MASKED_CUTOUT_MAX_AREA = 0.75;
export const LARGE_MASKED_CUTOUT_REASON = 'Z12-bleeding-masked-large-picture';
/** Share of each of two boxes that their overlap must cover for the two to be the same place on the page. */
const SAME_PLACE_MIN_SHARE = 0.9;
export const LARGE_TRANSLUCENT_PANEL_REASON = 'Z12-bleeding-translucent-panel';
/** A picture that reaches past the page by a point or two only (see `FLUSH_PICTURE_MAX_OVERHANG_PT`) and that nothing speaks for or against: it belongs to the layout, so it may be one picture with its neighbors. */
export const FLUSH_UNDECIDED_REASON = 'Z12-flush-no-center-text-evidence';

/**
 * Opacity at or below which a translucent image is a faint backdrop (a colored panel or halftone layer behind a
 * figure) rather than a faded picture. Measured on three real rulebooks: the backdrops of one sit at 20%; the faded
 * pictures and watermarks worth offering sit at 30%-60%.
 */
const BACKDROP_SHAPE_MAX_OPACITY = 0.25;
const BLENDED_BACKDROP_SHAPE_MAX_OPACITY = 0.35;
/** ...but only for a large layer (a panel behind a figure): a small blended picture at 30% (a faded sketch, a stain) is a picture of its own. */
const BLENDED_BACKDROP_MIN_AREA = 0.1;

/** Whether the image is a faint backdrop everywhere it is painted (see `BACKDROP_SHAPE_MAX_OPACITY`). */
export function isBackdropShape(entry: ImageEntry): boolean {
  if (entry.maxOpacity === undefined) return false;
  // A layer multiplied over the page (blend mode) shows about as much at 30% as a normal layer does at 20%.
  const limit = entry.maxRelativeArea >= BLENDED_BACKDROP_MIN_AREA && entry.occurrences.some((o) => o.blended === true) ? BLENDED_BACKDROP_SHAPE_MAX_OPACITY : BACKDROP_SHAPE_MAX_OPACITY;
  return entry.maxOpacity <= limit;
}

/**
 * Limits of the tape/paper-scrap rule (`Z15-small-masked-raster`). Measured on a real rulebook: all 46 tape
 * and scrap rasters are masked, 219-269 px on the long edge, 64-94 px on the short one (aspect 2.4-3.4)
 * and cover 0.5%-2.5% of the page; the nearest real content, an emblem, is 203x218 px (aspect 1.07) at 2.7%.
 */
const SMALL_MASKED_STRIP_MAX_LONG_EDGE_PX = 300;
const SMALL_MASKED_STRIP_MIN_ASPECT = 2;
const SMALL_MASKED_STRIP_MAX_AREA = 0.03;

/**
 * Limits of the translucent-halftone rule (`Z20-small-translucent-masked-raster`). Measured on a third rulebook: the
 * halftone layers of its colored shapes and chapter banners are masked rasters painted at 20% opacity, 65-135 x
 * 105-168 px and 3.0%-5.9% of the page (31 of them); the watermark crests of the other two books, which are offered
 * as clean originals, cover 7% of the page and more, and an emblem of the first book (203x218 px, 2.7%) is painted at 30%.
 */
const SMALL_TRANSLUCENT_MASKED_MAX_AREA = 0.06;
const SMALL_TRANSLUCENT_MASKED_MAX_LONG_EDGE_PX = 300;

function isSmallTranslucentMaskedRaster(entry: ImageEntry, maskedObjIds: ReadonlySet<string>): boolean {
  if (entry.objId === null || !maskedObjIds.has(entry.objId) || !isBackdropShape(entry)) return false;
  const w = entry.intrinsicWidth;
  const h = entry.intrinsicHeight;
  if (w === null || h === null || w <= 0 || h <= 0) return false;
  return Math.max(w, h) <= SMALL_TRANSLUCENT_MASKED_MAX_LONG_EDGE_PX && entry.maxRelativeArea < SMALL_TRANSLUCENT_MASKED_MAX_AREA;
}

function isSmallMaskedStrip(entry: ImageEntry, maskedObjIds: ReadonlySet<string>): boolean {
  if (entry.objId === null || !maskedObjIds.has(entry.objId)) return false;
  const w = entry.intrinsicWidth;
  const h = entry.intrinsicHeight;
  if (w === null || h === null || w <= 0 || h <= 0) return false;
  return Math.max(w, h) <= SMALL_MASKED_STRIP_MAX_LONG_EDGE_PX && Math.max(w, h) / Math.min(w, h) >= SMALL_MASKED_STRIP_MIN_ASPECT && entry.maxRelativeArea < SMALL_MASKED_STRIP_MAX_AREA;
}

/**
 * Limits of the strip rules. Measured on a real rulebook: the strips of adhesive tape that hold photos to the page are
 * masked rasters 521-537 x 69-72 px (aspect 7.3-7.8, the box of a tilted one is 9%-10% of the page), a
 * stamp laid over a table is a masked raster at 30% opacity, 469x94 px (aspect 5.0, 3.1%), the slivers of document
 * sheets at the edge of a page are 160-396 px wide at aspect 3.7-5.4 and 4%-9% of the page; the pictures worth
 * importing of the three other books are never that narrow when they are masked, translucent or cut by the page edge.
 */
/** The reason of a masked strip taken for tape or a scrap of paper (see `isMaskedStrip`); it may still be a strip of a picture stored in strips. */
export const MASKED_STRIP_REASON = 'Z23-masked-strip';
const MASKED_STRIP_MIN_ASPECT = 5;
const MASKED_STRIP_MAX_AREA = 0.15;
const TRANSLUCENT_STRIP_MAX_OPACITY = 0.5;
const TRANSLUCENT_STRIP_MIN_ASPECT = 3;
const TRANSLUCENT_STRIP_MAX_AREA = 0.06;
const BLEEDING_STRIP_MIN_ASPECT = 3;
const BLEEDING_STRIP_MAX_AREA = 0.1;

function intrinsicAspect(entry: ImageEntry): number | null {
  const w = entry.intrinsicWidth;
  const h = entry.intrinsicHeight;
  if (w === null || h === null || w <= 0 || h <= 0) return null;
  return Math.max(w, h) / Math.min(w, h);
}

function isMaskedStrip(entry: ImageEntry, maskedObjIds: ReadonlySet<string>): boolean {
  if (entry.objId === null || !maskedObjIds.has(entry.objId)) return false;
  const aspect = intrinsicAspect(entry);
  return aspect !== null && aspect >= MASKED_STRIP_MIN_ASPECT && entry.maxRelativeArea < MASKED_STRIP_MAX_AREA;
}

function isTranslucentMaskedStrip(entry: ImageEntry, maskedObjIds: ReadonlySet<string>): boolean {
  if (entry.objId === null || !maskedObjIds.has(entry.objId) || entry.maxOpacity === undefined || entry.maxOpacity > TRANSLUCENT_STRIP_MAX_OPACITY) return false;
  const aspect = intrinsicAspect(entry);
  return aspect !== null && aspect >= TRANSLUCENT_STRIP_MIN_ASPECT && entry.maxRelativeArea < TRANSLUCENT_STRIP_MAX_AREA;
}

function isSmallBleedingStrip(entry: ImageEntry): boolean {
  const aspect = intrinsicAspect(entry);
  return aspect !== null && aspect >= BLEEDING_STRIP_MIN_ASPECT && entry.maxRelativeArea < BLEEDING_STRIP_MAX_AREA;
}

/**
 * Classifies all image registry entries. `'undecided'` is ALLOWED and DESIRED for conflicting
 * signals — the review screen shows these to the user unchecked by default, instead of guessing
 * on their behalf.
 */
export function classifyImages(
  entries: readonly ImageEntry[],
  pageBoxByPage: ReadonlyMap<number, Rect>,
  // Bboxes of flowing-text blocks (`body`+`caption`, see the comment on
  // `TEXT_COVERAGE_DECORATION_THRESHOLD`) grouped by page number — an EXPLICIT connection (a
  // parameter), not global state. Defaults to an empty map: callers with no text flow (e.g.
  // existing unit tests) get the behavior without this signal.
  bodyBoxesByPage: ReadonlyMap<number, readonly Rect[]> = new Map(),
  // [at the user's request, a book with a bespoke background on every page]
  // Lets a full-bleed background image be treated as content instead of
  // decoration. Defaults to `{}` (off) — behavior identical to before this
  // flag was added.
  options: { treatFullBleedAsContent?: boolean; hideTinyImages?: boolean; wordBoxesByPage?: ReadonlyMap<number, readonly Rect[]> } = {},
): ClassifiedImage[] {
  const treatFullBleedAsContent = options.treatFullBleedAsContent ?? false;
  const correlatedPageCounts = computeCorrelatedPageCounts(entries);
  const hasCommonPageBackground = computeHasCommonPageBackground(entries, pageBoxByPage, correlatedPageCounts);
  const maskedObjIds = computeMaskedObjIds(entries);

  const first = entries.map((entry): ClassifiedImage => {
    // 1. Hard mask evidence — decision final, regardless of anything else.
    if (entry.maskEvidence === 'group' || entry.maskEvidence === 'opcode') {
      return { entry, classification: 'mask', reason: `Z1-mask-evidence-${entry.maskEvidence}`, confidence: confidenceForReason(`Z1-mask-evidence-${entry.maskEvidence}`) };
    }

    // A small picture painted on one page both as it is and mirrored (the corners of a panel's frame) is a piece of the page's design.
    if (entry.maxRelativeArea < REPEATED_ON_PAGE_MAX_AREA && isMirroredOnOnePage(entry)) {
      return { entry, classification: 'decoration', reason: REPEATED_ON_PAGE_REASON, confidence: confidenceForReason(REPEATED_ON_PAGE_REASON) };
    }

    // Computed EARLY, because it's now used by TWO
    // independent rules below (multi-page correlation AND print bleed), not
    // just by the later H1 signal. The same pattern as
    // `maxCenterTextCoverageRatio` from step 14 — see its own comment.
    const centerTextCoverage = maxCenterTextCoverageRatio(entry, bodyBoxesByPage);

    // 2. Page count AFTER correlation — a multi-page resource is a
    // CANDIDATE for decoration, but no longer a hard decision. Threshold=2 falsely classified
    // 22/133 `useful` (a region map referenced across several chapters, a
    // repeated faction symbol) — the real distribution showed that raising
    // it to 5 would lower this to 12/133, losing only 2/21 correctly caught
    // `decoration` (from 21 to 19). Above the threshold this is NO
    // LONGER `decoration` outright, just `undecided`, UNLESS accompanied by
    // a SECOND, independent signal — print bleed (`hasBleedingOccurrence`).
    // A genuine map/symbol referenced repeatedly almost NEVER extends past
    // the MediaBox (a deliberately placed illustration, not page background)
    // — two agreeing signals together give the same confidence as the
    // former hard rule.
    const correlatedPages = correlatedPageCounts.get(entry) ?? entry.pageRefs.length;
    if (correlatedPages >= MULTI_PAGE_DECORATION_THRESHOLD) {
      if (hasBleedingOccurrence(entry, pageBoxByPage)) {
        return { entry, classification: 'decoration', reason: 'Z1-multi-page-correlated', confidence: confidenceForReason('Z1-multi-page-correlated') };
      }
      // Narrow divider strips repeated across 6-23 pages: a SECOND independent signal
      // equivalent to print
      // bleed above — bbox aspect ratio (`Z13-extreme-aspect-ratio-divider`
      // further down in this function uses the SAME
      // `hasExtremeAspectRatioOccurrence`, but is only checked AFTER this
      // block, so it never got a chance for entries that landed here first).
      // Measured directly: a decorative divider strip used throughout the
      // book (each use is <1% of the page area, WITH NO print bleed — it
      // sits IN THE MIDDLE of the page, not at its edge) landed in
      // `undecided` on EVERY ONE of 6-23 occurrences, despite an extremely
      // elongated aspect ratio (>16:1) — a signal just as unambiguous as
      // bleed, just never checked at this point. Genuine, repeated CONTENT almost never
      // has such an aspect ratio, so this is a safe extension — it doesn't
      // narrow the completeness of `content`/`undecided` for real content,
      // it only closes the gap for this one, narrow shape.
      if (hasExtremeAspectRatioOccurrence(entry)) {
        return { entry, classification: 'decoration', reason: 'Z14-repeated-extreme-aspect-ratio', confidence: confidenceForReason('Z14-repeated-extreme-aspect-ratio') };
      }
      return { entry, classification: 'undecided', reason: REPEATED_NO_BLEED_REASON, confidence: confidenceForReason(REPEATED_NO_BLEED_REASON) };
    }

    // 6. Full-bleed position — checked early (a hard geometric signal,
    // independent of the uncertainty of signals 3-5), before any "large
    // bbox" gets mistakenly counted as content. Also NO
    // LONGER hard — 25/49 lost `useful` items in the
    // reference sample were lost PRECISELY here (a full-page map/spread
    // illustration legitimately extends past the bleed just like a textured
    // background). Second, independent signal: text coverage AT THE CENTER
    // (the same `centerTextCoverage` as Z10 below) — a genuine background
    // has a paragraph on it, a deliberate full-bleed illustration usually
    // doesn't.
    if (hasBleedingOccurrence(entry, pageBoxByPage)) {
      // The page's own paper, written over, in a book whose pages share one background: a document (a letter, a page of a diary).
      const textOnIt = options.wordBoxesByPage !== undefined ? maxTextCoverageRatio(entry, options.wordBoxesByPage) >= FULL_PAGE_DOCUMENT_MIN_WORD_COVERAGE : centerTextCoverage >= TEXT_COVERAGE_DECORATION_THRESHOLD;
      if (!treatFullBleedAsContent && hasCommonPageBackground && correlatedPages === 1 && entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_PAGE_SHARE && isPaintedOpaque(entry) && !entry.occurrences.some((o) => o.blended === true) && textOnIt && !hasPicturePaintedOver(entry, entries, bodyBoxesByPage)) {
        return { entry, classification: 'undecided', reason: FULL_PAGE_DOCUMENT_REASON, confidence: confidenceForReason(FULL_PAGE_DOCUMENT_REASON) };
      }
      if (centerTextCoverage >= (isFlushPicture(entry, pageBoxByPage) ? FLUSH_PICTURE_TEXT_COVERAGE_DECORATION_THRESHOLD : TEXT_COVERAGE_DECORATION_THRESHOLD)) {
        // [at the user's request] `treatFullBleedAsContent` bypasses the
        // assumption "full bleed + text on top = repeating background"
        // right here. Publications with a bespoke illustration under every
        // page land PRECISELY in this branch.
        if (treatFullBleedAsContent) {
          return { entry, classification: 'content', reason: 'Z1-full-bleed-forced-content', confidence: confidenceForReason('Z1-full-bleed-background') };
        }
        return { entry, classification: 'decoration', reason: 'Z1-full-bleed-background', confidence: confidenceForReason('Z1-full-bleed-background') };
      }
      // A bleeding image that another image cuts out through a mask is a shape of the page's own design —
      // a paper scrap, a stain, a drop shadow, a strip of tape. Rendered on its own it shows nothing but the
      // page around it, so it is not offered. An unmasked bleeding image stays `undecided`: it may be a
      // cover or a full-page illustration. So does a masked one that fills between a third and seven tenths of the page: scraps
      // and stains are small, and a picture of that size cut out by a mask (an illustration at the foot of a page
      // with rounded corners, a photo pinned on a handout) is an illustration; one that fills the page is its background.
      if (entry.objId !== null && maskedObjIds.has(entry.objId)) {
        if (entry.maxRelativeArea >= LARGE_MASKED_CUTOUT_MIN_AREA && entry.maxRelativeArea < LARGE_MASKED_CUTOUT_MAX_AREA && !isTranslucentEverywhere(entry) && !isBlendedOverlay(entry)) {
          return { entry, classification: 'undecided', reason: LARGE_MASKED_CUTOUT_REASON, confidence: confidenceForReason(LARGE_MASKED_CUTOUT_REASON) };
        }
        return { entry, classification: 'decoration', reason: 'Z12-bleeding-masked-cutout', confidence: confidenceForReason('Z12-bleeding-masked-cutout') };
      }
      // A bleeding image painted translucent everywhere it appears (a watermark ornament, a texture laid
      // over the paper) is the page's own atmosphere, not an illustration: the illustrations of the same
      // book are painted opaque. Measured on a real rulebook: all 11 translucent ones sit at 10%-50% opacity,
      // all 22 other bleeding images at 100%.
      if (isTranslucentEverywhere(entry)) {
        // A big one is a panel of the page's design, and a drawing (a map) may lie on it: the extraction judges it by its pixels.
        if (entry.maxRelativeArea >= LARGE_TRANSLUCENT_PANEL_MIN_AREA && !isBackdropShape(entry)) {
          return { entry, classification: 'undecided', reason: LARGE_TRANSLUCENT_PANEL_REASON, confidence: confidenceForReason(LARGE_TRANSLUCENT_PANEL_REASON) };
        }
        return { entry, classification: 'decoration', reason: 'Z12-bleeding-translucent-overlay', confidence: confidenceForReason('Z12-bleeding-translucent-overlay') };
      }
      // A narrow sliver of a picture at the edge of the page (the visible end of a document sheet, a strip of tape)
      // is part of the page's design, not a picture to import.
      if (isSmallBleedingStrip(entry)) {
        return { entry, classification: 'decoration', reason: 'Z24-small-bleeding-strip', confidence: confidenceForReason('Z24-small-bleeding-strip') };
      }
      if (isFlushPicture(entry, pageBoxByPage)) {
        return { entry, classification: 'undecided', reason: FLUSH_UNDECIDED_REASON, confidence: confidenceForReason(FLUSH_UNDECIDED_REASON) };
      }
      return { entry, classification: 'undecided', reason: 'Z12-bleeding-no-center-text-evidence', confidence: confidenceForReason('Z12-bleeding-no-center-text-evidence') };
    }

    // 3. Large page area — a content candidate.
    const isLargeArea = entry.maxRelativeArea >= LARGE_AREA_CONTENT_THRESHOLD;

    // 5. maskEvidence==='geometry' — weak evidence, NEVER decisive on its own.
    //
    // A manual review in step 7
    // revealed full-page illustrations classified `undecided` despite being
    // "genuinely good content" — weak `geometry` evidence (often fictitious:
    // an image drawn right BEFORE/AFTER another with a similar bbox, with no
    // actual masking) overrode strong, mutually consistent content signals.
    // The overriding rule: a conjunction of a LARGE relative area, a SINGLE
    // occurrence after correlation (already guaranteed — otherwise we'd have
    // returned 'decoration' above), and a large ABSOLUTE size beats weak
    // geometric evidence -> `content`. `group`/`opcode` (hard evidence,
    // checked at the very top of the function) are NEVER subject to this rule.
    if (entry.maskEvidence === 'geometry') {
      if (isLargeArea && hasLargeAbsoluteOccurrence(entry)) {
        return { entry, classification: 'content', reason: 'Z2-strong-content-overrides-weak-geometry-evidence', confidence: confidenceForReason('Z2-strong-content-overrides-weak-geometry-evidence') };
      }
      if (isLargeArea) {
        return { entry, classification: 'undecided', reason: 'Z1-conflicting-geometry-mask-vs-large-area', confidence: confidenceForReason('Z1-conflicting-geometry-mask-vs-large-area') };
      }
      return { entry, classification: 'undecided', reason: 'Z1-weak-geometry-mask-evidence', confidence: confidenceForReason('Z1-weak-geometry-mask-evidence') };
    }

    // `body` text coverage — checked AFTER the nuanced handling
    // of `geometry` above (doesn't change it), but BEFORE the "large area ->
    // content" rules: a textured background with paragraphs on it often ALSO
    // has a large relative area, and that's EXACTLY the case this signal is
    // meant to catch (see the comment on `TEXT_COVERAGE_DECORATION_THRESHOLD`).
    const textCoverage = maxTextCoverageRatio(entry, bodyBoxesByPage);
    if (textCoverage >= TEXT_COVERAGE_DECORATION_THRESHOLD && !hasLargeAbsoluteOccurrence(entry)) {
      // A drawing painted with a blend mode on the paper of the page (an illustration with its white ground left out) that the text wraps around has
      // the boxes of that text over its own box; whether it is a picture is for its pixels to say, so it is offered rather than hidden.
      if (entry.maxRelativeArea >= BLENDED_PICTURE_MIN_AREA && isPaintedOpaque(entry) && entry.occurrences.some((o) => o.blended === true)) {
        return { entry, classification: 'undecided', reason: TEXT_BESIDE_BLENDED_REASON, confidence: confidenceForReason(TEXT_BESIDE_BLENDED_REASON) };
      }
      // A small picture with text over its box may be a cut-out object on a card of text, or the card itself: its pixels tell which (a plain, opaque card is hidden once extracted).
      if (entry.maxRelativeArea >= TEXT_OVER_SMALL_MIN_AREA && entry.maxRelativeArea <= TEXT_OVER_SMALL_MAX_AREA && isPaintedOpaque(entry)) {
        return { entry, classification: 'undecided', reason: TEXT_OVER_SMALL_REASON, confidence: confidenceForReason(TEXT_OVER_SMALL_REASON) };
      }
      // The text's blocks cover the picture, but its words do not: the text wraps around it (see `TEXT_WRAPS_AROUND_MAX_WORD_COVERAGE`).
      if (options.wordBoxesByPage !== undefined && entry.maxRelativeArea >= TEXT_OVER_SMALL_MIN_AREA && isPaintedOpaque(entry) && maxCenterTextCoverageRatio(entry, options.wordBoxesByPage) <= TEXT_WRAPS_AROUND_MAX_WORD_COVERAGE) {
        return { entry, classification: 'undecided', reason: TEXT_WRAPS_AROUND_REASON, confidence: confidenceForReason(TEXT_WRAPS_AROUND_REASON) };
      }
      return { entry, classification: 'decoration', reason: 'Z9-high-body-text-coverage', confidence: confidenceForReason('Z9-high-body-text-coverage') };
    }

    // The Z9 signal above has been DISABLED for large images
    // (`hasLargeAbsoluteOccurrence`), precisely for the reason
    // described at `maxCenterTextCoverageRatio`. It comes back here — but
    // computed on the CENTER, not the whole bbox, so it doesn't suffer from
    // the same problem, and lands in `undecided` (NOT `decoration`):
    // measured on the same reference set that landing directly in
    // `decoration` reduced "reachable" completeness (content+undecided,
    // i.e. anything visible on the review screen) from 63% to 45% — some
    // genuinely useful images became COMPLETELY invisible instead of needing
    // a single click in `undecided`. `centerTextCoverage`
    // already computed above — Z1-multi-page-correlated and
    // Z1-full-bleed-background now use it too.
    if (centerTextCoverage >= TEXT_COVERAGE_DECORATION_THRESHOLD) {
      return { entry, classification: 'undecided', reason: 'Z10-high-center-text-coverage', confidence: confidenceForReason('Z10-high-center-text-coverage') };
    }

    if (isLargeArea) {
      return { entry, classification: 'content', reason: 'Z1-large-relative-area', confidence: confidenceForReason('Z1-large-relative-area') };
    }

    // Zero masking evidence (not just weak) + moderate area —
    // see the comment on `MEDIUM_AREA_NO_EVIDENCE_THRESHOLD`.
    if (entry.maskEvidence === null && entry.maxRelativeArea >= MEDIUM_AREA_NO_EVIDENCE_THRESHOLD) {
      return { entry, classification: 'content', reason: 'Z2-moderate-area-no-mask-evidence', confidence: confidenceForReason('Z2-moderate-area-no-mask-evidence') };
    }

    // A narrow divider strip —
    // ONE signal (aspect ratio) ALONE no longer decides `decoration`
    // outright (the image must go through the review screen, where
    // the user sees it and decides) — it lands in `undecided`, with a
    // `Diagnostic` added in `buildImageExtraction.ts`. Checked AFTER all the
    // "large area -> content" rules (doesn't override them), but BEFORE the
    // final `undecided`/`Z1-no-strong-signal` — otherwise this case would
    // get the lowest possible confidence, even though the aspect ratio IS a
    // real (just unconfirmed) signal.
    // A small, elongated raster that another image cuts out through a mask is a strip of adhesive tape or a
    // scrap of paper stuck on a picture. Alone it is never useful, and offering it also stretches the
    // unit of the picture it sits on. The aspect gate keeps small square-ish masked content (an emblem, a
    // portrait) out of this rule.
    if (isSmallTranslucentMaskedRaster(entry, maskedObjIds)) {
      return { entry, classification: 'decoration', reason: 'Z20-small-translucent-masked-raster', confidence: confidenceForReason('Z20-small-translucent-masked-raster') };
    }
    if (isTranslucentMaskedStrip(entry, maskedObjIds)) {
      return { entry, classification: 'decoration', reason: 'Z25-translucent-masked-strip', confidence: confidenceForReason('Z25-translucent-masked-strip') };
    }
    if (isMaskedStrip(entry, maskedObjIds)) {
      return { entry, classification: 'decoration', reason: MASKED_STRIP_REASON, confidence: confidenceForReason(MASKED_STRIP_REASON) };
    }
    if (isSmallMaskedStrip(entry, maskedObjIds)) {
      return { entry, classification: 'decoration', reason: 'Z15-small-masked-raster', confidence: confidenceForReason('Z15-small-masked-raster') };
    }

    if (!isLargeArea && hasExtremeAspectRatioOccurrence(entry)) {
      return { entry, classification: 'undecided', reason: 'Z13-extreme-aspect-ratio-undecided', confidence: confidenceForReason('Z13-extreme-aspect-ratio-undecided') };
    }

    // No strong signal in either direction — don't guess.
    return { entry, classification: 'undecided', reason: 'Z1-no-strong-signal', confidence: confidenceForReason('Z1-no-strong-signal') };
  });
  return hideTinyAndCoveredPictures(first, options.hideTinyImages ?? false, maskedObjIds, pageBoxByPage);
}

/**
 * Page-area share below which an image nobody could classify (`undecided`) is not offered. Measured on
 * a real rulebook: the form elements of a character sheet (label bars, title letters, tick boxes) are
 * 0.0%-0.5% of the page, spread over a handful of pages in dozens at a time; a 1-inch token is about 1.1%.
 */
const TINY_IMAGE_MAX_AREA = 0.005;

/**
 * A page with at least this many tiny undecided images (see `TINY_IMAGE_MAX_AREA`) is a form — a character
 * sheet built of label bars, title letters and tick boxes. Measured on a real rulebook: the two sheet pages
 * have 48 and 66 tiny images; the busiest ordinary page, with a row of small icons, has 10.
 */
const FORM_PAGE_MIN_TINY_IMAGES = 15;
/** A page with this many small pictures and masks (a crew list of portraits, a character sheet) is laid out of small parts: its small undecided pictures are parts of the layout. Measured on a real starter set: 22 on a handout page with a crew list, and a page of that book with one portrait has 4. */
const CROWDED_PAGE_MIN_SMALL_IMAGES = 20;
/** On a form page, undecided images below this page-area share are parts of the form (its banners and boxes). */
const FORM_PAGE_ELEMENT_MAX_AREA = 0.06;
/** A picture painted in slices has two pieces of this page-area share at least (a weapon cut in slices: its three pieces of the blade, 0.06 each). */
const SLICED_PICTURE_MIN_PIECE_AREA = 0.05;

/**
 * Whether a slice is a large piece of a picture painted in slices: of `SLICED_PICTURE_MIN_PIECE_AREA` at least, and on the page. The page's
 * frame is painted in pieces cut by straight clips too, its art running off the page. Measured on two books: the pieces of a blade lie 12 pt
 * and more inside the page; the art of a frame's head runs 2 pt past its edge.
 */
export function isLargeSlice(entry: ImageEntry, pageBoxByPage: ReadonlyMap<number, Rect>): boolean {
  return entry.maxRelativeArea >= SLICED_PICTURE_MIN_PIECE_AREA && maxBleedOverhangPt(entry, pageBoxByPage) <= 0;
}

/**
 * Share of a picture that a later-painted opaque picture must cover for it to count as hidden under it.
 * Measured on a real rulebook where pinned photos are stacked over one filler picture (the same artwork
 * under each stack): the hidden ones are covered 79%-100%, the pictures that merely overlap one another
 * at most 68%.
 */
const COVERED_PICTURE_MIN_COVER = 0.75;

/**
 * A FASTENER — a paper clip, a pin, a strip of tape that holds a photo to the page: a small raster that nobody could judge, painted
 * over the edge of a larger picture after it, part of it on the picture and part past its edge. Joined to the picture, it stretched
 * the picture's region past its edge and came on it. Measured on a real rulebook of photos clipped to its pages: the clips are a
 * sixtieth to a twelfth of their photo, 40%-89% of the clip over the photo (one at the page's top edge, judged only as flush with
 * it); a picture laid on another (an inset, a card on a map) lies wholly on it or is much larger. Judged only against a picture
 * that was judged content, and not for a raster blended into the page (a banner over a chapter's picture, a strip of its frame).
 */
/**
 * A translucent shape cut out by a mask (a splash of colour at 20%, see `isBackdropShape`) with a picture painted over it, lying within it, is
 * the ground of that picture: a layer of the page's design, not a picture of its own. Too large for the halftone rule (`Z20`), it joined the
 * picture on it to the next one its splash reaches (three weapons on yellow splashes, the middle one rendered with a piece of the third).
 * The picture over it lies within its box for this share at least and covers this share of it; at most this share of the page (a watermark
 * crest under a page of text is larger).
 */
/**
 * A strip of tape laid askew over the edge of a photo laid askew (holding it to the page): a raster turned a little on the page, or a little
 * past a half turn (not by a quarter turn: a sheet stood on its side is no tape), at least this many
 * times as long as it is wide, at most this share of the page and of the picture under it, lying on that picture for this share of its box
 * at least and at most (part on the photo, part off it). Hidden: the photo is taken by itself, straightened, without it.
 */
export const TAPE_OVER_CORNER_REASON = 'Z35-tape-over-picture-corner';
const TAPE_MIN_ASPECT = 2.5;
const TAPE_MAX_PAGE_SHARE = 0.05;
const TAPE_MAX_SHARE_OF_PICTURE = 0.25;
const TAPE_MIN_ON = 0.2;
const TAPE_MAX_ON = 0.85;

/**
 * The share of a strip of tape that lies on the picture under it, both turned on the page: points over the strip itself (its raster's unit
 * square, mapped by its matrix) that fall within the picture's own quadrilateral, not its box (a turned picture's box takes in its corners'
 * surroundings). `undefined` when either matrix is unknown.
 */
function tapeOnPicture(tape: ImageOccurrence, under: ImageOccurrence): number | undefined {
  const tm = tape.ctm ?? tape.clip?.ctm;
  const um = under.ctm ?? under.clip?.ctm;
  if (tm === undefined || um === undefined) return undefined;
  const map = (m: readonly number[], u: number, v: number): [number, number] => [m[0]! * u + m[2]! * v + m[4]!, m[1]! * u + m[3]! * v + m[5]!];
  const quad = [map(um, 0, 0), map(um, 1, 0), map(um, 1, 1), map(um, 0, 1)];
  const inside = ([x, y]: [number, number]): boolean => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const [ax, ay] = quad[i]!;
      const [bx, by] = quad[(i + 1) % 4]!;
      const cross = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
      if (cross === 0) continue;
      if (sign === 0) sign = Math.sign(cross);
      else if (Math.sign(cross) !== sign) return false;
    }
    return true;
  };
  let on = 0;
  let all = 0;
  for (let i = 0; i < TAPE_SAMPLES; i++) {
    for (let j = 0; j < TAPE_SAMPLES; j++) {
      all++;
      if (inside(map(tm, (i + 0.5) / TAPE_SAMPLES, (j + 0.5) / TAPE_SAMPLES))) on++;
    }
  }
  return on / all;
}
/** The strip is sampled at this many points along each of its sides. */
const TAPE_SAMPLES = 12;

export const GROUND_UNDER_PICTURE_REASON = 'Z34-translucent-ground-under-picture';
const GROUND_UNDER_PICTURE_MIN_INSIDE = 0.8;
const GROUND_UNDER_PICTURE_MIN_COVER = 0.25;
const GROUND_UNDER_PICTURE_MAX_AREA = 0.15;

export const FASTENER_REASON = 'Z31-fastener-over-picture-edge';
/** At most this share of the picture's area. */
const FASTENER_MAX_AREA_SHARE = 0.125;
/** Of the fastener's box, at least this share and at most the other lies on the picture. */
const FASTENER_MIN_OVER = 0.2;
const FASTENER_MAX_OVER = 0.95;
/** A fastener is small on the page: the clips measure 0.6%-1.9% of it, the pins 0.7%-0.9%. */
const FASTENER_MAX_PAGE_SHARE = 0.02;
/**
 * ...and the book fastens its pictures so on this many pages at least: the clips of the book they were measured on lie on dozens of
 * its pages, the pins of two other books on nine and thirteen. A small picture laid over the edge of another once or twice (the
 * logos of patrons over a garland, a crest over the title of a map, a logo over a drawing) is a picture of the page.
 */
const FASTENER_MIN_PAGES = 3;
/** ...with one or two on a page: a fastener holds a photo or two (the pieces of a map laid over one another are a dozen and more). */
const FASTENER_MAX_PER_PAGE = 2;

/**
 * THE COVER'S LETTERING — on the book's first page, a picture painted over the cover's picture (one over most of the page, painted
 * before it) and lying on it: the title, the publisher's logo, a blurb's badge. The cover is wanted as its picture alone, without
 * them. Measured on a real set of rulebooks whose covers are laid in layers: the titles and logos lie wholly on the cover's picture.
 * So is the title set by itself on the opening pages (see `TITLE_PAGES`).
 */
export const COVER_LETTERING_REASON = 'Z33-lettering-over-cover';
/** The cover's picture covers this share of the first page at least. */
const COVER_PICTURE_MIN_AREA = 0.9;
/** ...and the lettering lies on it with this share of its box at least. */
const COVER_LETTERING_MIN_ON = 0.9;
/** ...and it runs across: its raster is this many times as wide as it is tall at least (the titles and logos measured, 2.1-4.4; a figure set over the cover, standing, is taller than wide). */
const COVER_LETTERING_MIN_ASPECT = 1.5;
/**
 * THE BOOK'S TITLE on its opening pages: a picture that nobody could judge, among the first pages, whose raster runs across (the
 * title's lettering on the title page, cut out on a transparent ground). Measured on a real set of rulebooks: the titles measure
 * 1.7-4.4 times as wide as tall; the tokens and cards of the same pages, square or upright.
 */
const TITLE_PAGES = 3;
const TITLE_LETTERING_MIN_ASPECT = 1.6;
const TITLE_MAX_PER_PAGE = 2;

/**
 * A WINDOW OF THE BOOK'S DESIGN — a picture shown through a window of an intricate shape (a frame of lobes with a gilt border,
 * the text of the page flowing round it) that the book sets in the same shape and size on page after page, a different mood
 * picture in each: an ornament of the layout, not an illustration to take. Measured on a real rulebook: 15 such windows, each
 * cut by an outline of 584 points, the box 166x291 pt on every page. Its maps, portraits and scenes are cut by rectangles or
 * by outlines of their own subjects, each of another shape.
 */
export const DESIGN_WINDOW_REASON = 'Z32-window-of-book-design';
/** The outline of the window has this many points at least (a rectangle or a rounded box has a few, a circle a few dozen). */
const DESIGN_WINDOW_MIN_POINTS = 200;
/** ...and the book sets the same window (as many points, a box of the same size) on this many pages at least. */
const DESIGN_WINDOW_MIN_PAGES = 8;
/** Boxes of the same size: to this many points (the measured windows differ by 1.4 pt at most). */
const DESIGN_WINDOW_SIZE_TOLERANCE = 3;
/**
 * A translucent picture counts as a copy of an earlier one when it covers (almost) all of itself with it and the
 * earlier picture is not much larger. Measured on a real rulebook: the 60%-opaque copies of the same cover art
 * lie on the original with 99%-100% overlap both ways; the second condition keeps a watermark laid over a
 * page-sized background from being taken for a copy of it.
 */
const TRANSLUCENT_COPY_MIN_OVERLAP = 0.9;
const TRANSLUCENT_COPY_MIN_BASE_COVER = 0.6;
/**
 * A page-filling picture (at least this share of the page) under a content picture of at least
 * `PAGE_BACKGROUND_MIN_CONTENT_AREA` is the background of that page. Measured on a real rulebook: the textured
 * section-opener backgrounds fill 100.5% of the page with a photo of 20% painted on them.
 */
const PAGE_BACKGROUND_MIN_AREA = 0.95;
/**
 * A page-filling raster whose content fingerprint differs from that of the paper the book repeats on its pages by this much at most is that
 * paper embedded once more. Measured on one book: the paper embedded again 0-2, the same paper shaded at its other edge 19, different pictures tens.
 */
const BOOK_PAPER_MAX_DISTANCE = 4;
/**
 * A page set on the book's paper with more than this many pieces of pictures (each at least tiny and below `PAPER_PAGE_PIECE_MAX_AREA` of the
 * page) is a sheet built of them (a character sheet whose boxes are rasters: 16-22 on one book), not a page of text on the paper (a title page
 * with its logo in two halves).
 */
const PAPER_PAGE_MAX_PIECES = 5;
const PAPER_PAGE_PIECE_MAX_AREA = 0.15;
const PAGE_BACKGROUND_MIN_CONTENT_AREA = 0.05;
/** Only pictures of at least this page-area share are checked for being covered. */
const COVERED_PICTURE_MIN_AREA = 0.03;

/**
 * Whether a picture is one that hides what lies under it. A masked picture (a print cut out by its mask) or a
 * page-sized one does. Any other raster may be a cut-out figure or a faded vignette with a transparent middle,
 * painted over the picture that is its subject: measured on a real rulebook, an unmasked 376x225 px vignette
 * that is 23% opaque lies over the illustration it frames and covers 100% of its bbox. Only pixels could
 * tell those apart, so such pictures never count as covering.
 */
function coversForSure(entry: ImageEntry, maskedObjIds: ReadonlySet<string>): boolean {
  return (entry.objId !== null && maskedObjIds.has(entry.objId)) || entry.maxRelativeArea >= COVERING_PAGE_SIZED_AREA;
}

/**
 * A picture that is much larger than the one it covers hides it whatever its pixels are: the small one lies behind
 * the body of the large one (a strip of paper behind a cut-out figure that is four times its size). Only a covering
 * picture of about the same size can be a vignette that frames the one under it, which is why the factor is 2.
 */
const COVERING_MUCH_LARGER_FACTOR = 2;

/** Share of a picture's box that its mask's box must keep for the mask's box to count as the picture's footprint. */
const MASK_FOOTPRINT_MIN_SHARE = 0.5;

/** Page-area share from which a picture counts as page-sized in `coversForSure`. */
const COVERING_PAGE_SIZED_AREA = 0.9;

/** A picture that is turned on the page and cut by a frame, painted as it is (not blended): a print pinned to the page. */
function isPinnedPhoto(o: ImageOccurrence): boolean {
  return o.clip !== undefined && o.placement?.rotated === true && !o.blended;
}

function bboxArea(b: Rect): number {
  return Math.max(0, b.maxX - b.minX) * Math.max(0, b.maxY - b.minY);
}

function intersectionRect(a: Rect, b: Rect): Rect | null {
  const r = { minX: Math.max(a.minX, b.minX), minY: Math.max(a.minY, b.minY), maxX: Math.min(a.maxX, b.maxX), maxY: Math.min(a.maxY, b.maxY) };
  return r.maxX > r.minX && r.maxY > r.minY ? r : null;
}

function intersectionArea(a: Rect, b: Rect): number {
  const w = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
  const h = Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Two cuts that need a look at the other images of the page:
 * - `undecided` images below `TINY_IMAGE_MAX_AREA` are decoration (form elements, specks). Only when
 *   `hideTiny` is on: it is part of the "never worth reviewing" hiding that geometry-focused tests with tiny
 *   stand-in images switch off. The same switch covers the form-page rule: on a page with a crowd of tiny
 *   images (a character sheet) the small undecided ones are parts of the form.
 * - A picture that a LATER-painted, fully opaque picture covers almost completely is not visible on the
 *   page — it is the bottom of a stack of pinned photos — and is decoration. Paint order is the
 *   operator index of the occurrence.
 */
function hideTinyAndCoveredPictures(results: readonly ClassifiedImage[], hideTiny: boolean, maskedObjIds: ReadonlySet<string>, pageBoxByPage: ReadonlyMap<number, Rect>): ClassifiedImage[] {
  const isPicture = (c: ClassifiedImage): boolean => c.classification === 'content' || c.classification === 'undecided';
  const picturesByPage = new Map<number, ClassifiedImage[]>();
  for (const c of results) {
    const occ = c.entry.occurrences[0];
    if (!occ || !isPicture(c) || c.entry.maxRelativeArea < COVERED_PICTURE_MIN_AREA) continue;
    const arr = picturesByPage.get(occ.page) ?? [];
    arr.push(c);
    picturesByPage.set(occ.page, arr);
  }

  // A masked picture is visible only where its mask lets it through: the mask's box is its footprint when that is
  // smaller than the picture's own box (a tilted print is placed in the box of the whole rotated raster). A mask
  // box far smaller than the picture is not its shape and is ignored.
  const maskBoxByTarget = new Map<string, Rect>();
  for (const c of results) {
    const target = c.entry.masksImageObjId;
    const box = c.entry.occurrences[0]?.bbox;
    if (target !== undefined && box !== undefined) maskBoxByTarget.set(target, box);
  }
  const footprint = (entry: ImageEntry, box: Rect): Rect => {
    const maskBox = entry.objId === null ? undefined : maskBoxByTarget.get(entry.objId);
    const shared = maskBox !== undefined ? intersectionRect(box, maskBox) : null;
    return shared !== null && bboxArea(shared) >= MASK_FOOTPRINT_MIN_SHARE * bboxArea(box) ? shared : box;
  };

  // Every small picture of a page, however it was judged: a form page is known by how many it has.
  const smallPerPage = new Map<number, number>();
  // The same count with the masks of the pictures: a page of small portraits, each cut out by its own mask.
  const smallWithMasksPerPage = new Map<number, number>();
  for (const c of results) {
    const occ = c.entry.occurrences[0];
    if (!occ || c.entry.maxRelativeArea >= FORM_PAGE_ELEMENT_MAX_AREA) continue;
    smallWithMasksPerPage.set(occ.page, (smallWithMasksPerPage.get(occ.page) ?? 0) + 1);
    if (c.classification !== 'mask') smallPerPage.set(occ.page, (smallPerPage.get(occ.page) ?? 0) + 1);
  }

  const tinyPerPage = new Map<number, number>();
  if (hideTiny) {
    for (const c of results) {
      const occ = c.entry.occurrences[0];
      if (occ && c.classification === 'undecided' && c.entry.maxRelativeArea < TINY_IMAGE_MAX_AREA) tinyPerPage.set(occ.page, (tinyPerPage.get(occ.page) ?? 0) + 1);
    }
  }

  // The slices of a picture painted in pieces: cut out by straight clips that share corners from one slice to the next, two of them
  // large pieces of the picture at least (see `isLargeSlice`: the pieces of a page's frame are small, or run off the page).
  const slicesByPage = new Map<number, { entry: ImageEntry; clip: ClipInfo }[]>();
  for (const c of results) {
    const occ = c.entry.occurrences[0];
    if (occ?.clip === undefined || !isShapedClip(occ.clip)) continue;
    slicesByPage.set(occ.page, [...(slicesByPage.get(occ.page) ?? []), { entry: c.entry, clip: occ.clip }]);
  }
  const slices = new Set<ImageEntry>();
  for (const onPage of slicesByPage.values()) {
    const parent = onPage.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    for (let i = 0; i < onPage.length; i++) for (let j = i + 1; j < onPage.length; j++) if (clipsShareCorner(onPage[i]!.clip, onPage[j]!.clip)) parent[find(i)] = find(j);
    const large = new Map<number, number>();
    onPage.forEach((s, i) => {
      if (isLargeSlice(s.entry, pageBoxByPage)) large.set(find(i), (large.get(find(i)) ?? 0) + 1);
    });
    onPage.forEach((s, i) => {
      if ((large.get(find(i)) ?? 0) >= 2) slices.add(s.entry);
    });
  }

  // The page-filling rasters the book repeats on two pages or more (its paper): a page-filling raster of the same content is that paper too.
  const piecesPerPage = new Map<number, number>();
  for (const c of results) {
    const page = c.entry.occurrences[0]?.page;
    if (page !== undefined && c.entry.maxRelativeArea >= TINY_IMAGE_MAX_AREA && c.entry.maxRelativeArea < PAPER_PAGE_PIECE_MAX_AREA) piecesPerPage.set(page, (piecesPerPage.get(page) ?? 0) + 1);
  }
  const repeatedPapers = results.filter((c) => c.entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_AREA && c.entry.contentFingerprint !== undefined && new Set(c.entry.occurrences.map((o) => o.page)).size >= 2);
  const isBookPaper = (entry: ImageEntry): boolean =>
    entry.contentFingerprint !== undefined &&
    repeatedPapers.some((paper) => paper.entry !== entry && paper.entry.intrinsicWidth === entry.intrinsicWidth && paper.entry.intrinsicHeight === entry.intrinsicHeight && fingerprintDistance(paper.entry.contentFingerprint!, entry.contentFingerprint!) <= BOOK_PAPER_MAX_DISTANCE);

  // The fasteners of the book (see `FASTENER_REASON`): a small raster over the edge of a picture, where the book does so on several pages.
  const fastenerOn = new Map<ImageEntry, number>();
  for (const c of results) {
    const occ = c.entry.occurrences[0];
    if (occ === undefined || occ.blended === true || (c.reason !== 'Z1-no-strong-signal' && c.reason !== FLUSH_UNDECIDED_REASON) || c.entry.maxRelativeArea > FASTENER_MAX_PAGE_SHARE) continue;
    const ownArea = bboxArea(occ.bbox);
    if (ownArea <= 0) continue;
    const overEdge = (picturesByPage.get(occ.page) ?? []).some((other) => {
      if (other === c || other.classification !== 'content') return false;
      const under = other.entry.occurrences.find((o) => o.page === occ.page && o.index < occ.index);
      if (under === undefined || ownArea > FASTENER_MAX_AREA_SHARE * bboxArea(under.bbox)) return false;
      const over = intersectionArea(occ.bbox, under.bbox) / ownArea;
      return over >= FASTENER_MIN_OVER && over <= FASTENER_MAX_OVER;
    });
    if (overEdge) fastenerOn.set(c.entry, occ.page);
  }
  // A page with many of them is a picture laid in pieces (the tiles of a map), not pictures held by fasteners.
  const perPage = new Map<number, number>();
  for (const page of fastenerOn.values()) perPage.set(page, (perPage.get(page) ?? 0) + 1);
  const fastened = [...fastenerOn].filter(([, page]) => perPage.get(page)! <= FASTENER_MAX_PER_PAGE);
  const fasteners = new Set(new Set(fastened.map(([, page]) => page)).size >= FASTENER_MIN_PAGES ? fastened.map(([entry]) => entry) : []);

  // The translucent grounds laid under pictures (see `GROUND_UNDER_PICTURE_REASON`).
  const groundsUnder = new Set(
    results
      .filter((c) => {
        const occ = c.entry.occurrences[0];
        if (occ === undefined || c.entry.occurrences.length !== 1 || (c.classification !== 'content' && c.classification !== 'undecided') || c.entry.objId === null || !maskedObjIds.has(c.entry.objId) || !isBackdropShape(c.entry) || c.entry.maxRelativeArea > GROUND_UNDER_PICTURE_MAX_AREA) return false;
        const ownArea = bboxArea(occ.bbox);
        return (picturesByPage.get(occ.page) ?? []).some((other) => {
          if (other === c || isBackdropShape(other.entry) || (other.classification !== 'content' && other.classification !== 'undecided')) return false;
          const over = other.entry.occurrences.find((o) => o.page === occ.page && o.index > occ.index && o.opacity === undefined);
          if (over === undefined) return false;
          const overArea = bboxArea(over.bbox);
          const shared = intersectionArea(over.bbox, occ.bbox);
          return overArea > 0 && shared >= GROUND_UNDER_PICTURE_MIN_INSIDE * overArea && shared >= GROUND_UNDER_PICTURE_MIN_COVER * ownArea;
        });
      })
      .map((c) => c.entry),
  );

  // The strips of tape over the corners of pictures (see `TAPE_OVER_CORNER_REASON`).
  const tapes = new Set(
    results
      .filter((c) => {
        const occ = c.entry.occurrences[0];
        const w = c.entry.intrinsicWidth;
        const h = c.entry.intrinsicHeight;
        if (occ === undefined || c.entry.occurrences.length !== 1 || (c.classification !== 'content' && c.classification !== 'undecided') || occ.blended === true || occ.placement?.rotated !== true || (occ.placement.quarterTurns !== undefined && occ.placement.quarterTurns !== 2) || occ.placement.flipX === true || occ.placement.flipY === true || w === null || h === null || w <= 0 || h <= 0) return false;
        if (Math.max(w, h) < TAPE_MIN_ASPECT * Math.min(w, h) || c.entry.maxRelativeArea > TAPE_MAX_PAGE_SHARE) return false;
        const ownArea = bboxArea(occ.bbox);
        return (picturesByPage.get(occ.page) ?? []).some((other) => {
          if (other === c) return false;
          const under = other.entry.occurrences.find((o) => o.page === occ.page && o.index < occ.index && o.placement?.rotated === true);
          if (under === undefined || ownArea > TAPE_MAX_SHARE_OF_PICTURE * bboxArea(under.bbox)) return false;
          // Measured against the picture's box; when that takes in nearly all the strip (a picture turned steeply, its box wide of it), against
          // the picture's own turned outline.
          const onBox = intersectionArea(occ.bbox, under.bbox) / ownArea;
          const on = onBox > TAPE_MAX_ON ? (tapeOnPicture(occ, under) ?? onBox) : onBox;
          return on >= TAPE_MIN_ON && on <= TAPE_MAX_ON;
        });
      })
      .map((c) => c.entry),
  );

  // The windows of the book's design (see `DESIGN_WINDOW_REASON`): pictures cut by outlines of as many points, in boxes of the same size.
  const windows = results.flatMap((c) => {
    const occ = c.entry.occurrences[0];
    if (occ?.clip === undefined || (c.classification !== 'content' && c.classification !== 'undecided')) return [];
    const points = occ.clip.paths.reduce((sum, path) => sum + path.reduce((n, polygon) => n + polygon.length / 2, 0), 0);
    return points >= DESIGN_WINDOW_MIN_POINTS ? [{ entry: c.entry, page: occ.page, points, width: occ.bbox.maxX - occ.bbox.minX, height: occ.bbox.maxY - occ.bbox.minY }] : [];
  });
  const designWindows = new Set(
    windows
      .filter((w) => new Set(windows.filter((o) => o.points === w.points && Math.abs(o.width - w.width) <= DESIGN_WINDOW_SIZE_TOLERANCE && Math.abs(o.height - w.height) <= DESIGN_WINDOW_SIZE_TOLERANCE).map((o) => o.page)).size >= DESIGN_WINDOW_MIN_PAGES)
      .map((w) => w.entry),
  );

  // The lettering over the book's cover (see `COVER_LETTERING_REASON`).
  const coverPictures = results.filter((c) => (c.classification === 'content' || c.classification === 'undecided') && c.entry.maxRelativeArea >= COVER_PICTURE_MIN_AREA && c.entry.occurrences.some((o) => o.page === 1));
  const titleCandidate = (c: ClassifiedImage): boolean => {
    const occ = c.entry.occurrences[0];
    const { intrinsicWidth: width, intrinsicHeight: height } = c.entry;
    return occ !== undefined && occ.page <= TITLE_PAGES && c.reason === 'Z1-no-strong-signal' && width !== null && height !== null && width >= TITLE_LETTERING_MIN_ASPECT * height;
  };
  // On a page with one or two pictures that nobody could judge, whatever their shape: a title, a subtitle (a page of patrons' logos has
  // a handful, the strips of a form on an opening page dozens).
  const titlesPerPage = new Map<number, number>();
  for (const c of results) if (c.reason === 'Z1-no-strong-signal' && c.entry.occurrences[0] !== undefined) titlesPerPage.set(c.entry.occurrences[0].page, (titlesPerPage.get(c.entry.occurrences[0].page) ?? 0) + 1);
  const isTitleLettering = (c: ClassifiedImage): boolean => titleCandidate(c) && titlesPerPage.get(c.entry.occurrences[0]!.page)! <= TITLE_MAX_PER_PAGE;
  const isCoverLettering = (c: ClassifiedImage): boolean => {
    const occ = c.entry.occurrences.find((o) => o.page === 1);
    if (occ === undefined || c.entry.maxRelativeArea >= COVER_PICTURE_MIN_AREA || bboxArea(occ.bbox) <= 0) return false;
    // Of the raster, not of its box: a title laid at a slant fills a box nearly square.
    if (c.entry.intrinsicWidth === null || c.entry.intrinsicHeight === null || c.entry.intrinsicWidth < COVER_LETTERING_MIN_ASPECT * c.entry.intrinsicHeight) return false;
    return coverPictures.some((cover) => {
      const under = cover.entry.occurrences.find((o) => o.page === 1 && o.index < occ.index);
      return under !== undefined && intersectionArea(occ.bbox, under.bbox) / bboxArea(occ.bbox) >= COVER_LETTERING_MIN_ON;
    });
  };

  return results.map((c): ClassifiedImage => {
    if ((c.classification === 'content' || c.classification === 'undecided') && (isCoverLettering(c) || isTitleLettering(c))) return { entry: c.entry, classification: 'decoration', reason: COVER_LETTERING_REASON, confidence: confidenceForReason(COVER_LETTERING_REASON) };
    if (designWindows.has(c.entry)) return { entry: c.entry, classification: 'decoration', reason: DESIGN_WINDOW_REASON, confidence: confidenceForReason(DESIGN_WINDOW_REASON) };
    if (fasteners.has(c.entry)) return { entry: c.entry, classification: 'decoration', reason: FASTENER_REASON, confidence: confidenceForReason(FASTENER_REASON) };
    if (tapes.has(c.entry)) return { entry: c.entry, classification: 'decoration', reason: TAPE_OVER_CORNER_REASON, confidence: confidenceForReason(TAPE_OVER_CORNER_REASON) };
    if (groundsUnder.has(c.entry)) return { entry: c.entry, classification: 'decoration', reason: GROUND_UNDER_PICTURE_REASON, confidence: confidenceForReason(GROUND_UNDER_PICTURE_REASON) };
    const formPage =
      c.entry.occurrences[0] !== undefined &&
      ((tinyPerPage.get(c.entry.occurrences[0].page) ?? 0) >= FORM_PAGE_MIN_TINY_IMAGES || (smallWithMasksPerPage.get(c.entry.occurrences[0].page) ?? 0) >= CROWDED_PAGE_MIN_SMALL_IMAGES);
    // A note with text on it (a card pinned on a cork board) is not a part of a form, however crowded its page is with pins and masks.
    // A slice of a picture, cut out by a shaped clip (see `isShapedClip`), is a piece of that picture, however small, not a part of a form.
    if (hideTiny && formPage && c.classification === 'undecided' && c.reason !== TEXT_OVER_SMALL_REASON && !slices.has(c.entry) && c.entry.maxRelativeArea >= TINY_IMAGE_MAX_AREA && c.entry.maxRelativeArea < FORM_PAGE_ELEMENT_MAX_AREA) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z18-form-page-element', confidence: confidenceForReason('Z18-form-page-element') };
    }
    // The picture that fills a page crowded with small images (a character sheet, whose boxes and banners are pictures) and that nobody could judge is the backdrop of the sheet.
    if (hideTiny && c.classification === 'undecided' && c.entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_AREA && c.entry.occurrences[0] !== undefined && (smallPerPage.get(c.entry.occurrences[0].page) ?? 0) >= FORM_PAGE_MIN_TINY_IMAGES) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z18-form-page-background', confidence: confidenceForReason('Z18-form-page-background') };
    }
    if (hideTiny && c.classification === 'undecided' && c.entry.maxRelativeArea < TINY_IMAGE_MAX_AREA) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z16-tiny-undecided', confidence: confidenceForReason('Z16-tiny-undecided') };
    }
    const occ = c.entry.occurrences[0];
    if (!occ || !isPicture(c) || c.entry.maxRelativeArea < COVERED_PICTURE_MIN_AREA) return c;
    // A picture that fills the page and that is the book's paper embedded once more (its content that of a page-filling raster the book
    // repeats on other pages) is the page's background, whatever is painted on it: a title page set on the paper, its logo laid over it.
    // Not on a page set with pieces of pictures: a character sheet whose boxes are rasters laid on the paper is offered as the sheet.
    if (
      hideTiny &&
      c.classification !== 'decoration' &&
      c.entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_AREA &&
      (piecesPerPage.get(occ.page) ?? 0) <= PAPER_PAGE_MAX_PIECES &&
      isBookPaper(c.entry)
    ) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z22-page-background-under-content', confidence: confidenceForReason('Z22-page-background-under-content') };
    }
    // A picture that fills the page and that nobody could judge, with a picture that was judged content painted on it
    // later, is the page's background (a textured sheet under a photo), not another picture. Not on the first page: the
    // cover is a picture of its own.
    if (
      occ.page > 1 &&
      c.classification === 'undecided' &&
      c.entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_AREA &&
      (picturesByPage.get(occ.page) ?? []).some((other) => other.classification === 'content' && other.entry.maxRelativeArea >= PAGE_BACKGROUND_MIN_CONTENT_AREA && other.entry.occurrences.some((o) => o.page === occ.page && o.index > occ.index))
    ) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z22-page-background-under-content', confidence: confidenceForReason('Z22-page-background-under-content') };
    }
    // A big masked picture painted exactly where another picture of the page is painted is that picture again (an illustration
    // drawn once raw and once cut out by its mask): the raw one is offered, the copy would only be a second entry for it. Of two
    // masked layers of one picture, the one painted first is offered.
    if (
      c.reason === LARGE_MASKED_CUTOUT_REASON &&
      (picturesByPage.get(occ.page) ?? []).some((other) => {
        if (other === c) return false;
        const there = other.entry.occurrences.find((o) => o.page === occ.page);
        if (there === undefined) return false;
        // Two masked layers of one picture (painted twice, the second to blend it): the one painted first is offered.
        if (other.reason === LARGE_MASKED_CUTOUT_REASON && there.index > occ.index) return false;
        const shared = intersectionArea(occ.bbox, there.bbox);
        return shared >= SAME_PLACE_MIN_SHARE * bboxArea(occ.bbox) && shared >= SAME_PLACE_MIN_SHARE * bboxArea(there.bbox);
      })
    ) {
      return { entry: c.entry, classification: 'decoration', reason: 'Z12-bleeding-masked-cutout', confidence: confidenceForReason('Z12-bleeding-masked-cutout') };
    }
    const ownBox = footprint(c.entry, occ.bbox);
    const area = bboxArea(ownBox);
    if (area <= 0) return c;
    const covered = (picturesByPage.get(occ.page) ?? []).some((other) => {
      if (other === c) return false;
      const over = other.entry.occurrences.find((o) => o.page === occ.page && o.index > occ.index && o.opacity === undefined && !o.blended);
      // A big masked picture offered only as a possibility (it may be a frame or a splatter) does not hide what lies under it, unless both are pinned photos: a print that lies
      // tilted in its frame over another tilted print is the top of a stack, and the one under it shows a strip of its border at most.
      if (other.reason === LARGE_MASKED_CUTOUT_REASON && !(over !== undefined && isPinnedPhoto(occ) && isPinnedPhoto(over))) return false;
      // A masked layer that was only offered as a possibility (a misty margin of the layout) is hidden by a judged picture that is at least as large and painted over most of it: what is left of the layer is a strip beside that picture.
      const hidesPossibleLayer = c.reason === LARGE_MASKED_CUTOUT_REASON && other.classification === 'content' && other.entry.maxRelativeArea >= c.entry.maxRelativeArea;
      if (!(hidesPossibleLayer || coversForSure(other.entry, maskedObjIds) || other.entry.maxRelativeArea >= COVERING_MUCH_LARGER_FACTOR * c.entry.maxRelativeArea)) return false;
      return over !== undefined && intersectionArea(ownBox, footprint(other.entry, over.bbox)) / area >= COVERED_PICTURE_MIN_COVER;
    });
    if (covered) return { entry: c.entry, classification: 'decoration', reason: 'Z17-covered-by-later-picture', confidence: confidenceForReason('Z17-covered-by-later-picture') };
    // A translucent layer laid exactly over a picture painted before it (a tint or a copy of the same artwork
    // at 20%-60%) is part of that picture, not another one.
    const isTranslucentCopy =
      isTranslucentEverywhere(c.entry) &&
      (picturesByPage.get(occ.page) ?? []).some((other) => {
        if (other === c) return false;
        const base = other.entry.occurrences.find((o) => o.page === occ.page && o.index < occ.index);
        if (base === undefined) return false;
        const shared = intersectionArea(occ.bbox, base.bbox);
        return shared / area >= TRANSLUCENT_COPY_MIN_OVERLAP && shared / bboxArea(base.bbox) >= TRANSLUCENT_COPY_MIN_BASE_COVER;
      });
    return isTranslucentCopy ? { entry: c.entry, classification: 'decoration', reason: 'Z19-translucent-copy-of-picture', confidence: confidenceForReason('Z19-translucent-copy-of-picture') } : c;
  });
}
