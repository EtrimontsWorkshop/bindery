import type { Rect } from '../geometry.js';

/**
 * A table or a block of statistics set as the page's text (its rows of cells, a row of characteristics with their values) rather than a box
 * of prose: its words fall into columns, an empty channel a letter wide at least running straight down between two of them through line after
 * line (a cell that wraps leaves the lines beside it empty). The gaps of a line of prose lie elsewhere in every line, even the wide ones of a
 * justified typewriter's face. A box of prose set in two columns has one channel, both its columns wide; a list has a column of bullets (a
 * glyph each) left of its channel. Measured on three books: found in 35 of 47 tables and blocks of statistics, in 1 of 40 boxes of prose set
 * in a typewriter's face.
 */

/** Two words lie on one line when their middles are closer than this share of their height. */
const SAME_LINE_SHARE = 0.5;
/** A gap between two words of a line this share of their height wide at least may part two cells (the cells of a row of characteristics). */
const CHANNEL_MIN_WIDTH_SHARE = 0.5;
/** The channel between two columns of a table is this share of the words' height wide at least (a justified typewriter's face leaves gaps of half of it), ... */
const COLUMN_GAP_MIN_SHARE = 1;
/** ... and runs empty through lines of which this many at least have words on both sides of it. */
const CHANNEL_MIN_LINES = 3;
/** Columns of a table: this many channels at least ... */
const TABLE_MIN_CHANNELS = 2;
/** ... or one, a narrow column on one side of it (this share of the text's width at most: the rolls of a table), not of bullets. */
const NARROW_COLUMN_MAX_SHARE = 0.2;
/** ... the channel beside it this share of the words' height wide at least (a numbered list sets its numbers a space or two apart). */
const NARROW_CHANNEL_MIN_SHARE = 2;
/** With two channels or more, one column at least is this share of the text's width at most. */
const TABLE_NARROW_COLUMN_MAX_SHARE = 0.25;
/** A word this many characters long at most is a bullet. */
const BULLET_MAX_CHARS = 1;
/** A row of characteristics: two consecutive lines sharing this many channels at least. */
const STATISTICS_MIN_CHANNELS = 5;
/** ... in lines of this many words at least, their median word this share of their height wide at most (a typewriter's word of prose: 3-4). */
const STATISTICS_MIN_CELLS = 6;
const STATISTICS_MAX_CELL_SHARE = 2.5;

/** The words of text a quarter turned are this many times taller than wide (their median; a word of a line of upright text is wider than tall). */
const TURNED_MIN_WORD_ASPECT = 2;
const TURNED_MIN_WORD_CHARS = 3;

interface Word extends Rect {
  chars?: number;
}

/** Whether the words of the page lying in `box` (their middles inside it) are set as a table (see the comment above). */
export function isTableOfText(words: readonly Word[], box: Rect): boolean {
  const found = words.filter((w) => {
    const cx = (w.minX + w.maxX) / 2;
    const cy = (w.minY + w.maxY) / 2;
    return cx >= box.minX && cx <= box.maxX && cy >= box.minY && cy <= box.maxY;
  });
  if (found.length === 0) return false;
  // Text set a quarter turned (a clipping laid sideways on the page): its words are tall and narrow; read along its lines, it is turned back.
  // Judged on words of a few letters (a script's face breaks its lines into single letters, narrow and tall however set).
  const aspects = found
    .filter((w) => (w.chars ?? TURNED_MIN_WORD_CHARS) >= TURNED_MIN_WORD_CHARS)
    .map((w) => (w.maxY - w.minY) / Math.max(1e-6, w.maxX - w.minX))
    .sort((a, b) => a - b);
  const turned = aspects.length > 0 && aspects[Math.floor(aspects.length / 2)]! >= TURNED_MIN_WORD_ASPECT;
  const inside: Word[] = turned ? found.map((w) => ({ minX: w.minY, maxX: w.maxY, minY: -w.maxX, maxY: -w.minX, chars: w.chars })) : found;
  const heights = inside.map((w) => w.maxY - w.minY).sort((a, b) => a - b);
  const height = heights[Math.floor(heights.length / 2)]!;
  if (!(height > 0)) return false;
  const lines: Word[][] = [];
  for (const w of [...inside].sort((a, b) => b.minY + b.maxY - (a.minY + a.maxY))) {
    const cy = (w.minY + w.maxY) / 2;
    const line = lines.find((l) => Math.abs((l[0]!.minY + l[0]!.maxY) / 2 - cy) < SAME_LINE_SHARE * height);
    if (line) line.push(w);
    else lines.push([w]);
  }
  for (const line of lines) line.sort((a, b) => a.minX - b.minX);
  const left = Math.min(...inside.map((w) => w.minX));
  const right = Math.max(...inside.map((w) => w.maxX));
  // The gaps of each line wide enough to be a channel, as [from, to].
  const gapsOf = (line: readonly Word[]): [number, number][] => {
    const gaps: [number, number][] = [];
    for (let i = 1; i < line.length; i++) if (line[i]!.minX - line[i - 1]!.maxX >= CHANNEL_MIN_WIDTH_SHARE * height) gaps.push([line[i - 1]!.maxX, line[i]!.minX]);
    return gaps;
  };
  const gaps = lines.map(gapsOf);
  // Channels between columns: an x-range at least a letter's height wide that no word of the box's lines crosses, through consecutive lines,
  // three of them at least with words on both sides (a cell of a table wraps onto lines with nothing in the cell beside it).
  const crosses = (line: readonly Word[], from: number, to: number): boolean => line.some((w) => w.minX < to && w.maxX > from);
  const bothSides = (line: readonly Word[], from: number, to: number): boolean => line.some((w) => w.maxX <= from) && line.some((w) => w.minX >= to);
  const channels: { from: number; to: number; first: number; last: number; sides: number }[] = [];
  for (let start = 0; start < lines.length; start++) {
    for (const [a0, b0] of gaps[start]!) {
      if (b0 - a0 < COLUMN_GAP_MIN_SHARE * height) continue;
      let last = start;
      let sides = 1;
      for (let k = start + 1; k < lines.length && !crosses(lines[k]!, a0, b0); k++) {
        last = k;
        if (bothSides(lines[k]!, a0, b0)) sides++;
      }
      if (channels.some((c) => c.first <= start && c.last >= last && Math.max(c.from, a0) < Math.min(c.to, b0))) continue;
      channels.push({ from: a0, to: b0, first: start, last, sides });
    }
  }
  const long = channels.filter((c) => c.sides >= CHANNEL_MIN_LINES);
  const distinct = long.filter((c, i) => !long.slice(0, i).some((o) => Math.max(o.from, c.from) < Math.min(o.to, c.to)));
  // The columns between the channels (and the text's edges): a table has a narrow one (a column of numbers, of names); columns of prose (a
  // newspaper set in three) are all wide.
  if (distinct.length >= TABLE_MIN_CHANNELS) {
    const edges = [left, ...distinct.flatMap((c) => [c.from, c.to]).sort((a, b) => a - b), right];
    let narrowest = Infinity;
    for (let i = 0; i + 1 < edges.length; i += 2) narrowest = Math.min(narrowest, edges[i + 1]! - edges[i]!);
    if (narrowest <= TABLE_NARROW_COLUMN_MAX_SHARE * (right - left)) return true;
  }
  for (const c of distinct.filter((d) => d.to - d.from >= NARROW_CHANNEL_MIN_SHARE * height)) {
    // The words left of the channel in its lines: a narrow column of more than bullets, set apart by more than a numbered list's space.
    const leftWords = lines.slice(c.first, c.last + 1).flatMap((l) => l.filter((w) => w.maxX <= c.from));
    const rightWords = lines.slice(c.first, c.last + 1).flatMap((l) => l.filter((w) => w.minX >= c.to));
    const narrowLeft = c.from - left <= NARROW_COLUMN_MAX_SHARE * (right - left) && leftWords.some((w) => (w.chars ?? 2) > BULLET_MAX_CHARS);
    const narrowRight = right - c.to <= NARROW_COLUMN_MAX_SHARE * (right - left) && rightWords.some((w) => (w.chars ?? 2) > BULLET_MAX_CHARS);
    if (narrowLeft || narrowRight) return true;
  }
  // A row of characteristics over a row of their values: many short channels shared by two consecutive lines.
  // Its cells are short (a characteristic's name, its value), the words of prose longer, even when a typewriter's face lines their gaps up.
  const shortCells = (line: readonly Word[]): boolean => {
    if (line.length < STATISTICS_MIN_CELLS) return false;
    const widths = line.map((w) => w.maxX - w.minX).sort((a, b) => a - b);
    return widths[Math.floor(widths.length / 2)]! <= STATISTICS_MAX_CELL_SHARE * height;
  };
  for (let k = 0; k + 1 < lines.length; k++) {
    if (!shortCells(lines[k]!) || !shortCells(lines[k + 1]!)) continue;
    const shared = gaps[k]!.filter(([a, b]) => gaps[k + 1]!.some(([c, d]) => Math.min(b, d) - Math.max(a, c) >= CHANNEL_MIN_WIDTH_SHARE * height));
    if (shared.length >= STATISTICS_MIN_CHANNELS) return true;
  }
  return false;
}

/**
 * A table set beside a picture (a block of statistics with a drawing of its creature, a page of a career with a figure, a map with its
 * legend, a diagram of clues) is no table alone: what lies outside its words is drawn. The share of a render of it that is drawn outside its
 * words (dark or coloured, in a textured neighbourhood: the uniform fill of a table's shaded rows and heading is no drawing) — measured on
 * renders 400 pixels long: tables and blocks of statistics 0.000-0.017; tables beside a picture, maps, diagrams, forms 0.026-0.19.
 */
const DRAWN_MIN_DARKNESS = 150;
const DRAWN_MIN_SATURATION = 60;
const DRAWN_MIN_TEXTURE = 20;
const DRAWN_NEIGHBOURHOOD_PX = 2;
/** Words are taken away with this share of their height round them (their antialiased edges). */
const WORD_MARGIN_SHARE = 0.3;

export function drawnShareOutsideWords(image: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }, box: Rect, words: readonly Rect[]): number {
  const { width: w, height: h, rgba } = image;
  const sx = w / (box.maxX - box.minX);
  const sy = h / (box.maxY - box.minY);
  const covered = new Uint8Array(w * h);
  for (const word of words) {
    if (word.maxX <= box.minX || word.minX >= box.maxX || word.maxY <= box.minY || word.minY >= box.maxY) continue;
    const m = (word.maxY - word.minY) * WORD_MARGIN_SHARE;
    const x0 = Math.max(0, Math.floor((word.minX - m - box.minX) * sx));
    const x1 = Math.min(w, Math.ceil((word.maxX + m - box.minX) * sx));
    const y0 = Math.max(0, Math.floor((box.maxY - word.maxY - m) * sy));
    const y1 = Math.min(h, Math.ceil((box.maxY - word.minY + m) * sy));
    for (let y = y0; y < y1; y++) covered.fill(1, y * w + x0, y * w + x1);
  }
  const lum = (i: number): number => (rgba[i * 4]! + rgba[i * 4 + 1]! + rgba[i * 4 + 2]!) / 3;
  const r = DRAWN_NEIGHBOURHOOD_PX;
  let drawn = 0;
  for (let y = r; y < h - r; y++) {
    for (let x = r; x < w - r; x++) {
      const i = y * w + x;
      if (covered[i]) continue;
      const top = Math.max(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
      const low = Math.min(rgba[i * 4]!, rgba[i * 4 + 1]!, rgba[i * 4 + 2]!);
      if (lum(i) >= DRAWN_MIN_DARKNESS && top - low <= DRAWN_MIN_SATURATION) continue;
      let sum = 0;
      let sumSq = 0;
      let n = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const v = lum(i + dy * w + dx);
          sum += v;
          sumSq += v * v;
          n++;
        }
      }
      if (Math.sqrt(Math.max(0, sumSq / n - (sum / n) ** 2)) > DRAWN_MIN_TEXTURE) drawn++;
    }
  }
  return drawn / Math.max(1, w * h);
}

/**
 * A table drawn rather than set (its words not among the page's text, or too few of them to read as a table: a scheme of a career) is known
 * by its row of ruled cells: thin vertical rules of one length side by side across most of its width (a row of characteristics over a row of their marks).
 * Measured on renders 900 pixels long: 7-9 rules over 0.54-0.77 of the width on every one of 20 such schemes; 1 of 87 other images of text;
 * at most 3 over 0.13 on the pictures beside them. Every scheme has two such rows one under the other, its rules in the same places;
 * a line of tall capitals (a telegram, a title) one row of irregular strokes, a filled form (a character's sheet) many rows.
 */
const RULE_MIN_CONTRAST = 25;
const RULE_SIDE_PX = 2;
const RULE_MIN_PX = 8;
/** A rule is twice as long as the longest strokes of letters at least (their 90th percentile). */
const RULE_MIN_LETTER_SHARE = 2;
/** Rules of one length begin and end within this many pixels of each other, and stand this many apart at least. */
const RULE_ALIGN_PX = 3;
const RULE_MIN_SPACING_PX = 4;
const RULED_ROW_MIN_RULES = 7;
const RULED_ROW_MIN_SPAN_SHARE = 0.5;
/** A scheme's two rows of cells, the lower beginning this many pixels below the upper's end at most. */
const RULED_ROWS = 2;
const RULED_ROWS_MAX_GAP_PX = 4;

export function hasRowOfRuledCells(image: { width: number; height: number; rgba: Uint8Array | Uint8ClampedArray }): boolean {
  const { width: w, height: h, rgba } = image;
  const lum = (x: number, y: number): number => (rgba[(y * w + x) * 4]! + rgba[(y * w + x) * 4 + 1]! + rgba[(y * w + x) * 4 + 2]!) / 3;
  // A pixel of a thin line: darker than the pixels a little to its left and right (not the edge of a fill).
  const onRule = (x: number, y: number): boolean => {
    const l = lum(x, y);
    return l < lum(x - RULE_SIDE_PX, y) - RULE_MIN_CONTRAST && l < lum(x + RULE_SIDE_PX, y) - RULE_MIN_CONTRAST;
  };
  const runs: { x: number; y0: number; y1: number }[] = [];
  for (let x = RULE_SIDE_PX; x < w - RULE_SIDE_PX; x++) {
    let start = -1;
    for (let y = 0; y <= h; y++) {
      const on = y < h && onRule(x, y);
      if (on && start < 0) start = y;
      else if (!on && start >= 0) {
        if (y - start >= 3) runs.push({ x, y0: start, y1: y });
        start = -1;
      }
    }
  }
  if (runs.length === 0) return false;
  const lengths = runs.map((r) => r.y1 - r.y0).sort((a, b) => a - b);
  const letters = lengths[Math.floor(lengths.length * 0.9)]!;
  const rules = runs.filter((r) => r.y1 - r.y0 >= Math.max(RULE_MIN_PX, RULE_MIN_LETTER_SHARE * letters));
  // The rows of ruled cells: a scheme has two, one right under the other with its rules in the same places (the names of the characteristics
  // over their marks); a filled form (a character's sheet, kept as a picture) has many. A line of tall capitals has its strokes side by side
  // too, but in one row only.
  const rows: { y0: number; y1: number; xs: number[] }[] = [];
  for (const r of rules) {
    if (rows.some((o) => Math.abs(o.y0 - r.y0) <= RULE_ALIGN_PX)) continue;
    const xs = rules
      .filter((o) => Math.abs(o.y0 - r.y0) <= RULE_ALIGN_PX && Math.abs(o.y1 - r.y1) <= RULE_ALIGN_PX)
      .map((o) => o.x)
      .sort((a, b) => a - b)
      .filter((x, i, all) => i === 0 || x - all[i - 1]! > RULE_MIN_SPACING_PX - 1);
    if (xs.length >= RULED_ROW_MIN_RULES && xs[xs.length - 1]! - xs[0]! >= RULED_ROW_MIN_SPAN_SHARE * w) rows.push({ y0: r.y0, y1: r.y1, xs });
  }
  if (rows.length !== RULED_ROWS) return false;
  const [upper, lower] = rows.sort((a, b) => a.y0 - b.y0) as [(typeof rows)[0], (typeof rows)[0]];
  const shared = upper.xs.filter((x) => lower.xs.some((o) => Math.abs(o - x) <= RULE_ALIGN_PX)).length;
  // The lower row begins where the upper ends; the strokes of a title's capitals give two rows over each other, shorter and longer ones.
  const gap = lower.y0 - upper.y1;
  return gap >= 0 && gap <= RULED_ROWS_MAX_GAP_PX && shared >= RULED_ROW_MIN_RULES;
}
