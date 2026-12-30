'use client';

import { Plus, Trash2 } from 'lucide-react';
import InlineSelect from '@/components/tasks/detail/InlineSelect';
import { SIGNAL_METRIC, SIGNAL_PERIOD } from '@/lib/decisions/decisionConfig';
import { useOptionConfigVersion } from '@/lib/orgCustomization/configLoader';
import { optionChoices } from '@/lib/orgCustomization/optionConfig';

export interface RequiredSignalForm {
  metric: string;
  period: string;
}

interface Props {
  signals: RequiredSignalForm[];
  onChange: (next: RequiredSignalForm[]) => void;
}

export default function PlaybookSignalsEditor({ signals, onChange }: Props) {
  useOptionConfigVersion();

  const patch = (index: number, change: Partial<RequiredSignalForm>) =>
    onChange(signals.map((s, i) => (i === index ? { ...s, ...change } : s)));
  const remove = (index: number) => onChange(signals.filter((_, i) => i !== index));

  return (
    <div>
      {signals.length === 0 && (
        <p className="mb-2 text-[12px] text-gray-500">
          No required signals. Decisions from this playbook can be committed without evidence.
        </p>
      )}
      <ul className="space-y-2">
        {signals.map((signal, index) => (
          <li key={index} className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1">
              <InlineSelect
                ariaLabel={`Required signal ${index + 1} metric`}
                value={signal.metric}
                onValueChange={(v) => patch(index, { metric: v })}
                options={optionChoices(SIGNAL_METRIC, signal.metric)}
              />
            </div>
            <div className="min-w-0 flex-1">
              <InlineSelect
                ariaLabel={`Required signal ${index + 1} period`}
                value={signal.period}
                onValueChange={(v) => patch(index, { period: v })}
                options={optionChoices(SIGNAL_PERIOD, signal.period)}
              />
            </div>
            <button
              type="button"
              aria-label={`Remove required signal ${index + 1}`}
              onClick={() => remove(index)}
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-gray-500 transition hover:bg-gray-100 hover:text-gray-800"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => onChange([...signals, { metric: 'ROAS', period: 'LAST_7_DAYS' }])}
        className="mt-2 inline-flex items-center gap-1 text-[13px] font-medium text-[#1fa8b1] hover:underline"
      >
        <Plus className="h-3.5 w-3.5" />
        Add required signal
      </button>
    </div>
  );
}
