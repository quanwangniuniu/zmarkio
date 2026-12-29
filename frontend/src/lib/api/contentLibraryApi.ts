import api, { LLM_BATCH_TIMEOUT_MS } from '@/lib/api';
import type {
  FindSimilarResponse,
  LibraryContent,
  LibraryItemByKind,
  LibraryKind,
  LibraryListParams,
  LibraryListResult,
  LibrarySource,
  WeightPreset,
} from '@/types/contentLibrary';

const BASE = '/api/ad_copy_variation/library';

export async function listLibraryItems<K extends LibraryKind>(
  kind: K,
  params: LibraryListParams
): Promise<LibraryListResult<K>> {
  const normalized = Object.fromEntries(
    Object.entries(params).filter(([, value]) => value !== undefined && value !== '')
  );
  const { data } = await api.get<LibraryListResult<K>>(`${BASE}/${kind}/`, { params: normalized });
  return data;
}

export async function getLibraryItem<K extends LibraryKind>(
  kind: K,
  id: number
): Promise<LibraryItemByKind[K]> {
  const { data } = await api.get<LibraryItemByKind[K]>(`${BASE}/${kind}/${id}/`);
  return data;
}

export async function createLibraryItem<K extends LibraryKind>(
  kind: K,
  body: Record<string, unknown> & { project_id: number | string }
): Promise<LibraryItemByKind[K]> {
  const { data } = await api.post<LibraryItemByKind[K]>(`${BASE}/${kind}/`, body);
  return data;
}

export async function deleteLibraryItem(kind: LibraryKind, id: number): Promise<void> {
  await api.delete(`${BASE}/${kind}/${id}/`);
}

export async function applyLibraryPattern(
  id: number,
  body: { brief: string; platform?: string }
): Promise<LibraryContent> {
  const { data } = await api.post<LibraryContent>(`${BASE}/patterns/${id}/apply/`, body, {
    timeout: LLM_BATCH_TIMEOUT_MS,
  });
  return data;
}

export async function analyseLibrarySource(id: number): Promise<LibrarySource> {
  const { data } = await api.post<LibrarySource>(`${BASE}/sources/${id}/analyse/`, {}, {
    timeout: LLM_BATCH_TIMEOUT_MS,
  });
  return data;
}

export async function findSimilarContent(
  id: number,
  params: { preset: WeightPreset; same_platform: boolean }
): Promise<FindSimilarResponse> {
  const { data } = await api.get<FindSimilarResponse>(`${BASE}/sources/${id}/find-similar/`, { params });
  return data;
}

export async function promoteSimilarContent(id: number): Promise<LibrarySource> {
  const { data } = await api.post<LibrarySource>(`${BASE}/similar/${id}/promote/`, {}, {
    timeout: LLM_BATCH_TIMEOUT_MS,
  });
  return data;
}

export function libraryErrorMessage(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: { detail?: unknown; error?: unknown } } })?.response?.data;
  const message = data?.error ?? data?.detail;
  return typeof message === 'string' && message.trim() ? message : fallback;
}
