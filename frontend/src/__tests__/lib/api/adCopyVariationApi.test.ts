import api, { LLM_BATCH_TIMEOUT_MS } from '@/lib/api';
import {
  generateVariation, getVariationBatchStatus, listAiVariations, listPlatforms, retryVariationBatch, updateVariation,
} from '@/lib/api/adCopyVariationApi';
import type { StudioPlatformSpec } from '@/types/adCopyVariation';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  LLM_BATCH_TIMEOUT_MS: 1234,
  default: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

const mockApi = api as jest.Mocked<typeof api>;

it('retrieves the ordered platform specifications', async () => {
  const platforms: StudioPlatformSpec[] = [{
    id: 'preview', display_name: 'Preview', supports_copy_writes: false, fields: [
      { key: 'ad_text', label: 'Ad text', required: true, type: 'string', limits: { max_chars: 100 } },
    ], cta: { kind: 'none' },
  }];
  mockApi.get.mockResolvedValueOnce({ data: { platforms } });

  await expect(listPlatforms()).resolves.toEqual(platforms);
  expect(mockApi.get).toHaveBeenCalledWith('/api/ad_copy_variation/platforms/');
});

it.each([
  { label: 'with a platform', filters: { platform: 'text', batch_id: 'batch-1' } },
  { label: 'without a platform', filters: {} },
])('lists drafts $label', async ({ filters }) => {
  mockApi.get.mockResolvedValueOnce({ data: { results: [], count: 0 } });
  const params = { project_id: 7, ...filters };

  await listAiVariations(params);

  expect(mockApi.get).toHaveBeenLastCalledWith('/api/ad_copy_variation/variations/', { params });
});

const batchId = 'b85049b3-3575-430e-a473-b1bd1fada04e';
const otherId = '3ad2ba77-337f-42be-8475-9414579d8ff1';

describe('generateVariation', () => {
  const request = {
    project_id: 7, batch_id: batchId, source_mode: 'custom' as const, platform: 'text', base_copy: { ad_text: 'Source' },
  };
  const urlRequest = { project_id: 7, batch_id: batchId, source_mode: 'external_url' as const, url: 'https://example.com' };
  const fetchFailure = {
    batch_id: batchId, count_requested: 1, count_succeeded: 0, count_failed: 1,
    results: [], failed_indices: [0], error: 'Browserless fetch failed',
  };

  it('sends the client ID, target platform and custom source and returns the matching receipt', async () => {
    mockApi.post.mockResolvedValueOnce({ status: 202, data: { batch_id: batchId } });
    await expect(generateVariation(request)).resolves.toEqual({ batch_id: batchId });
    expect(mockApi.post).toHaveBeenCalledWith(
      '/api/ad_copy_variation/variations/generate/', { ...request, count: 1 }, { timeout: LLM_BATCH_TIMEOUT_MS }
    );
  });

  it.each([
    { status: 200, data: { batch_id: batchId } },
    { status: 202, data: { batch_id: otherId } },
    { status: 202, data: {} },
  ])('rejects an invalid receipt %j', async response => {
    mockApi.post.mockResolvedValueOnce(response);
    await expect(generateVariation(request)).rejects.toThrow(/receipt/i);
  });

  it.each([
    { status: 502, data: fetchFailure },
    { status: 400, data: fetchFailure },
  ])('propagates request errors without treating them as batch results %j', async response => {
    const error = { isAxiosError: true, response };
    mockApi.post.mockRejectedValueOnce(error);
    await expect(generateVariation(urlRequest)).rejects.toBe(error);
  });
});

it('resumes only the original project, batch and interruption and checks the receipt', async () => {
  const retryUntil = Date.now() + 60_000;
  mockApi.post.mockResolvedValueOnce({ status: 202, data: { batch_id: batchId } })
    .mockResolvedValueOnce({ status: 202, data: { batch_id: otherId } });
  await expect(retryVariationBatch('7', batchId, retryUntil)).resolves.toEqual({ batch_id: batchId });
  expect(mockApi.post).toHaveBeenLastCalledWith(
    `/api/ad_copy_variation/variations/batch/${batchId}/retry/`,
    { project_id: '7', retry_until: retryUntil }, { timeout: LLM_BATCH_TIMEOUT_MS }
  );
  await expect(retryVariationBatch('7', batchId, retryUntil)).rejects.toThrow(/receipt/i);
});

describe('getVariationBatchStatus', () => {
  const batch = { batch_id: batchId, platform: 'text', results: [] };
  const draft = { id: 27, slug: 'offer', status: 'draft', platform: 'text', fields: { ad_text: 'Offer' } };
  const progress = {
    ...batch, status: 'running', count_requested: 3, count_completed: 2,
    items: [null, { status: 'preview', fields: draft.fields }, { status: 'failed', error: 'Model busy' }],
  };
  const completed = {
    ...batch, status: 'completed', count_requested: 1, count_completed: 1, count_succeeded: 1,
    count_failed: 0, failed_indices: [], results: [draft],
  };

  it('preserves the platform warning in a preview and in the saved result', async () => {
    const fields = { ad_text: 'Offer', call_to_action: 'LEARN_MORE' };
    const validation_warning = { field: 'call_to_action', rule: 'cta_fallback', replacement: 'LEARN_MORE' };
    const item = { status: 'preview', fields, validation_warning };
    const row = { ...draft, platform: 'tiktok', fields, validation_warning };
    mockApi.get.mockResolvedValueOnce({ data: { ...progress, platform: 'tiktok', count_requested: 1, count_completed: 1, items: [item] } })
      .mockResolvedValueOnce({ data: { ...completed, platform: 'tiktok', results: [row] } });

    await expect(getVariationBatchStatus(7, batchId)).resolves.toMatchObject({ items: [item] });
    await expect(getVariationBatchStatus(7, batchId)).resolves.toMatchObject({ results: [row] });
  });

  it('reads ordered progress for the requested project and forwards cancellation', async () => {
    const { signal } = new AbortController();
    mockApi.get.mockResolvedValueOnce({ data: progress });
    await expect(getVariationBatchStatus(7, batchId, signal)).resolves.toEqual(progress);
    expect(mockApi.get).toHaveBeenLastCalledWith(
      `/api/ad_copy_variation/variations/batch/${batchId}/status/`, { params: { project_id: 7 }, signal }
    );
  });

  it.each([
    completed,
    { ...completed, count_requested: null, count_completed: null, count_succeeded: null, count_failed: null, failed_indices: null },
    { ...batch, status: 'failed', count_requested: 1, count_completed: 1, count_succeeded: 0, count_failed: 1,
      failed_indices: [0], error: 'Model busy' },
  ])('returns the terminal summary without inventing missing counts %j', async data => {
    mockApi.get.mockResolvedValueOnce({ data });
    await expect(getVariationBatchStatus('7', batchId)).resolves.toEqual(data);
  });

  it.each([
    { ...progress, batch_id: otherId },
    { ...progress, status: 'interrupted' },
    { ...progress, status: 'interrupted', retry_until: 'later' },
    { ...progress, status: 'interrupted', retry_until: null, error: {} },
    { ...progress, items: [null, { status: 'preview' }, null], count_completed: 1 },
    { ...completed, results: [{ status: 'draft' }] },
    { ...completed, results: [{ ...draft, fields: null }] },
    { ...completed, status: 'unknown' },
  ])('rejects mismatched or malformed status %j', async data => {
    mockApi.get.mockResolvedValueOnce({ data });
    await expect(getVariationBatchStatus(7, batchId)).rejects.toThrow(/batch/i);
  });
});

describe('updateVariation', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  const invalidSlugs: Array<string | undefined> = [undefined, '', '   '];

  it.each(invalidSlugs)('rejects invalid draft slug %p without sending a PATCH', async (slug) => {
    await expect(updateVariation(slug as string, { fields: { headline: 'Edited headline' } })).rejects.toThrow(/slug/i);
    expect(mockApi.patch).not.toHaveBeenCalled();
  });

  it('patches the draft by slug and returns the updated draft', async () => {
    const fields = { ad_text: 'Edited text' };
    const draft = { id: 27, slug: 'summer-offer', platform: 'text', fields };
    mockApi.patch.mockResolvedValueOnce({ data: draft });

    const updated = await updateVariation(draft.slug, { fields });

    expect(mockApi.patch).toHaveBeenCalledWith('/api/ad_copy_variation/variations/summer-offer/', { fields });
    expect(updated).toEqual(draft);
  });
});
