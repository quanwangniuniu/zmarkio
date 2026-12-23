import { randomUUID } from 'crypto';

import {
  BATCH_CONCURRENCY,
  MAX_BATCH,
  defaultCopyGenerator,
  getOllamaConfig,
  type CopyGenerator,
  type CopyJson,
} from '@/src/ai';
import { buildRetryPrompt, buildSystemPrompt } from '@/src/ai/prompts';
import { ApiError, projectIdParam } from '@/src/platform/http';
import type { PlatformSpec } from '@/src/platforms';
import { applyCtaPolicy } from '@/src/platforms/cta';
import { validateCopy, type CopyViolation } from '@/src/platforms/validateCopy';
import { resolveRequestPlatform } from '@/lib/platforms';
import { requireProjectForUser } from '@/lib/projects';
import { makeSlug, readSlugSource } from '@/lib/slugs';
import { completeDraftFields } from '@/lib/variationCopy';
import { insertVariations, type VariationInsert, type VariationRow } from '@/src/repo';
import type { AuditContext } from '@/src/repo/variation.repo';
import { serializeVariation } from '@/lib/variations';

import { isEarlyReturn } from './types';
import { sourceModeRegistry } from './modes';

type FieldFailure = { index: number; violations: CopyViolation[] };

export type GenerateBatchResponse = {
  batch_id: string | null;
  count_requested: number;
  count_succeeded: number;
  count_failed: number;
  results: ReturnType<typeof serializeVariation>[];
  failed_indices: number[];
  field_failures?: FieldFailure[];
  error?: string;
};

function parseCount(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 1;
  if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) {
    return Number(raw.trim());
  }
  throw new ApiError(400, 'count must be an integer');
}

export async function generateCopies(
  spec: PlatformSpec,
  userPrompt: string,
  count: number,
  generator: CopyGenerator
): Promise<{
  copies: CopyJson[];
  failedIndices: number[];
  fieldFailures: FieldFailure[];
  providerError?: string;
}> {
  const systemPrompt = buildSystemPrompt(spec);
  const ordered: Array<CopyJson | null> = Array.from({ length: count }, () => null);
  const failedIndices: number[] = [];
  const fieldFailures: FieldFailure[] = [];
  let providerError: string | undefined;
  let next = 0;

  async function requestCopy(index: number, prompt: string): Promise<CopyJson | null> {
    try {
      return await generator.generateCopy(systemPrompt, prompt, spec);
    } catch (err) {
      const message = generator.getErrorMessage(err);
      if (!providerError && message) providerError = message;
      failedIndices.push(index);
      return null;
    }
  }

  async function worker() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= count) return;
      const first = await requestCopy(index, userPrompt);
      if (!first) continue;
      // Keep validateCopy outside requestCopy so an invalid platform spec stops the batch before saving.
      const violations = validateCopy(spec, first);
      if (violations.length === 0) {
        ordered[index] = first;
        continue;
      }

      const retry = await requestCopy(index, buildRetryPrompt(userPrompt, violations));
      if (!retry) continue;
      const finalViolations = validateCopy(spec, retry);
      if (finalViolations.length > 0) {
        failedIndices.push(index);
        fieldFailures.push({ index, violations: finalViolations });
      } else {
        ordered[index] = retry;
      }
    }
  }

  const workers = Math.min(BATCH_CONCURRENCY, count);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  failedIndices.sort((a, b) => a - b);
  fieldFailures.sort((a, b) => a.index - b.index);
  return {
    copies: ordered.filter((row): row is CopyJson => row !== null),
    failedIndices,
    fieldFailures,
    providerError,
  };
}

type DraftSource = Pick<
  VariationInsert,
  'sourceMode' | 'sourceRef' | 'instruction' | 'creativeId' | 'projectId' | 'createdById' | 'baseCopy'
>;

function draftRows(
  spec: PlatformSpec,
  copies: CopyJson[],
  source: DraftSource,
  batchId: string | null,
  modelName: string
): VariationInsert[] {
  return copies.map((copy, index) => {
    const fields = completeDraftFields(spec, copy);
    if (spec.cta.kind !== 'none') {
      fields[spec.cta.field] = applyCtaPolicy(spec.cta, fields[spec.cta.field]);
    }
    return {
      ...source,
      platform: spec.id,
      fields,
      modelName,
      promptVersion: spec.promptVersion,
      batchId,
      batchPosition: index,
      status: 'draft',
      slug: makeSlug(readSlugSource(fields, spec)),
    };
  });
}

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

async function fetchModelDigest(): Promise<string | null> {
  try {
    const config = getOllamaConfig();
    const response = await fetch(`${config.baseUrl}/api/tags`, {
      method: 'GET',
      signal: AbortSignal.timeout(config.timeoutMs),
    });
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      models?: Array<{ name?: unknown; model?: unknown; digest?: unknown }>;
    };
    const models = Array.isArray(payload.models) ? payload.models : [];
    const match = models.find((model) => model.name === config.model || model.model === config.model);
    if (!match || typeof match.digest !== 'string') return null;
    if (!DIGEST_PATTERN.test(match.digest)) return null;
    return match.digest;
  } catch {
    return null;
  }
}

export async function generateDrafts(args: {
  spec: PlatformSpec;
  userPrompt: string;
  count: number;
  generator: CopyGenerator;
  batchId: string | null;
  source: DraftSource;
  save: (rows: VariationInsert[]) => Promise<VariationRow[]>;
  auditContext?: AuditContext;
}): Promise<GenerateBatchResponse> {
  const { copies, failedIndices, fieldFailures, providerError } = await generateCopies(
    args.spec,
    args.userPrompt,
    args.count,
    args.generator
  );

  const rows = draftRows(
    args.spec,
    copies,
    args.source,
    args.batchId,
    args.generator.modelName
  );
  if (rows.length) {
    // Only the default Ollama generator has a digest from the configured model.
    // Injected generators must not query Ollama or inherit that model's digest.
    const modelDigest = args.generator === defaultCopyGenerator
      ? await fetchModelDigest()
      : undefined;
    for (const row of rows) {
      if (modelDigest !== undefined) row.modelDigest = modelDigest;
      if (args.auditContext) row.auditContext = args.auditContext;
    }
  }
  const saved = rows.length ? await args.save(rows) : [];

  const payload: GenerateBatchResponse = {
    batch_id: args.batchId,
    count_requested: args.count,
    count_succeeded: copies.length,
    count_failed: failedIndices.length,
    results: saved.map(serializeVariation),
    failed_indices: failedIndices,
  };
  if (fieldFailures.length > 0) payload.field_failures = fieldFailures;
  if (failedIndices.length > 0 && providerError) {
    payload.error = providerError;
  }
  return payload;
}

export function readCount(raw: unknown): number {
  const count = parseCount(raw);
  if (count < 1 || count > MAX_BATCH) {
    throw new ApiError(400, `count must be between 1 and ${MAX_BATCH}`);
  }
  return count;
}

export async function runCustomGenerate(args: {
  schema: string;
  organizationId: bigint;
  userId: number;
  body: Record<string, unknown>;
  /** Optional inject for tests / alternate providers. Defaults to Ollama. */
  generator?: CopyGenerator;
}): Promise<GenerateBatchResponse> {
  const generator = args.generator ?? defaultCopyGenerator;
  const count = readCount(args.body.count);

  const sourceMode = args.body.source_mode;
  if (typeof sourceMode !== 'string' || !sourceModeRegistry.has(sourceMode)) {
    throw new ApiError(400, `unknown source_mode: ${sourceMode}`);
  }

  const project = await requireProjectForUser(
    args.schema,
    args.userId,
    projectIdParam(args.body.project_id)
  );
  if (!project.ok) {
    throw new ApiError(project.status, project.error, project.field);
  }

  const instruction =
    typeof args.body.instruction === 'string' ? args.body.instruction : '';

  const spec = resolveRequestPlatform(args.body.platform);
  const handler = sourceModeRegistry.get(sourceMode)!;
  const modeResult = await handler.resolve(
    {
      schema: args.schema,
      organizationId: args.organizationId,
      userId: args.userId,
      projectId: project.projectId,
      count,
      instruction,
      spec,
    },
    args.body
  );

  if (isEarlyReturn(modeResult)) return modeResult.response;

  return generateDrafts({
    spec,
    userPrompt: modeResult.userPrompt,
    count,
    generator,
    batchId: randomUUID(),
    source: {
      sourceMode,
      sourceRef: modeResult.sourceRef,
      instruction,
      creativeId: modeResult.creativeId,
      projectId: project.projectId,
      createdById: BigInt(args.userId),
      baseCopy: modeResult.baseCopy ?? null,
    },
    // insertVariations opens the transaction itself when no client is passed.
    save: (rows) => insertVariations(args.schema, rows),
    auditContext: {
      actorId: args.userId,
      requestRoute: '/api/ad_copy_variation/variations/generate/',
    },
  });
}
