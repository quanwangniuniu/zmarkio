import { NextResponse, type NextRequest } from 'next/server';

import { log, REQUEST_ID_HEADER } from '@/lib/logger';

export function middleware(request: NextRequest) {
  const requestId = request.headers.get(REQUEST_ID_HEADER) || crypto.randomUUID();
  const headers = new Headers(request.headers);
  headers.set(REQUEST_ID_HEADER, requestId);

  log('info', 'request', {
    request_id: requestId,
    method: request.method,
    path: request.nextUrl.pathname,
  });

  const response = NextResponse.next({ request: { headers } });
  response.headers.set(REQUEST_ID_HEADER, requestId);
  return response;
}
