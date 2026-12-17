import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionHistorySection from '@/components/decisions/detail/DecisionHistorySection';
import { DecisionAPI } from '@/lib/api/decisionApi';
import type { DecisionHistoryItem } from '@/types/decision';

jest.mock('@/lib/api/decisionApi', () => ({ DecisionAPI: { listHistory: jest.fn() } }));

const listHistory = DecisionAPI.listHistory as jest.Mock;

const item = (id: number, actorName: string | null): DecisionHistoryItem => ({
  id,
  fromStatus: 'DRAFT',
  toStatus: 'COMMITTED',
  actorId: actorName ? 1 : null,
  actorName,
  timestamp: '2026-12-01T09:00:00Z',
});

beforeEach(() => {
  jest.clearAllMocks();
});

it('shows the first page and loads the next page on Load more', async () => {
  listHistory
    .mockResolvedValueOnce({ items: [item(3, 'Ada Lovelace'), item(2, 'Ada Lovelace')], nextPageToken: '2' })
    .mockResolvedValueOnce({ items: [item(1, null)], nextPageToken: null });

  render(<DecisionHistorySection decisionId="4" projectId={10} />);

  expect(await screen.findAllByText(/Ada Lovelace/)).toHaveLength(2);
  expect(listHistory).toHaveBeenCalledWith('4', null, 10);

  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

  expect(await screen.findByText(/System/)).toBeInTheDocument();
  expect(listHistory).toHaveBeenLastCalledWith('4', '2', 10);
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('shows the empty state when there are no transitions', async () => {
  listHistory.mockResolvedValueOnce({ items: [], nextPageToken: null });

  render(<DecisionHistorySection decisionId="4" />);

  expect(await screen.findByText('No status changes yet.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
});

it('reloads from the first page when refreshKey changes', async () => {
  listHistory.mockResolvedValue({ items: [item(1, 'Ada Lovelace')], nextPageToken: null });

  const { rerender } = render(<DecisionHistorySection decisionId="4" refreshKey="DRAFT" />);
  await waitFor(() => expect(listHistory).toHaveBeenCalledTimes(1));

  rerender(<DecisionHistorySection decisionId="4" refreshKey="COMMITTED" />);
  await waitFor(() => expect(listHistory).toHaveBeenCalledTimes(2));
  expect(listHistory).toHaveBeenLastCalledWith('4', null, undefined);
});
