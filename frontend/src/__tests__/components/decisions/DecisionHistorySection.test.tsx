import React from 'react';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { makeStore } from '@/store';
import DecisionHistorySection from '@/components/decisions/detail/DecisionHistorySection';
import { DecisionAPI } from '@/lib/api/decisionApi';
import { DecisionStatusCode, type DecisionHistoryItem } from '@/types/decision';

jest.mock('@/lib/api/decisionApi', () => ({ DecisionAPI: { listDecisionHistory: jest.fn() } }));

const listDecisionHistory = DecisionAPI.listDecisionHistory as jest.Mock;

const render = (ui: React.ReactElement) => {
  const store = makeStore();
  const result = rtlRender(<Provider store={store}>{ui}</Provider>);
  return { ...result, rerender: (next: React.ReactElement) => result.rerender(<Provider store={store}>{next}</Provider>) };
};

const item = (id: number, actorName: string | null): DecisionHistoryItem => ({
  id,
  fromStatus: DecisionStatusCode.DRAFT,
  toStatus: DecisionStatusCode.COMMITTED,
  actorId: actorName ? 1 : null,
  actorName,
  timestamp: '2026-12-01T09:00:00Z',
});

beforeEach(() => {
  jest.clearAllMocks();
});

it('shows every transition with its actor', async () => {
  listDecisionHistory.mockResolvedValueOnce([item(3, 'Ada Lovelace'), item(2, 'Ada Lovelace'), item(1, null)]);

  render(<DecisionHistorySection decisionId={4} projectId={10} />);

  expect(await screen.findAllByText(/Ada Lovelace/)).toHaveLength(2);
  expect(screen.getByText(/System/)).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getAllByText('Committed')).toHaveLength(3);
  expect(listDecisionHistory).toHaveBeenCalledWith(4, 10);
});

it('shows the empty state when there are no transitions', async () => {
  listDecisionHistory.mockResolvedValueOnce([]);

  render(<DecisionHistorySection decisionId={4} projectId={10} />);

  expect(await screen.findByText('No status changes yet.')).toBeInTheDocument();
});

it('reloads when refreshKey changes', async () => {
  listDecisionHistory.mockResolvedValue([item(1, 'Ada Lovelace')]);

  const { rerender } = render(<DecisionHistorySection decisionId={4} projectId={10} refreshKey="DRAFT" />);
  await waitFor(() => expect(listDecisionHistory).toHaveBeenCalledTimes(1));

  rerender(<DecisionHistorySection decisionId={4} projectId={10} refreshKey="COMMITTED" />);
  await waitFor(() => expect(listDecisionHistory).toHaveBeenCalledTimes(2));
});

it('does not request history until the project id is known', async () => {
  listDecisionHistory.mockResolvedValue([item(1, 'Ada Lovelace')]);

  const { rerender } = render(<DecisionHistorySection decisionId={4} projectId={null} />);
  expect(listDecisionHistory).not.toHaveBeenCalled();

  rerender(<DecisionHistorySection decisionId={4} projectId={10} />);
  await waitFor(() => expect(listDecisionHistory).toHaveBeenCalledWith(4, 10));
});
