'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import { TaskAPI } from '@/lib/api/taskApi';
import { useBuildUrl } from '@/lib/buildUrl';
import PriorityIcon, { type PriorityValue } from '@/priority/PriorityIcon';

interface LinkedTask {
  id: number;
  slug?: string;
  summary?: string | null;
  status?: string | null;
  type?: string | null;
  priority?: string | null;
}

interface Props {
  required?: boolean;
  decisionId: number | string;
  projectId: number | string | null;
  editable: boolean;
  onCreateTask: () => void;
  refreshKey?: number;
}

function statusTone(status?: string | null): string {
  switch ((status ?? '').toUpperCase()) {
    case 'APPROVED':
    case 'LOCKED':
      return 'bg-emerald-50 text-emerald-700';
    case 'UNDER_REVIEW':
    case 'SUBMITTED':
      return 'bg-amber-50 text-amber-700';
    case 'REJECTED':
    case 'CANCELLED':
      return 'bg-rose-50 text-rose-700';
    default:
      return 'bg-gray-100 text-gray-600';
  }
}

export default function DecisionLinkedTasksSection({
  decisionId,
  projectId,
  required,
  editable,
  onCreateTask,
  refreshKey,
}: Props) {
  const buildUrl = useBuildUrl();
  const [tasks, setTasks] = useState<LinkedTask[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!decisionId) return;
    let cancelled = false;
    setLoading(true);
    TaskAPI.getTasks({
      content_type: 'decision',
      object_id: String(decisionId),
      include_subtasks: true,
    })
      .then((res) => {
        if (cancelled) return;
        const data = res.data as any;
        const rows: LinkedTask[] = Array.isArray(data)
          ? data
          : data?.results ?? data?.items ?? [];
        setTasks(rows);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError((err as any)?.response?.data?.detail || 'Failed to load linked tasks');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [decisionId, refreshKey]);

  const linkHref = (task: LinkedTask) => buildUrl(`/tasks/${task.slug ?? task.id}`);

  return (
    <section id="decision-section-linked-tasks">
      <div className="mb-2 sm:mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-gray-900">
          Linked tasks
          {required && (
            <>
              <span aria-hidden="true" className="ml-1 text-red-600">*</span>
              <span className="sr-only"> (required)</span>
            </>
          )}
          {tasks.length > 0 && (
            <span className="ml-2 text-[11px] font-medium normal-case text-gray-400">
              {tasks.length}
            </span>
          )}
        </h2>
        {editable && (
          <button
            type="button"
            onClick={onCreateTask}
            className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-md bg-white px-3 text-xs font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 sm:w-auto"
          >
            <Plus className="h-3.5 w-3.5" />
            Create task
          </button>
        )}
      </div>

      {loading && <p className="text-xs text-gray-400">Loading linked tasks…</p>}
      {error && !loading && <p className="text-xs text-rose-600">{error}</p>}
      {!loading && !error && tasks.length === 0 && (
        <p className="text-xs text-gray-400">
          {editable
            ? 'No tasks linked to this decision yet. Create one to start tracking follow-through.'
            : 'No tasks linked to this decision.'}
        </p>
      )}
      {!loading && !error && tasks.length > 0 && (
        <ul className="divide-y divide-gray-100">
          {tasks.map((task) => (
            <li key={task.id} className="py-2.5">
              <Link
                href={linkHref(task)}
                className="group flex flex-col items-start gap-2 rounded-md px-2 py-1 transition hover:bg-gray-50 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="break-words text-sm text-gray-900 group-hover:text-[#3CCED7] sm:truncate">
                    {task.summary || `Task #${task.id}`}
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-gray-500">
                    <span>#{task.id}</span>
                    {task.type && <span className="break-words">· {task.type}</span>}
                    {task.priority && (
                      <span className="inline-flex items-center gap-1">
                        ·
                        <PriorityIcon priority={task.priority as PriorityValue} size="xs" showTooltip />
                      </span>
                    )}
                  </div>
                </div>
                {task.status && (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${statusTone(
                      task.status
                    )}`}
                  >
                    {task.status.replace(/_/g, ' ').toLowerCase()}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
