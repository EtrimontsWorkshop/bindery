import { describe, expect, it } from 'vitest';
import { classifyImages, isBackdropShape, maxBleedOverhangPt, confidenceForReason } from '../../src/images/classify.js';
import type { ImageEntry } from '../../src/inventory/imageRegistry.js';
import type { Rect } from '../../src/geometry.js';

const PAGE_BOX: Rect = { minX: 0, minY: 0, maxX: 612, maxY: 792 };

function entry(overrides: Partial<ImageEntry> = {}): ImageEntry {
  return {
    objId: 'img1',
    occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }],
    pageRefs: [1],
    maxRelativeArea: 0.02,
    isMaskLayer: false,
    maskEvidence: null,
    ...overrides,
  };
}

function pageBoxMap(pages: number[]): Map<number, Rect> {
  return new Map(pages.map((p) => [p, PAGE_BOX]));
}

describe('classifyImages', () => {
  it('maskEvidence=group -> mask, regardless of anything else', () => {
    const e = entry({ maskEvidence: 'group', maxRelativeArea: 0.9, pageRefs: [1, 2, 3] });
    const [result] = classifyImages([e], pageBoxMap([1, 2, 3]));
    expect(result!.classification).toBe('mask');
    expect(result!.reason).toBe('Z1-mask-evidence-group');
  });

  it('maskEvidence=opcode -> mask', () => {
    const e = entry({ maskEvidence: 'opcode' });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('mask');
  });

  it('present on >=5 correlated pages AND print bleed (two agreeing signals) -> decoration', () => {
    const e = entry({
      pageRefs: [1, 2, 3, 4, 5],
      occurrences: [{ page: 1, bbox: { minX: -20, minY: -20, maxX: 630, maxY: 800 }, index: 0 }],
    });
    const [result] = classifyImages([e], pageBoxMap([1, 2, 3, 4, 5]));
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z1-multi-page-correlated');
  });

  it('present on >=5 correlated pages WITHOUT print bleed (one signal) -> undecided, not decoration', () => {
    // A real case from the reference set: a region map referenced in several chapters, or a
    // faction symbol — it repeats, but is NOT a page background (it doesn't extend past the MediaBox).
    const e = entry({
      pageRefs: [1, 2, 3, 4, 5],
      occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }],
    });
    const [result] = classifyImages([e], pageBoxMap([1, 2, 3, 4, 5]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z11-repeated-no-bleed-evidence');
  });

  it('[a divider strip repeated across many pages] present on >=5 correlated pages WITHOUT bleed, but WITH an extreme bbox aspect ratio (a second independent signal) -> decoration, not undecided', () => {
    const e = entry({
      pageRefs: [1, 2, 3, 4, 5, 6],
      // A narrow horizontal strip (aspect ratio 400/10=40, >= the threshold 6) in the MIDDLE of the page — doesn't touch the MediaBox edge.
      occurrences: [{ page: 1, bbox: { minX: 100, minY: 400, maxX: 500, maxY: 410 }, index: 0 }],
    });
    const [result] = classifyImages([e], pageBoxMap([1, 2, 3, 4, 5, 6]));
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z14-repeated-extreme-aspect-ratio');
  });

  it('present on 2-4 correlated pages (below the new threshold 5) does NOT fall into this rule at all — it falls through to the ordinary classification', () => {
    const e = entry({ pageRefs: [1, 2, 3, 4], maxRelativeArea: 0.02 });
    const [result] = classifyImages([e], pageBoxMap([1, 2, 3, 4]));
    expect(result!.reason).not.toBe('Z1-multi-page-correlated');
    expect(result!.reason).not.toBe('Z11-repeated-no-bleed-evidence');
  });

  it('a split objId (pageRefs=[1] and pageRefs=[2..6]) merged through correlatedWith counts as multi-page (>=5 after the merge)', () => {
    const first = entry({ objId: 'imgA', pageRefs: [1] }); // "first occurrence" — on its own it looks like single-page content
    const rest = entry({
      objId: 'imgB',
      correlatedWith: 'imgA',
      pageRefs: [2, 3, 4, 5, 6],
      occurrences: [
        { page: 2, bbox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, index: 0 },
        { page: 3, bbox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, index: 0 },
        { page: 4, bbox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, index: 0 },
        { page: 5, bbox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, index: 0 },
        { page: 6, bbox: { minX: 0, minY: 0, maxX: 50, maxY: 50 }, index: 0 },
      ],
    });
    const [firstResult, restResult] = classifyImages([first, rest], pageBoxMap([1, 2, 3, 4, 5, 6]));
    expect(firstResult!.reason).toBe('Z11-repeated-no-bleed-evidence');
    expect(restResult!.reason).toBe('Z11-repeated-no-bleed-evidence');
  });

  it('a large page area (>=40%) -> content', () => {
    const e = entry({ maxRelativeArea: 0.55 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z1-large-relative-area');
  });

  it('a bbox extending past the MediaBox AND text IN THE MIDDLE (two agreeing signals) -> decoration, despite a large area', () => {
    const e = entry({
      maxRelativeArea: 0.95,
      occurrences: [{ page: 1, bbox: { minX: -20, minY: -20, maxX: 630, maxY: 800 }, index: 0 }],
    });
    const bodyBoxes = new Map([[1, [{ minX: 0, minY: 0, maxX: 612, maxY: 792 }]]]); // text covers the whole page -> high central coverage
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z1-full-bleed-background');
  });

  it('[at the user\'s request] the same case as above, but with options.treatFullBleedAsContent=true -> content instead of decoration', () => {
    const e = entry({
      maxRelativeArea: 0.95,
      occurrences: [{ page: 1, bbox: { minX: -20, minY: -20, maxX: 630, maxY: 800 }, index: 0 }],
    });
    const bodyBoxes = new Map([[1, [{ minX: 0, minY: 0, maxX: 612, maxY: 792 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes, { treatFullBleedAsContent: true });
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z1-full-bleed-forced-content');
  });

  it('[at the user\'s request] by default (options omitted) the behavior is identical to before the flag — still decoration', () => {
    const e = entry({
      maxRelativeArea: 0.95,
      occurrences: [{ page: 1, bbox: { minX: -20, minY: -20, maxX: 630, maxY: 800 }, index: 0 }],
    });
    const bodyBoxes = new Map([[1, [{ minX: 0, minY: 0, maxX: 612, maxY: 792 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes, {});
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z1-full-bleed-background');
  });

  describe('a small picture flush with one edge of the page (a column of pictures with caption banners)', () => {
    const flush = (overhang: number): ImageEntry => entry({ maxRelativeArea: 0.08, occurrences: [{ page: 1, bbox: { minX: 330, minY: 200, maxX: 612 + overhang, maxY: 370 }, index: 0 }] });
    // A caption banner over the lower part of the picture's central area: about 20% of it.
    const banner = new Map([[1, [{ minX: 371, minY: 225, maxX: 572, maxY: 249 }]]]);
    const panelText = new Map([[1, [{ minX: 371, minY: 225, maxX: 572, maxY: 290 }]]]); // more than half

    it('with no text on it it is undecided for a reason of its own (it may be one picture with its neighbors); a real print bleed keeps the bleeding reason', () => {
      expect(classifyImages([flush(1.1)], pageBoxMap([1]))[0]!.reason).toBe('Z12-flush-no-center-text-evidence');
      expect(classifyImages([flush(9)], pageBoxMap([1]))[0]!.reason).toBe('Z12-bleeding-no-center-text-evidence');
    });

    it('is judged by a higher text coverage limit: a caption banner does not make it a background', () => {
      const [result] = classifyImages([flush(1.1)], pageBoxMap([1]), banner);
      expect(result!.classification).toBe('undecided');
    });

    it('is still a background when text covers its center as it does a panel of the layout', () => {
      const [result] = classifyImages([flush(1.1)], pageBoxMap([1]), panelText);
      expect(result!.reason).toBe('Z1-full-bleed-background');
    });

    it('is a background with the same caption when it runs over by a real print bleed, or over three sides', () => {
      expect(classifyImages([flush(9)], pageBoxMap([1]), banner)[0]!.reason).toBe('Z1-full-bleed-background');
      const wide = entry({ maxRelativeArea: 0.08, occurrences: [{ page: 1, bbox: { minX: -1.1, minY: 600, maxX: 613.1, maxY: 793.1 }, index: 0 }] });
      const wideBanner = new Map([[1, [{ minX: 150, minY: 628, maxX: 450, maxY: 690 }]]]);
      expect(classifyImages([wide], pageBoxMap([1]), wideBanner)[0]!.reason).toBe('Z1-full-bleed-background');
    });

    it('a picture in the corner of the page (over two edges by a point each) with a title across its center is not a background', () => {
      const corner = entry({ maxRelativeArea: 0.36, occurrences: [{ page: 1, bbox: { minX: 40, minY: 357, maxX: 613.1, maxY: 793.1 }, index: 0 }] });
      const title = new Map([[1, [{ minX: 140, minY: 480, maxX: 540, maxY: 600 }]]]);
      expect(classifyImages([corner], pageBoxMap([1]), title)[0]!.classification).toBe('undecided');
    });
  });

  it('a bbox extending past the MediaBox WITHOUT text in the middle (one signal) -> undecided, not decoration', () => {
    // A real case from the reference set: a full-page map/spread illustration legitimately
    // extends past the bleed too.
    const e = entry({
      maxRelativeArea: 0.95,
      occurrences: [{ page: 1, bbox: { minX: -20, minY: -20, maxX: 630, maxY: 800 }, index: 0 }],
    });
    const [result] = classifyImages([e], pageBoxMap([1])); // no bodyBoxesByPage -> centerTextCoverage=0
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z12-bleeding-no-center-text-evidence');
  });

  describe('tiny undecided images and pictures hidden under a later picture', () => {
    const at = (objId: string, bbox: Rect, index: number, area: number, opacity?: number): ImageEntry =>
      entry({ objId, maxRelativeArea: area, occurrences: [{ page: 1, bbox, index, ...(opacity !== undefined ? { opacity } : {}) }] });
    const classifyAll = (entries: ImageEntry[], hideTinyImages = true) => classifyImages(entries, pageBoxMap([1]), new Map(), { hideTinyImages });
    const reasonOf = (results: ReturnType<typeof classifyAll>, e: ImageEntry) => results.find((c) => c.entry === e)!;

    it('an undecided image below 0.5% of the page is decoration when hiding is on', () => {
      const tiny = at('tiny', { minX: 10, minY: 10, maxX: 60, maxY: 25 }, 0, 0.003);
      expect(reasonOf(classifyAll([tiny]), tiny).reason).toBe('Z16-tiny-undecided');
      expect(reasonOf(classifyAll([tiny], false), tiny).classification).toBe('undecided');
    });

    it('an undecided image just above 0.5% stays', () => {
      const small = at('small', { minX: 10, minY: 10, maxX: 80, maxY: 50 }, 0, 0.006);
      expect(reasonOf(classifyAll([small]), small).classification).toBe('undecided');
    });

    it('a picture painted at 60% opacity exactly over an earlier picture is a copy of it (PDF stores 0.6 as 0.600006)', () => {
      const base = at('base', { minX: 320, minY: 490, maxX: 522, maxY: 745 }, 3, 0.107);
      const copy = at('copy', { minX: 320, minY: 489, maxX: 522, maxY: 745 }, 8, 0.107, 0.600006);
      const copyEntry = { ...copy, maxOpacity: 0.600006 };
      const results = classifyAll([base, copyEntry], false);
      expect(reasonOf(results, copyEntry).reason).toBe('Z19-translucent-copy-of-picture');
      expect(reasonOf(results, base).classification).toBe('content');
    });

    it('a translucent picture over a much larger earlier picture (a watermark on a background) is not a copy', () => {
      const background = at('background', { minX: 0, minY: 0, maxX: 612, maxY: 792 }, 1, 1);
      const mark = at('mark', { minX: 200, minY: 300, maxX: 400, maxY: 500 }, 8, 0.08, 0.2);
      const markEntry = { ...mark, maxOpacity: 0.2 };
      expect(reasonOf(classifyAll([background, markEntry], false), markEntry).reason).not.toBe('Z19-translucent-copy-of-picture');
    });

    it('a mildly translucent picture (90%) over an earlier one is not taken for a translucent copy', () => {
      const base = at('base', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 3, 0.2);
      const over = { ...at('over', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 8, 0.2, 0.9), maxOpacity: 0.9 };
      expect(reasonOf(classifyAll([base, over], false), over).reason).not.toBe('Z19-translucent-copy-of-picture');
    });

    it('on a page with a crowd of tiny images (a form) the small undecided ones are form elements; the same image elsewhere stays', () => {
      const tinyOnes = Array.from({ length: 15 }, (_, i) => at(`t${i}`, { minX: 10 + i * 5, minY: 10, maxX: 14 + i * 5, maxY: 14 }, i, 0.001));
      const banner = at('banner', { minX: 40, minY: 700, maxX: 260, maxY: 760 }, 20, 0.024);
      expect(reasonOf(classifyAll([...tinyOnes, banner]), banner).reason).toBe('Z18-form-page-element');
      expect(reasonOf(classifyAll([banner]), banner).classification).toBe('undecided');
      expect(reasonOf(classifyAll([...tinyOnes.slice(0, 14), banner]), banner).classification).toBe('undecided');
    });

    it('a page-sized undecided picture on a page crowded with small images (a character sheet) is the backdrop of the sheet', () => {
      const small = Array.from({ length: 15 }, (_, i) => at(`s${i}`, { minX: 10 + i * 30, minY: 10, maxX: 30 + i * 30, maxY: 50 }, i, 0.003));
      const backdrop = at('backdrop', { minX: -10, minY: -10, maxX: 622, maxY: 802 }, 20, 1.05);
      expect(reasonOf(classifyAll([...small, backdrop]), backdrop).reason).toBe('Z18-form-page-background');
      expect(reasonOf(classifyAll([...small.slice(0, 14), backdrop]), backdrop).reason).not.toBe('Z18-form-page-background');
      expect(reasonOf(classifyAll([backdrop]), backdrop).reason).not.toBe('Z18-form-page-background');
    });

    it('on a page crowded with small pictures and their masks (a crew list of portraits) a small undecided picture is a part of the layout', () => {
      const masks = Array.from({ length: 21 }, (_, i) => entry({ objId: `m${i}`, maskEvidence: 'group', maxRelativeArea: 0.01, occurrences: [{ page: 1, bbox: { minX: 10 + i * 20, minY: 10, maxX: 25 + i * 20, maxY: 40 }, index: i }] }));
      const avatar = at('avatar', { minX: 428, minY: 36, maxX: 524, maxY: 163 }, 30, 0.024);
      expect(reasonOf(classifyAll([...masks, avatar]), avatar).reason).toBe('Z18-form-page-element');
      expect(reasonOf(classifyAll([...masks.slice(0, 10), avatar]), avatar).classification).toBe('undecided');
    });

    it('a larger image on a form page (above 6% of the page) is left alone', () => {
      const tinyOnes = Array.from({ length: 15 }, (_, i) => at(`t${i}`, { minX: 10 + i * 5, minY: 10, maxX: 14 + i * 5, maxY: 14 }, i, 0.001));
      const art = at('art', { minX: 100, minY: 200, maxX: 400, maxY: 500 }, 20, 0.18);
      expect(reasonOf(classifyAll([...tinyOnes, art]), art).classification).not.toBe('decoration');
    });

    it('the title set by itself on an opening page is lettering; tokens there, a page of logos and a later page are not', () => {
      const onPage = (e: ImageEntry, page: number): ImageEntry => ({ ...e, occurrences: e.occurrences.map((o) => ({ ...o, page })) });
      const title = { ...at('title', { minX: 158, minY: 515, maxX: 446, maxY: 650 }, 9, 0.08), intrinsicWidth: 385, intrinsicHeight: 181 };
      const token = { ...at('token', { minX: 100, minY: 100, maxX: 160, maxY: 160 }, 10, 0.008), intrinsicWidth: 148, intrinsicHeight: 148 };
      const classify = (entries: ImageEntry[]) => classifyImages(entries, pageBoxMap([2, 9]), new Map(), { hideTinyImages: false });
      const opening = classify([onPage(title, 2), onPage(token, 2)]);
      expect(opening.find((c) => c.entry.objId === 'title')!.reason).toBe('Z33-lettering-over-cover');
      expect(opening.find((c) => c.entry.objId === 'token')!.reason).not.toBe('Z33-lettering-over-cover');
      const logos = [1, 2, 3].map((i) => ({ ...onPage(token, 2), objId: `logo${i}` }));
      expect(classify([onPage(title, 2), ...logos]).some((c) => c.reason === 'Z33-lettering-over-cover')).toBe(false);
      expect(classify([onPage(title, 9)]).some((c) => c.reason === 'Z33-lettering-over-cover')).toBe(false);
    });

    it("the title laid over the book's cover is its lettering, not a picture; on another page it is a picture", () => {
      const cover = at('cover', { minX: -1, minY: -1, maxX: 613, maxY: 793 }, 2, 1.0);
      // Laid at a slant: its box is nearly square, its raster runs across.
      const title = { ...at('title', { minX: 72, minY: 475, maxX: 319, maxY: 685 }, 9, 0.11), intrinsicWidth: 260, intrinsicHeight: 124 };
      const figure = { ...at('figure', { minX: 300, minY: 100, maxX: 500, maxY: 600 }, 12, 0.2), intrinsicWidth: 578, intrinsicHeight: 1345 };
      const results = classifyImages([cover, title, figure], pageBoxMap([1]), new Map(), { hideTinyImages: false });
      expect(reasonOf(results, title).reason).toBe('Z33-lettering-over-cover');
      // A figure set standing over the cover is a picture.
      expect(reasonOf(results, figure).reason).not.toBe('Z33-lettering-over-cover');
      expect(reasonOf(results, cover).classification).not.toBe('decoration');
      const onPage = (e: ImageEntry): ImageEntry => ({ ...e, occurrences: e.occurrences.map((o) => ({ ...o, page: 5 })) });
      const inside = classifyImages([onPage(cover), onPage(title)], pageBoxMap([5]), new Map(), { hideTinyImages: false });
      expect(inside.some((c) => c.reason === 'Z33-lettering-over-cover')).toBe(false);
    });

    it('a window of an intricate shape that the book sets on page after page is an ornament of its design', () => {
      const outline = Array.from({ length: 584 }, (_, i) => [300 + 80 * Math.cos(i / 93), 400 + 140 * Math.sin(i / 93)]).flat();
      const windowOn = (page: number, height: number): ImageEntry => {
        const e = at(`w${page}`, { minX: 209, minY: 258, maxX: 375, maxY: 258 + height }, 10, 0.1);
        return { ...e, occurrences: [{ ...e.occurrences[0]!, page, clip: { paths: [[outline]], ctm: [1, 0, 0, 1, 0, 0], coverage: 0.8 } }] };
      };
      const pages = [1, 2, 3, 4, 5, 6, 7, 8];
      const book = pages.map((page) => windowOn(page, page % 2 === 0 ? 291 : 289.8));
      const results = classifyImages(book, pageBoxMap(pages), new Map(), { hideTinyImages: false });
      for (const e of book) expect(reasonOf(results, e).reason).toBe('Z32-window-of-book-design');
      // On fewer pages it is a picture.
      const few = classifyImages(book.slice(0, 7), pageBoxMap(pages), new Map(), { hideTinyImages: false });
      expect(few.some((c) => c.reason === 'Z32-window-of-book-design')).toBe(false);
    });

    it('paper clips laid over the edges of photos on several pages are fasteners, not parts of the photos', () => {
      const onPage = (e: ImageEntry, page: number): ImageEntry => ({ ...e, objId: `${e.objId}-${page}`, occurrences: e.occurrences.map((o) => ({ ...o, page })) });
      const photo = at('photo', { minX: 63, minY: 29, maxX: 307, maxY: 252 }, 8, 0.11);
      const clip = at('clip', { minX: 29, minY: 213, maxX: 118, maxY: 253 }, 12, 0.0073);
      const book = [1, 2, 3].flatMap((page) => [onPage(photo, page), onPage(clip, page)]);
      const results = classifyImages(book, pageBoxMap([1, 2, 3]), new Map(), { hideTinyImages: false });
      for (const e of book.filter((e) => e.objId!.startsWith('clip'))) expect(reasonOf(results, e).reason).toBe('Z31-fastener-over-picture-edge');
      for (const e of book.filter((e) => e.objId!.startsWith('photo'))) expect(reasonOf(results, e).classification).toBe('content');
      // Once or twice in a book (a crest over the title of a map), such a picture is a picture of the page.
      const twice = classifyImages(book.slice(0, 4), pageBoxMap([1, 2, 3]), new Map(), { hideTinyImages: false });
      expect(twice.some((c) => c.reason === 'Z31-fastener-over-picture-edge')).toBe(false);
    });

    it('a strip of tape laid askew over the edge of a photo laid askew is hidden, the photo is not', () => {
      // On an inner page (on the first, the lettering over a cover is looked for first).
      const page5 = (e: ImageEntry): ImageEntry => ({ ...e, occurrences: e.occurrences.map((o) => ({ ...o, page: 5 })) });
      const turned = (e: ImageEntry): ImageEntry => page5({ ...e, occurrences: e.occurrences.map((o) => ({ ...o, placement: { rotated: true } })) });
      const classifyAll = (entries: ImageEntry[], hideTinyImages = true) => classifyImages(entries, pageBoxMap([5]), new Map(), { hideTinyImages });
      const photo = turned({ ...at('photo', { minX: 143, minY: 274, maxX: 495, maxY: 548 }, 122, 0.199), intrinsicWidth: 674, intrinsicHeight: 505 });
      const tape = turned({ ...at('tape', { minX: 85, minY: 470, maxX: 235, maxY: 583 }, 140, 0.035), intrinsicWidth: 288, intrinsicHeight: 100 });
      const results = classifyAll([photo, tape], false);
      expect(reasonOf(results, tape).reason).toBe('Z35-tape-over-picture-corner');
      expect(reasonOf(results, photo).classification).not.toBe('decoration');
      // An upright strip, or one lying wholly on the photo (a caption), is no tape over its edge.
      const upright = page5({ ...at('upright', { minX: 85, minY: 470, maxX: 235, maxY: 583 }, 140, 0.035), intrinsicWidth: 288, intrinsicHeight: 100 });
      expect(reasonOf(classifyAll([photo, upright], false), upright).reason).not.toBe('Z35-tape-over-picture-corner');
      const onIt = turned({ ...at('onIt', { minX: 200, minY: 300, maxX: 350, maxY: 340 }, 140, 0.012), intrinsicWidth: 288, intrinsicHeight: 80 });
      expect(reasonOf(classifyAll([photo, onIt], false), onIt).reason).not.toBe('Z35-tape-over-picture-corner');
    });

    it('a strip of tape stored upside down over the edge of a photo turned steeply is hidden: it lies on the photo, not on its box', () => {
      // The photo turned by 43°: the strip across its top edge lies nearly all within the upright box round it, half on the photo itself.
      const placed = (e: ImageEntry, ctm: number[], placement: { rotated: true; quarterTurns?: 2 }): ImageEntry => ({ ...e, occurrences: e.occurrences.map((o) => ({ ...o, page: 5, ctm, placement })) });
      const photo = placed({ ...at('photo', { minX: 62, minY: 67, maxX: 548, maxY: 542 }, 75, 0.477), intrinsicWidth: 872, intrinsicHeight: 490 }, [319.9, -295.7, 166.2, 179.8, 62.4, 362.7], { rotated: true });
      const tape = placed({ ...at('tape', { minX: 163, minY: 505, maxX: 309, maxY: 546 }, 93, 0.012), intrinsicWidth: 288, intrinsicHeight: 70 }, [-143.4, 6.9, -1.7, -34.6, 308.5, 539.1], { rotated: true, quarterTurns: 2 });
      const results = classifyImages([photo, tape], pageBoxMap([5]), new Map(), { hideTinyImages: false });
      expect(reasonOf(results, tape).reason).toBe('Z35-tape-over-picture-corner');
      expect(reasonOf(results, photo).classification).not.toBe('decoration');
    });

    it('a translucent splash under a picture painted on it is its ground, not a picture joining it to the next one', () => {
      // Three weapons, each on a yellow splash at 20%; the middle splash, too large for the halftone rule, reaches the third weapon.
      const splash = { ...at('splash', { minX: 237, minY: 287, maxX: 409, maxY: 470 }, 866, 0.065, 0.2), maxOpacity: 0.2, intrinsicWidth: 247, intrinsicHeight: 183 };
      const holder = entry({ objId: 'splash-mask', maskEvidence: 'group', masksImageObjId: 'splash' });
      const weapon = { ...at('weapon', { minX: 219, minY: 325, maxX: 374, maxY: 421 }, 891, 0.031), intrinsicWidth: 259, intrinsicHeight: 161 };
      const next = { ...at('next', { minX: 381, minY: 332, maxX: 537, maxY: 418 }, 995, 0.028), intrinsicWidth: 260, intrinsicHeight: 144 };
      const results = classifyAll([splash, holder, weapon, next], false);
      expect(reasonOf(results, splash).reason).toBe('Z34-translucent-ground-under-picture');
      expect(reasonOf(results, weapon).classification).not.toBe('decoration');
      // Without a picture painted over it, a translucent crest is judged as before.
      expect(reasonOf(classifyAll([splash, holder], false), splash).reason).not.toBe('Z34-translucent-ground-under-picture');
    });

    it('a small picture wholly on a larger one (an inset), one painted under it, or a large one over its edge is no fastener', () => {
      const photo = at('photo', { minX: 63, minY: 29, maxX: 307, maxY: 252 }, 8, 0.11);
      const inset = at('inset', { minX: 100, minY: 100, maxX: 180, maxY: 140 }, 12, 0.0066);
      expect(reasonOf(classifyAll([photo, inset], false), inset).reason).not.toBe('Z31-fastener-over-picture-edge');
      const under = at('under', { minX: 29, minY: 213, maxX: 118, maxY: 253 }, 2, 0.0073);
      expect(reasonOf(classifyAll([photo, under], false), under).reason).not.toBe('Z31-fastener-over-picture-edge');
      const large = at('large', { minX: 200, minY: 150, maxX: 400, maxY: 300 }, 12, 0.062);
      expect(reasonOf(classifyAll([photo, large], false), large).reason).not.toBe('Z31-fastener-over-picture-edge');
    });

    it('the bottom of a stack (covered 75% or more by a later opaque masked picture) is decoration', () => {
      const bottom = at('bottom', { minX: 54, minY: 25, maxX: 558, maxY: 347 }, 3, 0.33);
      const top = at('top', { minX: 61, minY: 35, maxX: 578, maxY: 354 }, 8, 0.34);
      const holder = entry({ objId: 'holder', maskEvidence: 'group', masksImageObjId: 'top' });
      const results = classifyAll([bottom, top, holder], false);
      expect(reasonOf(results, bottom).reason).toBe('Z17-covered-by-later-picture');
      expect(reasonOf(results, top).classification).toBe('content');
    });

    it('a tilted print is hidden when the later print covers the part its mask lets through, though not its whole box', () => {
      const back = at('back', { minX: -1, minY: 124, maxX: 577, maxY: 621 }, 3, 0.59);
      const backMask = entry({ objId: 'backMask', maskEvidence: 'group', masksImageObjId: 'back', occurrences: [{ page: 1, bbox: { minX: 23, minY: 150, maxX: 567, maxY: 588 }, index: 2 }] });
      const front = at('front', { minX: 45, minY: 172, maxX: 530, maxY: 551 }, 8, 0.38);
      const frontMask = entry({ objId: 'frontMask', maskEvidence: 'group', masksImageObjId: 'front', occurrences: [{ page: 1, bbox: { minX: 33, minY: 153, maxX: 555, maxY: 562 }, index: 7 }] });
      const results = classifyAll([back, backMask, front, frontMask], false);
      expect(reasonOf(results, back).reason).toBe('Z17-covered-by-later-picture');
      expect(reasonOf(results, front).classification).toBe('content');
    });

    it('a page-filling undecided picture under a content picture is the page background; on the first page (the cover) it is not', () => {
      const photo = at('photo', { minX: 143, minY: 274, maxX: 495, maxY: 548 }, 8, 0.2);
      const photoAt = (page: number): ImageEntry => ({ ...photo, occurrences: [{ ...photo.occurrences[0]!, page }] });
      const backgroundAt = (page: number): ImageEntry => ({ ...at('bg', { minX: -6, minY: -6, maxX: 618, maxY: 798 }, 3, 1.005), occurrences: [{ page, bbox: { minX: -6, minY: -6, maxX: 618, maxY: 798 }, index: 3 }] });
      const classifyOnPage = (page: number): ReturnType<typeof classifyImages> => classifyImages([backgroundAt(page), photoAt(page)], pageBoxMap([1, 6]), new Map(), { hideTinyImages: false });
      const background6 = classifyOnPage(6)[0]!;
      const background1 = classifyOnPage(1)[0]!;
      expect(background6.reason).toBe('Z22-page-background-under-content');
      expect(background1.reason).not.toBe('Z22-page-background-under-content');
    });

    it("a page-filling raster that is the book's paper embedded once more is the page background, except on a sheet built of pieces", () => {
      const FULL: Rect = { minX: 0, minY: 0, maxX: 612, maxY: 792 };
      const paperPrint = Array.from({ length: 64 }, (_, i) => 200 + (i % 8));
      const paper = entry({ objId: 'paper', intrinsicWidth: 1750, intrinsicHeight: 2481, maxRelativeArea: 1, contentFingerprint: paperPrint, pageRefs: [4, 16], occurrences: [4, 16].map((page) => ({ page, bbox: FULL, index: 1 })) });
      const fullAt = (objId: string, page: number, fingerprint: number[]): ImageEntry => entry({ objId, intrinsicWidth: 1750, intrinsicHeight: 2481, maxRelativeArea: 1, contentFingerprint: fingerprint, pageRefs: [page], occurrences: [{ page, bbox: FULL, index: 1 }] });
      const piece = (objId: string, page: number, i: number): ImageEntry => entry({ objId, maxRelativeArea: 0.07, pageRefs: [page], occurrences: [{ page, bbox: { minX: 40 * i, minY: 100, maxX: 40 * i + 30, maxY: 300 }, index: 10 + i }] });
      const titlePage = fullAt('title', 2, paperPrint.map((v) => v + 1));
      const logo = piece('logo', 2, 1);
      const painting = fullAt('painting', 3, paperPrint.map((v, i) => (i % 2 === 0 ? v - 120 : v)));
      const sheet = fullAt('sheet', 34, paperPrint);
      const sheetPieces = Array.from({ length: 8 }, (_, i) => piece(`box${i}`, 34, i));
      const results = classifyImages([paper, titlePage, logo, painting, sheet, ...sheetPieces], pageBoxMap([2, 3, 4, 16, 34]), new Map(), { hideTinyImages: true });
      expect(reasonOf(results, titlePage).reason).toBe('Z22-page-background-under-content');
      expect(reasonOf(results, painting).classification).not.toBe('decoration');
      expect(reasonOf(results, sheet).classification).not.toBe('decoration');
    });

    it('a picture painted over another that is neither masked nor page-sized (a vignette, a cut-out) does not hide it', () => {
      const illustration = at('illustration', { minX: 309, minY: 55, maxX: 533, maxY: 403 }, 3, 0.16);
      const vignette = at('vignette', { minX: 309, minY: 55, maxX: 533, maxY: 431 }, 8, 0.174);
      expect(reasonOf(classifyAll([illustration, vignette], false), illustration).classification).toBe('content');
    });

    it('a picture much larger than the one it covers hides it even when it is neither masked nor page-sized (a strip behind a figure)', () => {
      const strip = at('strip', { minX: 158, minY: 514, maxX: 446, maxY: 650 }, 3, 0.08);
      const figure = at('figure', { minX: 191, minY: 22, maxX: 452, maxY: 640 }, 8, 0.333);
      expect(reasonOf(classifyAll([strip, figure], false), strip).reason).toBe('Z17-covered-by-later-picture');
    });

    it('a later page-sized picture painted with a blend mode (a texture laid over a map) does not hide what lies under it', () => {
      const map = at('map', { minX: 0, minY: 35, maxX: 596, maxY: 791 }, 3, 0.9);
      const texture = entry({ objId: 'texture', maxRelativeArea: 0.93, occurrences: [{ page: 1, bbox: { minX: 0, minY: 34, maxX: 596, maxY: 812 }, index: 8, blended: true }] });
      expect(reasonOf(classifyAll([map, texture], false), map).reason).not.toBe('Z17-covered-by-later-picture');
    });

    it('a later page-sized picture hides what lies under it', () => {
      const small = at('small', { minX: 100, minY: 100, maxX: 300, maxY: 300 }, 3, 0.1);
      const page = at('page', { minX: 0, minY: 0, maxX: 612, maxY: 792 }, 8, 1);
      expect(reasonOf(classifyAll([small, page], false), small).reason).toBe('Z17-covered-by-later-picture');
    });

    it('a picture only partly covered (68%) stays', () => {
      const under = at('under', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 3, 0.3);
      const over = at('over', { minX: 32, minY: 0, maxX: 200, maxY: 100 }, 8, 0.3);
      expect(reasonOf(classifyAll([under, over], false), under).classification).not.toBe('decoration');
    });

    it('a picture covered by one painted EARLIER, or by a translucent one, stays', () => {
      const a = at('a', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 8, 0.3);
      const earlier = at('earlier', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 3, 0.3);
      expect(reasonOf(classifyAll([a, earlier], false), a).classification).not.toBe('decoration');
      const glass = at('glass', { minX: 0, minY: 0, maxX: 100, maxY: 100 }, 9, 0.3, 0.3);
      expect(reasonOf(classifyAll([a, glass], false), a).classification).not.toBe('decoration');
    });
  });

  const BLEED_BBOX = { minX: -20, minY: -20, maxX: 630, maxY: 800 };

  it('a bleeding image painted translucent everywhere (a watermark) -> decoration', () => {
    const e = entry({ maxRelativeArea: 0.5, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 0, opacity: 0.1 }], maxOpacity: 0.1 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z12-bleeding-translucent-overlay');
  });

  it('a big bleeding image painted at 40% (a panel of the layout, as wide as a map) is left for the extraction to judge', () => {
    const e = entry({ maxRelativeArea: 0.7, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 0, opacity: 0.4 }], maxOpacity: 0.4 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z12-bleeding-translucent-panel');
  });

  it('a small bleeding image painted at 40% stays a translucent overlay (decoration)', () => {
    const e = entry({ maxRelativeArea: 0.2, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 0, opacity: 0.4 }], maxOpacity: 0.4 });
    expect(classifyImages([e], pageBoxMap([1]))[0]!.reason).toBe('Z12-bleeding-translucent-overlay');
  });

  it('a bleeding image that is opaque somewhere (no maxOpacity) stays undecided', () => {
    const e = entry({ maxRelativeArea: 0.5, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 0 }] });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z12-bleeding-no-center-text-evidence');
  });

  it('a bleeding image that is only mildly translucent (above the watermark range) stays undecided', () => {
    const e = entry({ maxRelativeArea: 0.5, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 0, opacity: 0.9 }], maxOpacity: 0.9 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.reason).toBe('Z12-bleeding-no-center-text-evidence');
  });

  it('a bleeding image that another image cuts out through a mask -> decoration (a paper scrap or stain)', () => {
    const holder = entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: 'img1' });
    const target = entry({ maxRelativeArea: 0.2, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 1 }] });
    const result = classifyImages([holder, target], pageBoxMap([1])).find((c) => c.entry === target)!;
    expect(result.classification).toBe('decoration');
    expect(result.reason).toBe('Z12-bleeding-masked-cutout');
  });

  it('a bleeding image that a mask cuts out and that fills a third to seven tenths of the page is an illustration, left undecided; a page-sized one stays a background', () => {
    const holder = entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: 'img1' });
    const target = entry({ maxRelativeArea: 0.4, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 1 }] });
    const result = classifyImages([holder, target], pageBoxMap([1])).find((c) => c.entry === target)!;
    expect(result.classification).toBe('undecided');
    expect(result.reason).toBe('Z12-bleeding-masked-large-picture');
    const pageSized = entry({ objId: 'img2', maxRelativeArea: 1.0, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 2 }] });
    const holder2 = entry({ objId: 'mask2', maskEvidence: 'group', masksImageObjId: 'img2' });
    expect(classifyImages([holder2, pageSized], pageBoxMap([1])).find((c) => c.entry === pageSized)!.reason).toBe('Z12-bleeding-masked-cutout');
  });

  it('a masked layer offered only as a possibility is hidden by a judged picture that is as large and painted over most of it (a misty margin under a map)', () => {
    const mist = entry({ objId: 'mist', maxRelativeArea: 0.405, occurrences: [{ page: 1, bbox: { minX: -3, minY: 140, maxX: 318, maxY: 755 }, index: 140 }] });
    const mistMask = entry({ objId: 'mistMask', maskEvidence: 'group', masksImageObjId: 'mist' });
    const map = entry({ objId: 'map', maxRelativeArea: 0.66, occurrences: [{ page: 1, bbox: { minX: 60, minY: 59, maxX: 535, maxY: 757 }, index: 359 }] });
    const result = classifyImages([mistMask, mist, map], pageBoxMap([1])).find((c) => c.entry === mist)!;
    expect(result.reason).toBe('Z17-covered-by-later-picture');
    const smallMap = entry({ objId: 'smallMap', maxRelativeArea: 0.3, occurrences: [{ page: 1, bbox: { minX: 60, minY: 59, maxX: 535, maxY: 757 }, index: 359 }] });
    expect(classifyImages([mistMask, mist, smallMap], pageBoxMap([1])).find((c) => c.entry === mist)!.reason).toBe('Z12-bleeding-masked-large-picture');
  });

  it('a pinned photo under another pinned photo that is only offered as a possibility (a stack of prints) is hidden; not when the one over it is blended', () => {
    const frame = { paths: [[[0, 0, 612, 0, 612, 792, 0, 792]]] } as unknown as NonNullable<ImageEntry['occurrences'][number]['clip']>;
    const back = entry({ objId: 'back', maxRelativeArea: 0.22, occurrences: [{ page: 1, bbox: { minX: 68, minY: 28, maxX: 365, maxY: 396 }, index: 207, clip: frame, placement: { rotated: true } }] });
    const backMask = entry({ objId: 'backMask', maskEvidence: 'group', masksImageObjId: 'back', occurrences: [{ page: 1, bbox: { minX: 60, minY: 25, maxX: 573, maxY: 405 }, index: 186 }] });
    const front = entry({ objId: 'front', maxRelativeArea: 0.6, occurrences: [{ page: 1, bbox: { minX: 85, minY: -7, maxX: 577, maxY: 588 }, index: 252, clip: frame, placement: { rotated: true } }] });
    const frontMask = entry({ objId: 'frontMask', maskEvidence: 'group', masksImageObjId: 'front', occurrences: [{ page: 1, bbox: { minX: 75, minY: 32, maxX: 587, maxY: 409 }, index: 231 }] });
    const results = classifyImages([backMask, back, frontMask, front], pageBoxMap([1]));
    expect(results.find((c) => c.entry === back)!.reason).toBe('Z17-covered-by-later-picture');
    expect(results.find((c) => c.entry === front)!.reason).toBe('Z12-bleeding-masked-large-picture');
    const blendedFront = { ...front, occurrences: [{ ...front.occurrences[0]!, blended: true as const }] };
    expect(classifyImages([backMask, back, frontMask, blendedFront], pageBoxMap([1])).find((c) => c.entry === back)!.reason).not.toBe('Z17-covered-by-later-picture');
  });

  it('a large masked picture painted at exactly the place of another picture (the same illustration drawn raw and again cut out) is not offered a second time', () => {
    const raw = entry({ objId: 'raw', maxRelativeArea: 0.4, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 1 }] });
    const holder = entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: 'copy' });
    const copy = entry({ objId: 'copy', maxRelativeArea: 0.4, occurrences: [{ page: 1, bbox: BLEED_BBOX, index: 3 }] });
    const results = classifyImages([raw, holder, copy], pageBoxMap([1]));
    expect(results.find((c) => c.entry === raw)!.classification).toBe('undecided');
    expect(results.find((c) => c.entry === copy)!.reason).toBe('Z12-bleeding-masked-cutout');
  });

  it('maxBleedOverhangPt: how far an occurrence reaches past the page, 0 when it does not', () => {
    const inside = entry({ occurrences: [{ page: 1, bbox: { minX: 10, minY: 10, maxX: 100, maxY: 100 }, index: 0 }] });
    const over = entry({ occurrences: [{ page: 1, bbox: { minX: -2.5, minY: 10, maxX: 615, maxY: 100 }, index: 0 }] });
    expect(maxBleedOverhangPt(inside, pageBoxMap([1]))).toBe(0);
    expect(maxBleedOverhangPt(over, pageBoxMap([1]))).toBeCloseTo(3);
  });

  describe('strips: tape, stamps and slivers at the page edge', () => {
    const maskHolder = (target: string): ImageEntry => entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: target });
    const classifyOne = (e: ImageEntry, masked = false): ReturnType<typeof classifyImages>[number] => classifyImages(masked ? [maskHolder(e.objId!), e] : [e], pageBoxMap([1])).find((c) => c.entry === e)!;

    it('a masked raster at aspect 7.8 (a strip of tape, whose tilted box is 9% of the page) is decoration', () => {
      const tape = entry({ objId: 'tape', maxRelativeArea: 0.089, intrinsicWidth: 537, intrinsicHeight: 69, occurrences: [{ page: 1, bbox: { minX: 350, minY: 112, maxX: 591, maxY: 292 }, index: 5 }] });
      expect(classifyOne(tape, true).reason).toBe('Z23-masked-strip');
    });

    it('a masked picture that is not that narrow is not a strip', () => {
      const photo = entry({ objId: 'photo', maxRelativeArea: 0.09, intrinsicWidth: 400, intrinsicHeight: 300, occurrences: [{ page: 1, bbox: { minX: 350, minY: 112, maxX: 500, maxY: 220 }, index: 5 }] });
      expect(classifyOne(photo, true).reason).not.toBe('Z23-masked-strip');
    });

    it('a stamp (a masked raster at 30% opacity, aspect 5) is decoration; an emblem at the same opacity (aspect 1.07) is not', () => {
      const stamp = { ...entry({ objId: 'stamp', maxRelativeArea: 0.031, intrinsicWidth: 469, intrinsicHeight: 94, occurrences: [{ page: 1, bbox: { minX: 214, minY: 91, maxX: 451, maxY: 154 }, index: 5 }] }), maxOpacity: 0.3 };
      expect(classifyOne(stamp, true).reason).toBe('Z25-translucent-masked-strip');
      const emblem = { ...entry({ objId: 'emblem', maxRelativeArea: 0.027, intrinsicWidth: 203, intrinsicHeight: 218, occurrences: [{ page: 1, bbox: { minX: 52, minY: 319, maxX: 164, maxY: 437 }, index: 5 }] }), maxOpacity: 0.3 };
      expect(classifyOne(emblem, true).reason).not.toBe('Z25-translucent-masked-strip');
    });

    it('a narrow sliver that bleeds off the page (the visible end of a document sheet) is decoration; a wide picture that bleeds is not', () => {
      const sliver = entry({ objId: 'sliver', maxRelativeArea: 0.092, intrinsicWidth: 162, intrinsicHeight: 880, occurrences: [{ page: 1, bbox: { minX: -21, minY: -5, maxX: 80, maxY: 438 }, index: 5 }] });
      expect(classifyOne(sliver).reason).toBe('Z24-small-bleeding-strip');
      const wide = entry({ objId: 'wide', maxRelativeArea: 0.09, intrinsicWidth: 600, intrinsicHeight: 500, occurrences: [{ page: 1, bbox: { minX: -21, minY: -5, maxX: 150, maxY: 150 }, index: 5 }] });
      expect(classifyOne(wide).reason).not.toBe('Z24-small-bleeding-strip');
    });
  });

  describe('small translucent masked rasters (halftone layers, chapter banners)', () => {
    const maskHolder = (target: string) => entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: target });
    const halftone = (overrides: Partial<ImageEntry>) => ({ ...entry({ objId: 'banner1', maxRelativeArea: 0.042, intrinsicWidth: 80, intrinsicHeight: 157 }), maxOpacity: 0.2, ...overrides });
    const classifyOne = (e: ImageEntry, masked = true) => classifyImages(masked ? [maskHolder(e.objId!), e] : [e], pageBoxMap([1])).find((c) => c.entry === e)!;

    it('a masked raster painted at 20% opacity covering 4% of the page is decoration, whatever its aspect (80x157 px, aspect 1.96)', () => {
      const result = classifyOne(halftone({}));
      expect(result.classification).toBe('decoration');
      expect(result.reason).toBe('Z20-small-translucent-masked-raster');
    });

    it('a watermark crest of 8% of the page is not hit', () => {
      expect(classifyOne(halftone({ maxRelativeArea: 0.083 })).reason).not.toBe('Z20-small-translucent-masked-raster');
    });

    it('an emblem painted at 30% opacity is not hit', () => {
      expect(classifyOne(halftone({ maxOpacity: 0.3, intrinsicWidth: 203, intrinsicHeight: 218, maxRelativeArea: 0.027 })).reason).not.toBe('Z20-small-translucent-masked-raster');
    });

    it('an opaque raster of the same size, an unmasked one and one that is long are not hit', () => {
      expect(classifyOne({ ...halftone({}), maxOpacity: undefined }).reason).not.toBe('Z20-small-translucent-masked-raster');
      expect(classifyOne(halftone({}), false).reason).not.toBe('Z20-small-translucent-masked-raster');
      expect(classifyOne(halftone({ intrinsicWidth: 600, intrinsicHeight: 300 })).reason).not.toBe('Z20-small-translucent-masked-raster');
    });
  });

  describe('small masked strips (adhesive tape, paper scraps)', () => {
    const maskHolder = (target: string) => entry({ objId: 'mask1', maskEvidence: 'group', masksImageObjId: target });
    const strip = (overrides: Partial<ImageEntry>) => entry({ objId: 'tape1', maxRelativeArea: 0.018, intrinsicWidth: 219, intrinsicHeight: 77, ...overrides });
    const classifyStrip = (e: ImageEntry, masked = true) => classifyImages(masked ? [maskHolder(e.objId!), e] : [e], pageBoxMap([1])).find((c) => c.entry === e)!;

    it('a masked, elongated, small raster -> decoration', () => {
      const result = classifyStrip(strip({}));
      expect(result.classification).toBe('decoration');
      expect(result.reason).toBe('Z15-small-masked-raster');
    });

    it('a square-ish masked emblem is not hit (the aspect gate)', () => {
      expect(classifyStrip(strip({ intrinsicWidth: 203, intrinsicHeight: 218, maxRelativeArea: 0.027 })).reason).toBe('Z1-no-strong-signal');
    });

    it('a masked raster longer than the size limit is not hit', () => {
      expect(classifyStrip(strip({ intrinsicWidth: 472, intrinsicHeight: 105 })).reason).not.toBe('Z15-small-masked-raster');
    });

    it('an unmasked strip is not hit', () => {
      expect(classifyStrip(strip({}), false).reason).not.toBe('Z15-small-masked-raster');
    });

    it('a strip covering 4% of the page is not hit', () => {
      expect(classifyStrip(strip({ maxRelativeArea: 0.04 })).reason).not.toBe('Z15-small-masked-raster');
    });

    it('an unknown intrinsic size is not hit', () => {
      expect(classifyStrip(strip({ intrinsicWidth: null, intrinsicHeight: null })).reason).toBe('Z1-no-strong-signal');
    });
  });

  it('maskEvidence=geometry (weak evidence) with no other signals -> undecided, doesn\'t decide on its own', () => {
    const e = entry({ maskEvidence: 'geometry', maxRelativeArea: 0.02 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z1-weak-geometry-mask-evidence');
  });

  it('maskEvidence=geometry CONTRADICTING a large area, but a SMALL absolute bbox -> undecided (conflicting signals, don\'t guess)', () => {
    // The default bbox from the `entry()` helper is 100x100pt — below LARGE_ABSOLUTE_SIZE_PT (300pt),
    // so the overriding rule Z2 should NOT kick in here.
    const e = entry({ maskEvidence: 'geometry', maxRelativeArea: 0.5 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z1-conflicting-geometry-mask-vs-large-area');
  });

  it('maskEvidence=geometry, but a LARGE RELATIVE area and a LARGE ABSOLUTE bbox -> content (strong signals override weak evidence)', () => {
    const e = entry({
      maskEvidence: 'geometry',
      maxRelativeArea: 0.5,
      occurrences: [{ page: 1, bbox: { minX: 0, minY: 0, maxX: 400, maxY: 500 }, index: 0 }],
    });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z2-strong-content-overrides-weak-geometry-evidence');
  });

  it('no mask evidence + a moderate area (>=10%, <40%) -> content, not undecided', () => {
    const e = entry({ maskEvidence: null, maxRelativeArea: 0.15 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z2-moderate-area-no-mask-evidence');
  });

  it('no mask evidence, but the area BELOW the moderate threshold (<10%) -> still undecided', () => {
    const e = entry({ maskEvidence: null, maxRelativeArea: 0.05 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z1-no-strong-signal');
  });

  it('no strong signal at all -> undecided', () => {
    const e = entry({ maxRelativeArea: 0.01 });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z1-no-strong-signal');
  });

  it('a narrow divider strip (aspect ratio >=6:1, a small area) -> undecided, NOT decoration (it must go through the review)', () => {
    // A real case: a tentacle motif under a heading, p. 7 of a quick-start PDF (962x84pt).
    const e = entry({
      maxRelativeArea: 0.044,
      occurrences: [{ page: 1, bbox: { minX: 60, minY: 654, maxX: 542, maxY: 697 }, index: 0 }], // 482x43pt ~= 11,2:1
    });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z13-extreme-aspect-ratio-undecided');
  });

  it('an extreme aspect ratio, but BELOW the threshold (5:1) -> doesn\'t fall into the divider-strip rule', () => {
    const e = entry({
      maxRelativeArea: 0.044,
      occurrences: [{ page: 1, bbox: { minX: 0, minY: 0, maxX: 250, maxY: 50 }, index: 0 }], // 5:1
    });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.reason).not.toBe('Z13-extreme-aspect-ratio-undecided');
  });

  it('an extreme aspect ratio, but a LARGE relative area -> content still wins (doesn\'t override a strong signal)', () => {
    const e = entry({
      maxRelativeArea: 0.5,
      occurrences: [{ page: 1, bbox: { minX: 0, minY: 300, maxX: 612, maxY: 400 }, index: 0 }], // a wide banner, but a large % of the page
    });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z1-large-relative-area');
  });

  it('an inline entry (objId=null) counts pages by its OWN pageRefs, not by correlation', () => {
    const e = entry({ objId: null, pageRefs: [1] });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).not.toBe('decoration');
  });

  it('determinism: two calls with the same data give an identical result', () => {
    const entries = [
      entry({ objId: 'a', maskEvidence: 'group' }),
      entry({ objId: 'b', pageRefs: [1, 2] }),
      entry({ objId: 'c', maxRelativeArea: 0.5 }),
    ];
    const r1 = classifyImages(entries, pageBoxMap([1, 2]));
    const r2 = classifyImages(entries, pageBoxMap([1, 2]));
    expect(JSON.stringify(r1)).toBe(JSON.stringify(r2));
  });
});

describe('classifyImages — a page that is a document (its own paper in a book of one background)', () => {
  const PAGES = [1, 2, 3, 4, 5, 6];
  const FULL = { minX: -2, minY: -2, maxX: 614, maxY: 794 };
  // The book's paper: one raster under every page.
  const background = entry({ objId: 'bg', occurrences: PAGES.map((page) => ({ page, bbox: FULL, index: 0 })), pageRefs: PAGES, maxRelativeArea: 1.02 });
  // Page 6 has its own page-sized paper, written over (a letter).
  const letter = entry({ objId: 'letter', occurrences: [{ page: 6, bbox: FULL, index: 1 }], pageRefs: [6], maxRelativeArea: 1.02 });
  const body = new Map([[6, [{ minX: 40, minY: 40, maxX: 570, maxY: 750 }]]]);
  const words = new Map([[6, Array.from({ length: 40 }, (_, i) => ({ minX: 40, minY: 60 + i * 17, maxX: 570, maxY: 70 + i * 17 }))]]);

  it('the page\'s own written-over paper -> undecided as a document', () => {
    const results = classifyImages([background, letter], pageBoxMap(PAGES), body, { wordBoxesByPage: words });
    expect(results.find((r) => r.entry.objId === 'letter')!.reason).toBe('Z1-full-page-document');
    expect(results.find((r) => r.entry.objId === 'bg')!.classification).toBe('decoration');
  });

  it('without a common background (every page its own), a written-over page raster stays the page\'s background', () => {
    const [result] = classifyImages([letter], pageBoxMap(PAGES), body, { wordBoxesByPage: words });
    expect(result!.reason).toBe('Z1-full-bleed-background');
  });

  it('the page\'s own paper with little text on it (a title over art) is not a document', () => {
    const fewWords = new Map([[6, [{ minX: 200, minY: 700, maxX: 400, maxY: 730 }]]]);
    const results = classifyImages([background, letter], pageBoxMap(PAGES), body, { wordBoxesByPage: fewWords });
    expect(results.find((r) => r.entry.objId === 'letter')!.reason).not.toBe('Z1-full-page-document');
  });
});

describe('classifyImages — body text coverage', () => {
  it('an image entirely covered by a body block (a textured background with paragraphs) -> decoration, despite a moderate area', () => {
    // A case left undecided by pixel statistics (stddev/chroma/gradient don't tell a textured
    // background from a real illustration). The same bbox as the default from the `entry()` helper.
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const bodyBoxes = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z9-high-body-text-coverage');
  });

  it('an image with only a narrow caption on it (low coverage) -> NOT decoration through this signal', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    // A caption — a narrow strip at the bottom of the image bbox, covering <15% of its area.
    const bodyBoxes = new Map([[1, [{ minX: 100, minY: 195, maxX: 200, maxY: 200 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.reason).not.toBe('Z9-high-body-text-coverage');
    expect(result!.classification).toBe('content'); // falls back to Z2-moderate-area-no-mask-evidence
  });

  it('[text wrapping around a portrait] the blocks cover the picture but no word lies on its middle -> undecided, not a backdrop', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const bodyBoxes = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
    // The words of the column stop short beside the picture, on both sides.
    const words = new Map([[1, [{ minX: 90, minY: 150, maxX: 99, maxY: 160 }, { minX: 201, minY: 150, maxX: 210, maxY: 160 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes, { wordBoxesByPage: words });
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z9-text-wraps-around-picture');
  });

  it('[text wrapping around a portrait] words over the middle of the picture keep it a backdrop under text', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const bodyBoxes = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
    const words = new Map([[1, [{ minX: 110, minY: 140, maxX: 190, maxY: 150 }, { minX: 110, minY: 155, maxX: 190, maxY: 165 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes, { wordBoxesByPage: words });
    expect(result!.reason).toBe('Z9-high-body-text-coverage');
  });

  it('no body blocks on this page -> the signal is inactive (0 coverage)', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const [result] = classifyImages([e], pageBoxMap([1]), new Map());
    expect(result!.reason).not.toBe('Z9-high-body-text-coverage');
  });

  it('the default parameter (no third argument) keeps the behavior from before this signal', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('content');
    expect(result!.reason).toBe('Z2-moderate-area-no-mask-evidence');
  });

  it('a high text coverage overrides even a large relative area (>=0.4)', () => {
    const e = entry({ maxRelativeArea: 0.9, maskEvidence: null });
    const bodyBoxes = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z9-high-body-text-coverage');
  });

  it('[a manual check, false positive] an image of a LARGE absolute size (>=300pt) is NOT demoted despite a high AGGREGATE coverage — text at the EDGE (a clean center) is a real illustration, not a background', () => {
    const e = entry({
      maxRelativeArea: 0.22,
      maskEvidence: null,
      occurrences: [{ page: 1, bbox: { minX: 0, minY: 0, maxX: 100, maxY: 350 }, index: 0 }], // the longer edge 350pt >= 300pt
    });
    // Two narrow strips AT THE EDGES (left/right), the center of the bbox clean — the geometry of a
    // real "text flows around a portrait" (not the earlier test, which had ONE block covering almost
    // the whole top of the image INCLUDING the center — that was in fact a case the check should
    // RIGHTLY catch, see the test below). AGGREGATE coverage is still high (30%, > the 0.15
    // threshold), but CENTRAL coverage is close to zero.
    const bodyBoxes = new Map([
      [1, [
        { minX: 0, minY: 0, maxX: 15, maxY: 350 },
        { minX: 85, minY: 0, maxX: 100, maxY: 350 },
      ]],
    ]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.reason).not.toBe('Z9-high-body-text-coverage');
    expect(result!.reason).not.toBe('Z10-high-center-text-coverage');
    expect(result!.classification).toBe('content');
  });

  it('an image of a LARGE absolute size with text IN THE MIDDLE (not at the edge) -> undecided, not content — this is a real background, which the old code (without the center check) wrongly let through', () => {
    const e = entry({
      maxRelativeArea: 0.22,
      maskEvidence: null,
      occurrences: [{ page: 1, bbox: { minX: 0, minY: 0, maxX: 100, maxY: 350 }, index: 0 }],
    });
    // The same bbox and the same AGGREGATE coverage (86%) as the earlier test, but this time the
    // text block actually REACHES the center of the bbox (the top 300 of 350pt, full width) —
    // exactly the "background with a paragraph IN THE MIDDLE" case from the comment at
    // `maxCenterTextCoverageRatio`.
    const bodyBoxes = new Map([[1, [{ minX: 0, minY: 0, maxX: 100, maxY: 300 }]]]);
    const [result] = classifyImages([e], pageBoxMap([1]), bodyBoxes);
    expect(result!.reason).toBe('Z10-high-center-text-coverage');
    expect(result!.classification).toBe('undecided');
  });
});

describe('classifyImages — confidence filled in and consistent with reason', () => {
  it('every classifyImages result has a confidence in [0,1] equal to confidenceForReason(reason)', () => {
    const entries = [
      entry({ maskEvidence: 'group' }),
      entry({ maxRelativeArea: 0.9, maskEvidence: null }),
      entry({ maxRelativeArea: 0.15, maskEvidence: null }),
      entry({ maxRelativeArea: 0.01, maskEvidence: null }),
    ];
    const results = classifyImages(entries, pageBoxMap([1]));
    for (const r of results) {
      expect(r.confidence).toBeGreaterThanOrEqual(0);
      expect(r.confidence).toBeLessThanOrEqual(1);
      expect(r.confidence).toBe(confidenceForReason(r.reason));
    }
  });

  it('hard mask evidence -> high confidence (>=0.9)', () => {
    const [result] = classifyImages([entry({ maskEvidence: 'opcode' })], pageBoxMap([1]));
    expect(result!.confidence).toBeGreaterThanOrEqual(0.9);
  });

  it('the only content case BELOW the 0.6 threshold: Z2-moderate-area-no-mask-evidence', () => {
    const e = entry({ maxRelativeArea: 0.15, maskEvidence: null });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.reason).toBe('Z2-moderate-area-no-mask-evidence');
    expect(result!.classification).toBe('content');
    expect(result!.confidence).toBeLessThan(0.6);
  });

  it('undecided (no strong signal) -> always below 0.6', () => {
    const e = entry({ maxRelativeArea: 0.01, maskEvidence: null });
    const [result] = classifyImages([e], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
    expect(result!.confidence).toBeLessThan(0.6);
  });

  it('confidenceForReason returns a default value for an unrecognized reason (safe for future rules)', () => {
    expect(confidenceForReason('some-future-rule-not-yet-mapped')).toBe(0.5);
  });
});

describe('classifyImages — a blended drawing that the page text wraps around', () => {
  const covered = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
  const drawing = (overrides: Partial<ImageEntry> = {}): ImageEntry =>
    entry({ maxRelativeArea: 0.05, occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0, blended: true }], ...overrides });

  it('is offered, not hidden, when the boxes of the text lie over it', () => {
    const [result] = classifyImages([drawing()], pageBoxMap([1]), covered);
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z9-text-beside-blended-picture');
  });

  it('stays decoration when it is tiny or translucent, and is offered by the rule of small pictures when it is not blended', () => {
    expect(classifyImages([drawing({ maxRelativeArea: 0.01 })], pageBoxMap([1]), covered)[0]!.reason).toBe('Z9-high-body-text-coverage');
    expect(classifyImages([drawing({ maxOpacity: 0.3 })], pageBoxMap([1]), covered)[0]!.reason).toBe('Z9-high-body-text-coverage');
    // A small picture that is not blended is offered for its pixels to be judged by the rule of small pictures under text.
    const plain = drawing({ occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }] });
    expect(classifyImages([plain], pageBoxMap([1]), covered)[0]!.reason).toBe('Z9-text-over-small-picture');
  });
});

describe('classifyImages — a flush picture of up to seven tenths of the page', () => {
  const tall = (area: number): ImageEntry => entry({ maxRelativeArea: area, occurrences: [{ page: 1, bbox: { minX: -1.5, minY: 25, maxX: 560, maxY: 594 }, index: 0 }] });
  const someText = new Map([[1, [{ minX: 100, minY: 400, maxX: 300, maxY: 594 }]]]); // about a third of its center

  it('is judged like a smaller flush picture: text over part of it does not make it a background', () => {
    const [result] = classifyImages([tall(0.65)], pageBoxMap([1]), someText);
    expect(result!.classification).toBe('undecided');
  });

  it('a picture of seven tenths or more is still taken for a background under such text', () => {
    expect(classifyImages([tall(0.75)], pageBoxMap([1]), new Map([[1, [{ minX: 0, minY: 25, maxX: 560, maxY: 594 }]]]))[0]!.reason).toBe('Z1-full-bleed-background');
  });
});

describe('classifyImages — a sheet of paper blended over the page', () => {
  const sheet = (maxOpacity: number | undefined): ImageEntry =>
    entry({
      maxRelativeArea: 0.5,
      maxOpacity,
      occurrences: [{ page: 1, bbox: { minX: -1.5, minY: -100, maxX: 560, maxY: 300 }, index: 0, blended: true }],
    });

  it('a large masked picture painted blended at partial opacity is a texture of the page, not an illustration', () => {
    const masked = { ...sheet(0.8), objId: 'paper' };
    const holder = entry({ objId: 'holder', maskEvidence: 'group', masksImageObjId: 'paper', maxRelativeArea: 0.5, occurrences: masked.occurrences });
    const [, result] = classifyImages([holder, masked], pageBoxMap([1]));
    expect(result!.classification).toBe('decoration');
  });

  it('the same picture painted opaque is still offered', () => {
    const masked = { ...sheet(undefined), objId: 'picture' };
    const holder = entry({ objId: 'holder', maskEvidence: 'group', masksImageObjId: 'picture', maxRelativeArea: 0.5, occurrences: masked.occurrences });
    const [, result] = classifyImages([holder, masked], pageBoxMap([1]));
    expect(result!.classification).toBe('undecided');
  });
});

describe('isBackdropShape', () => {
  const layer = (maxOpacity: number, maxRelativeArea: number, blended: boolean): ImageEntry =>
    entry({ maxOpacity, maxRelativeArea, occurrences: [{ page: 1, bbox: { minX: 0, minY: 0, maxX: 100, maxY: 100 }, index: 0, ...(blended ? { blended: true as const } : {}) }] });

  it('is a layer painted at up to a quarter, or a large blended layer at up to 35% (a panel multiplied behind a figure)', () => {
    expect(isBackdropShape(layer(0.2, 0.05, false))).toBe(true);
    expect(isBackdropShape(layer(0.3, 0.14, true))).toBe(true);
    expect(isBackdropShape(layer(0.3, 0.14, false))).toBe(false);
  });

  it('leaves a small blended picture at 30% (a faded sketch, a stain) and anything fainter than opaque-ish pictures alone', () => {
    expect(isBackdropShape(layer(0.3, 0.03, true))).toBe(false);
    expect(isBackdropShape(layer(0.5, 0.2, true))).toBe(false);
    expect(isBackdropShape(entry({ maxRelativeArea: 0.2 }))).toBe(false);
  });
});

describe('classifyImages — a small picture with page text over its box', () => {
  const covered = new Map([[1, [{ minX: 90, minY: 90, maxX: 210, maxY: 210 }]]]);
  const small = (area: number): ImageEntry => entry({ maxRelativeArea: area, occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }] });

  it('is offered for its pixels to be judged (an object on a card of text) when it is between 2% and 10% of the page', () => {
    const [result] = classifyImages([small(0.05)], pageBoxMap([1]), covered);
    expect(result!.classification).toBe('undecided');
    expect(result!.reason).toBe('Z9-text-over-small-picture');
  });

  it('is hidden when it is tinier than that', () => {
    const [result] = classifyImages([small(0.01)], pageBoxMap([1]), covered);
    expect(result!.classification).toBe('decoration');
  });
});


describe('classifyImages — a note with text on it on a page crowded with small pictures', () => {
  it('is not taken for an element of a form, though a small picture of the same size without text over it is', () => {
    const small = Array.from({ length: 20 }, (_, i) => entry({ objId: `s${i}`, maxRelativeArea: 0.003, occurrences: [{ page: 1, bbox: { minX: 10 + i * 20, minY: 10, maxX: 25 + i * 20, maxY: 25 }, index: i }] }));
    const note = (id: string, bbox: Rect): ImageEntry => entry({ objId: id, maxRelativeArea: 0.05, occurrences: [{ page: 1, bbox, index: 40 }] });
    const noteBox = { minX: 100, minY: 300, maxX: 260, maxY: 440 };
    const bare = { minX: 300, minY: 300, maxX: 460, maxY: 440 };
    const covered = new Map([[1, [{ minX: 95, minY: 295, maxX: 265, maxY: 445 }]]]);
    const results = classifyImages([...small, note('note', noteBox), note('bare', bare)], pageBoxMap([1]), covered, { hideTinyImages: true });
    expect(results.find((c) => c.entry.objId === 'note')!.reason).toBe('Z9-text-over-small-picture');
    expect(results.find((c) => c.entry.objId === 'bare')!.reason).toBe('Z18-form-page-element');
  });
});

describe('a small picture painted on one page as it is and mirrored', () => {
  it('is an ornament of the layout (the corners of a frame), not a picture', () => {
    const corner = entry({
      maxRelativeArea: 0.025,
      occurrences: [
        { page: 1, bbox: { minX: 445, minY: 653, maxX: 541, maxY: 781 }, index: 0 },
        { page: 1, bbox: { minX: 63, minY: 653, maxX: 160, maxY: 781 }, index: 1, placement: { flipX: true } },
      ],
    });
    const [result] = classifyImages([corner], pageBoxMap([1]));
    expect(result!.classification).toBe('decoration');
    expect(result!.reason).toBe('Z25-repeated-on-page');
  });

  it('is judged as any other picture when it is big, repeated in one orientation (a sheet of tokens), or mirrored on another page', () => {
    const big = entry({ maxRelativeArea: 0.2, occurrences: [{ page: 1, bbox: { minX: 50, minY: 400, maxX: 300, maxY: 700 }, index: 0 }, { page: 1, bbox: { minX: 320, minY: 400, maxX: 570, maxY: 700 }, index: 1, placement: { flipX: true } }] });
    const tokens = entry({ occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }, { page: 1, bbox: { minX: 300, minY: 100, maxX: 400, maxY: 200 }, index: 1 }] });
    const twoPages = entry({ pageRefs: [1, 2], occurrences: [{ page: 1, bbox: { minX: 100, minY: 100, maxX: 200, maxY: 200 }, index: 0 }, { page: 2, bbox: { minX: 300, minY: 100, maxX: 400, maxY: 200 }, index: 0, placement: { flipX: true } }] });
    for (const e of [big, tokens, twoPages]) expect(classifyImages([e], pageBoxMap([1, 2]))[0]!.reason).not.toBe('Z25-repeated-on-page');
  });
});
