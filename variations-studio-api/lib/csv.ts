const MUST_QUOTE = /[",\r\n]/;

// A cell beginning with one of these executes as a formula when the file is
// opened in a spreadsheet, so it takes a leading apostrophe — the same set and
// the same neutralisation backend/csm/views_quality.py applies to its report.
// The apostrophe is part of the file, so copy that legitimately leads with "-"
// or "+" ("-50% off") carries it into the platform upload: fidelity traded for
// one escaping rule shared with the rest of the product.
const FORMULA_LEAD = /^[=+\-@\t\r]/;

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const s =
    typeof value === "bigint"
      ? value.toString()
      : value instanceof Date
        ? value.toISOString()
        : String(value);
  const text = FORMULA_LEAD.test(s) ? `'${s}` : s;
  return MUST_QUOTE.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function csvRow(cells: readonly unknown[]): string {
  return cells.map(csvCell).join(",") + "\r\n";
}

export const CSV_BOM = "\uFEFF";
