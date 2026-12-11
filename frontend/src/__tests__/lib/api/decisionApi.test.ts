import api from '@/lib/api';
import { DecisionAPI } from '@/lib/api/decisionApi';

jest.mock('@/lib/api', () => ({ __esModule: true, default: { post: jest.fn(), patch: jest.fn() } }));

it('sends topic and parent IDs in the creation body with project context', async () => {
  (api.post as jest.Mock).mockResolvedValue({ data: { id: 113 } });
  const body = { topic: 'pricing', parentDecisionIds: [112] };
  expect(await DecisionAPI.createDraft(10, body)).toEqual({ id: 113 });
  expect(api.post).toHaveBeenCalledWith('/api/decisions/drafts/', body, {
    headers: { 'x-project-id': 10 }, params: { project_id: 10 },
  });
  expect(api.patch).not.toHaveBeenCalled();
});

it.each([
  ['spaces', 'Budget Shift', 'budget-shift'],
  ['a slash', 'Q4 / Budget', 'q4-budget'],
  ['a dot', 'budget.shift', 'budget-shift'],
  ['symbols', 'R&D (Paid)', 'r-d-paid'],
  ['surrounding spaces', '  Pricing  ', 'pricing'],
  ['more than 64 characters', 'x'.repeat(70), 'x'.repeat(64)],
])('creates a topic named with %s under a valid key', async (_case, title, key) => {
  (api.post as jest.Mock).mockResolvedValue({ data: { topic: key, title } });
  await DecisionAPI.createDecisionTopic(10, title);
  expect(api.post).toHaveBeenLastCalledWith(`/api/decisions/topic-labels/${key}`, { title }, {
    headers: { 'x-project-id': 10 }, params: { project_id: 10 },
  });
});
