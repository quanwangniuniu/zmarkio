'use client';

import { useEffect, useState } from 'react';
import { Check, Plus, Trash2 } from 'lucide-react';
import type { DecisionOptionDraft } from '@/types/decision';
import { useAutoResizeTextarea } from '@/hooks/useAutoResizeTextarea';
import {
  OPTION_TEXT_COUNTER_FROM,
  OPTION_TEXT_MAX_LENGTH,
  isOptionTextBlank,
} from '@/components/decisions/decisionValidation';

interface Props {
  value: DecisionOptionDraft[];
  editable: boolean;
  error?: string | null;
  selectedError?: string | null;
  onSave: (next: DecisionOptionDraft[]) => void | Promise<void>;
}

export default function DecisionOptionsSection({
  value,
  editable,
  error,
  selectedError,
  onSave,
}: Props) {
  const [local, setLocal] = useState<DecisionOptionDraft[]>(value ?? []);
  const [saving, setSaving] = useState(false);
  // New option text lives outside the list until it has text (the backend rejects blank options).
  const [adding, setAdding] = useState(false);
  const [newText, setNewText] = useState('');

  useEffect(() => {
    setLocal(value ?? []);
  }, [value]);

  const commit = async (next: DecisionOptionDraft[]) => {
    setLocal(next);
    if (!editable) return;
    // Never send blank text: a cleared option keeps its saved text, and blank
    // options saved before validation existed are left out.
    const options = next
      .map((opt) =>
        isOptionTextBlank(opt.text)
          ? { ...opt, text: value?.find((v) => v.id === opt.id)?.text ?? '' }
          : opt,
      )
      .filter((opt) => !isOptionTextBlank(opt.text));
    setSaving(true);
    try {
      await onSave(options);
    } catch {
      // patchDraft already shows a toast.
    } finally {
      setSaving(false);
    }
  };

  const submitNew = async () => {
    const text = newText.trim();
    setNewText('');
    setAdding(false);
    if (!text) return;
    const order = Math.max(-1, ...local.map((opt) => opt.order ?? 0)) + 1;
    await commit([...local, { text, isSelected: false, order }]);
  };

  const updateText = (index: number, text: string) => {
    const next = local.map((opt, i) => (i === index ? { ...opt, text } : opt));
    setLocal(next);
  };

  const commitText = async (index: number) => {
    if (isOptionTextBlank(local[index]?.text)) {
      // Cleared: put the saved text back instead of saving a blank option.
      setLocal(local.map((opt, i) => (i === index ? { ...opt, text: value?.[index]?.text ?? '' } : opt)));
      return;
    }
    if (local[index]?.text === (value?.[index]?.text ?? '')) return;
    await commit(local);
  };

  const selectOption = (index: number) => {
    const next = local.map((opt, i) => ({ ...opt, isSelected: i === index }));
    commit(next);
  };

  const deleteOption = (index: number) => {
    const next = local.filter((_, i) => i !== index).map((opt, i) => ({ ...opt, order: i }));
    commit(next);
  };

  return (
    <section
      id="decision-section-options"
      className="rounded-lg bg-white p-4 shadow-sm ring-1 ring-gray-100 sm:rounded-xl sm:p-5"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-gray-900">
          Options
          {local.length > 0 && (
            <span className="ml-2 text-[11px] font-medium normal-case text-gray-400">
              {local.length}
            </span>
          )}
        </h2>
        {saving && <span className="text-[11px] text-gray-400">Saving…</span>}
      </div>

      {(error || selectedError) && (
        <div className="mb-3 space-y-1">
          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              {error}
            </div>
          )}
          {selectedError && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              {selectedError}
            </div>
          )}
        </div>
      )}

      {local.length === 0 ? (
        <p id="decision-field-options" className="rounded-md text-xs text-gray-400 transition">
          No options yet.
        </p>
      ) : (
        <ul id="decision-field-options" className="space-y-2 rounded-md transition">
          {local.map((opt, i) => (
            // Index key: option ids change on every save (delete + insert), so an id key
            // would remount the fields and drop focus. Safe while fields are controlled
            // and rows keep no state of their own.
            <li key={i} className="group flex items-start gap-2">
              {editable ? (
                <button
                  type="button"
                  onClick={() => selectOption(i)}
                  aria-label={opt.isSelected ? 'Selected option' : 'Mark as selected'}
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition ${
                    opt.isSelected
                      ? 'border-transparent bg-[#3CCED7] text-white'
                      : 'border-gray-300 text-transparent hover:border-[#3CCED7]'
                  }`}
                >
                  <Check className="h-3 w-3" />
                </button>
              ) : (
                <span
                  aria-hidden="true"
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${
                    opt.isSelected ? 'bg-[#3CCED7] text-white' : 'bg-gray-100 text-gray-300'
                  }`}
                >
                  {opt.isSelected && <Check className="h-3 w-3" />}
                </span>
              )}
              {editable ? (
                <div className="min-w-0 flex-1">
                  <OptionTextarea
                    value={opt.text ?? ''}
                    onChange={(e) => updateText(i, e.target.value)}
                    onBlur={() => commitText(i)}
                    maxLength={OPTION_TEXT_MAX_LENGTH}
                    rows={1}
                    placeholder={`Option ${i + 1}`}
                  />
                  <OptionCounter text={opt.text ?? ''} />
                </div>
              ) : (
                <span className="min-h-[32px] flex-1 break-words whitespace-pre-wrap py-1 text-sm text-gray-900">
                  {opt.text || <span className="text-gray-400">—</span>}
                </span>
              )}
              {editable && (
                <button
                  type="button"
                  onClick={(e) => {
                    // With index keys this button stays for the next row; don't leave focus on it.
                    e.currentTarget.blur();
                    deleteOption(i);
                  }}
                  aria-label="Delete option"
                  title="Delete"
                  className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-400 transition hover:bg-rose-50 hover:text-rose-600 sm:opacity-0 sm:group-hover:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {editable && adding && (
        <div className="mt-2 flex items-start gap-2">
          <span aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
          <div className="min-w-0 flex-1">
            <OptionTextarea
              autoFocus
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              onBlur={submitNew}
              maxLength={OPTION_TEXT_MAX_LENGTH}
              rows={1}
              placeholder={`Option ${local.length + 1}`}
              aria-label="New option"
            />
            <OptionCounter text={newText} />
          </div>
          <span aria-hidden="true" className="mt-0.5 h-7 w-7 shrink-0" />
        </div>
      )}

      {editable && !adding && (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-gray-200 bg-white px-3 py-1.5 text-xs font-medium text-gray-500 transition hover:border-[#3CCED7]/60 hover:text-[#3CCED7] sm:w-auto"
        >
          <Plus className="h-3.5 w-3.5" />
          Add option
        </button>
      )}
    </section>
  );
}

// A hook per row: hooks can't be called inside the options map.
function OptionTextarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const { textareaRef } = useAutoResizeTextarea(props.value, { includeBorder: true });
  return (
    <textarea
      ref={textareaRef}
      className="min-h-[32px] max-h-40 w-full resize-none overflow-y-auto rounded-md border border-gray-200 bg-white px-2.5 py-1.5 text-sm text-gray-900 placeholder:text-gray-400 outline-none transition focus:border-[#3CCED7] focus:ring-2 focus:ring-[#3CCED7]/30"
      {...props}
    />
  );
}

function OptionCounter({ text }: { text: string }) {
  if (text.length < OPTION_TEXT_COUNTER_FROM) return null;
  return (
    <p className="mt-1 text-right text-[11px] text-gray-400">
      {text.length}/{OPTION_TEXT_MAX_LENGTH}
    </p>
  );
}
