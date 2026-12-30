import { NextResponse } from 'next/server';

import { responseFromUnknown } from '@/lib/bulk';
import {
  libraryDetail,
  parseLibraryFilter,
  readCreateValues,
  serializeLibraryRow,
  startLibraryRequest,
} from '@/src/domains/library';
import { insertLibraryItem, listLibraryItems } from '@/src/repo';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { kind: string } };

export async function GET(request: Request, context: RouteContext) {
  const started = await startLibraryRequest(request, context.params.kind, false);
  if (!started.ok) return started.response;

  try {
    const { filter, page, pageSize } = parseLibraryFilter(new URL(request.url), started.projectId);
    const { count, rows } = await listLibraryItems(started.auth.schema, started.kind, filter, page, pageSize);
    return NextResponse.json({
      count,
      page,
      page_size: pageSize,
      results: rows.map(serializeLibraryRow),
    });
  } catch (err) {
    return responseFromUnknown(err);
  }
}

export async function POST(request: Request, context: RouteContext) {
  const started = await startLibraryRequest(request, context.params.kind, true);
  if (!started.ok) return started.response;
  const { auth, kind, projectId, body } = started;

  try {
    const values = await readCreateValues(auth.schema, kind, projectId, body, auth.userId);
    const row = await insertLibraryItem(auth.schema, kind, {
      ...values,
      project_id: projectId,
      created_by_id: BigInt(auth.userId),
    });
    return NextResponse.json(await libraryDetail(auth.schema, kind, row), { status: 201 });
  } catch (err) {
    return responseFromUnknown(err);
  }
}
