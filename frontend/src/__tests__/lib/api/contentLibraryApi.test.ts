import api, { LLM_BATCH_TIMEOUT_MS } from '@/lib/api';
import {
  analyseLibrarySource,
  applyLibraryPattern,
  createLibraryItem,
  deleteLibraryItem,
  findSimilarContent,
  libraryErrorMessage,
  listLibraryItems,
  promoteSimilarContent,
} from '@/lib/api/contentLibraryApi';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  LLM_BATCH_TIMEOUT_MS: 1234,
  default: { get: jest.fn(), post: jest.fn(), delete: jest.fn() },
}));

const mockApi = api as jest.Mocked<typeof api>;
const BASE = '/api/ad_copy_variation/library';

it('lists one type and drops empty filters', async () => {
  mockApi.get.mockResolvedValueOnce({ data: { count: 0, page: 1, page_size: 20, results: [] } });

  await listLibraryItems('patterns', { project_id: 7, q: '', tag: 'hook', platform: undefined });

  expect(mockApi.get).toHaveBeenCalledWith(`${BASE}/patterns/`, { params: { project_id: 7, tag: 'hook' } });
});

it('creates and deletes items', async () => {
  mockApi.post.mockResolvedValueOnce({ data: { id: 1 } });
  mockApi.delete.mockResolvedValueOnce({ data: null });

  await createLibraryItem('sources', { project_id: 7, url: 'https://example.test' });
  await deleteLibraryItem('similar', 3);

  expect(mockApi.post).toHaveBeenCalledWith(`${BASE}/sources/`, { project_id: 7, url: 'https://example.test' });
  expect(mockApi.delete).toHaveBeenCalledWith(`${BASE}/similar/3/`);
});

it('applies a pattern with the generation timeout', async () => {
  mockApi.post.mockResolvedValueOnce({ data: { id: 9 } });

  await applyLibraryPattern(5, { brief: 'New brief', platform: 'meta' });

  expect(mockApi.post).toHaveBeenCalledWith(
    `${BASE}/patterns/5/apply/`, { brief: 'New brief', platform: 'meta' }, { timeout: LLM_BATCH_TIMEOUT_MS }
  );
});

it('analyses, finds similar content and promotes a result', async () => {
  mockApi.post.mockResolvedValue({ data: { id: 3 } });
  mockApi.get.mockResolvedValueOnce({ data: { results: [], analysed_count: 0, message: 'Too few' } });

  await analyseLibrarySource(3);
  await findSimilarContent(3, { preset: 'market', same_platform: true });
  await promoteSimilarContent(40);

  expect(mockApi.post).toHaveBeenCalledWith(`${BASE}/sources/3/analyse/`, {}, { timeout: LLM_BATCH_TIMEOUT_MS });
  expect(mockApi.get).toHaveBeenCalledWith(`${BASE}/sources/3/find-similar/`, {
    params: { preset: 'market', same_platform: true },
  });
  expect(mockApi.post).toHaveBeenCalledWith(`${BASE}/similar/40/promote/`, {}, { timeout: LLM_BATCH_TIMEOUT_MS });
});

it('reads the server message from an error', () => {
  expect(libraryErrorMessage({ response: { data: { error: 'Blocked' } } }, 'Fallback')).toBe('Blocked');
  expect(libraryErrorMessage({ response: { data: { detail: 'Not found.' } } }, 'Fallback')).toBe('Not found.');
  expect(libraryErrorMessage(new Error('x'), 'Fallback')).toBe('Fallback');
});
