const MUST_QUOTE = /[",\r\n]/;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s =
    typeof value === "bigint"
      ? value.toString()
      : value instanceof Date
        ? value.toISOString()
        : String(value);
  return MUST_QUOTE.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(",") + "\r\n";
}

export const CSV_BOM = "\uFEFF";
