import { describe, expect, it } from 'vitest';
import { partitionCandidatesIntoGroups } from '../../src/images/extractionPieces.js';
import { REPEATED_NO_BLEED_REASON, type ClassifiedImage } from '../../src/images/classify.js';
import type { ImageEntry } from '../../src/inventory/imageRegistry.js';
import type { Rect } from '../../src/geometry.js';

function classified(objId: string, bbox: Rect, maxRelativeArea: number, blended = false): ClassifiedImage {
  const entry: ImageEntry = {
    objId,
    occurrences: [{ page: 1, bbox, index: 0, ...(blended ? { blended: true as const } : {}) }],
    pageRefs: [1],
    maxRelativeArea,
    isMaskLayer: false,
    maskEvidence: null,
    intrinsicWidth: 800,
    intrinsicHeight: 800,
  };
  return { entry, classification: maxRelativeArea >= 0.1 ? 'content' : 'undecided', reason: 'Z1-no-strong-signal', confidence: 0.3 };
}

describe('partitionCandidatesIntoGroups with a drawing blended into the page', () => {
  // A sketch over a third of the page, two photos laid on its lower part.
  const sketchBox = { minX: 176, minY: 338, maxX: 573, maxY: 770 };
  const photoA = classified('a', { minX: 285, minY: 629, maxX: 392, maxY: 749 }, 0.026);
  const photoB = classified('b', { minX: 169, minY: 629, maxX: 276, maxY: 749 }, 0.026);

  it('leaves the photos laid on a blended drawing pictures of their own', () => {
    const groups = partitionCandidatesIntoGroups([classified('sketch', sketchBox, 0.34, true), photoA, photoB]);
    expect(groups.map((g) => g.map((c) => c.entry.objId).sort().join(',')).sort()).toEqual(['a', 'b', 'sketch']);
  });

  it('still takes small pictures into a drawing laid over the page as it is', () => {
    const groups = partitionCandidatesIntoGroups([classified('sketch', sketchBox, 0.34), photoA, photoB]);
    expect(groups.map((g) => g.map((c) => c.entry.objId).sort().join(','))).toContain('a,b,sketch');
  });
});

describe('partitionCandidatesIntoGroups with a banner over a blended portrait', () => {
  it('keeps a banner across a blended portrait with the portrait', () => {
    const portrait = classified('portrait', { minX: 320, minY: 340, maxX: 546, maxY: 660 }, 0.15, true);
    const banner = classified('banner', { minX: 373, minY: 389, maxX: 491, maxY: 447 }, 0.014);
    const groups = partitionCandidatesIntoGroups([portrait, banner]);
    expect(groups.map((g) => g.map((c) => c.entry.objId).sort().join(','))).toEqual(['banner,portrait']);
  });

  it('leaves out a blank plaque the book repeats on many pages, the name set over it as text, as no picture', () => {
    const portrait = classified('portrait', { minX: 56, minY: 274, maxX: 284, maxY: 502 }, 0.28, true);
    const plaque = { ...classified('plaque', { minX: 86, minY: 452, maxX: 252, maxY: 523 }, 0.064), reason: REPEATED_NO_BLEED_REASON };
    const groups = partitionCandidatesIntoGroups([portrait, plaque]);
    expect(groups.map((g) => g.map((c) => c.entry.objId).sort().join(','))).toEqual(['portrait']);
  });

  it('keeps a repeated medallion beside a blended box a picture of its own', () => {
    const box = classified('box', { minX: 60, minY: 400, maxX: 360, maxY: 700 }, 0.3, true);
    const medallion = { ...classified('medallion', { minX: 320, minY: 380, maxX: 380, maxY: 440 }, 0.012), reason: REPEATED_NO_BLEED_REASON };
    const groups = partitionCandidatesIntoGroups([box, medallion]);
    expect(groups.map((g) => g.map((c) => c.entry.objId).sort().join(',')).sort()).toEqual(['box', 'medallion']);
  });
});
