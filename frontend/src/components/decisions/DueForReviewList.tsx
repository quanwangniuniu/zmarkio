'use client';

import DecisionStatusPill from '@/components/decisions/DecisionStatusPill';
import { DECISION_RISK } from '@/lib/decisions/decisionConfig';
import { optionColorStyle, optionLabel } from '@/lib/orgCustomization/optionConfig';
import type { DecisionDueForReviewResponse } from '@/types/decision';

interface Props {
  dueData?: DecisionDueForReviewResponse | null;
  onSelect: (slug: string) => void;
}

export default function DueForReviewList({ dueData, onSelect }: Props) {
  if (!dueData?.items.length) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-slate-500">
        {dueData === undefined ? 'Loading decisions…' : dueData ? 'No decisions due for review.' : 'Due for review data is unavailable.'}
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-4">
      <div className="mx-auto flex max-w-2xl flex-col gap-3">
        {dueData.items.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={!item.slug}
            onClick={() => item.slug && onSelect(item.slug)}
            className="rounded-xl border border-slate-200 bg-white px-4 py-3 text-left shadow-sm transition hover:border-[#3CCED7]/60"
          >
            <span className="flex items-center justify-between gap-2">
              <DecisionStatusPill status={item.status} />
              <span className="text-xs font-semibold tabular-nums text-slate-500">#{item.projectSeq ?? item.id}</span>
            </span>
            <span className="my-2 line-clamp-2 text-base font-semibold leading-snug text-slate-950">
              {item.title?.trim() || 'Untitled decision'}
            </span>
            <span className="flex items-center justify-between gap-2 text-xs font-medium">
              <span
                className="rounded-full bg-slate-100 px-2.5 py-0.5 text-slate-600"
                style={item.riskLevel ? optionColorStyle(DECISION_RISK.colors[item.riskLevel]) : undefined}
              >
                Risk: {item.riskLevel ? optionLabel(DECISION_RISK, item.riskLevel) : 'Not set'}
              </span>
              <span className="font-semibold text-red-600">
                {item.daysOverdue} {item.daysOverdue === 1 ? 'day' : 'days'} overdue
              </span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
