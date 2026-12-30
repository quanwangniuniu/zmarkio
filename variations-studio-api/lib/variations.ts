import { NextResponse } from 'next/server';

import { isAuthFailure } from '@/lib/auth';
import { isActiveProjectMember, toJsonSafe } from '@/lib/projects';
import { requireStudioContext } from '@/lib/tenant';
import type { VariationRow } from '@/lib/variationStore';
import { findVariationBySlug as findBySlug } from '@/lib/variationStore';

export function serializeVariation(row: VariationRow) {
  return {
    id: toJsonSafe(row.id),
    slug: row.slug,
    project: toJsonSafe(row.projectId),
    creative: toJsonSafe(row.creativeId),
    source_mode: row.sourceMode,
    source_ref: row.sourceRef,
    platform: row.platform,
    fields: row.fields,
    validation_warning: row.validationWarning,
    hook: row.hook,
    headline: row.headline,
    description: row.description,
    cta: row.cta,
    instruction: row.instruction,
    model_name: row.modelName,
    prompt_version: row.promptVersion,
    batch_id: row.batchId,
    batch_position: row.batchPosition,
    status: row.status,
    created_by: toJsonSafe(row.createdById),
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * Detail lookups are slug-only, matching core.slug_mixins.SlugLookupViewSetMixin:
 * "Numeric identifiers are not resolved and yield 404." lib/slugs.ts already
 * prefixes purely numeric slugs so the two halves cannot collide.
 */
export async function findVariationBySlug(schema: string, slug: string) {
  return findBySlug(schema, slug);
}

export type LoadedVariation =
  | { ok: false; response: NextResponse }
  | { ok: true; schema: string; organizationId: bigint; userId: number; row: VariationRow };

export async function loadOwnedVariation(
  request: Request,
  idOrSlug: string
): Promise<LoadedVariation> {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) {
    return {
      ok: false,
      response: NextResponse.json({ detail: auth.error }, { status: auth.status }),
    };
  }

  const row = await findVariationBySlug(auth.schema, idOrSlug);
  if (!row) {
    return {
      ok: false,
      response: NextResponse.json({ detail: 'Not found.' }, { status: 404 }),
    };
  }

  if (row.projectId) {
    const allowed = await isActiveProjectMember(
      auth.schema,
      auth.userId,
      row.projectId
    );
    if (!allowed) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: 'You are not a member of this project.' },
          { status: 403 }
        ),
      };
    }
  }

  return {
    ok: true,
    schema: auth.schema,
    organizationId: auth.organizationId,
    userId: auth.userId,
    row,
  };
}
