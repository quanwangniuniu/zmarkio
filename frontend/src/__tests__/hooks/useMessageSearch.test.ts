import { renderHook, act } from '@testing-library/react';
import { useMessageSearch } from '@/hooks/useMessageSearch';
import { searchMessages } from '@/lib/api/chatApi';

jest.mock('@/lib/api/chatApi', () => ({
  searchMessages: jest.fn(),
}));

const mockSearch = searchMessages as jest.Mock;

const Q1 = 'q1-performance';
const Q2 = 'q2-campaign';

const message1 = { id: 1, project_id: 1 };
const message2 = { id: 2, project_id: 2 };
const message3 = { id: 3, project_id: 1 };

const searchResponse = (
  results: (typeof message1)[],
  total = results.length,
  nextCursor: string | null = null,
) => ({
  results,
  total,
  q: 'first',
  next_cursor: nextCursor,
});

beforeEach(() => {
  jest.useFakeTimers();
  mockSearch.mockReset();
  mockSearch.mockResolvedValue(searchResponse([]));
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.clearAllMocks();
});

async function advanceSearch() {
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
}

describe('useMessageSearch', () => {
  it('restricts search to the selected project', async () => {
    mockSearch.mockResolvedValueOnce(searchResponse([message1]));

    const { result } = renderHook(() => useMessageSearch(Q1));

    act(() => result.current.setQuery('first'));

    await advanceSearch();

    expect(mockSearch).toHaveBeenCalledTimes(1);
    expect(mockSearch).toHaveBeenCalledWith(
      {
        q: 'first',
        limit: 20,
        project_id: Q1,
      },
      expect.anything(),
    );

    expect(result.current.results).toEqual([message1]);
    expect(result.current.total).toBe(1);
  });

	it('retains previous results while a new query is debounced', async () => {
    mockSearch.mockResolvedValueOnce(searchResponse([message1]));

    const { result } = renderHook(() => useMessageSearch(Q1));

    act(() => result.current.setQuery('first'));
    await advanceSearch();

    expect(result.current.results).toEqual([message1]);

    mockSearch.mockResolvedValueOnce(searchResponse([message3]));

    act(() => result.current.setQuery('first message'));

    expect(result.current.results).toEqual([message1]);
    expect(mockSearch).toHaveBeenCalledTimes(1);

    await advanceSearch();

    expect(result.current.results).toEqual([message3]);
    expect(mockSearch).toHaveBeenCalledTimes(2);
  });

  it('replaces previous results when the selected project changes', async () => {
    mockSearch.mockResolvedValueOnce(searchResponse([message1]));

    const { result, rerender } = renderHook(
      ({ projectScope }) => useMessageSearch(projectScope),
      { initialProps: { projectScope: Q1 } },
    );

    act(() => result.current.setQuery('first'));
    await advanceSearch();
    expect(result.current.results).toEqual([message1]);

    mockSearch.mockResolvedValueOnce(searchResponse([message2]));
    rerender({ projectScope: Q2 });
    expect(result.current.results).toEqual([]);

    await advanceSearch();
    expect(mockSearch).toHaveBeenLastCalledWith(
      {
        q: 'first',
        limit: 20,
        project_id: Q2,
      },
      expect.anything(),
    );

    expect(result.current.results).toEqual([message2]);
  });

  it('does not search when no project is selected', async () => {
    const { result } = renderHook(() => useMessageSearch(null));

    act(() => result.current.setQuery('first'));

    await advanceSearch();

    expect(mockSearch).not.toHaveBeenCalled();
    expect(result.current.results).toEqual([]);
    expect(result.current.total).toBe(0);
  });

  it('ignores cancelled responses after the project changes', async () => {
    let resolveOldSearch!: (value: unknown) => void;

    mockSearch.mockImplementationOnce(
      () => new Promise((resolve) => {
        resolveOldSearch = resolve;
      }),
    );

    const { result, rerender } = renderHook(
      ({ projectScope }) => useMessageSearch(projectScope),
      { initialProps: { projectScope: Q1 } },
    );

    act(() => result.current.setQuery('first'));
    await advanceSearch();
    const oldSignal = mockSearch.mock.calls[0][1] as AbortSignal;
    expect(oldSignal.aborted).toBe(false);

    mockSearch.mockResolvedValueOnce(searchResponse([message2]));
    rerender({ projectScope: Q2 });
    expect(oldSignal.aborted).toBe(true);
    await advanceSearch();
    expect(result.current.results).toEqual([message2]);
    await act(async () => {
      resolveOldSearch(searchResponse([message1]));
    });

    expect(result.current.results).toEqual([message2]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it('preserves the selected project when loading more results', async () => {
		mockSearch.mockResolvedValueOnce(searchResponse([message1], 2, 'next-page'));
    const { result } = renderHook(() => useMessageSearch(Q1));
    act(() => result.current.setQuery('first'));
    await advanceSearch();
    expect(result.current.hasMore).toBe(true);

    mockSearch.mockResolvedValueOnce(searchResponse([message3], 2));
    await act(async () => {
      result.current.loadMore();
    });
    expect(mockSearch).toHaveBeenLastCalledWith(
      {
        q: 'first',
        limit: 20,
        project_id: Q1,
        cursor: 'next-page',
      },
      expect.anything(),
    );

    expect(result.current.results).toEqual([message1, message3]);
    expect(result.current.hasMore).toBe(false);
  });
});