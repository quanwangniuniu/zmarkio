import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { Provider } from 'react-redux';
import { makeStore } from '@/store';
import DecisionReviewPanel from '@/components/decisions/DecisionReviewPanel';
import { DecisionAPI } from '@/lib/api/decisionApi';
import DecisionsGraphSection from '@/components/decisions/DecisionsGraphSection';

const mockReplace = jest.fn();
let mockSearch = new URLSearchParams('fullscreen=1&map=month');
jest.mock('next/navigation', () => ({
  useSearchParams: () => mockSearch,
  usePathname: () => '/decisions',
  useRouter: () => ({ replace: mockReplace }),
}));
jest.mock('@/lib/api/decisionApi', () => ({ DecisionAPI: { listDueForReview: jest.fn(), createReview: jest.fn() } }));
jest.mock('@/components/decisions/DecisionTree', () =>
  function MockDecisionTree() {
    return <div>Timeline</div>;
  }
);

jest.mock('@/components/decisions/DecisionTreeDetailPanel', () => () => null);

jest.mock('@/components/decisions/DecisionFullscreenPanel', () =>
  function MockDecisionFullscreenPanel({ children }: React.PropsWithChildren) {
    return <div>{children}</div>;
  }
);
jest.mock('@/components/decisions/hooks/useDecisionGraphLinks', () => ({
  useDecisionGraphLinks: () => ({ edges: [] }),
}));

it('shares the badge query, appends pages in order and refreshes after review invalidation', async () => {
  const store = makeStore();
  const query = DecisionAPI.listDueForReview as jest.Mock;
  const first = { decision: { id: 1, title: 'First', status: 'COMMITTED' }, daysOverdue: 5 };
  const second = { decision: { id: 2, title: 'Second', status: 'COMMITTED' }, daysOverdue: 1 };
  query.mockResolvedValueOnce({ items: [first], totalCount: 2, nextPageToken: 'next' })
    .mockResolvedValueOnce({ items: [second], totalCount: 2, nextPageToken: null })
    .mockResolvedValue({ items: [second], totalCount: 1, nextPageToken: null });
  (DecisionAPI.createReview as jest.Mock).mockResolvedValue({ status: 'REVIEWED' });
  const view = () => (
    <Provider store={store}>
      <DecisionsGraphSection graph={{ nodes: [], edges: [] }} projectId={10} canEdit onEditDecision={jest.fn()} />
      <DecisionReviewPanel decisionId={1} projectId={10} status="COMMITTED"
        review={{ outcomeText: 'Done', reflectionText: 'As expected', decisionQuality: 'GOOD' }} />
    </Provider>
  );
  const { rerender } = render(view());
  fireEvent.click(await screen.findByRole('button', { name: 'Due for Review 2' }));
  expect(mockReplace.mock.calls[0][0]).toContain('map=due');
  mockSearch = new URL(mockReplace.mock.calls[0][0], 'https://example.org').searchParams;
  rerender(view());
  expect(screen.getByText('5 days overdue')).toBeInTheDocument();
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText('Load more'));
  await screen.findByText('1 day overdue');
  expect(query).toHaveBeenLastCalledWith('10', 'next');
  expect(screen.getAllByText(/^(First|Second)$/).map(node => node.textContent)).toEqual(['First', 'Second']);
  fireEvent.click(screen.getByText('Submit review'));
  await screen.findByRole('button', { name: 'Due for Review 1' });
  expect(screen.queryByText('First')).not.toBeInTheDocument();
  fireEvent.click(screen.getByText('Month'));
  expect(mockReplace.mock.calls.at(-1)[0]).toContain('map=month');
});
