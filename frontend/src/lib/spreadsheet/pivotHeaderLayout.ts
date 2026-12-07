import type { PivotConfig } from './pivot';

interface LayoutOptions {
  config?: Pick<PivotConfig, 'rows' | 'columns' | 'values'> | null;
  columnCount: number;
  /** Undefined means the cell's tile has not loaded; null is a known empty cell. */
  getText: (row: number, column: number) => string | null | undefined;
  measureText?: ((text: string, row: number, column: number) => number) | null;
  getLineHeight?: (row: number, column: number) => number;
  columnWidths: Readonly<Record<number, number>>;
  defaultColumnWidth: number;
  defaultRowHeight: number;
  paddingX: number;
  paddingY: number;
}

interface PivotHeaderLayout {
  headerRowCount: number;
  columnWidths: Record<number, number>;
  rowHeights: Record<number, number>;
  wrappedCells: Set<string>;
}

const MAX_AUTO_WIDTH_MULTIPLIER = 4;
const GRIDLINE_WIDTH = 1;
// Keep the preceding space on each word. CJK text can also break between characters.
const wrapPieces = / ?(?:[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]|[^ \u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]+)/gu;
const graphemeSegmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
type Measure = (text: string) => number;

function lineBreakPieces(text: string): string[] {
  const words = text.match(wrapPieces)!;
  if (!text.includes('-')) return words;

  const pieces: string[] = [];
  for (const word of words) {
    let start = 0;
    // Keep closing punctuation with the hyphen, and a numeric sign with its digits.
    for (const boundary of word.matchAll(/([\p{L}\p{N}])?-(?=([!-~\p{L}\p{N}]))/gu)) {
      const [, precedingAlnum, next] = boundary;
      if ('!$),./:;?]}'.includes(next) || (/\p{Nd}/u.test(next) && !precedingAlnum)) continue;
      const end = boundary.index + boundary[0].length;
      pieces.push(word.slice(start, end));
      start = end;
    }
    pieces.push(word.slice(start));
  }
  return pieces;
}

function characters(text: string): string[] {
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), part => part.segment)
    : Array.from(text);
}

function preferredWidth(text: string, fullWidth: number, pieces: string[], measure: Measure, cap: number): number {
  if (fullWidth > 2 * cap + measure(' ')) return cap;

  // Pick the word break whose wider line takes the least space. For a single
  // unbroken label, overflow-wrap:anywhere permits grapheme boundaries instead.
  const parts = pieces.length > 1 ? pieces : characters(text);
  let best = fullWidth;
  let offset = 0;
  for (let i = 0; i < parts.length - 1; i++) {
    offset += parts[i].length;
    const left = measure(text.slice(0, offset));
    const right = measure(text.slice(offset).replace(/^ /, ''));
    best = Math.min(best, Math.max(left, right));
    if (left >= right) break;
  }
  return best;
}

function wrappedLineCount(pieces: string[], available: number, measure: Measure): number {
  let lines = 1;
  let line = '';
  for (const piece of pieces) {
    if (line && measure(line + piece) <= available) {
      line += piece;
      continue;
    }
    if (line) lines++;
    const word = piece.replace(/^ /, '');
    line = word;
    if (measure(word) > available) {
      line = '';
      for (const segment of characters(word)) {
        if (line && measure(line + segment) > available) {
          lines++;
          line = '';
        }
        line += segment;
      }
    }
  }
  return lines;
}

export function getPivotHeaderLayout(options: LayoutOptions): PivotHeaderLayout {
  const { config, getText, measureText, defaultColumnWidth, defaultRowHeight, paddingX, paddingY } = options;
  const layout: PivotHeaderLayout = { headerRowCount: 0, columnWidths: {}, rowHeights: {}, wrappedCells: new Set() };
  if (!config?.rows.length || !config.values.length || !getText(0, 0)) return layout;

  layout.headerRowCount = 1;
  if (config.columns.length) {
    const rowLabel = getText(1, 0);
    const firstMetric = getText(1, config.rows.length);
    if ((rowLabel === '' || rowLabel === null)
      && config.values.some(({ aggregation = 'SUM', field }) => firstMetric === `${aggregation}(${field})`)) {
      layout.headerRowCount = 2;
    }
  }
  if (!measureText) return layout;

  const inset = 2 * paddingX + GRIDLINE_WIDTH;
  const cap = defaultColumnWidth * MAX_AUTO_WIDTH_MULTIPLIER;
  // All headers in a column share the final width, including a user's override.
  for (let col = 0; col < options.columnCount; col++) {
    const manualWidth = options.columnWidths[col];
    let width = manualWidth ?? defaultColumnWidth;
    const headers = [];
    for (let row = 0; row < layout.headerRowCount; row++) {
      const text = getText(row, col)?.replace(/[ \t\r\n\f]+/g, ' ').replace(/^ | $/g, '');
      if (!text) continue;

      const measure = (value: string) => measureText(value, row, col);
      const fullWidth = measure(text);
      if (!Number.isFinite(fullWidth) || fullWidth <= (manualWidth ?? defaultColumnWidth) - inset) continue;
      const pieces = lineBreakPieces(text);
      headers.push({ row, pieces, measure, fullWidth });
      if (manualWidth === undefined) {
        const ideal = Math.ceil(preferredWidth(text, fullWidth, pieces, measure, cap - inset) + inset);
        width = Math.max(width, Math.min(cap, ideal));
      }
    }
    if (manualWidth === undefined && width > defaultColumnWidth) layout.columnWidths[col] = width;

    for (const { row, pieces, measure, fullWidth } of headers) {
      if (fullWidth <= width - inset) continue;
      const lines = wrappedLineCount(pieces, width - inset, measure);
      const lineHeight = options.getLineHeight?.(row, col) ?? defaultRowHeight - 2 * paddingY;
      const height = Math.ceil(lines * Math.max(defaultRowHeight, lineHeight + 2 * paddingY));
      layout.rowHeights[row] = Math.max(layout.rowHeights[row] ?? 0, height);
      layout.wrappedCells.add(`${row}:${col}`);
    }
  }
  return layout;
}
