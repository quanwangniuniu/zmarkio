'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { Loader2 } from 'lucide-react';
import BrandDialog from '@/components/tasks/detail/BrandDialog';
import InlineSelect from '@/components/tasks/detail/InlineSelect';
import { DECISION_RISK } from '@/lib/decisions/decisionConfig';
import { useOptionConfigVersion } from '@/lib/orgCustomization/configLoader';
import { optionChoices } from '@/lib/orgCustomization/optionConfig';
import {
  emptyPlaybookForm,
  extractPlaybookError,
  formToPayload,
  playbookToForm,
  validatePlaybookForm,
  type PlaybookFormState,
} from '@/lib/decisions/playbookForm';
import type { DecisionPlaybook, DecisionRiskLevel, SavePlaybookPayload } from '@/types/decision';
import PlaybookOptionsEditor from './PlaybookOptionsEditor';
import PlaybookSignalsEditor from './PlaybookSignalsEditor';

const UNASSIGNED = '__unassigned__';

const inputClass =
  'h-9 w-full rounded-md border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none transition focus:border-[#3CCED7] focus:ring-2 focus:ring-[#3CCED7]/30';

interface Props {
  open: boolean;
  mode: 'create' | 'edit';
  initial?: DecisionPlaybook | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: SavePlaybookPayload) => Promise<void>;
}

export default function PlaybookFormDialog({ open, mode, initial, onOpenChange, onSubmit }: Props) {
  useOptionConfigVersion();
  const [form, setForm] = useState<PlaybookFormState>(emptyPlaybookForm());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setForm(mode === 'edit' && initial ? playbookToForm(initial) : emptyPlaybookForm());
  }, [open, mode, initial]);

  const update = <K extends keyof PlaybookFormState>(key: K, value: PlaybookFormState[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const handleSubmit = async () => {
    const problem = validatePlaybookForm(form);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onSubmit(formToPayload(form));
      onOpenChange(false);
    } catch (err) {
      setError(extractPlaybookError(err, 'Failed to save playbook'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BrandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={mode === 'create' ? 'New playbook' : 'Edit playbook'}
      subtitle="A reusable template: topic, suggested options, risk level, reasoning prompt and the signals every decision must have."
      width="max-w-2xl"
    >
      {error && (
        <div role="alert" className="mb-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
          {error}
        </div>
      )}

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name">
            <input
              type="text"
              aria-label="Playbook name"
              value={form.name}
              onChange={(e) => update('name', e.target.value)}
              placeholder="e.g. Budget increase"
              className={inputClass}
            />
          </Field>
          <Field label="Topic">
            <input
              type="text"
              aria-label="Topic"
              value={form.topic}
              onChange={(e) => update('topic', e.target.value)}
              placeholder="e.g. pricing"
              className={inputClass}
            />
          </Field>
          <Field label="Default risk level">
            <InlineSelect
              ariaLabel="Default risk level"
              value={form.defaultRiskLevel ?? UNASSIGNED}
              onValueChange={(v) =>
                update('defaultRiskLevel', v === UNASSIGNED ? null : (v as DecisionRiskLevel))
              }
              options={[
                { value: UNASSIGNED, label: 'Not set' },
                ...optionChoices(DECISION_RISK, form.defaultRiskLevel),
              ]}
            />
          </Field>
          <label className="flex items-end gap-2 pb-2 text-sm text-gray-800">
            <input
              type="checkbox"
              checked={form.alwaysRequiresApproval}
              onChange={(e) => update('alwaysRequiresApproval', e.target.checked)}
              className="h-4 w-4 rounded border-gray-300"
            />
            Always requires approval
          </label>
        </div>

        <Field label="Reasoning prompt (optional)">
          <textarea
            aria-label="Reasoning prompt"
            value={form.reasoningPrompt}
            onChange={(e) => update('reasoningPrompt', e.target.value)}
            rows={3}
            placeholder="Guidance shown as the starting reasoning of every decision from this playbook"
            className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm text-gray-900 outline-none transition focus:border-[#3CCED7] focus:ring-2 focus:ring-[#3CCED7]/30"
          />
        </Field>

        <Field label="Suggested options">
          <PlaybookOptionsEditor options={form.options} onChange={(next) => update('options', next)} />
        </Field>

        <Field label="Required signals">
          <PlaybookSignalsEditor
            signals={form.requiredSignals}
            onChange={(next) => update('requiredSignals', next)}
          />
        </Field>
      </div>

      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          disabled={busy}
          className="inline-flex h-9 items-center justify-center rounded-lg bg-white px-4 text-sm font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 disabled:cursor-not-allowed disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSubmit}
          disabled={busy}
          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-[#3CCED7] to-[#A6E661] px-4 text-sm font-medium text-white shadow-sm transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {mode === 'create' ? 'Create playbook' : 'Save changes'}
        </button>
      </div>
    </BrandDialog>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-medium uppercase tracking-wide text-gray-500">{label}</div>
      <div className="mt-1">{children}</div>
    </div>
  );
}
