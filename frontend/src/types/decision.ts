import type { OriginMeetingPayload } from '@/types/meeting';
import type { Id } from './common';

export type DecisionStatus =
  | 'PREDRAFT'
  | 'DRAFT'
  | 'AWAITING_APPROVAL'
  | 'COMMITTED'
  | 'REVIEWED'
  | 'ARCHIVED';

// Matches the DecisionStatus enum values in decision-service.
export enum DecisionStatusCode {
  PREDRAFT = 1,
  DRAFT = 2,
  AWAITING_APPROVAL = 3,
  COMMITTED = 4,
  REVIEWED = 5,
  ARCHIVED = 6,
}

export type DecisionRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export type SignalMetric =
  | 'ROAS'
  | 'CPA'
  | 'CONVERSION_RATE'
  | 'REVENUE'
  | 'PURCHASES'
  | 'CTR'
  | 'CLICKS'
  | 'IMPRESSIONS'
  | 'CPC'
  | 'CPM'
  | 'AD_SPEND'
  | 'AOV';

export type SignalMovement =
  | 'SHARP_INCREASE'
  | 'MODERATE_INCREASE'
  | 'SLIGHT_INCREASE'
  | 'NO_SIGNIFICANT_CHANGE'
  | 'SLIGHT_DECREASE'
  | 'MODERATE_DECREASE'
  | 'SHARP_DECREASE'
  | 'VOLATILE'
  | 'UNEXPECTED_SPIKE'
  | 'UNEXPECTED_DROP';

export type SignalPeriod =
  | 'LAST_24_HOURS'
  | 'LAST_3_DAYS'
  | 'LAST_7_DAYS'
  | 'LAST_14_DAYS'
  | 'LAST_30_DAYS';

export type SignalComparison =
  | 'NONE'
  | 'PREVIOUS_PERIOD'
  | 'SAME_PERIOD_LAST_WEEK'
  | 'SINCE_LAUNCH';

export type SignalScopeType =
  | 'CAMPAIGN'
  | 'AD_SET'
  | 'AD'
  | 'CHANNEL'
  | 'AUDIENCE'
  | 'REGION';

export type SignalDeltaUnit = 'PERCENT' | 'CURRENCY' | 'ABSOLUTE';

export interface DecisionSignal {
  id: number;
  decisionId: number;
  createdBy: number;
  createdAt: string;
  updatedAt: string;
  metric: SignalMetric;
  movement: SignalMovement;
  period: SignalPeriod;
  comparison: SignalComparison;
  scopeType?: SignalScopeType | null;
  scopeValue?: string | null;
  deltaValue?: number | null;
  deltaUnit?: SignalDeltaUnit | null;
  displayText: string;
  displayTextOverride?: string | null;
}

export interface DecisionSignalListResponse {
  items: DecisionSignal[];
}

export interface DecisionOptionDraft {
  id?: number;
  decisionId?: number;
  text: string;
  isSelected: boolean;
  order: number;
}

export interface DecisionSignalDraft {
  id: number;
  type: string;
  description: string;
  severity?: string | null;
  source?: string | null;
  order?: number;
}

export interface DecisionDraftResponse {
  id?: number;
  slug?: string | null;
  title?: string | null;
  topic?: string | null;
  topicLabel?: string | null;
  projectSeq?: number | null;
  contextSummary?: string | null;
  riskLevel?: DecisionRiskLevel | null;
  confidenceScore?: number | null;
  plannedDecisionDate?: string | null;
  reasoning?: string | null;
  signals?: DecisionSignalDraft[];
  options?: DecisionOptionDraft[];
  createdAt?: string;
  createdBy?: number | null;
  lastEditedAt?: string;
  lastEditedBy?: number | null;
  isReferenceCase?: boolean;
  /** Playbook this decision was created from, if any. */
  playbookId?: number | null;
  /** Whether this decision was created by the Agent. */
  createdByAgent?: boolean;
  /** The UUID of the Agent session that created this decision, if any. */
  agentSessionId?: string | null;
  /** Same provenance field as committed detail; present on draft GET when anchored to a meeting. */
  origin_meeting?: OriginMeetingPayload | null;
}

export interface DecisionCommittedResponse {
  id: number;
  status: DecisionStatus;
  title?: string | null;
  topic?: string | null;
  topicLabel?: string | null;
  projectSeq?: number | null;
  contextSummary?: string | null;
  riskLevel?: DecisionRiskLevel | null;
  confidenceScore?: number | null;
  reasoning?: string | null;
  createdAt?: string;
  createdBy?: number | null;
  committedAt?: string | null;
  approvedAt?: string | null;
  approvedBy?: number | null;
  isReferenceCase?: boolean;
  /** Playbook this decision was created from, if any. */
  playbookId?: number | null;
  options?: DecisionOptionDraft[];
  signals?: DecisionSignalDraft[];
  /** Whether this decision was created by the Agent. */
  createdByAgent?: boolean;
  /** The UUID of the Agent session that created this decision, if any. */
  agentSessionId?: string | null;
  /** Provenance: meeting this decision is anchored to, if any. */
  origin_meeting?: OriginMeetingPayload | null;
  /** Slug for URL routing */
  slug?: string | null;
}

export interface DecisionListItem {
  id: number;
  slug?: string | null;
  title?: string | null;
  status: DecisionStatus;
  riskLevel?: DecisionRiskLevel | null;
  confidenceScore?: number | null;
  projectId?: Id | null;
  topic?: string | null;
  topicLabel?: string | null;
  projectSeq?: number | null;
  updatedAt?: string | null;
  createdAt?: string | null;
  committedAt?: string | null;
  lastEditedAt?: string | null;
  /** Whether this decision was created by the Agent. */
  createdByAgent?: boolean;
  /** The UUID of the Agent session that created this decision, if any. */
  agentSessionId?: string | null;
}

export interface DecisionListResponse {
  items: DecisionListItem[];
  nextPageToken?: string | null;
}

export interface DecisionGraphNode {
  id: number;
  slug?: string | null;
  title?: string | null;
  status: DecisionStatus;
  projectSeq?: number | null;
  createdAt: string;
  updatedAt: string;
  projectId?: Id | null;
  projectName?: string | null;
  projectTheme?: string | null;
  projectSubtitle?: string | null;
  topic?: string | null;
  topicLabel?: string | null;
  riskLevel?: DecisionRiskLevel | null;
}

export interface DecisionGraphEdge {
  from: number;
  to: number;
  edgeType?: 'FOLLOW_UP' | 'RELATED' | null;
}

export interface DecisionGraphTopic {
  topic: string;
  title: string;
  defaultTitle?: string | null;
}

export interface DecisionGraphResponse {
  nodes: DecisionGraphNode[];
  edges: DecisionGraphEdge[];
  topics?: DecisionGraphTopic[];
}

export interface DecisionConnectionItem {
  id: number;
  project_seq: number;
  title?: string | null;
}

export interface DecisionConnectionsResponse {
  self: {
    id: number;
    project_seq: number;
  };
  connected: DecisionConnectionItem[];
  edges?: { from_seq: number; to_seq: number }[];
}

export interface DecisionCommitResponse {
  detail: string;
  status: DecisionStatus;
  next_action?: string | null;
  decision: DecisionCommittedResponse;
}

export type DecisionQuality = 'GOOD' | 'ACCEPTABLE' | 'POOR';

export interface DecisionHistoryItem {
  id: number;
  fromStatus: DecisionStatusCode;
  toStatus: DecisionStatusCode;
  actorId: number | null;
  actorName: string | null;
  timestamp: string;
}

export interface DecisionHistoryArgs {
  decisionId: number;
  projectId: number;
  // Part of the cache key, so a status change fetches the history again.
  refreshKey?: unknown;
}

export interface DecisionReviewPayload {
  outcomeText: string;
  reflectionText: string;
  decisionQuality: DecisionQuality;
}

export interface DecisionValidationErrorDetail {
  field: string;
  message: string;
}

export interface DecisionValidationErrorResponse {
  error: {
    code: string;
    message: string;
    details?: {
      fieldErrors?: DecisionValidationErrorDetail[];
    };
  };
}

// ---------- Decision playbooks (MED-556) ----------

export interface DecisionPlaybookOption {
  id: number;
  text: string;
  order: number;
}

export interface DecisionPlaybookRequiredSignal {
  id: number;
  metric: string;
  period: string;
}

export interface DecisionPlaybook {
  id: number;
  projectId?: number | null;
  name: string;
  topic: string;
  defaultRiskLevel?: DecisionRiskLevel | null;
  reasoningPrompt?: string | null;
  alwaysRequiresApproval: boolean;
  createdBy?: number | null;
  createdAt: string;
  updatedAt: string;
  /** Set when the playbook is archived; archived playbooks cannot start new drafts. */
  archivedAt?: string | null;
  options: DecisionPlaybookOption[];
  requiredSignals: DecisionPlaybookRequiredSignal[];
}

export interface DecisionPlaybookListResponse {
  items: DecisionPlaybook[];
}

/** Body for create and update (update replaces the whole playbook). */
export interface SavePlaybookPayload {
  name: string;
  topic?: string | null;
  defaultRiskLevel?: DecisionRiskLevel | null;
  reasoningPrompt?: string | null;
  alwaysRequiresApproval: boolean;
  options: { text: string; order: number }[];
  requiredSignals: { metric: string; period: string }[];
}

export interface DecisionPlaybookUsage {
  playbookId: number;
  name: string;
  decisionCount: number;
  reviewedCount: number;
}
