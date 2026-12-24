'use client';

import { BookOpen, ClipboardList, FilePenLine, Loader2 } from 'lucide-react';

interface Props {
  decisionCount: number;
  role?: string | null;
  canCreate: boolean;
  creating: boolean;
  onCreate: () => void;
  /** Opens the playbook picker; the button is hidden when omitted. */
  onCreateFromPlaybook?: () => void;
  /** Opens the playbook management page; the button is hidden when omitted. */
  onOpenPlaybooks?: () => void;
}

export default function DecisionsCardHeader({
  decisionCount,
  role,
  canCreate,
  creating,
  onCreate,
  onCreateFromPlaybook,
  onOpenPlaybooks,
}: Props) {
  return (
    <div className="flex flex-col items-stretch gap-3 border-b border-gray-100 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-4">
      <div className="min-w-0">
        <h2 className="text-[15px] font-semibold text-gray-900">
          Decision
        </h2>
        <p className="mt-0.5 text-xs text-gray-500">
          {decisionCount} decision{decisionCount === 1 ? '' : 's'}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
        {role && (
          <span className="inline-flex items-center rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-medium text-gray-700">
            {role}
          </span>
        )}
        {onOpenPlaybooks && (
          <button
            type="button"
            onClick={onOpenPlaybooks}
            className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-lg bg-white px-3.5 text-sm font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 sm:flex-none"
          >
            <BookOpen className="h-4 w-4" />
            Playbooks
          </button>
        )}
        {canCreate && onCreateFromPlaybook && (
          <button
            type="button"
            onClick={onCreateFromPlaybook}
            disabled={creating}
            className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-lg bg-white px-3.5 text-sm font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
          >
            <ClipboardList className="h-4 w-4" />
            From playbook
          </button>
        )}
        {canCreate && (
          <button
            type="button"
            onClick={onCreate}
            disabled={creating}
            className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-lg bg-gradient-to-r from-[#3CCED7] to-[#A6E661] px-3.5 text-sm font-semibold text-white shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60 sm:flex-none"
          >
            {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <FilePenLine className="h-4 w-4" />}
            {creating ? 'Creating…' : 'Create Decision'}
          </button>
        )}
      </div>
    </div>
  );
}
