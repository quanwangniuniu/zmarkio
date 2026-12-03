import { resolveDraftFields } from '@/lib/decisions/decisionDraftPatch';
import { DecisionAPI } from '@/lib/api/decisionApi';
import api from '@/lib/api';
import { validateDecisionDraft } from '@/components/decisions/decisionValidation';

jest.mock('@/lib/api', () => ({ __esModule: true, default: { patch: jest.fn() } }));

const original = {
  title: 'Title', contextSummary: 'Context', reasoning: 'Reason', riskLevel: 'HIGH',
  confidenceScore: 3, plannedDecisionDate: '2026-12-01T12:00:00Z',
};

describe.each(Object.keys(original) as Array<keyof typeof original>)('%s merge patch', (field) => {
  it('does not replace a saved null with a stale detail value', () => {
    expect(resolveDraftFields({ [field]: null }, original)[field]).toBeNull();
    expect(resolveDraftFields({ [field]: undefined }, original)[field]).toEqual(original[field]);
    expect(resolveDraftFields(null, original)[field]).toEqual(original[field]);
  });
});

it('passes null through the API client in both directions', async () => {
  (api.patch as jest.Mock).mockResolvedValue({ data: { id: 1, confidenceScore: null } });
  const response = await DecisionAPI.patchDraft(1, { confidenceScore: null }, 10);
  expect(api.patch).toHaveBeenCalledWith('/api/decisions/drafts/1/', { confidenceScore: null }, expect.any(Object));
  expect(response.confidenceScore).toBeNull();
});

it.each([null, 0, 6])('still rejects confidence %s at commit validation', (confidenceScore) => {
  const errors = validateDecisionDraft({ title: 'Title', contextSummary: 'Context', reasoning: 'Reason',
    riskLevel: 'LOW', confidenceScore,
    options: [{ text: 'One', isSelected: true, order: 0 }, { text: 'Two', isSelected: false, order: 1 }],
  }, 1);
  expect(errors).toEqual({ confidenceScore: 'Confidence must be between 1 and 5.' });
});
