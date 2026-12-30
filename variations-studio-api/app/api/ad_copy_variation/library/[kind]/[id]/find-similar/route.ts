import { NextResponse } from 'next/server';

import { responseFromUnknown } from '@/lib/bulk';
import { findSimilar, isWeightPreset, loadLibraryItem } from '@/src/domains/library';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string; id: string } };

export async function GET(request: Request, context: RouteContext) {
  if (context.params.kind !== 'sources') {
    return NextResponse.json({ detail: 'Not found.' }, { status: 404 });
  }
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;

  const params = new URL(request.url).searchParams;
  const preset = params.get('preset') || 'default';
  if (!isWeightPreset(preset)) {
    return NextResponse.json({ error: 'preset must be default or market' }, { status: 400 });
  }

  try {
    return NextResponse.json(await findSimilar({
      schema: loaded.auth.schema,
      userId: loaded.auth.userId,
      source: loaded.row,
      preset,
      samePlatform: params.get('same_platform') === 'true',
    }));
  } catch (err) {
    return responseFromUnknown(err);
  }
}
