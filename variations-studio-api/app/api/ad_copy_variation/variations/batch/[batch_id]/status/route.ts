import { NextResponse } from 'next/server';

import { isAuthFailure } from '@/lib/auth';
import { requireProjectForUser } from '@/lib/projects';
import { requireStudioContext } from '@/lib/tenant';
import { findBatchVariations } from '@/lib/variationStore';
import { serializeVariation } from '@/lib/variations';
import { getGenerationBatch } from '@/src/domains/generate/batchStore';
import { isUuid, responseFromUnknown } from '@/src/platform/http';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: { batch_id: string } }) {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) {
    return NextResponse.json({ detail: auth.error }, { status: auth.status });
  }

  const projectId = new URL(request.url).searchParams.get('project_id');
  const project = await requireProjectForUser(auth.schema, auth.userId, projectId);
  if (!project.ok) {
    return NextResponse.json({ [project.field]: project.error }, { status: project.status });
  }

  const batchId = params.batch_id.toLowerCase();
  if (!isUuid(batchId)) {
    return NextResponse.json({ detail: 'Invalid batch_id.' }, { status: 400 });
  }

  let batch;
  try {
    batch = await getGenerationBatch({
      schema: auth.schema, organizationId: auth.organizationId, projectId: project.projectId, batchId,
    });
  } catch (error) {
    return responseFromUnknown(error);
  }
  if (batch?.state.status === 'running' || batch?.state.status === 'interrupted') {
    return NextResponse.json({
      batch_id: batchId,
      platform: batch.platform,
      count_requested: batch.count,
      count_completed: batch.state.items.filter(item => item !== null).length,
      ...batch.state,
      ...(batch.state.status === 'interrupted'
        ? { retry_until: batch.userId === auth.userId ? batch.retryUntil : null }
        : {}),
      results: [],
    });
  }

  const rows = await findBatchVariations(auth.schema, project.projectId, batchId);
  const results = rows.filter(row => !row.isDeleted).map(serializeVariation);
  if (!batch && !rows.length) {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }

  // After expiry or a lost commit receipt, the original counts are unknown.
  const summary = batch?.state.status === 'stored' ? undefined : batch;
  return NextResponse.json({
    batch_id: batchId,
    platform: batch?.platform ?? results[0]?.platform ?? rows[0].platform,
    count_requested: summary?.count ?? null,
    count_completed: summary?.count ?? null,
    ...(summary?.state ?? { status: 'completed', count_succeeded: null, count_failed: null, failed_indices: null }),
    results,
  });
}
