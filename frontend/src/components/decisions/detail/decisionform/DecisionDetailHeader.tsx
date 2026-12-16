"use client";

import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import DecisionStatusPill from "@/components/decisions/DecisionStatusPill";
import DecisionRiskPill from "@/components/decisions/DecisionRiskPill";
import type { DecisionRiskLevel, DecisionStatus } from "@/types/decision";

interface Props {
  title: string;
  status: DecisionStatus | null;
  riskLevel?: DecisionRiskLevel | null;
  createdByAgent?: boolean;
  editable: boolean;
  onTitleSave: (next: string) => void | Promise<void>;
  error?: string | null;
}

export default function DecisionDetailHeader({
  title,
  status,
  riskLevel,
  createdByAgent,
  editable,
  onTitleSave,
  error,
}: Props) {
  const [local, setLocal] = useState(title ?? "");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setLocal(title ?? "");
  }, [title]);

  const handleBlur = async () => {
    const normalized = local.trim();
    if (!editable || normalized === (title ?? "").trim()) return;
    setSaving(true);
    try {
      await onTitleSave(normalized);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section>
      {editable ? (
        <input
          type="text"
          value={local}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={handleBlur}
          placeholder="Untitled decision"
          aria-label="Decision title"
          className="w-full border-0 border-b-2 border-transparent bg-transparent py-1 text-xl font-semibold text-gray-900 placeholder:text-gray-300 outline-none transition focus:border-[#3CCED7] sm:text-[22px]"
        />
      ) : (
        <h1 className="break-words text-xl font-semibold text-gray-900 sm:text-[22px]">
          {title?.trim() || (
            <span className="text-gray-300">Untitled decision</span>
          )}
        </h1>
      )}
      <div className="mt-2 sm:mt-3 flex flex-wrap items-center gap-2 text-[12px] text-gray-500">
        <DecisionStatusPill status={status ?? undefined} />
        {riskLevel && <DecisionRiskPill risk={riskLevel} />}
        {createdByAgent && (
          <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-0.5 text-[11px] font-medium text-violet-700">
            <Sparkles aria-hidden="true" className="h-3 w-3" />
            AI drafted
          </span>
        )}
        {saving && <span className="text-[11px] text-gray-400">Saving…</span>}
      </div>

      {error && (
        <div className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
          {error}
        </div>
      )}
    </section>
  );
}
