import type { ReactNode } from 'react';
import type { DecisionStatus } from '@/types/decision';
import DecisionStatusPill from './DecisionStatusPill';

export default function DecisionMapCard({ label, status, selected, meta, topicLabel, daysOverdue, children }: {
  label: string;
  status: DecisionStatus;
  selected?: boolean;
  meta?: string;
  topicLabel?: string | null;
  daysOverdue?: number;
  children?: ReactNode;
}) {
  return (
    <div
      className={`relative flex h-[128px] w-[320px] flex-col rounded-xl border bg-white px-4 py-3 text-left shadow-[0_10px_28px_rgba(15,23,42,0.10)] transition ${
        selected
          ? 'border-[#7C3AED] ring-2 ring-[#7C3AED]/20'
          : 'border-slate-200 hover:border-[#3CCED7]/60'
      }`}
    >
      {children}
      <div className="mb-2 flex items-center justify-between gap-2">
        <DecisionStatusPill status={status} />
        {daysOverdue != null ? (
          <span className="rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">
            {daysOverdue} {daysOverdue === 1 ? 'day' : 'days'} overdue
          </span>
        ) : meta ? (
          <span className="shrink-0 text-[12px] font-semibold tabular-nums text-slate-500">{meta}</span>
        ) : null}
      </div>
      <div className="line-clamp-2 text-[16px] font-semibold leading-snug text-slate-950">{label}</div>
      {topicLabel ? (
        <div className="mt-auto truncate pt-1.5 text-[12px] font-medium text-slate-500">{topicLabel}</div>
      ) : null}
    </div>
  );
}
