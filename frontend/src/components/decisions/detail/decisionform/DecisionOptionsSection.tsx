"use client";

import { useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import type { DecisionOptionDraft } from "@/types/decision";

interface Props {
  value: DecisionOptionDraft[];
  editable: boolean;
  required?: boolean;
  error?: string | null;
  selectedError?: string | null;
  onSave: (next: DecisionOptionDraft[]) => void | Promise<void>;
}

export default function DecisionOptionsSection({
  value,
  editable,
  required,
  error,
  selectedError,
  onSave,
}: Props) {
  const [local, setLocal] = useState<DecisionOptionDraft[]>(value ?? []);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLocal(value ?? []);
  }, [value]);

  const commit = async (next: DecisionOptionDraft[]) => {
    setLocal(next);
    if (!editable) return;
    setSaving(true);
    try {
      await onSave(next);
    } finally {
      setSaving(false);
    }
  };

  const addOption = () => {
    commit([...local, { text: "", isSelected: false, order: local.length }]);
  };

  const updateText = (index: number, text: string) => {
    const next = local.map((opt, i) => (i === index ? { ...opt, text } : opt));
    setLocal(next);
  };

  const commitText = async (index: number) => {
    if (local[index]?.text === (value?.[index]?.text ?? "")) return;
    await commit(local);
  };

  const selectOption = (index: number) => {
    const next = local.map((opt, i) => ({ ...opt, isSelected: i === index }));
    commit(next);
  };

  const deleteOption = (index: number) => {
    const next = local
      .filter((_, i) => i !== index)
      .map((opt, i) => ({ ...opt, order: i }));
    commit(next);
  };

  const renderOptionEditor = (text: string, index: number) => {
    const label = `Option ${index + 1}`;
    const props = {
      "aria-label": label,
      placeholder: label,
      value: text,
      onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
        updateText(index, event.target.value),
      onBlur: () => commitText(index),
    };

    // Keep the editor mounted while removing line breaks from a saved option.
    if (/[\r\n]/.test(text) || /[\r\n]/.test(value[index]?.text ?? "")) {
      return <Textarea {...props} className="min-w-0 flex-1 px-2.5 text-sm" />;
    }

    return (
      <Input
        {...props}
        type="text"
        className="h-8 min-w-0 flex-1 px-2.5 text-sm"
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
          }
        }}
      />
    );
  };

  const selectedIndex = local.findIndex((option) => option.isSelected);

  return (
    <section id="decision-section-options">
      <div className="mb-2 sm:mb-3 flex items-center justify-between">
        <h2 className="text-[13px] font-semibold uppercase tracking-wide text-gray-900">
          Options
          {required && (
            <>
              <span aria-hidden="true" className="ml-1 text-red-600">
                *
              </span>
              <span className="sr-only"> (required)</span>
            </>
          )}
          {local.length > 0 && (
            <span className="ml-2 text-[11px] font-medium normal-case text-gray-400">
              {local.length}
            </span>
          )}
        </h2>
        {saving && <span className="text-[11px] text-gray-400">Saving…</span>}
      </div>

      {local.length === 0 ? (
        <p
          id="decision-field-options"
          className="rounded-md text-xs text-gray-400 transition"
        >
          No options yet.
        </p>
      ) : (
        <RadioGroup
          id="decision-field-options"
          aria-label="Options"
          disabled={!editable}
          value={selectedIndex < 0 ? "" : String(selectedIndex)}
          onValueChange={(index) => selectOption(Number(index))}
          className="rounded-md transition"
        >
          {local.map((opt, i) => (
            <div
              key={opt.id ?? `new-${i}`}
              className="group flex min-w-0 items-start gap-2"
            >
              <RadioGroupItem
                value={String(i)}
                aria-label={opt.text?.trim() || `Option ${i + 1}`}
                className="mt-2 shrink-0 disabled:opacity-100"
                // Radix only emits a value change for a different option.
                onClick={i === selectedIndex ? () => selectOption(i) : undefined}
              />
              {editable ? (
                renderOptionEditor(opt.text ?? "", i)
              ) : (
                <span className="min-h-[32px] min-w-0 flex-1 break-words whitespace-pre-wrap py-1 text-sm text-gray-900">
                  {opt.text || <span className="text-gray-400">—</span>}
                </span>
              )}
              {editable && (
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  onClick={() => deleteOption(i)}
                  aria-label="Delete option"
                  title="Delete"
                  className="mt-0.5 h-7 w-7 shrink-0 text-gray-400 hover:bg-rose-50 hover:text-rose-600 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          ))}
        </RadioGroup>
      )}

      {(error || selectedError) && (
        <div className="mb-3 space-y-1">
          {error && (
            <div className="py-2 text-[12px] text-rose-700">{error}</div>
          )}
          {selectedError && (
            <div className="text-[12px] text-rose-700">{selectedError}</div>
          )}
        </div>
      )}

      {editable && (
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={addOption}
          className="mt-3 w-full gap-1.5 border-dashed text-muted-foreground sm:w-auto"
        >
          <Plus className="h-3.5 w-3.5" />
          Add option
        </Button>
      )}
    </section>
  );
}
