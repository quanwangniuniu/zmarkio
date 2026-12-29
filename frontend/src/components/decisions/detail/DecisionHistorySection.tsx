'use client';

import { skipToken } from '@reduxjs/toolkit/query/react';
import { DecisionStatusCode, type DecisionStatus } from '@/types/decision';
import { useListDecisionHistoryQuery } from '@/store/modules/decisionHistory/api';
import DecisionStatusPill from '@/components/decisions/DecisionStatusPill';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDateTime } from '@/lib/format';

interface Props {
  decisionId?: number;
  projectId?: number | string | null;
  refreshKey?: unknown;
}

export default function DecisionHistorySection({ decisionId, projectId, refreshKey }: Props) {
  // Wait until both ids are known; the project context may still be loading.
  const args =
    typeof decisionId === 'number' && typeof projectId === 'number'
      ? { decisionId, projectId, refreshKey }
      : skipToken;
  const { data, isError } = useListDecisionHistoryQuery(args);
  const items = data ?? (isError ? [] : null);

  return (
    <section
      id="decision-section-history"
      className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-gray-100 sm:rounded-xl sm:p-5"
    >
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide text-gray-900">
        History
      </h2>

      {items === null ? (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-4 w-2/3" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="text-xs text-gray-400">No status changes yet.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <DecisionStatusPill status={DecisionStatusCode[item.fromStatus] as DecisionStatus} />
                <span className="text-xs text-gray-400">→</span>
                <DecisionStatusPill status={DecisionStatusCode[item.toStatus] as DecisionStatus} />
              </div>
              <span className="text-[11px] text-gray-500">
                {item.actorName ?? 'System'} · {formatDateTime(item.timestamp)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
