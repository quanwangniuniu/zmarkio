import type { DecisionDraftPayload } from '@/lib/api/decisionApi';

const nullableDraftFields = [
  'title', 'contextSummary', 'reasoning', 'riskLevel', 'confidenceScore', 'plannedDecisionDate',
] as const;

type DraftFields = Pick<DecisionDraftPayload, typeof nullableDraftFields[number]>;

// Missing response properties may use the detail resource; an explicit null must not.
export function resolveDraftFields(draft?: DraftFields | null, fallback?: DraftFields | null): DraftFields {
  return Object.fromEntries(nullableDraftFields.map((field) => [
    field, draft?.[field] === undefined ? fallback?.[field] : draft[field],
  ])) as DraftFields;
}
