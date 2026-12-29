"use client";

import { useState } from "react";
import toast from "react-hot-toast";
import { ExternalLink, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  createLibraryItem,
  findSimilarContent,
  libraryErrorMessage,
  promoteSimilarContent,
} from "@/lib/api/contentLibraryApi";
import type {
  DimensionKey,
  DimensionMatch,
  FindSimilarResponse,
  LibrarySimilar,
  LibrarySource,
  SimilarMatch,
  SimilarResult,
  SourceDimensions,
  WeightPreset,
} from "@/types/contentLibrary";

import { SELECT_CLASS } from "./AddItemDialog";

const DIMENSION_LABELS: [DimensionKey, string][] = [
  ["hook", "Hook"],
  ["creative_concept", "Creative concept"],
  ["narrative_structure", "Narrative structure"],
  ["emotional_mechanism", "Emotional mechanism"],
  ["topic", "Topic"],
  ["audience", "Audience"],
  ["messaging", "Messaging"],
  ["industry", "Industry"],
  ["content_format", "Content format"],
  ["content_objective", "Content objective"],
  ["platform", "Platform"],
];

const PRESETS: { value: WeightPreset; label: string }[] = [
  { value: "default", label: "Same idea, any industry" },
  { value: "market", label: "Same market" },
];

const SUB_LABEL = "text-[12px] font-medium text-gray-500";

function readable(value: string): string {
  return value.replace(/_/g, " ");
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function AnalysisDimensions({ dimensions }: { dimensions: SourceDimensions }) {
  return (
    <dl className="mt-2 space-y-1.5">
      {DIMENSION_LABELS.map(([key, label]) => (
        <div key={key} className="grid grid-cols-[140px_1fr] gap-2 text-[13px]">
          <dt className="text-gray-400">{label}</dt>
          <dd className="text-gray-700">{readable(dimensions[key] || "—")}</dd>
        </div>
      ))}
    </dl>
  );
}

function MatchList({ title, items, compare }: { title: string; items: DimensionMatch[]; compare?: boolean }) {
  if (!items.length) return null;
  return (
    <div>
      <div className={SUB_LABEL}>{title}</div>
      <ul className="mt-1 space-y-1">
        {items.map((item) => (
          <li key={item.dimension} className="text-[13px] text-gray-700">
            <span className="font-medium">{item.label}</span> ({percent(item.similarity)})
            {compare ? (
              <span className="block text-gray-500">
                Yours: {readable(item.source)}. Theirs: {readable(item.match)}.
              </span>
            ) : (
              <span className="block text-gray-500">{readable(item.match)}</span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function MatchDetails({ match }: { match: SimilarMatch }) {
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-gray-800">{match.summary}</p>
      <MatchList title="Main reasons" items={match.reasons} />
      <MatchList title="Shared patterns" items={match.shared_patterns} />
      <MatchList title="Differences" items={match.differences} compare />
    </div>
  );
}

export function announcePromoted(promoted: LibrarySource) {
  if (promoted.created === false) {
    toast.success("Already a source in this project. Opened it.");
  } else if (promoted.analysis_error) {
    toast.error(`Source added, but the analysis failed: ${promoted.analysis_error}`);
  } else {
    toast.success("Added as a source and analysed.");
  }
}

function matchOf(result: SimilarResult): SimilarMatch {
  const { summary, reasons, shared_patterns, differences } = result;
  return { summary, reasons, shared_patterns, differences };
}

interface FindSimilarProps {
  source: LibrarySource;
  onSaved: () => void;
  onOpenSource: (id: number) => void;
}

export function FindSimilar({ source, onSaved, onOpenSource }: FindSimilarProps) {
  const [preset, setPreset] = useState<WeightPreset>("default");
  const [samePlatform, setSamePlatform] = useState(false);
  const [response, setResponse] = useState<FindSimilarResponse | null>(null);
  const [saved, setSaved] = useState<Record<number, number>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const search = async () => {
    setBusy("search");
    try {
      setResponse(await findSimilarContent(source.id, { preset, same_platform: samePlatform }));
      setSaved({});
    } catch (err) {
      toast.error(libraryErrorMessage(err, "Failed to find similar content."));
    } finally {
      setBusy(null);
    }
  };

  const save = async (result: SimilarResult): Promise<number> => {
    if (saved[result.source.id]) return saved[result.source.id];
    const item: LibrarySimilar = await createLibraryItem("similar", {
      project_id: source.project_id,
      source_id: source.id,
      url: result.source.url,
      platform: result.source.platform,
      title: result.source.title,
      similarity: result.score,
      match: matchOf(result),
    });
    setSaved((current) => ({ ...current, [result.source.id]: item.id }));
    onSaved();
    return item.id;
  };

  const runOn = async (result: SimilarResult, action: "save" | "promote") => {
    setBusy(`${action}-${result.source.id}`);
    try {
      const similarId = await save(result);
      if (action === "save") {
        toast.success("Saved to similar content.");
        return;
      }
      const promoted = await promoteSimilarContent(similarId);
      announcePromoted(promoted);
      onOpenSource(promoted.id);
    } catch (err) {
      toast.error(libraryErrorMessage(err, action === "save" ? "Failed to save." : "Failed to add as a source."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Compare by"
          className={SELECT_CLASS}
          value={preset}
          onChange={(event) => setPreset(event.target.value as WeightPreset)}
        >
          {PRESETS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-[13px] text-gray-600">
          <input type="checkbox" checked={samePlatform} onChange={(event) => setSamePlatform(event.target.checked)} />
          Same platform only
        </label>
        <Button size="sm" onClick={search} disabled={busy !== null}>
          {busy === "search" ? <Loader2 className="animate-spin" /> : null}
          Find similar
        </Button>
      </div>

      {response?.message && <p className="text-[13px] text-gray-500">{response.message}</p>}

      {response && response.results.length > 0 && (
        <ul className="space-y-3">
          {response.results.map((result) => (
            <li key={result.source.id} className="space-y-2 rounded-md border border-gray-200 p-3">
              <div className="flex items-start justify-between gap-2">
                <a
                  href={result.source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-w-0 items-center gap-1 break-all text-[13px] font-medium text-[#1a9ba3] hover:underline"
                >
                  {result.source.title || result.source.url}
                  <ExternalLink className="h-3 w-3 shrink-0" />
                </a>
                <span className="shrink-0 text-[13px] font-semibold text-gray-800">{percent(result.score)}</span>
              </div>
              <p className="text-[12px] text-gray-400">
                {result.source.project_name}
                {result.source.platform && ` · ${result.source.platform}`}
              </p>
              <MatchDetails match={result} />
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => runOn(result, "save")}
                  disabled={busy !== null || Boolean(saved[result.source.id])}
                >
                  {busy === `save-${result.source.id}` ? <Loader2 className="animate-spin" /> : null}
                  {saved[result.source.id] ? "Saved" : "Save"}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => runOn(result, "promote")}
                  disabled={busy !== null}
                >
                  {busy === `promote-${result.source.id}` ? <Loader2 className="animate-spin" /> : null}
                  Use as source
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
