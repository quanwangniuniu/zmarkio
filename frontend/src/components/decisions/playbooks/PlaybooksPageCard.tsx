'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Loader2, Plus } from 'lucide-react';
import ConfirmDialog from '@/components/tasks/detail/ConfirmDialog';
import { PlaybookAPI } from '@/lib/api/decisionApi';
import { extractPlaybookError } from '@/lib/decisions/playbookForm';
import { formatRequiredSignal } from '@/lib/decisions/playbookUtils';
import type {
  DecisionPlaybook,
  DecisionPlaybookUsage,
  SavePlaybookPayload,
} from '@/types/decision';
import PlaybookFormDialog from './PlaybookFormDialog';

interface Props {
  projectId: number | string | null;
  /** Approver-level roles can create, edit and archive; everyone else only reads. */
  canManage: boolean;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export default function PlaybooksPageCard({ projectId, canManage }: Props) {
  const [playbooks, setPlaybooks] = useState<DecisionPlaybook[]>([]);
  const [usage, setUsage] = useState<Record<number, DecisionPlaybookUsage>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<DecisionPlaybook | null>(null);
  const [pendingArchive, setPendingArchive] = useState<DecisionPlaybook | null>(null);
  const [archiving, setArchiving] = useState(false);

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError(null);
    try {
      const [list, usageList] = await Promise.all([
        PlaybookAPI.list(projectId, showArchived),
        PlaybookAPI.usage(projectId).catch((): DecisionPlaybookUsage[] => []),
      ]);
      setPlaybooks(list.items ?? []);
      setUsage(Object.fromEntries(usageList.map((u) => [u.playbookId, u])));
    } catch (err) {
      setError(extractPlaybookError(err, 'Failed to load playbooks'));
    } finally {
      setLoading(false);
    }
  }, [projectId, showArchived]);

  useEffect(() => {
    load();
  }, [load]);

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };
  const openEdit = (playbook: DecisionPlaybook) => {
    setEditing(playbook);
    setFormOpen(true);
  };

  // Errors are rethrown so the form dialog can show them and stay open.
  const handleSave = async (payload: SavePlaybookPayload) => {
    if (!projectId) return;
    if (editing) {
      await PlaybookAPI.update(editing.id, projectId, payload);
      toast.success('Playbook updated');
    } else {
      await PlaybookAPI.create(projectId, payload);
      toast.success('Playbook created');
    }
    await load();
  };

  const handleArchive = async () => {
    if (!projectId || !pendingArchive) return;
    setArchiving(true);
    try {
      await PlaybookAPI.archive(pendingArchive.id, projectId);
      toast.success('Playbook archived');
      setPendingArchive(null);
      await load();
    } catch (err) {
      toast.error(extractPlaybookError(err, 'Failed to archive playbook'));
    } finally {
      setArchiving(false);
    }
  };

  return (
    <>
      <section className="overflow-hidden rounded-lg bg-white shadow-sm ring-1 ring-gray-100 sm:rounded-xl">
        <div className="flex flex-col gap-3 border-b border-gray-100 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
          <div>
            <h2 className="text-[15px] font-semibold text-gray-900">Playbooks</h2>
            <p className="mt-0.5 text-xs text-gray-500">{plural(playbooks.length, 'playbook')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={showArchived}
                onChange={(e) => setShowArchived(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300"
              />
              Show archived
            </label>
            {canManage && (
              <button
                type="button"
                onClick={openCreate}
                className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#3CCED7] to-[#A6E661] px-3.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-95"
              >
                <Plus className="h-4 w-4" />
                New playbook
              </button>
            )}
          </div>
        </div>

        {!canManage && (
          <p className="border-b border-gray-100 bg-gray-50 px-3 py-2 text-[12px] text-gray-600 sm:px-5">
            Only approvers can create, edit or archive playbooks. You can start a decision from one on the Decisions page.
          </p>
        )}

        {loading && playbooks.length === 0 ? (
          <div className="flex items-center justify-center px-3 py-12 text-sm text-gray-500">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Loading playbooks…
          </div>
        ) : error ? (
          <div className="m-4 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            {error}
          </div>
        ) : playbooks.length === 0 ? (
          <p className="px-3 py-12 text-center text-sm text-gray-500">
            No playbooks yet.{canManage ? ' Create the first one to give your team a head start.' : ''}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {playbooks.map((playbook) => {
              const stats = usage[playbook.id];
              const options = [...(playbook.options ?? [])].sort((a, b) => a.order - b.order);
              return (
                <li key={playbook.id} data-testid="playbook-card" className="px-3 py-4 sm:px-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-gray-900">{playbook.name}</h3>
                        {playbook.archivedAt && (
                          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">
                            Archived
                          </span>
                        )}
                        {playbook.alwaysRequiresApproval && (
                          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
                            Requires approval
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-gray-500">
                        {[playbook.topic, playbook.defaultRiskLevel ? `${playbook.defaultRiskLevel} risk` : null]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    {canManage && !playbook.archivedAt && (
                      <div className="flex shrink-0 gap-2">
                        <button
                          type="button"
                          aria-label={`Edit ${playbook.name}`}
                          onClick={() => openEdit(playbook)}
                          className="inline-flex h-8 items-center rounded-lg bg-white px-3 text-[13px] font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          aria-label={`Archive ${playbook.name}`}
                          onClick={() => setPendingArchive(playbook)}
                          className="inline-flex h-8 items-center rounded-lg bg-white px-3 text-[13px] font-medium text-rose-600 ring-1 ring-rose-200 transition hover:bg-rose-50"
                        >
                          Archive
                        </button>
                      </div>
                    )}
                  </div>

                  {options.length > 0 && (
                    <p className="mt-2 text-[13px] text-gray-700">
                      <span className="text-gray-500">Options: </span>
                      {options.map((o) => o.text).join(', ')}
                    </p>
                  )}
                  {(playbook.requiredSignals ?? []).length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {playbook.requiredSignals.map((signal) => (
                        <span
                          key={signal.id}
                          className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-700"
                        >
                          {formatRequiredSignal(signal)}
                        </span>
                      ))}
                    </div>
                  )}
                  <p data-testid="playbook-usage" className="mt-2 text-[12px] text-gray-500">
                    {plural(stats?.decisionCount ?? 0, 'decision')} · {stats?.reviewedCount ?? 0} reviewed
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <PlaybookFormDialog
        open={formOpen}
        mode={editing ? 'edit' : 'create'}
        initial={editing}
        onOpenChange={setFormOpen}
        onSubmit={handleSave}
      />
      <ConfirmDialog
        open={!!pendingArchive}
        onOpenChange={(v) => {
          if (!v) setPendingArchive(null);
        }}
        title="Archive playbook"
        description="New drafts can no longer start from this playbook. Existing decisions keep their reference to it."
        destructive
        busy={archiving}
        confirmLabel="Archive"
        onConfirm={handleArchive}
      />
    </>
  );
}
