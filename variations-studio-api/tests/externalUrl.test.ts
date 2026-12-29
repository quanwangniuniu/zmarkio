import { randomUUID } from 'node:crypto';

import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { callOllamaJson } from '@/src/ai/providers/ollama';
import { ApiError } from '@/src/platform/http';
import { prisma } from '@/lib/prisma';
import { BrowserlessError, fetchUrlText } from '@/lib/urlFetch';
import { findBatchVariations, findVariationById } from '@/lib/variationStore';

import {
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
} from './support/fixtures';
import { batchStatus, finishedBatch, interruptBatch } from './support/generation';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

jest.mock('@/src/ai/providers/ollama', () => {
  const actual = jest.requireActual('@/src/ai/providers/ollama');

  return {
    ...actual,
    callOllamaJson: jest.fn(),
    getOllamaConfig: jest.fn(() => ({
      baseUrl: 'http://ollama.test:11434',
      model: 'test-model',
      timeoutMs: 5000,
    })),
  };
});

// Keep the real URL input and host checks at admission.
jest.mock('@/lib/urlFetch', () => {
  const actual = jest.requireActual('@/lib/urlFetch');
  return { ...actual, fetchUrlText: jest.fn() };
});

const ollamaMock = callOllamaJson as jest.MockedFunction<
  typeof callOllamaJson
>;
const fetchMock = fetchUrlText as jest.MockedFunction<typeof fetchUrlText>;

let fixture: StudioFixture;
let token: string;

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
});

afterAll(async () => {
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

afterEach(() => { jest.restoreAllMocks(); });

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockResolvedValue('Landing page copy about a product.');
  ollamaMock.mockResolvedValue({
    hook: 'URL hook',
    headline: 'URL headline',
    description: 'URL description',
    cta: 'LEARN_MORE',
  });
});

function generateExternal(overrides: Record<string, unknown> = {}) {
  return generate(
    studioRequest('/api/ad_copy_variation/variations/generate/', {
      token,
      body: {
        project_id: String(fixture.projectA),
        source_mode: 'external_url',
        count: 1,
        url: 'https://example.com/landing',
        ...overrides,
      },
    })
  );
}

describe('resuming an external URL batch', () => {
  const url = 'https://example.com/original';
  const source = () => ({ userId: fixture.memberUserId, source_mode: 'external_url', instruction: '', url });
  const preview = {
    status: 'preview', fields: { hook: 'Saved', headline: 'Ready', description: 'Original', cta: 'LEARN_MORE' },
  } as const;

  it('preserves previews after a blocked fetch and requires a fresh retry for the next interruption', async () => {
    const { batchId, resume, before, status } = await interruptBatch(fixture, token, source(), [null, preview]);
    const error = 'URL host resolves to a non-public address';
    fetchMock.mockRejectedValueOnce(new ApiError(400, error));
    const stopped = await finishedBatch(await resume(), token, fixture.projectA, ['interrupted']);
    expect(stopped).toEqual({ ...before, error, retry_until: expect.any(Number) });
    expect(stopped.retry_until).not.toBe(before.retry_until);
    expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(0);
    expect(ollamaMock).not.toHaveBeenCalled();

    const stale = await resume();
    expect(stale.status).toBe(202);
    expect(await readJson(stale)).toEqual({ batch_id: batchId });
    expect(await status()).toEqual(stopped);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const resumed = await resume({ retry_until: stopped.retry_until });
    const done = await finishedBatch(resumed, token, fixture.projectA);
    expect(done).toMatchObject({
      status: 'completed', count_succeeded: 2, results: [{ headline: 'URL headline' }, { fields: preview.fields }],
    });
    expect(done).not.toHaveProperty('error');
    expect(fetchMock.mock.calls).toEqual([[url], [url]]);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
  });

  it('fails normally if fetching fails with no previews to retain', async () => {
    const { batchId, resume } = await interruptBatch(fixture, token, source(), [null]);
    fetchMock.mockRejectedValueOnce(new BrowserlessError('Fetch failed'));
    const failed = await finishedBatch(await resume(), token, fixture.projectA);
    expect(failed).toMatchObject({ status: 'failed', error: 'Fetch failed', failed_indices: [0], results: [] });
    expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(0);
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('saves all-ready previews with the original URL without fetching or generating', async () => {
    const { resume } = await interruptBatch(fixture, token, source(), [preview]);
    const done = await finishedBatch(await resume(), token, fixture.projectA);
    expect(done).toMatchObject({
      status: 'completed', results: [{ source_mode: 'external_url', source_ref: url, fields: preview.fields }],
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ollamaMock).not.toHaveBeenCalled();
  });
});

describe('generate with source_mode=external_url', () => {
  it('persists a draft carrying the url as source_ref', async () => {
    const response = await generateExternal();

    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({ status: 'completed', count_requested: 1, count_succeeded: 1 });
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/landing');

    const results = body.results as { id: number }[];
    const row = await findVariationById(fixture.schema, BigInt(results[0].id));
    expect(row?.sourceMode).toBe('external_url');
    expect(row?.sourceRef).toBe('https://example.com/landing');
  });

  it('accepts a batch and its retry while a single fetch is still pending', async () => {
    let release!: (text: string) => void;
    fetchMock.mockReturnValueOnce(new Promise<string>(resolve => { release = resolve; }));
    const request = { batch_id: randomUUID() };
    const response = await generateExternal(request);
    try {
      expect(response.status).toBe(202);
      const retry = await generateExternal(request);
      expect(retry.status).toBe(202);
      expect(await readJson(retry)).toEqual(request);
      const progress = await batchStatus(request.batch_id, token, fixture.projectA);
      expect(await readJson(progress)).toMatchObject({
        ...request, status: 'running', count_completed: 0, results: [],
      });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(ollamaMock).not.toHaveBeenCalled();
    } finally {
      release('Landing page copy');
    }

    const batch = await finishedBatch(response, token, fixture.projectA);
    expect(batch).toMatchObject({ ...request, status: 'completed', count_succeeded: 1 });
    expect(ollamaMock).toHaveBeenCalledTimes(1);
    expect(await findBatchVariations(fixture.schema, fixture.projectA, request.batch_id)).toHaveLength(1);
  });

  it('reuses the accepted batch without fetching again and rechecks the URL for a new ID', async () => {
    const request = { batch_id: randomUUID() };
    const batch = await finishedBatch(await generateExternal(request), token, fixture.projectA);
    expect(batch).toMatchObject({ ...request, status: 'completed' });

    fetchMock.mockRejectedValue(new ApiError(400, 'URL host resolves to a non-public address'));
    const retry = await generateExternal(request);
    expect(retry.status).toBe(202);
    expect(await readJson(retry)).toEqual(request);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const fresh = { batch_id: randomUUID() };
    const failed = await finishedBatch(await generateExternal(fresh), token, fixture.projectA);
    expect(failed).toMatchObject({
      ...fresh, status: 'failed', error: 'URL host resolves to a non-public address', results: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
  });

  it('returns the original failed batch on retry and only fetches again for a new ID', async () => {
    const request = { batch_id: randomUUID() };
    fetchMock.mockRejectedValueOnce(new BrowserlessError('Fetch failed'));
    const failed = await finishedBatch(await generateExternal(request), token, fixture.projectA);
    expect(failed).toMatchObject({ ...request, status: 'failed', error: 'Fetch failed', results: [] });
    expect(await finishedBatch(await generateExternal(request), token, fixture.projectA)).toEqual(failed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ollamaMock).not.toHaveBeenCalled();
    expect(await findBatchVariations(fixture.schema, fixture.projectA, request.batch_id)).toHaveLength(0);

    const fresh = { batch_id: randomUUID() };
    const batch = await finishedBatch(await generateExternal(fresh), token, fixture.projectA);
    expect(batch).toMatchObject({ ...fresh, status: 'completed', count_succeeded: 1 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    { url: undefined, error: 'url required for source_mode=external_url' },
    { url: 'ftp://example.com/file', error: 'url must be http or https' },
    { url: 'http://localhost/', error: 'URL host is not allowed' },
    { url: 'http://127.0.0.1/', error: 'URL host is not allowed' },
  ])('rejects $url without registering a batch', async ({ url, error }) => {
    const id = randomUUID();
    const response = await generateExternal({ url, batch_id: id });
    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({ error });
    expect((await batchStatus(id, token, fixture.projectA)).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it.each([
    { url: 'https://', error: 'Invalid page URL' },
    { url: 'https://reader@example.com/', error: 'URL credentials are not allowed' },
  ])('reports $error under the original ID without fetching', async ({ url, error }) => {
    const id = randomUUID();
    const response = await generateExternal({ url, batch_id: id });
    const failed = await finishedBatch(response, token, fixture.projectA);
    expect(failed).toMatchObject({ batch_id: id, status: 'failed', error, failed_indices: [0], results: [] });
    // Retry with the valid default URL so a missed duplicate would trigger a fetch.
    const retry = await generateExternal({ batch_id: id });
    expect(await finishedBatch(retry, token, fixture.projectA)).toEqual(failed);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ollamaMock).not.toHaveBeenCalled();
    expect(await findBatchVariations(fixture.schema, fixture.projectA, id)).toHaveLength(0);
  });

  const missingBase = 'BROWSERLESS_BASE is required when BROWSERLESS_API_KEY is set';
  const missingAddress = 'Browserless did not report the final URL and IP address';
  it.each([
    { count: 10, cause: new ApiError(400, 'URL host resolves to a non-public address'), error: 'URL host resolves to a non-public address' },
    { count: 10, cause: new ApiError(400, 'URL host is not allowed'), error: 'URL host is not allowed' },
    { count: 10, cause: new Error('Private upstream detail'), error: 'Browserless fetch failed' },
    { count: 10, cause: new BrowserlessError(missingBase), error: missingBase },
    { count: '10', cause: new BrowserlessError(missingAddress), error: missingAddress },
  ])('reports a background fetch failure as "$error" without an error log', async ({ count, cause, error }) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockRejectedValueOnce(cause);
    const id = randomUUID();
    const response = await generateExternal({ count, batch_id: id });
    const failed = await finishedBatch(response, token, fixture.projectA);
    expect(failed).toMatchObject({
      batch_id: id, status: 'failed', error, count_requested: 10, count_succeeded: 0, count_failed: 10,
      failed_indices: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], results: [],
    });
    expect(ollamaMock).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('reports a failed batch when the model fails after a successful fetch', async () => {
    ollamaMock.mockRejectedValue(new Error('model exploded'));

    const response = await generateExternal();

    const body = await finishedBatch(response, token, fixture.projectA);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({
      status: 'failed',
      count_requested: 1,
      count_succeeded: 0,
      count_failed: 1,
    });
  });
});
