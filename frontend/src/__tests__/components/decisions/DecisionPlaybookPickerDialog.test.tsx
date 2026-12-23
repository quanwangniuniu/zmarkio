import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionPlaybookPickerDialog from '@/components/decisions/DecisionPlaybookPickerDialog';
import { PlaybookAPI } from '@/lib/api/decisionApi';
import type { DecisionPlaybook } from '@/types/decision';

jest.mock('@/lib/api/decisionApi', () => ({ PlaybookAPI: { list: jest.fn() } }));

const makePlaybook = (overrides: Partial<DecisionPlaybook> = {}): DecisionPlaybook => ({
  id: 1,
  projectId: 10,
  name: 'Budget increase',
  topic: 'pricing',
  defaultRiskLevel: 'HIGH',
  reasoningPrompt: null,
  alwaysRequiresApproval: true,
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
  archivedAt: null,
  options: [
    { id: 1, text: 'Raise budget', order: 0 },
    { id: 2, text: 'Keep budget', order: 1 },
  ],
  requiredSignals: [{ id: 1, metric: 'CTR', period: 'LAST_7_DAYS' }],
  ...overrides,
});

const renderDialog = (props: Record<string, unknown> = {}) =>
  render(
    <DecisionPlaybookPickerDialog
      open
      onOpenChange={jest.fn()}
      projectId={10}
      onSelect={jest.fn()}
      {...props}
    />,
  );

beforeEach(() => jest.clearAllMocks());

it('lists the playbooks of the project when opened', async () => {
  (PlaybookAPI.list as jest.Mock).mockResolvedValue({
    items: [makePlaybook(), makePlaybook({ id: 2, name: 'Creative refresh', alwaysRequiresApproval: false })],
  });
  renderDialog();
  expect(await screen.findByText('Budget increase')).not.toBeNull();
  expect(screen.queryByText('Creative refresh')).not.toBeNull();
  expect(PlaybookAPI.list).toHaveBeenCalledWith(10);
  expect(screen.getAllByTestId('playbook-option')).toHaveLength(2);
  expect(screen.getAllByText('Requires approval')).toHaveLength(1);
});

it('passes the chosen playbook to onSelect', async () => {
  const onSelect = jest.fn();
  const chosen = makePlaybook({ id: 7, name: 'Launch plan' });
  (PlaybookAPI.list as jest.Mock).mockResolvedValue({ items: [chosen] });
  renderDialog({ onSelect });
  fireEvent.click(await screen.findByTestId('playbook-option'));
  expect(onSelect).toHaveBeenCalledWith(chosen);
});

it('shows a hint when the project has no playbooks', async () => {
  (PlaybookAPI.list as jest.Mock).mockResolvedValue({ items: [] });
  renderDialog();
  expect(await screen.findByText(/No playbooks in this project yet/i)).not.toBeNull();
});

it('shows the error when loading fails', async () => {
  (PlaybookAPI.list as jest.Mock).mockRejectedValue(new Error('Network down'));
  renderDialog();
  expect(await screen.findByText('Network down')).not.toBeNull();
});

it('does not load anything while closed', async () => {
  renderDialog({ open: false });
  await waitFor(() => expect(PlaybookAPI.list).not.toHaveBeenCalled());
});

it('disables the list while a draft is being created', async () => {
  (PlaybookAPI.list as jest.Mock).mockResolvedValue({ items: [makePlaybook()] });
  renderDialog({ busy: true });
  const button = (await screen.findByTestId('playbook-option')) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});
