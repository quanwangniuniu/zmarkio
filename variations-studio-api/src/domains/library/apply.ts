import { resolveRequestPlatform } from "@/lib/platforms";
import { completeDraftFields } from "@/lib/variationCopy";
import { defaultCopyGenerator, OllamaError, type CopyGenerator } from "@/src/ai";
import { formatCopyViolation } from "@/src/platforms/validateCopy";
import { applyCtaPolicy } from "@/src/platforms/cta";
import type { PlatformSpec } from "@/src/platforms";
import { ApiError } from "@/src/platform/http";
import { insertLibraryItem, type LibraryRow } from "@/src/repo";

import { generateCopies } from "../generate/orchestrator";

export function buildPatternPrompt(pattern: LibraryRow, brief: string, spec: PlatformSpec): string {
  const tags = pattern.tags as string[];
  return (
    "Viral pattern to reuse (copy its structure and angle, never its wording):\n"
    + `- Name: ${pattern.name}\n`
    + `- Description: ${pattern.description || "(none)"}\n`
    + (tags.length ? `- Tags: ${tags.join(", ")}\n` : "")
    + `\nBrief for the new ad (write in the language of the brief):\n---\n${brief}\n---\n\n`
    + `Write one new ${spec.displayName} ad for this brief that follows the pattern.`
  );
}

export async function applyPattern(args: {
  schema: string;
  userId: number;
  pattern: LibraryRow;
  body: Record<string, unknown>;
  generator?: CopyGenerator;
}): Promise<LibraryRow> {
  const brief = typeof args.body.brief === "string" ? args.body.brief.trim() : "";
  if (!brief) throw new ApiError(400, "brief is required");
  const spec = resolveRequestPlatform(args.body.platform);
  const generator = args.generator ?? defaultCopyGenerator;

  const { copies, fieldFailures, providerError } = await generateCopies(
    spec,
    buildPatternPrompt(args.pattern, brief, spec),
    1,
    generator,
  ).catch((err: unknown) => {
    if (err instanceof OllamaError && err.code === "configuration") throw new ApiError(502, err.message);
    throw err;
  });
  if (!copies.length) {
    const limits = fieldFailures.flatMap((failure) => failure.violations.map(formatCopyViolation));
    const fallback = limits.length
      ? `Generated copy did not meet the platform limits: ${limits.join(". ")}`
      : "Generation failed. Please try again.";
    throw new ApiError(502, providerError ?? fallback);
  }

  const fields = completeDraftFields(spec, copies[0]);
  if (spec.cta.kind !== "none") {
    fields[spec.cta.field] = applyCtaPolicy(spec.cta, fields[spec.cta.field]);
  }

  return insertLibraryItem(args.schema, "contents", {
    project_id: args.pattern.project_id,
    pattern_id: args.pattern.id,
    brief,
    platform: spec.id,
    body: fields,
    model_name: generator.modelName,
    created_by_id: BigInt(args.userId),
  });
}
