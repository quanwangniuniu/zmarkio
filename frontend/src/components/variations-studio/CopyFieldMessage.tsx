import type { BatchFieldFailure, CopyWarning } from "@/types/adCopyVariation";

const COPY_LIMIT_UNITS = new Map([
  ["max_words", "words"],
  ["max_chars", "characters"],
]);

type CopyFieldIssue = BatchFieldFailure["violations"][number] | CopyWarning;

export function CopyFieldMessage({ issue, field }: {
  issue?: CopyFieldIssue | null;
  field?: string;
}) {
  if (!issue || (field !== undefined && issue.field !== field)) return null;

  if ("actual" in issue) {
    const unit = COPY_LIMIT_UNITS.get(issue.rule);
    return <>{issue.field}: {issue.actual}{unit && ` ${unit}`} (maximum {issue.limit})</>;
  }

  if (issue.rule !== "cta_fallback" || typeof issue.replacement !== "string") return null;
  return (
    <span className="mt-1 block break-words text-xs leading-5 text-amber-800">
      Studio replaced an unsupported CTA with {issue.replacement} during generation.
    </span>
  );
}
