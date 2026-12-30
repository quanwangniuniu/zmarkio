import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';

import {
  AI_QUOTA_MESSAGE,
  MAX_BATCH,
  OllamaError,
  defaultCopyGenerator,
  getOllamaConcurrency,
  getOllamaConfig,
  type CopyGenerator,
  type CopyJson,
} from '@/src/ai';
import { buildRetryPrompt, buildSystemPrompt } from '@/src/ai/prompts';
import { ApiError, isUuid, projectIdParam } from '@/src/platform/http';
import type { PlatformSpec } from '@/src/platforms';
import { applyCtaPolicy } from '@/src/platforms/cta';
import { UnsupportedCopyRulesError, validateCopy, type CopyViolation } from '@/src/platforms/validateCopy';
import { resolveRequestPlatform } from '@/lib/platforms';
import { requireProjectForUser } from '@/lib/projects';
import { assertSafeUrl, BrowserlessError, parseExternalUrl } from '@/lib/urlFetch';
import { makeSlug, readSlugSource } from '@/lib/slugs';
import { completeDraftFields } from '@/lib/variationCopy';
import { optionalBatchId } from '@/lib/variationCreate';
import type { VariationInsert, VariationRow } from '@/src/repo';
import type { AuditContext } from '@/src/repo/variation.repo';
import { serializeVariation } from '@/lib/variations';

import { BatchUnavailable } from './batchRedis';
import { acceptGenerationBatch, readBatchRecovery, registerGenerationBatch, takeOverInterruptedBatch } from './batchStore';
import { isEarlyReturn } from './types';
import { sourceModeRegistry } from './modes';

type FieldFailure = { index: number; violations: CopyViolation[] };
type Progress = Pick<Awaited<ReturnType<typeof registerGenerationBatch>>, 'record' | 'check'> & {
  previews?: (CopyJson | null)[];
};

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
  progress?: Progress
): Promise<{
  copies: CopyJson[];
  failedIndices: number[];
  fieldFailures: FieldFailure[];
  providerError?: string;
}> {
  const systemPrompt = buildSystemPrompt(spec);
  const ordered: Array<CopyJson | null> = progress?.previews?.slice() ?? Array.from({ length: count }, () => null);
  const failedIndices: number[] = [];
  const fieldFailures: FieldFailure[] = [];
  let providerError: string | undefined;
  let next = 0;

  async function requestCopy(index: number, prompt: string): Promise<CopyJson | null> {
    if (progress) await progress.check();
    try {
      return await generator.generateCopy(systemPrompt, prompt, spec);
    } catch (err) {
      let message = generator.getErrorMessage(err);
      // Shared batch progress must not include the upstream response body.
      if (progress && err instanceof OllamaError && err.code === 'request_failed' && message !== AI_QUOTA_MESSAGE) {
        message = err.status ? `Ollama request failed with HTTP ${err.status}.` : 'Ollama request failed.';
      }
      if (!providerError && message) providerError = message;
      failedIndices.push(index);
      if (progress) await progress.record(index, { status: 'failed', error: message ?? undefined });
      return null;
    }
  }

  async function worker() {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= count) return;
      if (ordered[index]) continue;
      const first = await requestCopy(index, userPrompt);
      if (!first) continue;
      // Keep validateCopy outside requestCopy so an invalid platform spec stops the batch before saving.
      const violations = validateCopy(spec, first);
      if (violations.length === 0) {
        ordered[index] = first;
        if (progress) await progress.record(index, { status: 'preview', fields: draftFields(spec, first) });
        continue;
      }

      const retry = await requestCopy(index, buildRetryPrompt(userPrompt, violations));
      if (!retry) continue;
      const finalViolations = validateCopy(spec, retry);
      if (finalViolations.length > 0) {
        failedIndices.push(index);
        fieldFailures.push({ index, violations: finalViolations });
        if (progress) await progress.record(index, { status: 'failed', violations: finalViolations });
      } else {
        ordered[index] = retry;
        if (progress) await progress.record(index, { status: 'preview', fields: draftFields(spec, retry) });
      }
    }
  }

  const workers = ordered.every(Boolean) ? 0 : Math.min(getOllamaConcurrency(), count);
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
  progress?: Progress;
  save: (rows: VariationInsert[]) => Promise<VariationRow[]>;
  auditContext?: AuditContext;
}): Promise<GenerateBatchResponse> {
  const { copies, failedIndices, fieldFailures, providerError } = await generateCopies(
    args.spec,
    args.userPrompt,
    args.count,
    args.generator,
    args.progress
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

export type GenerateResponse = { batch_id: string };

type GenerateArgs = {
  schema: string;
  organizationId: bigint;
  userId: number;
  body: Record<string, unknown>;
  /** Optional inject for tests / alternate providers. Defaults to Ollama. */
  generator?: CopyGenerator;
};

async function generationProject(args: GenerateArgs) {
  const project = await requireProjectForUser(
    args.schema,
    args.userId,
    projectIdParam(args.body.project_id)
  );
  if (!project.ok) {
    throw new ApiError(project.status, project.error, project.field);
  }

  return project.projectId;
}

export async function runCustomGenerate(args: GenerateArgs): Promise<GenerateResponse> {
  const projectId = await generationProject(args);
  const batchId = optionalBatchId(args.body.batch_id)?.toLowerCase() ?? randomUUID();
  const key = { schema: args.schema, organizationId: args.organizationId, projectId, batchId };
  return acceptGenerationBatch(key, token => startGeneration(args, projectId, batchId, { token }));
}

export async function retryGeneration(args: GenerateArgs, rawId: string): Promise<GenerateResponse> {
  const projectId = await generationProject(args);
  const batchId = rawId.toLowerCase();
  if (!isUuid(batchId)) throw new ApiError(400, 'Invalid batch_id.', 'detail');
  const retryUntil = args.body.retry_until;
  if (typeof retryUntil !== 'number' || !Number.isSafeInteger(retryUntil) || retryUntil <= 0) {
    throw new ApiError(400, 'retry_until must be a positive integer.');
  }
  if (Object.keys(args.body).some(key => key !== 'project_id' && key !== 'retry_until')) {
    throw new ApiError(400, 'Only project_id and retry_until are allowed.');
  }
  const key = { schema: args.schema, organizationId: args.organizationId, projectId, batchId };
  const recovery = await readBatchRecovery(key, args.userId, retryUntil);
  if (!recovery) return { batch_id: batchId };

  return startGeneration({ ...args, body: recovery.body }, projectId, batchId, {
    retryUntil, previews: recovery.previews,
  });
}

async function startGeneration(
  args: GenerateArgs,
  projectId: bigint,
  batchId: string,
  admission: { token: string } | { retryUntil: number; previews: (CopyJson | null)[] }
): Promise<GenerateResponse> {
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
  let url: string | undefined;
  if (!prepared) {
    try {
      const parsed = parseExternalUrl(args.body.url);
      assertSafeUrl(parsed);
      url = parsed;
    } catch (error) {
      if (!(error instanceof BrowserlessError)) throw error;
      urlFailure = error.message;
    }
  }

  const key = { schema: args.schema, organizationId: args.organizationId, projectId, batchId };
  const resolved = prepared && !isEarlyReturn(prepared) ? prepared : undefined;
  const batch = 'retryUntil' in admission
    ? await takeOverInterruptedBatch(key, args.userId, admission.retryUntil)
    : await registerGenerationBatch({ ...key, platform: spec.id, count }, admission.token, {
        userId: args.userId, source_mode: sourceMode, instruction, url,
        base_copy: sourceMode === 'custom' ? resolved?.baseCopy : undefined,
        creative_id: resolved?.creativeId?.toString(),
        tiktok_draft_id: sourceMode === 'existing' && typeof args.body.tiktok_draft_id === 'string'
          ? args.body.tiktok_draft_id.trim().toLowerCase() : undefined,
      });
  if (!batch) return { batch_id: batchId };

  const previews = 'previews' in admission ? admission.previews : undefined;
  const fetchFailed = previews?.some(Boolean) ? batch.interrupt : batch.fail;
  const auditContext: AuditContext = {
    actorId: args.userId,
    requestRoute: 'retryUntil' in admission
      ? '/api/ad_copy_variation/variations/batch/[batch_id]/retry/'
      : '/api/ad_copy_variation/variations/generate/',
  };

  const run = async () => {
    if (urlFailure) return fetchFailed(urlFailure);
    let modeResult = prepared;
    // The URL is the only source metadata needed to save an already complete batch.
    if (url && previews?.every(Boolean)) {
      modeResult = { sourceRef: url, creativeId: null, userPrompt: '' };
    }
    if (!modeResult) {
      try {
        modeResult = await resolveSource();
      } catch (error) {
        if (error instanceof ApiError) return fetchFailed(error.message);
        throw error;
      }
    }
    if (isEarlyReturn(modeResult)) return fetchFailed(modeResult.response.error ?? 'Browserless fetch failed');

    const result = await generateDrafts({
      spec,
      userPrompt: modeResult.userPrompt,
      count,
      generator,
      batchId,
      progress: { ...batch, previews },
      source: {
        sourceMode,
        sourceRef: modeResult.sourceRef,
        instruction,
        creativeId: modeResult.creativeId,
        projectId,
        createdById: BigInt(args.userId),
        baseCopy: modeResult.baseCopy ?? null,
      },
      save: batch.save,
      auditContext,
    });
    await batch.finish(result);
  };

  void run().catch(async (error: unknown) => {
    // A lost Redis reply can follow a successful database commit. Reconcile on the next read.
    if (error instanceof BatchUnavailable) return;
    const sqlState = error instanceof Prisma.PrismaClientKnownRequestError ? error.meta?.code : undefined;
    console.error('Studio batch generation failed', {
      batchId, platform: spec.id,
      error: error instanceof Error ? error.name : 'Unknown',
      message: error instanceof UnsupportedCopyRulesError ? error.message : undefined,
      code: error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined,
      sqlState: typeof sqlState === 'string' && /^[0-9A-Z]{5}$/.test(sqlState) ? sqlState : undefined,
    });
    if (previews?.some(Boolean) && error instanceof OllamaError && error.code === 'configuration') {
      return batch.interrupt(error.message);
    }
    await batch.fail(error instanceof OllamaError ? error.message : 'Batch generation failed.');
  }).catch(() => {
    // The store logs unavailable writes. Let the lease expire if failure reporting also failed.
  }).finally(batch.stop);
  return { batch_id: batchId };
}
