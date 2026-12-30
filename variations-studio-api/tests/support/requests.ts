import { callOllamaJson } from '@/src/ai/providers/ollama';

const ORIGIN = 'http://studio.test';
const DIGEST_URL = 'http://ollama.test:11434/api/tags';

let fetchSpy: jest.SpiedFunction<typeof fetch> | undefined;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function requestMethod(input: RequestInfo | URL, init?: RequestInit): string {
  if (init?.method) return init.method.toUpperCase();
  if (typeof input !== 'string' && !(input instanceof URL)) return input.method.toUpperCase();
  return 'GET';
}

beforeEach(() => {
  if (!jest.isMockFunction(callOllamaJson)) return;
  const originalFetch = global.fetch;
  fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    if (requestUrl(input) === DIGEST_URL && requestMethod(input, init) === 'GET') {
      return new Response(
        JSON.stringify({
          models: [{ name: 'test-model', digest: 'a'.repeat(64) }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return originalFetch(input, init);
  });
});

afterEach(() => {
  fetchSpy?.mockRestore();
  fetchSpy = undefined;
});

type RequestOptions = {
  token?: string;
  authorization?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
};

export function studioRequest(path: string, options: RequestOptions = {}): Request {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.authorization !== undefined) {
    headers.Authorization = options.authorization;
  } else if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

export async function readJson(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}
