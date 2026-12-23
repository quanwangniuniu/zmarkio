import { formatRequiredSignal } from '@/lib/decisions/playbookUtils';
import type { DecisionPlaybook, DecisionRiskLevel, SavePlaybookPayload } from '@/types/decision';

export const PLAYBOOK_NAME_MAX = 255;
export const PLAYBOOK_TOPIC_MAX = 80;

export interface PlaybookFormState {
  name: string;
  topic: string;
  defaultRiskLevel: DecisionRiskLevel | null;
  reasoningPrompt: string;
  alwaysRequiresApproval: boolean;
  /** Option texts in display order. */
  options: string[];
  requiredSignals: { metric: string; period: string }[];
}

export const emptyPlaybookForm = (): PlaybookFormState => ({
  name: '',
  topic: '',
  defaultRiskLevel: null,
  reasoningPrompt: '',
  alwaysRequiresApproval: false,
  options: ['', ''],
  requiredSignals: [],
});

export function playbookToForm(playbook: DecisionPlaybook): PlaybookFormState {
  return {
    name: playbook.name,
    topic: playbook.topic ?? '',
    defaultRiskLevel: playbook.defaultRiskLevel ?? null,
    reasoningPrompt: playbook.reasoningPrompt ?? '',
    alwaysRequiresApproval: playbook.alwaysRequiresApproval,
    options: [...(playbook.options ?? [])].sort((a, b) => a.order - b.order).map((o) => o.text),
    requiredSignals: (playbook.requiredSignals ?? []).map((s) => ({
      metric: s.metric,
      period: s.period,
    })),
  };
}

/** Returns the first problem found, or null when the form can be saved. */
export function validatePlaybookForm(form: PlaybookFormState): string | null {
  const name = form.name.trim();
  if (!name) return 'Name is required.';
  if (name.length > PLAYBOOK_NAME_MAX) return `Name must be at most ${PLAYBOOK_NAME_MAX} characters.`;
  if (form.topic.trim().length > PLAYBOOK_TOPIC_MAX) {
    return `Topic must be at most ${PLAYBOOK_TOPIC_MAX} characters.`;
  }
  const seen = new Set<string>();
  for (const signal of form.requiredSignals) {
    const key = `${signal.metric}|${signal.period}`.toUpperCase();
    if (seen.has(key)) {
      return `Required signal listed twice: ${formatRequiredSignal({ id: 0, ...signal })}.`;
    }
    seen.add(key);
  }
  return null;
}

/** Blank options are dropped and the remaining ones are numbered in display order. */
export function formToPayload(form: PlaybookFormState): SavePlaybookPayload {
  return {
    name: form.name.trim(),
    topic: form.topic.trim() || null,
    defaultRiskLevel: form.defaultRiskLevel,
    reasoningPrompt: form.reasoningPrompt.trim() || null,
    alwaysRequiresApproval: form.alwaysRequiresApproval,
    options: form.options
      .map((text) => text.trim())
      .filter(Boolean)
      .map((text, order) => ({ text, order })),
    requiredSignals: form.requiredSignals.map((s) => ({ metric: s.metric, period: s.period })),
  };
}

/** The service answers validation errors as {"field": ["message"]}; other errors use detail. */
export function extractPlaybookError(err: unknown, fallback: string): string {
  const data = (err as any)?.response?.data;
  if (typeof data?.detail === 'string') return data.detail;
  if (data && typeof data === 'object') {
    const messages = ([] as unknown[])
      .concat(...Object.values(data))
      .filter((v): v is string => typeof v === 'string');
    if (messages.length > 0) return messages.join(' ');
  }
  return (err as Error)?.message || fallback;
}
