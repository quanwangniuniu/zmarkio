import { NextResponse } from 'next/server';

import { readJsonBody, responseFromUnknown } from '@/lib/bulk';
import {
  blockedDeleteResponse,
  dependentCounts,
  libraryDetail,
  loadLibraryItem,
  readEvaluationPatch,
} from '@/src/domains/library';
import { deleteLibraryItem, updateLibraryItem } from '@/src/repo';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string; id: string } };

export async function GET(request: Request, context: RouteContext) {
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;
  return NextResponse.json(await libraryDetail(loaded.auth.schema, loaded.kind, loaded.row));
}

export async function PATCH(request: Request, context: RouteContext) {
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;
  const json = await readJsonBody(request);
  if (!json.ok) return json.response;

  try {
    const values = readEvaluationPatch(loaded.kind, json.body);
    const row = await updateLibraryItem(loaded.auth.schema, loaded.kind, loaded.row.id, values);
    return NextResponse.json(await libraryDetail(loaded.auth.schema, loaded.kind, row));
  } catch (err) {
    return responseFromUnknown(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const loaded = await loadLibraryItem(request, context.params.kind, context.params.id);
  if (!loaded.ok) return loaded.response;
  const { auth, kind, row } = loaded;

  const counts = await dependentCounts(auth.schema, kind, row.id);
  if (Object.keys(counts).length) return blockedDeleteResponse(kind, counts);

  await deleteLibraryItem(auth.schema, kind, row.id);
  return new NextResponse(null, { status: 204 });
}
