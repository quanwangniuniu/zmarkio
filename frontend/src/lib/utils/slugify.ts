/** Lowercase URL-safe key using a-z, 0-9, "_" and "-", e.g. "Budget Shift" → "budget-shift". */
export function slugify(value: string, maxLength?: number): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return maxLength ? slug.slice(0, maxLength) : slug;
}
