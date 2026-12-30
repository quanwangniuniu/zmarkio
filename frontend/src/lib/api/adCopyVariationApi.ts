import api, { LLM_BATCH_TIMEOUT_MS, LONG_REQUEST_TIMEOUT_MS } from '@/lib/api';
import { filenameFromContentDisposition } from '@/lib/downloadBlob';
import type {
  AdCopyVariation,
  AdCopyVariationCopy,
  AdCopyVariationSourceMode,
  AdCopyVariationStatus,
  BatchFieldFailure,
  BatchGenerateResponse,
  GenerateVariationRequest,
  SaveVariationRequest,
  StudioPlatformSpec,
  VariationBatchProgress,
  VariationBatchStatus,
} from '@/types/adCopyVariation';

const BASE = '/api/ad_copy_variation/variations';

/** The default 10s timeout could offer Retry while Studio is still accepting the batch. */
const GENERATE_TIMEOUT_MS = LLM_BATCH_TIMEOUT_MS;

function parseBatchFieldFailure(value: unknown): BatchFieldFailure | null {
  if (!value || typeof value !== 'object') return null;
  const { index, violations } = value as Partial<BatchFieldFailure>;
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || !Array.isArray(violations)) return null;

  const validViolations = violations.filter(v =>
    v && typeof v.field === 'string' && typeof v.rule === 'string' &&
    typeof v.actual === 'number' && typeof v.limit === 'number'
  );
  return validViolations.length > 0 ? { index, violations: validViolations } : null;
}

function isDraftList(results: unknown): results is AdCopyVariation[] {
  return Array.isArray(results) && results.every(row =>
    typeof row?.id === 'number' && (row.status === 'draft' || row.status === 'reviewed') &&
    typeof row.slug === 'string' && typeof row.platform === 'string' &&
    row.fields && typeof row.fields === 'object' && !Array.isArray(row.fields)
  );
}

function parseBatchGenerateResponse(data: unknown): BatchGenerateResponse | null {
  if (!data || typeof data !== 'object') return null;
  const batch = data as BatchGenerateResponse;
  if (typeof batch.batch_id !== 'string' || !batch.batch_id) return null;
  if (!Number.isInteger(batch.count_requested) || batch.count_requested < 1) return null;
  if (!Number.isInteger(batch.count_succeeded) || batch.count_succeeded < 0) return null;
  if (!Number.isInteger(batch.count_failed) || batch.count_failed < 0) return null;
  if (batch.count_succeeded + batch.count_failed !== batch.count_requested) return null;
  if (!isDraftList(batch.results)) return null;
  if (!Array.isArray(batch.failed_indices) || batch.failed_indices.length !== batch.count_failed) return null;
  if (!batch.failed_indices.every(i => Number.isInteger(i) && i >= 0 && i < batch.count_requested)) return null;
  if (batch.error !== undefined && typeof batch.error !== 'string') return null;
  if (batch.field_failures === undefined) return batch;
  return {
    ...batch,
    field_failures: Array.isArray(batch.field_failures)
      ? batch.field_failures.map(parseBatchFieldFailure).filter(failure => failure !== null)
      : [],
  };
}

function isValidProgress(batch: VariationBatchProgress): boolean {
  if (batch.status === 'interrupted') {
    if (batch.retry_until !== null && (!Number.isSafeInteger(batch.retry_until) || batch.retry_until <= 0)) return false;
    if (batch.error !== undefined && typeof batch.error !== 'string') return false;
  }
  if (!Number.isInteger(batch.count_requested) || batch.count_requested < 1) return false;
  if (!Array.isArray(batch.items) || batch.items.length !== batch.count_requested) return false;
  if (batch.count_completed !== batch.items.filter(item => item !== null).length) return false;
  return batch.items.every((item, index) => {
    if (item === null) return true;
    if (item.status === 'preview') {
      return item.fields && typeof item.fields === 'object' && !Array.isArray(item.fields) &&
        Object.values(item.fields).every(value => typeof value === 'string');
    }
    if (item.status !== 'failed' || (item.error !== undefined && typeof item.error !== 'string')) return false;
    if (item.violations === undefined) return true;
    const failure = parseBatchFieldFailure({ index, violations: item.violations });
    return failure !== null && failure.violations.length === item.violations.length;
  });
}

export async function listPlatforms(): Promise<StudioPlatformSpec[]> {
  const { data } = await api.get<{ platforms: StudioPlatformSpec[] }>('/api/ad_copy_variation/platforms/');
  return data.platforms;
}

export async function initializeStudio(projectId: number | string): Promise<void> {
  await api.post('/api/ad_copy_variation/initialize/', { project_id: projectId });
}

async function submitBatch(url: string, body: object, batchId: string): Promise<{ batch_id: string }> {
  const { status, data } = await api.post(url, body, { timeout: GENERATE_TIMEOUT_MS });
  if (status !== 202 || data?.batch_id !== batchId.toLowerCase()) {
    throw new Error('Studio did not return a matching batch receipt.');
  }
  return { batch_id: data.batch_id };
}

export function generateVariation(req: GenerateVariationRequest & { batch_id: string }) {
  return submitBatch(`${BASE}/generate/`, { ...req, count: req.count ?? 1 }, req.batch_id);
}

export function retryVariationBatch(projectId: number | string, batchId: string, retryUntil: number) {
  return submitBatch(`${BASE}/batch/${batchId}/retry/`, { project_id: projectId, retry_until: retryUntil }, batchId);
}

export async function getVariationBatchStatus(
  projectId: number | string, batchId: string, signal?: AbortSignal
): Promise<VariationBatchStatus> {
  const { data } = await api.get<VariationBatchStatus>(`${BASE}/batch/${batchId}/status/`, {
    params: { project_id: projectId }, signal,
  });
  if (data?.batch_id !== batchId.toLowerCase() || typeof data.platform !== 'string' || !data.platform) {
    throw new Error('Batch status did not match the requested batch.');
  }
  if ((data.status === 'running' || data.status === 'interrupted') && isValidProgress(data)) return data;
  if (data.status === 'completed' || data.status === 'failed') {
    if (data.status === 'completed' && data.count_requested === null && data.count_completed === null &&
      data.count_succeeded === null && data.count_failed === null && data.failed_indices === null &&
      data.error === undefined && data.field_failures === undefined && isDraftList(data.results)) return data;
    const parsed = parseBatchGenerateResponse(data);
    if (parsed && data.count_completed === parsed.count_requested &&
      (data.status === 'failed') === (parsed.count_succeeded === 0)) return { ...data, ...parsed };
  }
  throw new Error('Invalid generation batch status.');
}

export async function saveVariation(
  req: SaveVariationRequest
): Promise<AdCopyVariation> {
  const { data } = await api.post<AdCopyVariation>(`${BASE}/`, req);
  return data;
}

export async function bulkSaveVariations(
  items: SaveVariationRequest[]
): Promise<{ saved: AdCopyVariation[]; failedIndices: number[] }> {
  const saved: AdCopyVariation[] = new Array(items.length) as AdCopyVariation[];
  const failedIndices: number[] = [];
  await Promise.all(
    items.map(async (item, idx) => {
      try {
        const v = await saveVariation(item);
        saved[idx] = v;
      } catch (_err) {
        failedIndices.push(idx);
      }
    })
  );
  const cleanSaved = saved.filter((v): v is AdCopyVariation => Boolean(v));
  failedIndices.sort((a, b) => a - b);
  return { saved: cleanSaved, failedIndices };
}

export interface ListVariationsResult {
  results: AdCopyVariation[];
  total: number;
  page?: number;
  pageSize?: number;
}

export interface ListAiVariationsParams {
  project_id?: number | string;
  platform?: string;
  creative?: number;
  status?: AdCopyVariationStatus | AdCopyVariationStatus[] | string;
  source_mode?: AdCopyVariationSourceMode | '';
  batch_id?: string;
  page?: number;
  page_size?: number;
}

export async function listAiVariations(
  params: ListAiVariationsParams
): Promise<ListVariationsResult> {
  const normalized: Record<string, string | number> = {};
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    normalized[key] = Array.isArray(value) ? value.join(',') : value;
  });
  const { data } = await api.get(`${BASE}/`, { params: normalized });
  if (Array.isArray(data)) {
    return { results: data as AdCopyVariation[], total: data.length };
  }
  if (data && Array.isArray((data as { results?: unknown }).results)) {
    const paged = data as {
      results: AdCopyVariation[];
      count?: number;
      page?: number;
      page_size?: number;
    };
    return {
      results: paged.results,
      total: typeof paged.count === 'number' ? paged.count : paged.results.length,
      page: paged.page,
      pageSize: paged.page_size,
    };
  }
  return { results: [], total: 0 };
}

export async function getLatestVariationBatch(projectId: number | string): Promise<{
  batch_id: string | null;
  count: number;
  results: AdCopyVariation[];
}> {
  const { data } = await api.get(`${BASE}/latest_batch/`, {
    params: { project_id: projectId },
  });
  return data;
}

export async function reviewVariationBatch(req: {
  project_id: number | string;
  batch_id: string;
  selected_ids: number[];
}): Promise<{
  batch_id: string;
  reviewed_count: number;
  deleted_count: number;
  results: AdCopyVariation[];
}> {
  const { data } = await api.post(`${BASE}/review_batch/`, req);
  return data;
}

export async function bulkReviewVariations(req: {
  project_id: number | string;
  selected_ids: number[];
}): Promise<{
  reviewed_count: number;
  results: AdCopyVariation[];
}> {
  const { data } = await api.post(`${BASE}/bulk_review/`, req);
  return data;
}

export async function bulkDeleteVariations(req: {
  project_id: number | string;
  selected_ids: number[];
  status: AdCopyVariationStatus;
}): Promise<{
  deleted_count: number;
  deleted_ids: number[];
}> {
  const { data } = await api.post(`${BASE}/bulk_delete/`, req);
  return data;
}

export async function getVariation(idOrSlug: number | string): Promise<AdCopyVariation> {
  const { data } = await api.get(`${BASE}/${idOrSlug}/`);
  return data as AdCopyVariation;
}

export async function updateVariation(
  slug: string,
  patch: { fields?: AdCopyVariationCopy; status?: AdCopyVariationStatus }
): Promise<AdCopyVariation> {
  if (!slug?.trim()) {
    throw new Error('Cannot save this draft because its slug is missing.');
  }
  const { data } = await api.patch<AdCopyVariation>(`${BASE}/${slug}/`, patch);
  return data;
}

export async function deleteVariation(id: number | string): Promise<void> {
  await api.delete(`${BASE}/${id}/`);
}

/**
 * Download the CSV export for the same filters the drafts list is showing.
 *
 * Takes `ListAiVariationsParams` so the export cannot drift from the list: the
 * server reuses the list's own filter parsing and membership checks. Paging
 * params are dropped — an export is never one page.
 *
 * The response is streamed and can be large, so this uses the long timeout
 * rather than the shared client's 10s default.
 */
export async function exportVariationsCsv(
  params: Omit<ListAiVariationsParams, 'page' | 'page_size'>
): Promise<{ blob: Blob; filename: string }> {
  const normalized: Record<string, string | number> = {};
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    normalized[key] = Array.isArray(value) ? value.join(',') : value;
  });
  const res = await api.get<Blob>(`${BASE}/export`, {
    params: normalized,
    responseType: 'blob',
    timeout: LONG_REQUEST_TIMEOUT_MS,
  });
  return {
    blob: res.data,
    filename: filenameFromContentDisposition(
      res.headers['content-disposition'] as string | undefined,
      'variations.csv'
    ),
  };
}
