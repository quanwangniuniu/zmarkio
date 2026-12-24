import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';

import {
  AI_QUOTA_MESSAGE,
  MAX_BATCH,
  OllamaError,
  defaultCopyGenerator,
  getOllamaConcurrency,
  type CopyGenerator,
  type CopyJson,
} from '@/src/ai';
import { buildRetryPrompt, buildSystemPrompt } from '@/src/ai/prompts';
import { ApiError, projectIdParam } from '@/src/platform/http';
import type { PlatformSpec } from '@/src/platforms';
import { applyCtaPolicy } from '@/src/platforms/cta';
import { UnsupportedCopyRulesError, validateCopy, type CopyViolation } from '@/src/platforms/validateCopy';
import { resolveRequestPlatform } from '@/lib/platforms';
import { requireProjectForUser } from '@/lib/projects';
import { assertSafeUrl, BrowserlessError, parseExternalUrl } from '@/lib/urlFetch';
import { makeSlug, readSlugSource } from '@/lib/slugs';
import { completeDraftFields } from '@/lib/variationCopy';
import { optionalBatchId } from '@/lib/variationCreate';
import { findBatchVariations, insertVariations, type VariationInsert, type VariationRow } from '@/src/repo';
import { serializeVariation } from '@/lib/variations';

import { acceptGenerationBatch, registerGenerationBatch, type BatchItem } from './batchStore';
import { isEarlyReturn } from './types';
import { sourceModeRegistry } from './modes';

type FieldFailure = { index: number; violations: CopyViolation[] };
type RecordItem = (index: number, item: BatchItem) => void;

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
  generator: CopyGenerator,
  record?: RecordItem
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
      let message = generator.getErrorMessage(err);
      // Shared batch progress must not include the upstream response body.
      if (record && err instanceof OllamaError && err.code === 'request_failed' && message !== AI_QUOTA_MESSAGE) {
        message = err.status ? `Ollama request failed with HTTP ${err.status}.` : 'Ollama request failed.';
      }
      if (!providerError && message) providerError = message;
      failedIndices.push(index);
      record?.(index, { status: 'failed', error: message ?? undefined });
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
        record?.(index, { status: 'preview', fields: draftFields(spec, first) });
        continue;
      }

      const retry = await requestCopy(index, buildRetryPrompt(userPrompt, violations));
      if (!retry) continue;
      const finalViolations = validateCopy(spec, retry);
      if (finalViolations.length > 0) {
        failedIndices.push(index);
        fieldFailures.push({ index, violations: finalViolations });
        record?.(index, { status: 'failed', violations: finalViolations });
      } else {
        ordered[index] = retry;
        record?.(index, { status: 'preview', fields: draftFields(spec, retry) });
      }
    }
  }

  const workers = Math.min(getOllamaConcurrency(), count);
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

function draftFields(spec: PlatformSpec, copy: CopyJson) {
  const fields = completeDraftFields(spec, copy);
  if (spec.cta.kind !== 'none') {
    fields[spec.cta.field] = applyCtaPolicy(spec.cta, fields[spec.cta.field]);
  }
  return fields;
}

function draftRows(
  spec: PlatformSpec,
  copies: CopyJson[],
  source: DraftSource,
  batchId: string | null,
  modelName: string
): VariationInsert[] {
  return copies.map((copy, index) => {
    const fields = draftFields(spec, copy);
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

export async function generateDrafts(args: {
  spec: PlatformSpec;
  userPrompt: string;
  count: number;
  generator: CopyGenerator;
  batchId: string | null;
  source: DraftSource;
  record?: RecordItem;
  save: (rows: VariationInsert[]) => Promise<VariationRow[]>;
}): Promise<GenerateBatchResponse> {
  const { copies, failedIndices, fieldFailures, providerError } = await generateCopies(
    args.spec,
    args.userPrompt,
    args.count,
    args.generator,
    args.record
  );

  const rows = draftRows(args.spec, copies, args.source, args.batchId, args.generator.modelName);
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

export type GenerateResponse = { batch_id: string };

type GenerateArgs = {
  schema: string;
  organizationId: bigint;
  userId: number;
  body: Record<string, unknown>;
  /** Optional inject for tests / alternate providers. Defaults to Ollama. */
  generator?: CopyGenerator;
};

export async function runCustomGenerate(args: GenerateArgs): Promise<GenerateResponse> {
  const project = await requireProjectForUser(
    args.schema,
    args.userId,
    projectIdParam(args.body.project_id)
  );
  if (!project.ok) {
    throw new ApiError(project.status, project.error, project.field);
  }

  const { projectId } = project;
  const clientId = optionalBatchId(args.body.batch_id);
  if (!clientId) return startGeneration(args, projectId, randomUUID());
  const batchId = clientId.toLowerCase();
  return acceptGenerationBatch({ organizationId: args.organizationId, projectId, batchId }, async () => {
    // Even a soft-deleted row proves this ID was already used.
    const rows = await findBatchVariations(args.schema, projectId, batchId);
    if (rows.length) return { batch_id: batchId };
    return startGeneration(args, projectId, batchId);
  });
}

async function startGeneration(args: GenerateArgs, projectId: bigint, batchId: string): Promise<GenerateResponse> {
  const generator = args.generator ?? defaultCopyGenerator;
  const count = readCount(args.body.count);

  const sourceMode = args.body.source_mode;
  if (typeof sourceMode !== 'string' || !sourceModeRegistry.has(sourceMode)) {
    throw new ApiError(400, `unknown source_mode: ${sourceMode}`);
  }

  const instruction =
    typeof args.body.instruction === 'string' ? args.body.instruction : '';

  const spec = resolveRequestPlatform(args.body.platform);
  const handler = sourceModeRegistry.get(sourceMode)!;
  const resolveSource = () => handler.resolve(
    {
      schema: args.schema,
      organizationId: args.organizationId,
      userId: args.userId,
      projectId,
      count,
      instruction,
      spec,
    },
    args.body
  );

  // Keep local URL rejections on the POST. DNS and page requests wait for acceptance.
  const prepared = sourceMode === 'external_url' ? null : await resolveSource();
  let urlFailure: string | undefined;
  if (!prepared) {
    try {
      assertSafeUrl(parseExternalUrl(args.body.url));
    } catch (error) {
      if (!(error instanceof BrowserlessError)) throw error;
      urlFailure = error.message;
    }
  }

  const batch = registerGenerationBatch({
    organizationId: args.organizationId, projectId, batchId, platform: spec.id, count,
  });
  if (!batch) return { batch_id: batchId };

  const run = async () => {
    if (urlFailure) return batch.fail(urlFailure);
    let modeResult = prepared;
    if (!modeResult) {
      try {
        modeResult = await resolveSource();
      } catch (error) {
        if (error instanceof ApiError) return batch.fail(error.message);
        throw error;
      }
    }
    if (isEarlyReturn(modeResult)) return batch.fail(modeResult.response.error ?? 'Browserless fetch failed');

    const result = await generateDrafts({
      spec,
      userPrompt: modeResult.userPrompt,
      count,
      generator,
      batchId,
      record: batch.record,
      source: {
        sourceMode,
        sourceRef: modeResult.sourceRef,
        instruction,
        creativeId: modeResult.creativeId,
        projectId,
        createdById: BigInt(args.userId),
        baseCopy: modeResult.baseCopy ?? null,
      },
      // insertVariations opens the transaction itself when no client is passed.
      save: (rows) => insertVariations(args.schema, rows),
    });
    batch.finish(result);
  };

  void run().catch((error: unknown) => {
    batch.fail(error instanceof OllamaError ? error.message : 'Batch generation failed.');
    const sqlState = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta?.code : undefined;
    console.error('Studio batch generation failed', {
      batchId, platform: spec.id,
      error: error instanceof Error ? error.name : 'Unknown',
      message: error instanceof UnsupportedCopyRulesError ? error.message : undefined,
      code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
      sqlState: typeof sqlState === 'string' && /^[0-9A-Z]{5}$/.test(sqlState) ? sqlState : undefined,
    });
  });
  return { batch_id: batchId };
}
