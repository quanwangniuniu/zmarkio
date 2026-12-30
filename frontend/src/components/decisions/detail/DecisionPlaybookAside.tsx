'use client';

import { CheckCircle2, Circle } from 'lucide-react';
import { formatRequiredSignal, missingRequiredSignals } from '@/lib/decisions/playbookUtils';
import type { DecisionPlaybook, DecisionSignal } from '@/types/decision';

interface Props {
  playbook: DecisionPlaybook | null;
  signals: DecisionSignal[];
  onJump?: (anchorId: string) => void;
}

export default function DecisionPlaybookAside({ playbook, signals, onJump }: Props) {
  if (!playbook) return null;

  const required = playbook.requiredSignals ?? [];
  const missingIds = new Set(missingRequiredSignals(required, signals).map((m) => m.id));
  const doneCount = required.length - missingIds.size;
  const allDone = doneCount === required.length;

  return (
    <section className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-gray-100 sm:rounded-xl">
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">Playbook</h3>
      <p className="mt-1 text-sm font-medium text-gray-900">{playbook.name}</p>

      {playbook.archivedAt && (
        <p className="mt-2 rounded-md bg-gray-100 px-2.5 py-1.5 text-[11px] text-gray-600">
          This playbook is archived. This decision keeps its reference.
        </p>
      )}

      <div className="mt-3 mb-2 flex items-center justify-between">
        <h4 className="text-[11px] font-semibold uppercase tracking-wide text-gray-500">
          Required signals
        </h4>
        {required.length > 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              allDone ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
            }`}
          >
            {doneCount}/{required.length}
          </span>
        )}
      </div>

      {required.length === 0 ? (
        <p className="text-[12px] text-gray-500">This playbook has no required signals.</p>
      ) : (
        <ul className="space-y-1.5">
          {required.map((req) => {
            const ok = !missingIds.has(req.id);
            const Icon = ok ? CheckCircle2 : Circle;
            return (
              <li key={req.id}>
                <button
                  type="button"
                  data-testid={ok ? 'required-signal-ok' : 'required-signal-missing'}
                  onClick={() => onJump?.('decision-field-signals')}
                  className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left transition hover:bg-gray-50"
                >
                  <Icon className={`h-4 w-4 shrink-0 ${ok ? 'text-emerald-500' : 'text-gray-300'}`} />
                  <span className={`text-[13px] ${ok ? 'text-gray-500 line-through' : 'text-gray-800'}`}>
                    {formatRequiredSignal(req)}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {playbook.alwaysRequiresApproval && (
        <p className="mt-3 rounded-md bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-700">
          This playbook always requires approval before the decision is committed.
        </p>
      )}
    </section>
  );
}
