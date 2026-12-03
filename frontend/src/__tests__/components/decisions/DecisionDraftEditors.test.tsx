import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionDetailPage from '@/app/(project)/decisions/[decisionId]/page';
import DecisionTreeDetailPanel from '@/components/decisions/DecisionTreeDetailPanel';
import { DecisionAPI } from '@/lib/api/decisionApi';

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
jest.mock('@/components/decisions/detail/DecisionOptionsSection', () => ({ __esModule: true, default: () => null }));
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
    if (kind === 'page') await waitFor(() => expect(saved[field]).toBeNull());
  }
  if (kind === 'panel') fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.riskLevel).toBeNull());
  for (const field of ['title', 'contextSummary', 'reasoning', 'confidenceScore', 'plannedDecisionDate', 'riskLevel']) expect(saved[field]).toBeNull();
  if (kind === 'panel') await openEditor(kind);
  expect(fieldInput('title')).toHaveValue('');
  expect(fieldInput('confidenceScore')).toHaveValue(null);
  expect(fieldInput('plannedDecisionDate')).toHaveValue('');
  expect(fieldInput('riskLevel')).toHaveValue('__unassigned__');
  view.unmount();
  render(editor(kind));
  await openEditor(kind);
  expect(fieldInput('title')).toHaveValue('');
  expect(fieldInput('confidenceScore')).toHaveValue(null);
  expect(fieldInput('reasoning')).toHaveValue('');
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
});

it.each(['page', 'panel'])('%s cannot edit reasoning as another editor', async (kind) => {
  mockUserId = 2;
  render(editor(kind));
  await openEditor(kind);
  expect(document.querySelector('#decision-field-reasoning')).not.toBeInTheDocument();
  fireEvent.change(fieldInput('title'), { target: { value: 'Changed title' } });
  fireEvent.blur(fieldInput('title'));
  if (kind === 'panel') fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.title).toBe('Changed title'));
  expect((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]).toMatchObject({ title: 'Changed title' });
  expect((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]).not.toHaveProperty('reasoning');
});

it('preserves loaded values and historical empty strings on a full panel save', async () => {
  saved = { ...initial, title: '', contextSummary: '', reasoning: '' };
  render(editor('panel'));
  await openEditor('panel');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  expect(saved).toMatchObject({ title: '', contextSummary: '', reasoning: '', confidenceScore: 3, plannedDecisionDate: initial.plannedDecisionDate });
});

it.each(['title', 'contextSummary', 'reasoning', 'riskLevel', 'confidenceScore', 'plannedDecisionDate'])('does not clear missing %s in a full panel save', async (field) => {
  delete saved[field];
  (DecisionAPI.getDecision as jest.Mock).mockResolvedValue({ ...saved });
  render(editor('panel'));
  await openEditor('panel');
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  expect(JSON.parse(JSON.stringify((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]))).not.toHaveProperty(field);
});
