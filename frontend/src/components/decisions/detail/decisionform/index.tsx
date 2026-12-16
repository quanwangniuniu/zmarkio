"use client";

import type { ComponentProps } from "react";
import type {
  DecisionOptionDraft,
  DecisionRiskLevel,
  DecisionSignal,
  DecisionStatus,
} from "@/types/decision";
import type { ProjectMember } from "../hooks/useProjectRole";
import DecisionDetailHeader from "./DecisionDetailHeader";
import DecisionContextSection from "./DecisionContextSection";
import DraftOwnerNotice from "./DraftOwnerNotice";
import DecisionOptionsSection from "./DecisionOptionsSection";
import DecisionReasoningSection from "./DecisionReasoningSection";
import DecisionSignalsSection from "./DecisionSignalsSection";
import DecisionLinkedTasksSection from "./DecisionLinkedTasksSection";
import DecisionPropertiesSection from "./DecisionPropertiesSection";
import DecisionFSMActionBar from "../DecisionFSMActionBar";

interface DecisionFormProps {
  decision: {
    decisionId: string;
    projectId: number | string | null;
    title: string;
    status: DecisionStatus | null;
    riskLevel: DecisionRiskLevel | null;
    createdByAgent: boolean;
    contextSummary: string;
    options: DecisionOptionDraft[];
    reasoning: string;
    signals: DecisionSignal[];
    confidenceScore: number | null;
    plannedDecisionDate: string | null;
    committedAt: string | null;
    approvedAt: string | null;
    authorId: number | null;
    approvedById: number | null;
    ownerId: number | null;
  };
  permissions: {
    editable: boolean;
    ownerEditable: boolean;
    ownerLocked: boolean;
    canEdit: boolean;
    canApproveOrReview: boolean;
    canEditLinkedTasks: boolean;
  };
  members: ProjectMember[];
  errors: Record<string, string>;
  busy: { commit: boolean; approve: boolean; archive: boolean };
  fieldActions: {
    onTitleSave: (value: string) => Promise<void>;
    onContextSave: (value: string) => Promise<void>;
    onOptionsSave: (value: DecisionOptionDraft[]) => Promise<void>;
    onReasoningSave: (value: string) => Promise<void>;
    onRiskChange: (value: DecisionRiskLevel | null) => Promise<void>;
    onConfidenceChange: (value: number | null) => Promise<void>;
    onPlannedDateChange: (value: string | null) => Promise<void>;
  };
  signalActions: Pick<
    ComponentProps<typeof DecisionSignalsSection>,
    "onAdd" | "onEdit" | "onDelete"
  >;
  decisionActions: Pick<
    ComponentProps<typeof DecisionFSMActionBar>,
    | "onDelete"
    | "onSaveDraft"
    | "onCommit"
    | "onApprove"
    | "onArchive"
    | "onAddReview"
    | "onPromoteToDraft"
  >;
  onCreateTask: () => void;
}

export default function DecisionForm({
  decision,
  permissions,
  members,
  errors,
  busy,
  fieldActions,
  signalActions,
  decisionActions,
  onCreateTask,
}: DecisionFormProps) {
  const {
    editable,
    ownerEditable,
    ownerLocked,
    canEdit,
    canApproveOrReview,
    canEditLinkedTasks,
  } = permissions;
  return (
    <div className="rounded-lg bg-white shadow-sm ring-1 ring-gray-100 sm:rounded-xl">
      <div className="divide-y divide-gray-100 px-4 py-1.5 sm:px-6 sm:py-3 [&>*]:py-2.5 sm:[&>*]:py-3">
        <DecisionDetailHeader
          title={decision.title}
          status={decision.status}
          riskLevel={decision.riskLevel}
          createdByAgent={decision.createdByAgent}
          editable={editable}
          onTitleSave={fieldActions.onTitleSave}
          error={errors.title}
        />

        <DecisionContextSection
          required
          value={decision.contextSummary}
          editable={editable}
          error={errors.contextSummary}
          onSave={fieldActions.onContextSave}
        />
        <div className="space-y-3">
          {editable && ownerLocked && (
            <DraftOwnerNotice ownerId={decision.ownerId} members={members} />
          )}
          <DecisionOptionsSection
            required
            value={decision.options}
            editable={ownerEditable}
            error={errors.options}
            selectedError={errors.selectedOption}
            onSave={fieldActions.onOptionsSave}
          />
        </div>
        <DecisionReasoningSection
          required
          value={decision.reasoning}
          editable={ownerEditable}
          error={errors.reasoning}
          onSave={fieldActions.onReasoningSave}
        />
        <DecisionSignalsSection
          required
          signals={decision.signals}
          editable={ownerEditable}
          topError={errors.signals}
          {...signalActions}
        />
        <DecisionLinkedTasksSection
          required
          decisionId={decision.decisionId}
          projectId={decision.projectId}
          editable={canEditLinkedTasks}
          onCreateTask={onCreateTask}
        />
        <DecisionPropertiesSection
          showRequiredMarks
          status={decision.status}
          riskLevel={decision.riskLevel}
          confidenceScore={decision.confidenceScore}
          plannedDecisionDate={decision.plannedDecisionDate}
          committedAt={decision.committedAt}
          approvedAt={decision.approvedAt}
          authorId={decision.authorId}
          approvedById={decision.approvedById}
          members={members}
          editable={editable}
          errors={{
            risk: errors.riskLevel,
            confidence: errors.confidenceScore,
          }}
          onRiskChange={fieldActions.onRiskChange}
          onConfidenceChange={fieldActions.onConfidenceChange}
          onPlannedDateChange={fieldActions.onPlannedDateChange}
        />
      </div>
      <footer className="border-t border-gray-100 px-4 py-3 empty:hidden sm:px-6 sm:py-4">
        <DecisionFSMActionBar
          status={decision.status}
          canEdit={canEdit}
          canApproveOrReview={canApproveOrReview}
          committing={busy.commit}
          approving={busy.approve}
          archiving={busy.archive}
          {...decisionActions}
        />
      </footer>
    </div>
  );
}
