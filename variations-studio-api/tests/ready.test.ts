import { GET } from '@/app/ready/route';
import { prisma } from '@/lib/prisma';

import { readJson } from './support/requests';

const originalEnv = process.env;
const originalFetch = global.fetch;
const fetchMock = jest.fn();

function tagsResponse(names: string[]): Response {
  return new Response(
    JSON.stringify({ models: names.map((name) => ({ name })) }),
    { status: 200, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('GET /ready', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    fetchMock.mockReset();
    process.env = {
      ...originalEnv,
      OLLAMA_BASE_URL: 'http://ollama.test:11434',
      OLLAMA_MODEL: 'test-model',
    };
    global.fetch = fetchMock as typeof fetch;
  });

  afterAll(async () => {
    process.env = originalEnv;
    global.fetch = originalFetch;
    await prisma.$disconnect();
  });

  it('returns 200 when the database, Ollama and the model are available', async () => {
    fetchMock.mockResolvedValue(tagsResponse(['test-model:latest']));

    const response = await GET();

    expect(response.status).toBe(200);
    expect(fetchMock.mock.calls[0][0]).toBe('http://ollama.test:11434/api/tags');
    await expect(readJson(response)).resolves.toEqual({
      ok: true,
      checks: {
        database: { ok: true },
        ollama: { ok: true },
        model: { ok: true },
      },
    });
  });

  it('returns 503 naming the database when Postgres is down', async () => {
    fetchMock.mockResolvedValue(tagsResponse(['test-model:latest']));
    jest.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('connection refused'));

    const response = await GET();
    const body = await readJson(response);

    expect(response.status).toBe(503);
    expect(body.checks).toEqual({
      database: { ok: false, error: 'Postgres did not answer SELECT 1.' },
      ollama: { ok: true },
      model: { ok: true },
    });
  });

  it('returns 503 naming the model when it is not installed', async () => {
    fetchMock.mockResolvedValue(tagsResponse(['other-model:latest']));

    const response = await GET();
    const body = await readJson(response);

    expect(response.status).toBe(503);
    expect(body.checks).toEqual({
      database: { ok: true },
      ollama: { ok: true },
      model: { ok: false, error: 'Model "test-model" is not installed in Ollama.' },
    });
  });

  it('returns 503 naming Ollama when it is unreachable', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const response = await GET();
    const body = await readJson(response);

    expect(response.status).toBe(503);
    expect(body.checks).toMatchObject({
      database: { ok: true },
      ollama: { ok: false, error: 'Ollama is not reachable at http://ollama.test:11434.' },
    });
  });
});
