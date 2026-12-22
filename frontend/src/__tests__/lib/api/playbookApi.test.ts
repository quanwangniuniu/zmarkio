import api from '@/lib/api';
import { DecisionAPI, PlaybookAPI } from '@/lib/api/decisionApi';

jest.mock('@/lib/api', () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), put: jest.fn(), patch: jest.fn() },
}));

const projectConfig = (extra: Record<string, unknown> = {}) => ({
  headers: { 'x-project-id': 10 },
  params: { project_id: 10, ...extra },
});

const payload = {
  name: 'Budget increase',
  topic: 'pricing',
  defaultRiskLevel: 'LOW' as const,
  reasoningPrompt: 'Why now?',
  alwaysRequiresApproval: true,
  options: [{ text: 'Raise budget', order: 0 }],
  requiredSignals: [{ metric: 'CTR', period: 'LAST_7_DAYS' }],
};

beforeEach(() => jest.clearAllMocks());

it('lists playbooks without archived ones by default', async () => {
  (api.get as jest.Mock).mockResolvedValue({ data: { items: [{ id: 1 }] } });
  expect(await PlaybookAPI.list(10)).toEqual({ items: [{ id: 1 }] });
  expect(api.get).toHaveBeenCalledWith('/api/decisions/playbooks', projectConfig());
});

it('asks for archived playbooks when requested', async () => {
  (api.get as jest.Mock).mockResolvedValue({ data: { items: [] } });
  await PlaybookAPI.list(10, true);
  expect(api.get).toHaveBeenCalledWith('/api/decisions/playbooks', projectConfig({ include_archived: true }));
});

it('reads usage from the usage endpoint', async () => {
  (api.get as jest.Mock).mockResolvedValue({ data: [{ playbookId: 1, name: 'A', decisionCount: 2, reviewedCount: 1 }] });
  const usage = await PlaybookAPI.usage(10);
  expect(usage[0].decisionCount).toBe(2);
  expect(api.get).toHaveBeenCalledWith('/api/decisions/playbooks/usage', projectConfig());
});

it('creates a playbook with POST', async () => {
  (api.post as jest.Mock).mockResolvedValue({ data: { id: 5 } });
  expect(await PlaybookAPI.create(10, payload)).toEqual({ id: 5 });
  expect(api.post).toHaveBeenCalledWith('/api/decisions/playbooks', payload, projectConfig());
});

it('updates a playbook with PUT', async () => {
  (api.put as jest.Mock).mockResolvedValue({ data: { id: 5 } });
  await PlaybookAPI.update(5, 10, payload);
  expect(api.put).toHaveBeenCalledWith('/api/decisions/playbooks/5', payload, projectConfig());
});

it('archives a playbook with POST and an empty body', async () => {
  (api.post as jest.Mock).mockResolvedValue({ data: { id: 5, archivedAt: '2026-12-23T00:00:00Z' } });
  await PlaybookAPI.archive(5, 10);
  expect(api.post).toHaveBeenCalledWith('/api/decisions/playbooks/5/archive', {}, projectConfig());
});

it('sends playbookId when creating a draft from a playbook', async () => {
  (api.post as jest.Mock).mockResolvedValue({ data: { id: 113, playbookId: 5 } });
  const body = { playbookId: 5 };
  expect(await DecisionAPI.createDraft(10, body)).toEqual({ id: 113, playbookId: 5 });
  expect(api.post).toHaveBeenCalledWith('/api/decisions/drafts/', body, {
    headers: { 'x-project-id': 10 },
    params: { project_id: 10 },
  });
});
