import {
  emptyPlaybookForm,
  extractPlaybookError,
  formToPayload,
  playbookToForm,
  validatePlaybookForm,
} from '@/lib/decisions/playbookForm';
import type { DecisionPlaybook } from '@/types/decision';

const playbook: DecisionPlaybook = {
  id: 3,
  projectId: 10,
  name: 'Budget increase',
  topic: 'pricing',
  defaultRiskLevel: 'MEDIUM',
  reasoningPrompt: 'Why now?',
  alwaysRequiresApproval: true,
  createdAt: '2026-12-23T00:00:00Z',
  updatedAt: '2026-12-23T00:00:00Z',
  archivedAt: null,
  options: [
    { id: 2, text: 'Keep budget', order: 1 },
    { id: 1, text: 'Raise budget', order: 0 },
  ],
  requiredSignals: [{ id: 1, metric: 'CTR', period: 'LAST_7_DAYS' }],
};

describe('playbookToForm', () => {
  it('orders options by their saved order and copies the other fields', () => {
    const form = playbookToForm(playbook);
    expect(form.options).toEqual(['Raise budget', 'Keep budget']);
    expect(form.requiredSignals).toEqual([{ metric: 'CTR', period: 'LAST_7_DAYS' }]);
    expect(form.defaultRiskLevel).toBe('MEDIUM');
    expect(form.alwaysRequiresApproval).toBe(true);
  });
});

describe('validatePlaybookForm', () => {
  it('requires a name', () => {
    expect(validatePlaybookForm({ ...emptyPlaybookForm(), name: '   ' })).toBe('Name is required.');
  });

  it('rejects names and topics that are too long', () => {
    expect(validatePlaybookForm({ ...emptyPlaybookForm(), name: 'a'.repeat(256) })).toMatch(/at most 255/);
    expect(validatePlaybookForm({ ...emptyPlaybookForm(), name: 'ok', topic: 't'.repeat(81) })).toMatch(/at most 80/);
  });

  it('rejects the same required signal twice, ignoring case', () => {
    const form = {
      ...emptyPlaybookForm(),
      name: 'ok',
      requiredSignals: [
        { metric: 'CTR', period: 'LAST_7_DAYS' },
        { metric: 'ctr', period: 'last_7_days' },
      ],
    };
    expect(validatePlaybookForm(form)).toMatch(/listed twice/);
  });

  it('accepts a valid form', () => {
    expect(validatePlaybookForm({ ...emptyPlaybookForm(), name: 'ok' })).toBeNull();
  });
});

describe('formToPayload', () => {
  it('drops blank options, renumbers the rest and turns empty text into null', () => {
    const payload = formToPayload({
      ...emptyPlaybookForm(),
      name: '  Budget increase ',
      options: ['Raise', '', '  ', 'Keep'],
    });
    expect(payload.name).toBe('Budget increase');
    expect(payload.topic).toBeNull();
    expect(payload.reasoningPrompt).toBeNull();
    expect(payload.options).toEqual([
      { text: 'Raise', order: 0 },
      { text: 'Keep', order: 1 },
    ]);
  });

  it('round-trips an existing playbook', () => {
    const payload = formToPayload(playbookToForm(playbook));
    expect(payload).toEqual({
      name: 'Budget increase',
      topic: 'pricing',
      defaultRiskLevel: 'MEDIUM',
      reasoningPrompt: 'Why now?',
      alwaysRequiresApproval: true,
      options: [
        { text: 'Raise budget', order: 0 },
        { text: 'Keep budget', order: 1 },
      ],
      requiredSignals: [{ metric: 'CTR', period: 'LAST_7_DAYS' }],
    });
  });
});

describe('extractPlaybookError', () => {
  it('prefers detail', () => {
    expect(extractPlaybookError({ response: { data: { detail: 'Nope' } } }, 'x')).toBe('Nope');
  });

  it('joins field errors', () => {
    const err = { response: { data: { name: ['Name is required.'], topic: ['Too long.'] } } };
    expect(extractPlaybookError(err, 'x')).toBe('Name is required. Too long.');
  });

  it('falls back to the error message, then to the fallback text', () => {
    expect(extractPlaybookError(new Error('boom'), 'x')).toBe('boom');
    expect(extractPlaybookError({}, 'fallback')).toBe('fallback');
  });
});
