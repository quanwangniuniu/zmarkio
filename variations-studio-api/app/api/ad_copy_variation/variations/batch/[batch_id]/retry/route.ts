import { NextResponse } from 'next/server';

import { isAuthFailure } from '@/lib/auth';
import { requireStudioContext } from '@/lib/tenant';
import { retryGeneration } from '@/src/domains/generate/orchestrator';
import { readJsonBody, responseFromUnknown } from '@/src/platform/http';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: { batch_id: string } }) {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) {
    return NextResponse.json({ detail: auth.error }, { status: auth.status });
  }

  const json = await readJsonBody(request);
  if (!json.ok) return json.response;

  try {
    const payload = await retryGeneration({
      schema: auth.schema,
      organizationId: auth.organizationId,
      userId: auth.userId,
      body: json.body,
    }, params.batch_id);
    return NextResponse.json(payload, { status: 202 });
  } catch (err) {
    return responseFromUnknown(err);
  }
}
