import { NextResponse } from 'next/server';

import { readJsonBody, responseFromUnknown } from '@/lib/bulk';
import { loadOwnedVariation } from '@/lib/variations';
import { generateMoreLikeThis } from '@/src/domains/generate';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { id: string } };

export async function POST(request: Request, context: RouteContext) {
  const loaded = await loadOwnedVariation(request, context.params.id);
  if (!loaded.ok) return loaded.response;

  const json = await readJsonBody(request);
  if (!json.ok) return json.response;

  try {
    const payload = await generateMoreLikeThis({
      schema: loaded.schema,
      organizationId: loaded.organizationId,
      userId: loaded.userId,
      row: loaded.row,
      body: json.body,
    });
    const status = payload.count_succeeded === 0 ? 502 : 200;
    return NextResponse.json(payload, { status });
  } catch (err) {
    return responseFromUnknown(err);
  }
}
