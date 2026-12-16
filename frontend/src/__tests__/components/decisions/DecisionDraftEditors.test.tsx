import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionDetailPage from '@/app/(project)/decisions/[decisionId]/page';
import DecisionTreeDetailPanel from '@/components/decisions/DecisionTreeDetailPanel';
import { DecisionAPI } from '@/lib/api/decisionApi';
import toast from 'react-hot-toast';

let mockUserId = 1;
jest.mock('@/lib/authStore', () => ({ useAuthStore: (selector: any) => selector({ user: { id: mockUserId } }) }));
jest.mock('@/lib/buildUrl', () => ({ useBuildUrl: () => (path: string) => path }));
jest.mock('next/navigation', () => ({ useParams: () => ({ decisionId: '1' }), useRouter: () => ({ push: jest.fn(), replace: jest.fn() }) }));
jest.mock('@/lib/useActiveProjectForFlatRoute', () => ({ useActiveProjectForFlatRoute: () => ({ projectId: 10, activeProject: { name: 'Project' } }) }));
jest.mock('@/components/decisions/detail/hooks/useProjectRole', () => ({ useProjectRole: () => ({ canEdit: true, canApproveOrReview: false, members: [] }), resolveUserName: () => 'Owner' }));
jest.mock('@/components/dashboard/DashboardLayout', () => ({ __esModule: true, default: ({ children }: any) => <div>{children}</div> }));
jest.mock('@/components/auth/ProtectedRoute', () => ({ ProtectedRoute: ({ children }: any) => <div>{children}</div> }));
jest.mock('react-hot-toast', () => ({ __esModule: true, default: { error: jest.fn(), success: jest.fn() } }));
jest.mock('@/lib/api/decisionApi', () => ({ DecisionAPI: { getDecision: jest.fn(), getDraft: jest.fn(), listSignals: jest.fn(), patchDraft: jest.fn() } }));
jest.mock('@/lib/orgCustomization/configLoader', () => ({ ...jest.requireActual('@/lib/orgCustomization/configLoader'), useOptionConfigVersion: () => 0 }));
jest.mock('@/lib/orgCustomization/optionConfig', () => ({ ...jest.requireActual('@/lib/orgCustomization/optionConfig'), optionChoices: () => ['LOW', 'MEDIUM', 'HIGH'].map(value => ({ value, label: value })), optionLabel: (_config: any, value: string) => value }));
// Exercise the select's value/callback contract, not Radix's browser portal implementation.
jest.mock('@/components/tasks/detail/InlineSelect', () => ({ __esModule: true, default: ({ value, onValueChange, options, ariaLabel }: any) =>
  <select aria-label={ariaLabel} value={value} onChange={e => onValueChange(e.target.value)}>{options.map((option: any) => <option key={option.value} value={option.value}>{option.label}</option>)}</select> }));
jest.mock('@/components/decisions/detail/DecisionCommitChecklistAside', () => ({ __esModule: true, default: () => null }));
// Stands in for typing an option that is too long and leaving the field, and shows the error it is given.
jest.mock('@/components/decisions/detail/DecisionOptionsSection', () => ({ __esModule: true, default: ({ onSave, error }: any) => <>
  <button type="button" onClick={() => onSave([{ text: 'x'.repeat(1001), isSelected: false, order: 0 }])}>Enter long option</button>
  {error && <p>{error}</p>}
</> }));
jest.mock('@/components/decisions/detail/DecisionSignalsSection', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionReviewsSection', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionExecutionSummarySection', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionLinkedTasksSection', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionOriginMeetingBlock', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionConnectionsAside', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionActivityAside', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionSnapshotAside', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionCommitDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionApproveDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionArchiveDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionReviewDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionSignalDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DraftOwnerNotice', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/detail/DecisionFSMActionBar', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/DecisionDeleteDialog', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/tasks/detail/ConfirmDialog', () => ({ __esModule: true, default: () => null }));

const initial = { id: 1, slug: 'decision-1', status: 'DRAFT', createdBy: 1, title: 'Title', contextSummary: 'Context', reasoning: 'Reason',
  riskLevel: 'HIGH', confidenceScore: 3, plannedDecisionDate: '2026-12-01T12:00:00Z', options: [] };
let saved: Record<string, any>;
beforeEach(() => {
  jest.clearAllMocks();
  mockUserId = 1;
  saved = { ...initial };
  // Deliberately keep this snapshot stale after PATCH.
  (DecisionAPI.getDecision as jest.Mock).mockResolvedValue({ ...initial });
  (DecisionAPI.getDraft as jest.Mock).mockImplementation(async () => ({ ...saved }));
  (DecisionAPI.listSignals as jest.Mock).mockResolvedValue({ items: [] });
  (DecisionAPI.patchDraft as jest.Mock).mockImplementation(async (_id, patch) => { saved = { ...saved, ...patch }; return { ...saved }; });
});

function fieldInput(field: string) {
  if (field === 'title') return screen.getByLabelText('Decision title');
  if (field === 'confidenceScore') return document.querySelector('#decision-field-confidence')!;
  if (field === 'riskLevel') return screen.getByLabelText('Risk level');
  if (field === 'plannedDecisionDate') return document.querySelector('input[type="date"]')!;
  return document.querySelector(`#decision-field-${field === 'contextSummary' ? 'context' : 'reasoning'}`)!;
}

async function openEditor(kind: string) {
  await waitFor(() => expect(DecisionAPI.getDraft).toHaveBeenCalled());
  if (kind === 'panel') fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
  await waitFor(() => expect(screen.getByLabelText('Decision title')).toHaveValue(saved.title ?? ''));
}

function editor(kind: string) {
  return kind === 'page' ? <DecisionDetailPage /> : <DecisionTreeDetailPanel decisionId={1} projectId={10} canEdit onClose={jest.fn()} />;
}

it.each(['page', 'panel'])('%s clears all six fields and keeps them empty on reopen/reload', async (kind) => {
  const view = render(editor(kind));
  await openEditor(kind);
  for (const field of ['title', 'contextSummary', 'reasoning', 'confidenceScore', 'plannedDecisionDate', 'riskLevel']) {
    const input = fieldInput(field);
    fireEvent.change(input, { target: { value: field === 'riskLevel' ? '__unassigned__' : '' } });
    fireEvent.blur(input);
    if (kind === 'page') await waitFor(() => expect(saved[field]).toBe(['contextSummary', 'reasoning'].includes(field) ? '' : null));
  }
  if (kind === 'panel') fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.riskLevel).toBeNull());
  for (const field of ['title', 'contextSummary', 'reasoning', 'confidenceScore', 'plannedDecisionDate', 'riskLevel']) {
    expect(saved[field]).toBe(['contextSummary', 'reasoning'].includes(field) ? '' : null);
  }
  if (kind === 'panel') await openEditor(kind);
  expect(fieldInput('title')).toHaveValue('');
  expect(fieldInput('contextSummary')).toHaveValue('');
  expect(fieldInput('reasoning')).toHaveValue('');
  expect(fieldInput('confidenceScore')).toHaveValue(null);
  expect(fieldInput('plannedDecisionDate')).toHaveValue('');
  expect(fieldInput('riskLevel')).toHaveValue('__unassigned__');
  view.unmount();
  render(editor(kind));
  await openEditor(kind);
  expect(fieldInput('title')).toHaveValue('');
  expect(fieldInput('confidenceScore')).toHaveValue(null);
  expect(fieldInput('contextSummary')).toHaveValue('');
  expect(fieldInput('reasoning')).toHaveValue('');
  expect(fieldInput('plannedDecisionDate')).toHaveValue('');
  expect(fieldInput('riskLevel')).toHaveValue('__unassigned__');
});

it.each(['page', 'panel'])('%s sends newly set values for all six fields', async (kind) => {
  render(editor(kind));
  await openEditor(kind);
  const values = { title: 'New title', contextSummary: 'New context', reasoning: 'New reason',
    confidenceScore: 4, plannedDecisionDate: '2027-01-02T00:00:00Z', riskLevel: 'LOW' };
  for (const [field, value] of Object.entries(values)) {
    const input = fieldInput(field);
    fireEvent.change(input, { target: { value: field === 'plannedDecisionDate' ? '2027-01-02' : value } });
    fireEvent.blur(input);
    if (kind === 'page') {
      await waitFor(() => expect(saved[field]).toBe(value));
      expect((DecisionAPI.patchDraft as jest.Mock).mock.calls.slice(-1)[0][1]).toEqual({ [field]: value });
    }
  }
  if (kind === 'panel') fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toMatchObject(values));
  expect(saved.options).toEqual(initial.options);
});

it.each(['page', 'panel'])('%s preserves reasoning when another editor changes title', async (kind) => {
  mockUserId = 2;
  render(editor(kind));
  await openEditor(kind);
  fireEvent.change(fieldInput('title'), { target: { value: 'Changed title' } });
  fireEvent.blur(fieldInput('title'));
  if (kind === 'panel') fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.title).toBe('Changed title'));
  expect((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]).toMatchObject({ title: 'Changed title' });
  expect(saved.reasoning).toBe(initial.reasoning);
});

const titleError = 'Title must be 255 characters or fewer.';

function saveTitle(value: string) {
  fireEvent.change(fieldInput('title'), { target: { value } });
  fireEvent.blur(fieldInput('title'));
}

it('page blocks a title over 255 characters until it is fixed', async () => {
  render(editor('page'));
  await openEditor('page');

  saveTitle('x'.repeat(256));

  expect(await screen.findByText(titleError)).toBeInTheDocument();
  expect(fieldInput('title')).toHaveAttribute('aria-invalid', 'true');
  expect(DecisionAPI.patchDraft).not.toHaveBeenCalled();

  fireEvent.change(fieldInput('title'), { target: { value: 'x'.repeat(255) } });
  expect(screen.queryByText(titleError)).not.toBeInTheDocument();

  saveTitle('x'.repeat(255));
  await waitFor(() => expect(saved.title).toBe('x'.repeat(255)));
});

it('page shows the title counter from 230 characters', async () => {
  render(editor('page'));
  await openEditor('page');

  fireEvent.change(fieldInput('title'), { target: { value: 'x'.repeat(229) } });
  expect(screen.queryByText('229/255')).not.toBeInTheDocument();

  fireEvent.change(fieldInput('title'), { target: { value: 'x'.repeat(230) } });
  expect(screen.getByText('230/255')).toBeInTheDocument();
});

it('panel does not save a title over 255 characters', async () => {
  render(editor('panel'));
  await openEditor('panel');

  fireEvent.change(fieldInput('title'), { target: { value: 'x'.repeat(256) } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(toast.error).toHaveBeenCalledWith(titleError);
  expect(DecisionAPI.patchDraft).not.toHaveBeenCalled();
});

it('panel does not save an option over 1000 characters', async () => {
  render(editor('panel'));
  await openEditor('panel');

  fireEvent.click(screen.getByRole('button', { name: 'Enter long option' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));

  expect(toast.error).toHaveBeenCalledWith('Option text must be 1000 characters or fewer.');
  expect(toast.success).not.toHaveBeenCalled();
  expect(DecisionAPI.patchDraft).not.toHaveBeenCalled();
});

it('page does not save an option over 1000 characters', async () => {
  render(editor('page'));
  await openEditor('page');

  fireEvent.click(screen.getByRole('button', { name: 'Enter long option' }));

  expect(await screen.findByText('Option text must be 1000 characters or fewer.')).toBeInTheDocument();
  expect(DecisionAPI.patchDraft).not.toHaveBeenCalled();
});
