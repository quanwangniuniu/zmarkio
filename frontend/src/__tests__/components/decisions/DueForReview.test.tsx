import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionsPageCard from '@/components/decisions/DecisionsPageCard';
import api from '@/lib/api';
import type { DecisionDueForReviewResponse } from '@/types/decision';

let mockSearch = new URLSearchParams();
const mockReplace = jest.fn((url: string) => {
  mockSearch = new URL(url, 'https://example.org').searchParams;
});
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch,
  usePathname: () => '/decisions',
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/lib/api', () => ({ __esModule: true, default: { get: jest.fn() } }));
jest.mock('@/components/decisions/hooks/useDecisionGraphLinks', () => ({
  useDecisionGraphLinks: () => ({ edges: [], linkingEnabled: false }),
}));
jest.mock('@/components/decisions/DecisionTree', () => {
  const React = require('react');
  return React.forwardRef(function MockDecisionTree() {
    return <div>Decision timeline</div>;
  });
});
jest.mock('@/components/decisions/DecisionTreeDetailPanel', () => ({
  __esModule: true,
  default: ({ decisionSlug, onUpdated }: { decisionSlug: string; onUpdated: (opts: { fullReload: boolean }) => void }) => (
    <button onClick={() => onUpdated({ fullReload: true })}>Details for {decisionSlug}</button>
  ),
}));

const due = jest.fn();
const page = (titles: string[], totalCount = titles.length, nextPageToken: string | null = null) => ({
  data: {
    items: titles.map((title, index) => ({
      id: title.charCodeAt(0), slug: title.toLowerCase(), projectSeq: index + 1, title,
      status: 'COMMITTED', riskLevel: null, projectId: 10, hasReviews: false,
      plannedDecisionDate: '2026-06-10T00:00:00Z',
      daysOverdue: 3,
    })),
    totalCount,
    nextPageToken,
  } satisfies DecisionDueForReviewResponse,
});

beforeEach(() => {
  mockSearch = new URLSearchParams();
  mockReplace.mockClear();
  due.mockReset();
  (api.get as jest.Mock).mockImplementation(async (url, config) => {
    if (url === '/api/decisions/due_for_review') return due(config);
    if (url === '/api/decisions/') return { data: { items: [], nextPageToken: null } };
    if (url === '/api/decisions/graph') {
      return { data: { nodes: [{ id: 1, title: 'Map node', createdAt: '2026-06-10T00:00:00Z' }], edges: [] } };
    }
    throw new Error(`Unexpected request: ${url}`);
  });
});

async function openMap() {
  const card = () => (
    <DecisionsPageCard projectId={10} canCreate={false} canDelete={false} onNavigateToDecision={jest.fn()} />
  );
  const { rerender } = render(card());
  const open = await screen.findByRole('button', { name: 'Open decision map fullscreen' });
  expect(due).not.toHaveBeenCalled();
  fireEvent.click(open);
  rerender(card());
  return () => rerender(card());
}

it('requests just the badge count on entering fullscreen, even with a continuation token', async () => {
  due.mockResolvedValueOnce(page(['Preview'], 27, 'next'));
  await openMap();
  expect(await screen.findByRole('button', { name: 'Due 27' })).toBeEnabled();
  expect(due).toHaveBeenCalledTimes(1);
  expect(due).toHaveBeenCalledWith({
    headers: { 'x-project-id': 10 }, params: { project_id: 10, pageSize: 1, pageToken: '0' },
  });
  expect(screen.queryByText('Preview')).not.toBeInTheDocument();
});

it('starts from the first page, follows each token in order and reloads on every open', async () => {
  due.mockResolvedValueOnce(page(['Preview'], 3, 'ignored'))
    .mockResolvedValueOnce(page(['Zebra'], 3, 'v1.first'))
    .mockResolvedValueOnce(page(['Apple'], 3, 'v1.second'))
    .mockResolvedValueOnce(page(['Pear'], 3))
    .mockResolvedValueOnce(page(['New']));
  await openMap();
  const toggle = await screen.findByRole('button', { name: 'Due 3' });
  fireEvent.click(toggle);
  await screen.findByText('Pear');
  expect(screen.getAllByText(/^(Zebra|Apple|Pear)$/).map((el) => el.textContent)).toEqual(['Zebra', 'Apple', 'Pear']);
  expect(due.mock.calls.slice(1).map(([config]) => config.params)).toEqual(
    ['0', 'v1.first', 'v1.second'].map((pageToken) => ({ project_id: 10, pageSize: 100, pageToken })),
  );
  fireEvent.click(toggle);
  expect(screen.getByText('Decision timeline')).toBeInTheDocument();
  expect(due).toHaveBeenCalledTimes(4);
  fireEvent.click(toggle);
  await screen.findByText('New');
  expect(screen.queryByText('Pear')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Due 1' })).toBeEnabled();
  expect(due).toHaveBeenCalledTimes(5);
  expect(due.mock.calls[4][0].params.pageToken).toBe('0');
});

it('allows a zero badge to open and fetch the empty list', async () => {
  due.mockResolvedValue(page([]));
  await openMap();
  fireEvent.click(await screen.findByRole('button', { name: 'Due 0' }));
  await screen.findByText('No decisions due for review.');
  expect(due).toHaveBeenCalledTimes(2);
  expect(due.mock.calls[1][0].params.pageSize).toBe(100);
});

it('opens details by slug without a graph match and exits Due when switching views', async () => {
  due.mockResolvedValue(page(['Review']));
  const syncUrl = await openMap();
  fireEvent.click(await screen.findByRole('button', { name: 'Due 1' }));
  fireEvent.click(await screen.findByText('Review'));
  expect(mockSearch.get('decision')).toBe('review');
  syncUrl();
  expect(screen.getByText('Details for review')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Month' }));
  syncUrl();
  expect(screen.getByText('Decision timeline')).toBeInTheDocument();
  expect(screen.queryByText('Review')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Month' })).toHaveAttribute('aria-pressed', 'true');
  expect(due).toHaveBeenCalledTimes(2);
});

it('refreshes the open list and badge after a decision update', async () => {
  due.mockResolvedValueOnce(page(['Review'])).mockResolvedValueOnce(page(['Review'])).mockResolvedValueOnce(page([]));
  const syncUrl = await openMap();
  fireEvent.click(await screen.findByRole('button', { name: 'Due 1' }));
  fireEvent.click(await screen.findByText('Review'));
  syncUrl();
  fireEvent.click(screen.getByText('Details for review'));
  await screen.findByText('No decisions due for review.');
  expect(screen.getByRole('button', { name: 'Due 0' })).toBeEnabled();
  expect(due.mock.calls.map(([config]) => config.params.pageSize)).toEqual([1, 100, 100]);
});

it('keeps the map usable after a badge failure and discards partial results if a page fails', async () => {
  due.mockRejectedValueOnce(new Error('Count failed'))
    .mockResolvedValueOnce(page(['Partial'], 2, 'next'))
    .mockRejectedValueOnce(new Error('Page failed'))
    .mockResolvedValueOnce(page(['Recovered']));
  await openMap();
  await waitFor(() => expect(due).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Decision timeline')).toBeInTheDocument();
  const toggle = screen.getByRole('button', { name: 'Due' });
  fireEvent.click(toggle);
  await screen.findByText('Due for review data is unavailable.');
  expect(screen.queryByText('Partial')).not.toBeInTheDocument();
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  await screen.findByText('Recovered');
  expect(due).toHaveBeenCalledTimes(4);
});
