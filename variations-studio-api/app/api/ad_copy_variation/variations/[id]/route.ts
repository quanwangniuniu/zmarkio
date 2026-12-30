import { NextResponse } from 'next/server';

import { readJsonBody, responseFromUnknown } from '@/lib/bulk';
import { readDraftFields } from '@/lib/variationCopy';
import { withVariationAudit } from '@/src/repo/variation.repo';
import { deleteVariationById, updateVariationFields } from '@/lib/variationStore';
import { loadOwnedVariation, serializeVariation } from '@/lib/variations';
import { getPlatformSpec, listPlatformIds, type PlatformSpec } from '@/src/platforms';
import { applyCtaPolicy } from '@/src/platforms/cta';
import { formatCopyViolation, validateCopy } from '@/src/platforms/validateCopy';

export const dynamic = 'force-dynamic';

const WRITABLE_STATUSES = new Set(['draft', 'reviewed']);
const REQUEST_ROUTE = '/api/ad_copy_variation/variations/[id]/';

// The path segment is a slug; the param stays named `id` to keep the Django URL.
type RouteContext = { params: { id: string } };

export async function GET(request: Request, context: RouteContext) {
  const loaded = await loadOwnedVariation(request, context.params.id);
  if (!loaded.ok) return loaded.response;
  return NextResponse.json(serializeVariation(loaded.row));
}

function copyEditErrors(spec: PlatformSpec, copy: Readonly<Record<string, string | undefined>>): string[] {
  const errors = validateCopy(spec, copy).map(formatCopyViolation);
  const { cta } = spec;
  if (cta.kind === 'enum') {
    const value = copy[cta.field];
    if (value !== undefined && !cta.values.includes(value)) {
      const example = applyCtaPolicy(cta, value);
      errors.push(`${cta.field} must exactly match an allowed value (for example, ${example})`);
    }
  }
  return errors;
}

export async function PATCH(request: Request, context: RouteContext) {
  const loaded = await loadOwnedVariation(request, context.params.id);
  if (!loaded.ok) return loaded.response;

  const json = await readJsonBody(request);
  if (!json.ok) return json.response;
  const { body } = json;

  if ('project' in body) {
    return NextResponse.json(
      { error: 'project cannot be modified' },
      { status: 400 }
    );
  }

  const status = body.status;
  if (status !== undefined && (typeof status !== 'string' || !WRITABLE_STATUSES.has(status))) {
    return NextResponse.json({ error: 'status must be draft or reviewed' }, { status: 400 });
  }

  try {
    const { platform } = loaded.row;
    const spec = listPlatformIds().includes(platform) ? getPlatformSpec(platform) : undefined;
    const fields = readDraftFields(body, spec, 'patch');
    if (spec) {
      const errors = copyEditErrors(spec, fields);
      if (errors.length) {
        return NextResponse.json({ error: errors.join('. ') }, { status: 400 });
      }
    }
    // Unregistered historical platforms can still edit their legacy text columns.
    const patch = spec ? { fields, status } : { ...fields, status };
    const updated = await withVariationAudit(
      { actorId: loaded.userId, requestRoute: REQUEST_ROUTE },
      (tx) => updateVariationFields(loaded.schema, loaded.row, patch, tx)
    );
    return NextResponse.json(serializeVariation(updated));
  } catch (error) {
    return responseFromUnknown(error);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const loaded = await loadOwnedVariation(request, context.params.id);
  if (!loaded.ok) return loaded.response;

  await withVariationAudit(
    { actorId: loaded.userId, requestRoute: REQUEST_ROUTE },
    (tx) => deleteVariationById(loaded.schema, loaded.row.id, tx)
  );
  return new NextResponse(null, { status: 204 });
}
