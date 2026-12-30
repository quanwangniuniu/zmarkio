import { NextResponse } from 'next/server';

import { responseFromUnknown } from '@/lib/bulk';
import { analyseSource, libraryDetail, loadLibraryItem } from '@/src/domains/library';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string; id: string } };

export async function POST(request: Request, context: RouteContext) {
  if (context.params.kind !== 'sources') {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;

  try {
    const row = await analyseSource(loaded.auth.schema, loaded.row);
    return NextResponse.json(await libraryDetail(loaded.auth.schema, 'sources', row));
  } catch (err) {
    return responseFromUnknown(err);
  }
}
