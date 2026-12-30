import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PlaybookFormDialog from '@/components/decisions/playbooks/PlaybookFormDialog';
import type { DecisionPlaybook } from '@/types/decision';

const existing: DecisionPlaybook = {
  id: 3,
  projectId: 10,
  name: 'Budget increase',
  topic: 'pricing',
  defaultRiskLevel: 'MEDIUM',
  reasoningPrompt: 'Why now?',
  alwaysRequiresApproval: false,
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
  archivedAt: null,
  options: [{ id: 1, text: 'Raise budget', order: 0 }],
  requiredSignals: [{ id: 1, metric: 'CTR', period: 'LAST_7_DAYS' }],
};

const renderDialog = (props: Record<string, unknown> = {}) =>
  render(
    <PlaybookFormDialog open mode="create" onOpenChange={jest.fn()} onSubmit={jest.fn()} {...props} />,
  );

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('refuses to save without a name', async () => {
  const onSubmit = jest.fn();
  renderDialog({ onSubmit });
  fireEvent.click(screen.getByText('Create playbook'));
  expect(await screen.findByText('Name is required.')).not.toBeNull();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('submits the filled form with numbered options and the added required signal', async () => {
  const onSubmit = jest.fn().mockResolvedValue(undefined);
  const onOpenChange = jest.fn();
  renderDialog({ onSubmit, onOpenChange });

  type('Playbook name', 'Budget increase');
  type('Option 1', 'Raise budget');
  type('Option 2', 'Keep budget');
  fireEvent.click(screen.getByText('Add required signal'));
  fireEvent.click(screen.getByLabelText('Always requires approval'));
  fireEvent.click(screen.getByText('Create playbook'));

  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  expect(onSubmit).toHaveBeenCalledWith({
    name: 'Budget increase',
    topic: null,
    defaultRiskLevel: null,
    reasoningPrompt: null,
    alwaysRequiresApproval: true,
    options: [
      { text: 'Raise budget', order: 0 },
      { text: 'Keep budget', order: 1 },
    ],
    requiredSignals: [{ metric: 'ROAS', period: 'LAST_7_DAYS' }],
  });
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
});

it('prefills the form when editing', () => {
  renderDialog({ mode: 'edit', initial: existing });
  expect((screen.getByLabelText('Playbook name') as HTMLInputElement).value).toBe('Budget increase');
  expect((screen.getByLabelText('Topic') as HTMLInputElement).value).toBe('pricing');
  expect((screen.getByLabelText('Option 1') as HTMLInputElement).value).toBe('Raise budget');
  expect(screen.queryByText('Save changes')).not.toBeNull();
});

it('removes an option and moves one down', async () => {
  const onSubmit = jest.fn().mockResolvedValue(undefined);
  renderDialog({ onSubmit });
  type('Playbook name', 'Plan');
  type('Option 1', 'First');
  type('Option 2', 'Second');
  fireEvent.click(screen.getByLabelText('Move option 1 down'));
  fireEvent.click(screen.getByText('Create playbook'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(onSubmit.mock.calls[0][0].options).toEqual([
    { text: 'Second', order: 0 },
    { text: 'First', order: 1 },
  ]);

  fireEvent.click(screen.getByLabelText('Remove option 2'));
  expect(screen.queryByLabelText('Option 2')).toBeNull();
});

it('shows the error returned by the service and stays open', async () => {
  const onSubmit = jest.fn().mockRejectedValue({ response: { data: { name: ['Name already exists.'] } } });
  const onOpenChange = jest.fn();
  renderDialog({ onSubmit, onOpenChange });
  type('Playbook name', 'Budget increase');
  fireEvent.click(screen.getByText('Create playbook'));
  expect(await screen.findByText('Name already exists.')).not.toBeNull();
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});
