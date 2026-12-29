import React from 'react';
import { render as rtlRender, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { makeStore } from '@/store';
import DecisionHistorySection from '@/components/decisions/detail/DecisionHistorySection';
import api from '@/lib/api';
import { DecisionStatusCode, type DecisionHistoryItem } from '@/types/decision';

jest.mock('@/lib/api', () => ({ __esModule: true, default: { request: jest.fn() } }));

const request = api.request as jest.Mock;
const historyRequest = expect.objectContaining({
  url: '/api/decisions/4/history/',
  params: { project_id: 10 },
});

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
  request.mockResolvedValueOnce({ data: [item(3, 'Ada Lovelace'), item(2, 'Ada Lovelace'), item(1, null)] });

  render(<DecisionHistorySection decisionId={4} projectId={10} />);

  expect(await screen.findAllByText(/Ada Lovelace/)).toHaveLength(2);
  expect(screen.getByText(/System/)).toBeInTheDocument();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getAllByText('Committed')).toHaveLength(3);
  expect(request).toHaveBeenCalledWith(historyRequest);
});

it('shows the empty state when there are no transitions', async () => {
  request.mockResolvedValueOnce({ data: [] });

  render(<DecisionHistorySection decisionId={4} projectId={10} />);

  expect(await screen.findByText('No status changes yet.')).toBeInTheDocument();
});

it('reloads when refreshKey changes', async () => {
  request.mockResolvedValue({ data: [item(1, 'Ada Lovelace')] });

  const { rerender } = render(<DecisionHistorySection decisionId={4} projectId={10} refreshKey="DRAFT" />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

  rerender(<DecisionHistorySection decisionId={4} projectId={10} refreshKey="COMMITTED" />);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

it('does not request history until the project id is known', async () => {
  request.mockResolvedValue({ data: [item(1, 'Ada Lovelace')] });

  const { rerender } = render(<DecisionHistorySection decisionId={4} projectId={null} />);
  expect(request).not.toHaveBeenCalled();

  rerender(<DecisionHistorySection decisionId={4} projectId={10} />);
  await waitFor(() => expect(request).toHaveBeenCalledWith(historyRequest));
});
