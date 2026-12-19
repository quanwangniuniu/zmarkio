import { GET } from '@/app/metrics/route';
import { metrics } from '@/lib/metrics';
import { fetchUrlText } from '@/lib/urlFetch';
import { callOllamaJson } from '@/src/ai/providers/ollama';
import type { CopyGenerator, CopyJson } from '@/src/ai/types';
import { generateDrafts } from '@/src/domains/generate/orchestrator';
import { metaSpec } from '@/src/platforms/meta';

const originalEnv = process.env;
const originalFetch = global.fetch;
const fetchMock = jest.fn();

async function scrape(): Promise<string> {
  const response = await GET();
  return response.text();
}

const fields = { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'SHOP_NOW' };

function runDrafts(copy: CopyJson, count: number) {
  const generator: CopyGenerator = {
    modelName: 'test-model',
    generateCopy: jest.fn().mockResolvedValue(copy),
    getErrorMessage: () => null,
  };
  return generateDrafts({
    spec: metaSpec,
    userPrompt: 'user',
    count,
    generator,
    batchId: null,
    source: {
      sourceMode: 'custom',
      sourceRef: '',
      instruction: '',
      creativeId: null,
      projectId: BigInt(12),
      createdById: BigInt(7),
    },
    save: async (rows) => rows.map((row, index) => ({
      ...row,
      ...fields,
      id: BigInt(index + 1),
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
      isDeleted: false,
      baseCopy: null,
    })),
  });
}

describe('GET /metrics', () => {
  beforeEach(() => {
    metrics.registry.resetMetrics();
    fetchMock.mockReset();
    process.env = {
      ...originalEnv,
      OLLAMA_BASE_URL: 'http://ollama.test:11434',
      OLLAMA_MODEL: 'test-model',
      BROWSERLESS_API_KEY: 'test-key',
      BROWSERLESS_BASE: 'http://browserless.test',
    };
    global.fetch = fetchMock as typeof fetch;
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    process.env = originalEnv;
    global.fetch = originalFetch;
  });

  it('answers in the Prometheus text format with every metric', async () => {
    const response = await GET();
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    for (const name of [
      'studio_generate_requests_total',
      'studio_generate_failures_total',
      'studio_ollama_request_duration_seconds',
      'studio_ollama_in_flight_requests',
      'studio_variations_saved_total',
      'studio_browserless_fetch_duration_seconds',
      'studio_browserless_fetch_failures_total',
    ]) {
      expect(body).toContain(`# TYPE ${name} `);
    }
  });

  it('counts generate requests and saved variations', async () => {
    await runDrafts(fields, 2);

    const body = await scrape();
    expect(body).toContain('studio_generate_requests_total 1');
    expect(body).toContain('studio_variations_saved_total 2');
  });

  it('counts copies that still exceed the platform limits as failures', async () => {
    await runDrafts({ ...fields, headline: 'x'.repeat(41) }, 1);

    const body = await scrape();
    expect(body).toContain('studio_generate_failures_total{code="field_limits"} 1');
    expect(body).toContain('studio_variations_saved_total 0');
  });

  it('records Ollama latency and failures by error code', async () => {
    fetchMock.mockResolvedValue(new Response('{}', { status: 404 }));

    await expect(callOllamaJson('system', 'user', metaSpec)).rejects.toMatchObject({
      code: 'model_not_found',
    });

    const body = await scrape();
    expect(body).toContain('studio_generate_failures_total{code="model_not_found"} 1');
    expect(body).toContain('studio_ollama_request_duration_seconds_count 1');
    expect(body).toContain('studio_ollama_in_flight_requests 0');
  });

  it('records Browserless latency and failures', async () => {
    fetchMock.mockResolvedValue(new Response('', { status: 500 }));
    await expect(fetchUrlText('https://example.com/landing')).rejects.toThrow(
      'Browserless fetch failed: status=500'
    );

    const body = await scrape();
    expect(body).toContain('studio_browserless_fetch_failures_total 1');
    expect(body).toContain('studio_browserless_fetch_duration_seconds_count 1');
  });
});
