import { headers } from 'next/headers';
import { NextRequest } from 'next/server';

import { log } from '@/lib/logger';
import { middleware } from '@/middleware';

jest.mock('next/headers', () => ({ headers: jest.fn() }));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function lastLine(spy: jest.SpyInstance): Record<string, unknown> {
  return JSON.parse(spy.mock.calls[spy.mock.calls.length - 1][0] as string);
}

describe('structured logging', () => {
  let logSpy: jest.SpyInstance;
  let errorSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(headers).mockImplementation(() => {
      throw new Error('outside a request');
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('gives a request an ID, forwards it to the route and returns it', () => {
    const response = middleware(
      new NextRequest('http://studio.test/api/me', { method: 'GET' })
    );

    const requestId = response.headers.get('x-request-id');
    expect(requestId).toMatch(UUID);
    expect(response.headers.get('x-middleware-request-x-request-id')).toBe(requestId);
    expect(lastLine(logSpy)).toMatchObject({
      level: 'info',
      msg: 'request',
      request_id: requestId,
      method: 'GET',
      path: '/api/me',
    });
  });

  it('keeps a request ID supplied by the caller', () => {
    const response = middleware(
      new NextRequest('http://studio.test/health', {
        headers: { 'x-request-id': 'caller-id' },
      })
    );

    expect(response.headers.get('x-request-id')).toBe('caller-id');
    expect(lastLine(logSpy).request_id).toBe('caller-id');
  });

  it('writes one JSON line carrying the current request ID', () => {
    jest.mocked(headers).mockReturnValue(
      new Headers({ 'x-request-id': 'route-id' }) as unknown as ReturnType<typeof headers>
    );

    log('error', 'Ollama request failed', { status: 500 });

    expect(lastLine(errorSpy)).toEqual({
      time: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      level: 'error',
      msg: 'Ollama request failed',
      request_id: 'route-id',
      status: 500,
    });
  });
});
