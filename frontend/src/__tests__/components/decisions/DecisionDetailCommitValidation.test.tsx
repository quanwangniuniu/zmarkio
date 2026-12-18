/**
 * Open the detail page, confirm a commit, and check each server error at its field.
 * Then edit a draft with multiple errors and verify that saving options or signals
 * clears their messages while preserving the unrelated title message.
 */
import React from 'react';
import toast from 'react-hot-toast';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import DecisionDetailPage from '@/app/(project)/decisions/[decisionId]/page';
import { DecisionAPI } from '@/lib/api/decisionApi';

const mockReplace = jest.fn();
jest.mock('@/lib/authStore', () => ({
  useAuthStore: (selector: any) => selector({ user: { id: 1 } }),
}));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => (path: string) => path }));
jest.mock('next/navigation', () => ({
  useParams: () => ({ decisionId: '1' }),
  useRouter: () => ({ push: jest.fn(), replace: mockReplace }),
}));
jest.mock('@/lib/useActiveProjectForFlatRoute', () => ({
  useActiveProjectForFlatRoute: () => ({ projectId: 10, activeProject: { name: 'Project' } }),
}));
jest.mock('@/components/decisions/detail/hooks/useProjectRole', () => ({
  useProjectRole: () => ({ canEdit: true, canApproveOrReview: false, members: [] }),
  resolveUserName: () => 'Owner',
}));
jest.mock('@/components/dashboard/DashboardLayout', () => ({
  __esModule: true,
  default: ({ children }: any) => <div>{children}</div>,
}));
jest.mock('@/components/auth/ProtectedRoute', () => ({
  ProtectedRoute: ({ children }: any) => <div>{children}</div>,
}));
jest.mock('react-hot-toast', () => ({
  __esModule: true,
  default: { error: jest.fn(), success: jest.fn() },
}));
jest.mock('@/lib/api/decisionApi', () => ({
  DecisionAPI: {
    getDecision: jest.fn(),
    getDraft: jest.fn(),
    listSignals: jest.fn(),
    createSignal: jest.fn(),
    patchDraft: jest.fn(),
    commit: jest.fn(),
  },
}));
jest.mock('@/lib/orgCustomization/configLoader', () => ({
  ...jest.requireActual('@/lib/orgCustomization/configLoader'),
  useOptionConfigVersion: () => 0,
}));
jest.mock('@/components/decisions/detail/decisionform/DecisionLinkedTasksSection', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@/components/decisions/detail/DecisionConnectionsAside', () => ({
  __esModule: true,
  default: () => null,
}));

function options(...selected: boolean[]) {
  return selected.map((isSelected, order) => ({ text: `Option ${order + 1}`, order, isSelected }));
}

const readyDraft = {
  id: 1,
  status: 'DRAFT',
  createdBy: 1,
  title: 'Title',
  contextSummary: 'Context',
  reasoning: 'Reason',
  riskLevel: 'LOW' as string | null,
  confidenceScore: 3 as number | null,
  options: options(true, false),
};
const messages = {
  title: 'Title is required.',
  contextSummary: 'ContextSummary is required.',
  reasoning: 'Reasoning is required.',
  riskLevel: 'RiskLevel is required.',
  confidenceScore: 'Confidence score is required.',
  signals: 'At least one signal is required.',
  options: 'At least two options are required.',
  selectedOption: 'Exactly one option must be selected.',
};
type Field = keyof typeof messages;

async function submitDraft(changes: Partial<typeof readyDraft>, fields: Field[], hasSignal = true) {
  const draft = { ...readyDraft, ...changes };
  (DecisionAPI.getDecision as jest.Mock).mockResolvedValue(draft);
  (DecisionAPI.getDraft as jest.Mock).mockResolvedValue(draft);
  (DecisionAPI.listSignals as jest.Mock).mockResolvedValue({
    items: hasSignal ? [{ id: 2, displayText: 'Evidence' }] : [],
  });
  (DecisionAPI.patchDraft as jest.Mock).mockImplementation(async (_id, patch) => ({
    ...draft,
    ...patch,
  }));
  // The API returns arrays keyed by field, even for a single validation message.
  (DecisionAPI.commit as jest.Mock).mockRejectedValue({
    response: { data: Object.fromEntries(fields.map((field) => [field, [messages[field]]])) },
  });

  render(<DecisionDetailPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Commit decision' }));
  const dialog = await screen.findByRole('dialog', { name: 'Commit decision' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Commit' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(DecisionAPI.commit).toHaveBeenCalledWith('1', 10);
  expect(mockReplace).not.toHaveBeenCalled();
}

function fieldArea(field: Field) {
  const selectors = {
    contextSummary: '#decision-section-context',
    reasoning: '#decision-section-reasoning',
    signals: '#decision-section-signals',
    options: '#decision-section-options',
    selectedOption: '#decision-section-options',
  };
  if (field === 'title') return within(screen.getByLabelText('Decision title').parentElement!);
  if (field === 'riskLevel' || field === 'confidenceScore') {
    const id = field === 'riskLevel' ? 'decision-field-risk' : 'decision-field-confidence';
    return within(document.getElementById(id)!.parentElement!);
  }
  return within(document.querySelector<HTMLElement>(selectors[field])!);
}

beforeEach(() => jest.clearAllMocks());

const cases: { scenario: string; field: Field; changes: Partial<typeof readyDraft> }[] = [
  { scenario: 'missing title', field: 'title', changes: { title: '' } },
  { scenario: 'missing context', field: 'contextSummary', changes: { contextSummary: '' } },
  { scenario: 'missing reasoning', field: 'reasoning', changes: { reasoning: '' } },
  { scenario: 'missing risk', field: 'riskLevel', changes: { riskLevel: null } },
  { scenario: 'missing confidence', field: 'confidenceScore', changes: { confidenceScore: null } },
  { scenario: 'no signals', field: 'signals', changes: {} },
  // Select the sole option to isolate the minimum-count rule.
  { scenario: 'one option', field: 'options', changes: { options: options(true) } },
  {
    scenario: 'none selected',
    field: 'selectedOption',
    changes: { options: options(false, false) },
  },
  { scenario: 'both selected', field: 'selectedOption', changes: { options: options(true, true) } },
];

it.each(cases)('shows the $field error for $scenario', async ({ field, changes }) => {
  await submitDraft(changes, [field], field !== 'signals');
  expect(fieldArea(field).getByText(messages[field])).toBeVisible();
  if (field === 'options' || field === 'selectedOption') {
    const other = field === 'options' ? 'selectedOption' : 'options';
    expect(fieldArea(field).queryByText(messages[other])).not.toBeInTheDocument();
  }
});

it('clears both option errors after saving options and keeps the title error', async () => {
  await submitDraft({ title: '', options: options(false) }, ['title', 'options', 'selectedOption']);
  const area = fieldArea('options');
  expect(area.getByText(messages.options)).toBeVisible();
  expect(area.getByText(messages.selectedOption)).toBeVisible();
  expect(fieldArea('title').getByText(messages.title)).toBeVisible();

  // Adding and selecting are separate autosaves in the option editor.
  fireEvent.click(area.getByRole('button', { name: 'Add option' }));
  await waitFor(() => expect(area.queryByText(messages.options)).not.toBeInTheDocument());
  expect(area.queryByText(messages.selectedOption)).not.toBeInTheDocument();
  fireEvent.click(area.getByRole('radio', { name: 'Option 2' }));
  await waitFor(() => expect(area.getByRole('radio', { name: 'Option 2' })).toBeChecked());
  expect(DecisionAPI.patchDraft).toHaveBeenLastCalledWith(
    '1',
    {
      options: [options(false)[0], { text: '', order: 1, isSelected: true }],
    },
    10
  );
  expect(fieldArea('title').getByText(messages.title)).toBeVisible();
});

async function openSignalDialogWithErrors() {
  await submitDraft({ title: '' }, ['title', 'signals'], false);
  const area = fieldArea('signals');
  expect(area.getByText(messages.signals)).toBeVisible();
  fireEvent.click(area.getByRole('button', { name: 'Add signal' }));
  return screen.findByRole('dialog', { name: 'Add signal' });
}

it.each([true, false])('clears only the signals error after creation (reload succeeds: %s)', async (reloadSucceeds) => {
  const dialog = await openSignalDialogWithErrors();
  const signal = { id: 2, displayText: 'New evidence' };
  (DecisionAPI.createSignal as jest.Mock).mockResolvedValueOnce(signal);
  const reload = DecisionAPI.listSignals as jest.Mock;
  reload.mockClear();
  if (reloadSucceeds) reload.mockResolvedValueOnce({ items: [signal] });
  else reload.mockRejectedValueOnce(new Error('Reload failed'));

  fireEvent.click(within(dialog).getByRole('button', { name: 'Add signal' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(DecisionAPI.createSignal).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);
  const area = fieldArea('signals');
  if (reloadSucceeds) expect(area.getByText(signal.displayText)).toBeVisible();
  else expect(toast.error).toHaveBeenCalledWith('Reload failed');
  expect(area.queryByText(messages.signals)).not.toBeInTheDocument();
  expect(fieldArea('title').getByText(messages.title)).toBeVisible();
});

it('keeps field errors when creating a signal fails', async () => {
  const dialog = await openSignalDialogWithErrors();
  (DecisionAPI.createSignal as jest.Mock).mockRejectedValueOnce(new Error('Creation failed'));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add signal' }));
  expect(await within(dialog).findByText('Creation failed')).toBeVisible();
  expect(fieldArea('signals').getByText(messages.signals)).toBeVisible();
  expect(fieldArea('title').getByText(messages.title)).toBeVisible();
});

it('keeps the signals error when creation is cancelled', async () => {
  const dialog = await openSignalDialogWithErrors();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(dialog).not.toBeInTheDocument());
  expect(DecisionAPI.createSignal).not.toHaveBeenCalled();
  expect(fieldArea('signals').getByText(messages.signals)).toBeVisible();
});
