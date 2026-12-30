import { prisma } from '@/lib/prisma';
import { savedTikTokDraftId } from '@/lib/tiktokDrafts';
import { resolveRequestPlatform } from '@/lib/platforms';
import { defaultCopyGenerator, type CopyGenerator } from '@/src/ai';
import { ApiError } from '@/src/platform/http';
import {
  findVariationsByIdsForUpdate,
  insertVariations,
  lockNextBatchPosition,
  updateVariationFields,
  type VariationInsert,
  type VariationRow,
} from '@/src/repo';
import {
  setAuditContext,
  type AuditContext,
} from '@/src/repo/variation.repo';

import { generateDrafts, readCount, type GenerateBatchResponse } from './orchestrator';
import { sourceModeRegistry } from './modes';
import { customMode } from './modes/custom';
import { isEarlyReturn, type SourceModeHandler } from './types';

type FromVariationArgs = {
  schema: string;
  organizationId: bigint;
  userId: number;
  row: VariationRow;
  body: Record<string, unknown>;
  generator?: CopyGenerator;
};

type SaveDrafts = (rows: VariationInsert[]) => Promise<VariationRow[]>;

const REGENERATE_MODES = new Set(['replace', 'sibling']);
const REPLACE_REVIEWED_ERROR = 'Only draft variations can be regenerated in place';

function requireProjectId(row: VariationRow): bigint {
  if (row.projectId === null) {
    throw new ApiError(400, 'variation has no project');
  }
  return row.projectId;
}

async function generateFromVariation(
  args: FromVariationArgs,
  plan: {
    projectId: bigint;
    handler: SourceModeHandler;
    sourceBody: Record<string, unknown>;
    instruction: string;
    count: number;
    save: SaveDrafts;
    auditContext: AuditContext;
  }
): Promise<GenerateBatchResponse> {
  const { row } = args;
  const spec = resolveRequestPlatform(row.platform);
  const result = await plan.handler.resolve(
    {
      schema: args.schema,
      organizationId: args.organizationId,
      userId: args.userId,
      projectId: plan.projectId,
      count: plan.count,
      instruction: plan.instruction,
      spec,
    },
    plan.sourceBody
  );
  if (isEarlyReturn(result)) return { ...result.response, batch_id: row.batchId };

  return generateDrafts({
    spec,
    userPrompt: result.userPrompt,
    count: plan.count,
    generator: args.generator ?? defaultCopyGenerator,
    batchId: row.batchId,
    source: {
      sourceMode: plan.handler.mode,
      sourceRef: result.sourceRef,
      instruction: plan.instruction,
      creativeId: result.creativeId ?? row.creativeId,
      projectId: plan.projectId,
      createdById: BigInt(args.userId),
      baseCopy: result.baseCopy ?? null,
    },
    save: plan.save,
    auditContext: plan.auditContext,
  });
}

function replaceDraft(
  schema: string,
  projectId: bigint,
  row: VariationRow,
  draft: VariationInsert,
  auditContext: AuditContext
) {
  return prisma.$transaction(async (tx) => {
    const [current] = await findVariationsByIdsForUpdate(schema, projectId, [row.id], tx);
    if (!current) {
      throw new ApiError(404, 'Not found.', 'detail');
    }
    if (current.status !== 'draft') {
      throw new ApiError(400, REPLACE_REVIEWED_ERROR);
    }
    await setAuditContext(tx, { ...auditContext, action: 'generate' });
    const updated = await updateVariationFields(
      schema,
      current,
      {
        fields: draft.fields,
        instruction: draft.instruction,
        modelName: draft.modelName,
        promptVersion: draft.promptVersion,
        modelDigest: draft.modelDigest ?? null,
      },
      tx
    );
    return [updated];
  });
}

export async function regenerateVariation(args: FromVariationArgs): Promise<GenerateBatchResponse> {
  const { row, body } = args;
  const mode = body.mode ?? 'replace';
  if (typeof mode !== 'string' || !REGENERATE_MODES.has(mode)) {
    throw new ApiError(400, 'mode must be replace or sibling');
  }
  if (mode === 'replace' && row.status !== 'draft') {
    throw new ApiError(400, REPLACE_REVIEWED_ERROR);
  }
  const extra = body.instruction ?? '';
  if (typeof extra !== 'string') {
    throw new ApiError(400, 'instruction must be a string');
  }
  const handler = sourceModeRegistry.get(row.sourceMode);
  if (!handler) {
    throw new ApiError(400, `unknown source_mode: ${row.sourceMode}`);
  }
  const projectId = requireProjectId(row);
  const auditContext: AuditContext = {
    actorId: args.userId,
    requestRoute: '/api/ad_copy_variation/variations/[id]/regenerate/',
  };

  return generateFromVariation(args, {
    projectId,
    handler,
    sourceBody: {
      creative_id: row.creativeId?.toString(),
      tiktok_draft_id: savedTikTokDraftId(row),
      url: row.sourceRef,
      base_copy: row.baseCopy ?? row.fields,
    },
    instruction: [row.instruction, extra].map((text) => text.trim()).filter(Boolean).join('\n'),
    count: 1,
    save: mode === 'replace'
      ? ([draft]) => replaceDraft(args.schema, projectId, row, draft, auditContext)
      : (rows) => insertVariations(
        args.schema,
        rows.map((draft) => ({ ...draft, batchPosition: row.batchPosition }))
      ),
    auditContext,
  });
}

export async function generateMoreLikeThis(args: FromVariationArgs): Promise<GenerateBatchResponse> {
  const { row } = args;
  const { batchId } = row;
  if (!batchId) {
    throw new ApiError(400, 'variation is not part of a batch');
  }
  const count = readCount(args.body.count);
  const projectId = requireProjectId(row);
  const auditContext: AuditContext = {
    actorId: args.userId,
    requestRoute: '/api/ad_copy_variation/variations/[id]/more_like_this/',
  };

  return generateFromVariation(args, {
    projectId,
    handler: customMode,
    sourceBody: { base_copy: row.fields },
    instruction: row.instruction,
    count,
    save: (rows) => prisma.$transaction(async (tx) => {
      const start = await lockNextBatchPosition(args.schema, projectId, batchId, tx);
      // insertVariations applies the audit context carried by the generated rows.
      return insertVariations(
        args.schema,
        rows.map((draft, index) => ({ ...draft, batchPosition: start + index })),
        tx
      );
    }),
    auditContext,
  });
}
