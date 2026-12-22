import { NextResponse } from 'next/server';

import { readJsonBody, responseFromUnknown } from '@/lib/bulk';
import { applyPattern, libraryDetail, loadLibraryItem } from '@/src/domains/library';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string; id: string } };

export async function POST(request: Request, context: RouteContext) {
  if (context.params.kind !== 'patterns') {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;

  try {
    const row = await applyPattern({
      schema: loaded.auth.schema,
      userId: loaded.auth.userId,
      pattern: loaded.row,
      body: json.body,
    });
    return NextResponse.json(await libraryDetail(loaded.auth.schema, 'contents', row), { status: 201 });
  } catch (err) {
    return responseFromUnknown(err);
  }
}
