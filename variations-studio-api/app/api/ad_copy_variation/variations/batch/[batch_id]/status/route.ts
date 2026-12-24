import { NextResponse } from 'next/server';

import { isAuthFailure } from '@/lib/auth';
import { requireProjectForUser } from '@/lib/projects';
import { requireStudioContext } from '@/lib/tenant';
import { findBatchVariations } from '@/lib/variationStore';
import { serializeVariation } from '@/lib/variations';
import { getGenerationBatch } from '@/src/domains/generate/batchStore';
import { isUuid } from '@/src/platform/http';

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

  const batch = getGenerationBatch({ organizationId: auth.organizationId, projectId: project.projectId, batchId });
  if (batch?.state.status === 'running') {
    return NextResponse.json({
      batch_id: batchId,
      platform: batch.platform,
      count_requested: batch.count,
      count_completed: batch.state.items.filter(item => item !== null).length,
      ...batch.state,
      results: [],
    });
  }

  const rows = await findBatchVariations(auth.schema, project.projectId, batchId);
  const results = rows.filter(row => !row.isDeleted).map(serializeVariation);
  if (!batch && !rows.length) {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }

  // After expiry only the surviving drafts are known, not the original counts.
  return NextResponse.json({
    batch_id: batchId,
    platform: batch?.platform ?? results[0]?.platform ?? rows[0].platform,
    count_requested: batch?.count ?? null,
    count_completed: batch?.count ?? null,
    ...(batch?.state ?? { status: 'completed', count_succeeded: null, count_failed: null, failed_indices: null }),
    results,
  });
}
