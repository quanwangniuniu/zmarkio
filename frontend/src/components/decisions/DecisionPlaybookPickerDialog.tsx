'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import BrandDialog from '@/components/tasks/detail/BrandDialog';
import { PlaybookAPI } from '@/lib/api/decisionApi';
import type { DecisionPlaybook } from '@/types/decision';

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number | string | null;
  /** True while the draft is being created; disables the list. */
  busy?: boolean;
  onSelect: (playbook: DecisionPlaybook) => void;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function DecisionPlaybookPickerDialog({
  open,
  onOpenChange,
  projectId,
  busy = false,
  onSelect,
}: Props) {
  const [playbooks, setPlaybooks] = useState<DecisionPlaybook[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reload every time the dialog opens so new or archived playbooks show up.
  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    PlaybookAPI.list(projectId)
      .then((res) => {
        if (!cancelled) setPlaybooks(res.items ?? []);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err?.response?.data?.detail || err?.message || 'Failed to load playbooks');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  return (
    <BrandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Start from a playbook"
      subtitle="The draft is prefilled with the playbook's topic, options, risk level and reasoning prompt."
    >
      {loading ? (
        <div className="flex items-center justify-center py-8 text-sm text-gray-500">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          Loading playbooks…
        </div>
      ) : error ? (
        <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {error}
        </div>
      ) : playbooks.length === 0 ? (
        <p className="py-6 text-center text-sm text-gray-500">
          No playbooks in this project yet. Ask an approver to create one.
        </p>
      ) : (
        <ul className="space-y-2">
          {playbooks.map((playbook) => (
            <li key={playbook.id}>
              <button
                type="button"
                data-testid="playbook-option"
                disabled={busy}
                onClick={() => onSelect(playbook)}
                className="w-full rounded-lg bg-white px-3 py-2.5 text-left ring-1 ring-gray-200 transition hover:ring-[#3CCED7] disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-gray-900">{playbook.name}</span>
                  {playbook.alwaysRequiresApproval && (
                    <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                      Requires approval
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-gray-500">
                  {[
                    playbook.topic,
                    playbook.defaultRiskLevel ? `${playbook.defaultRiskLevel} risk` : null,
                    plural(playbook.options?.length ?? 0, 'option'),
                    plural(playbook.requiredSignals?.length ?? 0, 'required signal'),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </BrandDialog>
  );
}
