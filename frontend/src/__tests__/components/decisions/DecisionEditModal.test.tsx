import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DecisionEditModal from '@/components/decisions/DecisionEditModal';
import { DecisionAPI } from '@/lib/api/decisionApi';

let mockUserId = 1;
jest.mock('@/lib/authStore', () => ({ useAuthStore: (selector: any) => selector({ user: { id: mockUserId } }) }));
jest.mock('@/components/decisions/detail/hooks/useProjectRole', () => ({ useProjectRole: () => ({ canApproveOrReview: false }) }));
jest.mock('@/lib/api/decisionApi', () => ({ DecisionAPI: { getDraft: jest.fn(), patchDraft: jest.fn(), listSignals: jest.fn(), commit: jest.fn() } }));
jest.mock('@/components/ui/Modal', () => ({ __esModule: true, default: ({ isOpen, children }: any) => isOpen ? <div>{children}</div> : null }));
jest.mock('@/components/decisions/SignalsPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('@/components/decisions/DecisionCommitConfirmationModal', () => ({ __esModule: true, default: ({ isOpen, onConfirm }: any) => isOpen ? <button onClick={onConfirm}>Confirm commit</button> : null }));

const initial = { id: 1, status: 'DRAFT', createdBy: 1, title: 'Title', contextSummary: 'Context', reasoning: 'Reason',
  riskLevel: 'HIGH', confidenceScore: 3, options: [{ text: 'One', isSelected: true, order: 0 }, { text: 'Two', isSelected: false, order: 1 }] };
let saved: Record<string, any>;
const props = { decisionId: 1, projectId: 10, isOpen: true, onClose: jest.fn() };
const fieldNames = ['title', 'contextSummary', 'reasoning', 'riskLevel', 'confidenceScore', 'plannedDecisionDate'];

beforeEach(() => {
  jest.clearAllMocks();
  mockUserId = 1;
  saved = { ...initial };
  (DecisionAPI.getDraft as jest.Mock).mockImplementation(async () => ({ ...saved }));
  (DecisionAPI.patchDraft as jest.Mock).mockImplementation(async (_id, payload) => {
    saved = { ...saved, ...payload };
    return { ...saved };
  });
  (DecisionAPI.listSignals as jest.Mock).mockResolvedValue({ items: [{ id: 1 }] });
  (DecisionAPI.commit as jest.Mock).mockResolvedValue({});
});

async function ready() {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  await waitFor(() => expect(screen.getByPlaceholderText('Draft title')).toHaveValue('Title'));
}

it('preserves loaded values during commit preparation', async () => {
  render(<DecisionEditModal {...props} />);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Commit' }));
  await screen.findByRole('button', { name: 'Confirm commit' });
  const payload = (DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1];
  expect(payload).toMatchObject({ title: initial.title, confidenceScore: 3, reasoning: initial.reasoning });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm commit' }));
  await waitFor(() => expect(DecisionAPI.commit).toHaveBeenCalled());
});

it.each([
  ['title', 'Draft title'],
  ['contextSummary', 'Summarize the decision context and constraints.'],
  ['reasoning', 'Explain why the selected option is the right call.'],
])('sets and clears %s while preserving other loaded fields', async (field, placeholder) => {
  render(<DecisionEditModal {...props} />);
  await ready();
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: 'Changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved[field]).toBe('Changed'));
  let payload = (DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1];
  expect(payload[field]).toBe('Changed');
  for (const other of fieldNames.filter((key) => key !== field && key !== 'plannedDecisionDate')) expect(payload[other]).toEqual(initial[other as keyof typeof initial]);
  fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved[field]).toBeNull());
  payload = (DecisionAPI.patchDraft as jest.Mock).mock.calls[1][1];
  expect(JSON.parse(JSON.stringify(payload))[field]).toBeNull();
});

it('clears confidence, keeps null on reopen, and can set a value again', async () => {
  const view = render(<DecisionEditModal {...props} />);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Clear confidence' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.confidenceScore).toBeNull());
  expect(DecisionAPI.patchDraft).toHaveBeenLastCalledWith(1, expect.objectContaining({ confidenceScore: null }), 10);
  view.rerender(<DecisionEditModal {...props} isOpen={false} />);
  view.rerender(<DecisionEditModal {...props} />);
  await ready();
  expect(screen.getByRole('button', { name: 'Clear confidence' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalledTimes(2));
  expect((DecisionAPI.patchDraft as jest.Mock).mock.calls[1][1].confidenceScore).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '+' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.confidenceScore).toBe(1));
});

it('sets and clears risk', async () => {
  render(<DecisionEditModal {...props} />);
  await ready();
  fireEvent.click(screen.getByRole('button', { name: 'Set risk LOW' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.riskLevel).toBe('LOW'));
  fireEvent.click(screen.getByRole('button', { name: 'Clear risk level' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved.riskLevel).toBeNull());
});

it('does not send the default confidence when the response property is missing', async () => {
  delete saved.confidenceScore;
  render(<DecisionEditModal {...props} />);
  await ready();
  expect(screen.getByText('3')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  expect(JSON.parse(JSON.stringify((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]))).not.toHaveProperty('confidenceScore');
});

it('locks reasoning without changing the existing options controls', async () => {
  mockUserId = 2;
  render(<DecisionEditModal {...props} />);
  await ready();
  expect(screen.getByDisplayValue('Reason')).toBeDisabled();
  fireEvent.change(screen.getByPlaceholderText('Draft title'), { target: { value: 'Renamed' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  const payload = (DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1];
  expect(payload.title).toBe('Renamed');
  expect(payload).not.toHaveProperty('reasoning');
  expect(payload.options).toEqual(initial.options);
  expect(screen.getByDisplayValue('One')).toBeEnabled();
});

it.each(['title', 'contextSummary', 'reasoning', 'riskLevel', 'confidenceScore'])('does not clear an unprovided %s on a full save', async (field) => {
  delete saved[field];
  render(<DecisionEditModal {...props} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  expect(JSON.parse(JSON.stringify((DecisionAPI.patchDraft as jest.Mock).mock.calls[0][1]))).not.toHaveProperty(field);
});

it('preserves historical empty strings and title whitespace on an unrelated save', async () => {
  saved = { ...initial, title: '  Title  ', contextSummary: '', reasoning: '' };
  render(<DecisionEditModal {...props} />);
  await waitFor(() => expect(screen.getByPlaceholderText('Draft title')).toHaveValue('  Title  '));
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(DecisionAPI.patchDraft).toHaveBeenCalled());
  expect(saved).toMatchObject({ title: '  Title  ', contextSummary: '', reasoning: '' });
});

it('cannot save before draft data loads', async () => {
  (DecisionAPI.getDraft as jest.Mock).mockReturnValue(new Promise(() => {}));
  render(<DecisionEditModal {...props} />);
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  expect(DecisionAPI.patchDraft).not.toHaveBeenCalled();
});
