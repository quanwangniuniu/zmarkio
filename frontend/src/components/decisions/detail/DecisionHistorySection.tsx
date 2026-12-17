'use client';

import { useEffect, useState } from 'react';
import { DecisionAPI } from '@/lib/api/decisionApi';
import type { DecisionHistoryItem } from '@/types/decision';
import DecisionStatusPill from '@/components/decisions/DecisionStatusPill';
import { Skeleton } from '@/components/ui/skeleton';

interface Props {
  decisionId: number | string;
  projectId?: number | string | null;
  refreshKey?: unknown;
}

function formatDateTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function DecisionHistorySection({ decisionId, projectId, refreshKey }: Props) {
  const [items, setItems] = useState<DecisionHistoryItem[] | null>(null);
  const [nextPageToken, setNextPageToken] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setItems(null);
    DecisionAPI.listHistory(decisionId, null, projectId)
      .then((res) => {
        if (cancelled) return;
        setItems(res.items);
        setNextPageToken(res.nextPageToken);
      })
      .catch(() => {
        if (!cancelled) setItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [decisionId, projectId, refreshKey]);

  const loadMore = async () => {
    if (!nextPageToken) return;
    setLoadingMore(true);
    try {
      const res = await DecisionAPI.listHistory(decisionId, nextPageToken, projectId);
      setItems((prev) => [...(prev ?? []), ...res.items]);
      setNextPageToken(res.nextPageToken);
    } catch {
      // keep what is already shown; the button stays available to retry
    } finally {
      setLoadingMore(false);
    }
  };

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
        <>
          <ul className="divide-y divide-gray-100">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0"
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <DecisionStatusPill status={item.fromStatus} />
                  <span className="text-xs text-gray-400">→</span>
                  <DecisionStatusPill status={item.toStatus} />
                </div>
                <span className="text-[11px] text-gray-500">
                  {item.actorName ?? 'System'} · {formatDateTime(item.timestamp)}
                </span>
              </li>
            ))}
          </ul>
          {nextPageToken && (
            <div className="pt-3 text-center">
              <button
                type="button"
                onClick={loadMore}
                disabled={loadingMore}
                className="text-xs text-gray-400 hover:text-gray-600 disabled:cursor-wait disabled:opacity-50"
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
