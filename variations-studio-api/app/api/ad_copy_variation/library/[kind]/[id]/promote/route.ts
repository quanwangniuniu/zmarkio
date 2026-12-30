import { NextResponse } from 'next/server';

import { responseFromUnknown } from '@/lib/bulk';
import { libraryDetail, loadLibraryItem, promoteSimilar } from '@/src/domains/library';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string; id: string } };

export async function POST(request: Request, context: RouteContext) {
  if (context.params.kind !== 'similar') {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;

  try {
    const { source, created, analysisError } = await promoteSimilar({
      schema: loaded.auth.schema,
      userId: loaded.auth.userId,
      similar: loaded.row,
    });
    return NextResponse.json(
      { ...(await libraryDetail(loaded.auth.schema, 'sources', source)), created, analysis_error: analysisError },
      { status: created ? 201 : 200 },
    );
  } catch (err) {
    return responseFromUnknown(err);
  }
}
