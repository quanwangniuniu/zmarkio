"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { ExternalLink, Loader2, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { CopyFieldMessage } from "@/components/variations-studio/CopyFieldMessage";
import ConfirmModal from "@/components/ui/ConfirmModal";
import { Textarea } from "@/components/ui/textarea";
import {
  analyseLibrarySource,
  applyLibraryPattern,
  deleteLibraryItem,
  getLibraryItem,
  libraryErrorMessage,
  promoteSimilarContent,
} from "@/lib/api/contentLibraryApi";
import { useBuildUrl } from "@/lib/buildUrl";
import { cn } from "@/lib/utils";
import type { StudioPlatformSpec } from "@/types/adCopyVariation";
import type {
  LibraryContent,
  LibraryItem,
  LibraryKind,
  LibraryPattern,
  LibrarySimilar,
  LibrarySource,
} from "@/types/contentLibrary";

import { SELECT_CLASS, type AddableKind } from "./AddItemDialog";
import { AnalysisDimensions, FindSimilar, MatchDetails, announcePromoted } from "./SimilarDiscovery";

export const KIND_LABELS: Record<LibraryKind, string> = {
  sources: "Source",
  patterns: "Viral pattern",
  similar: "Similar content",
  contents: "Generated content",
};

const CTA_FIELDS = ["cta", "call_to_action"];

const SECTION_LABEL = "mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-400";

interface ItemDetailProps {
  kind: LibraryKind;
  id: number;
  platforms: StudioPlatformSpec[];
  onOpen: (kind: LibraryKind, id: number) => void;
  onAdd: (kind: AddableKind, sourceId: number) => void;
  onChanged: () => void;
  onDeleted: () => void;
}

export function itemTitle(kind: LibraryKind, item: LibraryItem): string {
  if (kind === "patterns") return (item as LibraryPattern).name;
  if (kind === "contents") {
    const content = item as LibraryContent;
    const copy = Object.entries(content.body).find(([key, value]) => !CTA_FIELDS.includes(key) && value.trim());
    return copy?.[1] ?? content.brief;
  }
  const linked = item as LibrarySource | LibrarySimilar;
  return linked.title || linked.url;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-gray-100 pt-4">
      <div className={SECTION_LABEL}>{title}</div>
      {children}
    </section>
  );
}

function LinkedList({
  kind,
  items,
  empty,
}: {
  kind: LibraryKind;
  items: LibraryItem[] | undefined;
  empty: string;
}) {
  const buildUrl = useBuildUrl();
  if (!items?.length) return <p className="text-[13px] text-gray-400">{empty}</p>;
  return (
    <ul className="space-y-1">
      {items.map((item) => (
        <li key={item.id}>
          <a
            href={buildUrl(`/variations-studio/library?kind=${kind}&id=${item.id}`)}
            target="_blank"
            rel="noopener noreferrer"
            className="block truncate text-[13px] text-[#1a9ba3] hover:underline"
          >
            {itemTitle(kind, item)}
          </a>
        </li>
      ))}
    </ul>
  );
}

function UrlLink({ url }: { url: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex max-w-full items-center gap-1 break-all text-[13px] text-[#1a9ba3] hover:underline"
    >
      {url}
      <ExternalLink className="h-3 w-3 shrink-0" />
    </a>
  );
}

function ClampedText({ text }: { text: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element && !expanded) setOverflows(element.scrollHeight > element.clientHeight);
  }, [text, expanded]);

  return (
    <>
      <p ref={ref} className={cn("min-h-[60px] whitespace-pre-wrap leading-5", !expanded && "line-clamp-3")}>
        {text}
      </p>
      {overflows && (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="text-[12px] font-medium text-[#1a9ba3] hover:underline"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

function platformName(platforms: StudioPlatformSpec[], id: string): string {
  return platforms.find((platform) => platform.id === id)?.display_name ?? (id || "Not set");
}

export default function ItemDetail({
  kind,
  id,
  platforms,
  onOpen,
  onAdd,
  onChanged,
  onDeleted,
}: ItemDetailProps) {
  const [item, setItem] = useState<LibraryItem | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [brief, setBrief] = useState("");
  const [applyPlatform, setApplyPlatform] = useState("meta");

  useEffect(() => {
    let cancelled = false;
    getLibraryItem(kind, id)
      .then((data) => {
        if (!cancelled) setItem(data);
      })
      .catch((err) => !cancelled && toast.error(libraryErrorMessage(err, "Failed to load item.")));
    return () => {
      cancelled = true;
    };
  }, [kind, id]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  const remove = () =>
    run(async () => {
      try {
        await deleteLibraryItem(kind, id);
        toast.success("Deleted.");
        setConfirmDelete(false);
        onDeleted();
      } catch (err) {
        setConfirmDelete(false);
        toast.error(libraryErrorMessage(err, "Failed to delete."));
      }
    });

  const reload = () =>
    getLibraryItem(kind, id)
      .then(setItem)
      .catch((err) => toast.error(libraryErrorMessage(err, "Failed to load item.")));

  const analyse = () =>
    run(async () => {
      try {
        setItem(await analyseLibrarySource(id));
        toast.success("Analysed.");
        onChanged();
      } catch (err) {
        toast.error(libraryErrorMessage(err, "Analysis failed."));
      }
    });

  const promote = () =>
    run(async () => {
      try {
        const promoted = await promoteSimilarContent(id);
        announcePromoted(promoted);
        onChanged();
        onOpen("sources", promoted.id);
      } catch (err) {
        toast.error(libraryErrorMessage(err, "Failed to add as a source."));
      }
    });

  const applyPattern = () =>
    run(async () => {
      try {
        const content = await applyLibraryPattern(id, { brief, platform: applyPlatform });
        toast.success("Generated and saved to the library.");
        setBrief("");
        onChanged();
        onOpen("contents", content.id);
      } catch (err) {
        toast.error(libraryErrorMessage(err, "Generation failed."));
      }
    });

  if (!item) {
    return (
      <div className="flex h-40 items-center justify-center text-gray-400">
        <Loader2 className="h-5 w-5 animate-spin" />
      </div>
    );
  }

  const source = kind === "sources" ? (item as LibrarySource) : null;
  const pattern = kind === "patterns" ? (item as LibraryPattern) : null;
  const similar = kind === "similar" ? (item as LibrarySimilar) : null;
  const content = kind === "contents" ? (item as LibraryContent) : null;
  const linkedSource = (pattern ?? similar ?? content)?.source;
  const contentFields = content
    ? platforms.find((platform) => platform.id === content.platform)?.fields.map((f) => [f.key, f.label] as const) ??
      Object.keys(content.body).map((key) => [key, key] as const)
    : [];

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className={SECTION_LABEL}>{KIND_LABELS[kind]}</div>
          <h2 className="break-words text-[18px] font-semibold text-gray-900">{itemTitle(kind, item)}</h2>
          <p className="mt-1 text-[12px] text-gray-400">Saved {new Date(item.created_at).toLocaleString()}</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)} disabled={busy}>
          <Trash2 /> Delete
        </Button>
      </div>

      {(source || similar) && (
        <div className="space-y-1 text-[13px] text-gray-600">
          <UrlLink url={(source ?? similar)!.url} />
          <p>Platform: {platformName(platforms, (source ?? similar)!.platform)}</p>
          {similar?.similarity != null && <p>Similarity: {Math.round(similar.similarity * 100)}%</p>}
        </div>
      )}

      {similar && (
        <>
          {similar.match && (
            <Section title="Why it is similar">
              <MatchDetails match={similar.match} />
            </Section>
          )}
          <Button variant="outline" size="sm" onClick={promote} disabled={busy}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Use as source
          </Button>
        </>
      )}

      {source && (
        <>
          <Section title="Analysis">
            {(source.analysis?.notes || !source.analysis?.dimensions) && (
              <p className="whitespace-pre-wrap text-[13px] text-gray-700">
                {source.analysis?.notes || "No analysis saved."}
              </p>
            )}
            {source.analysis?.dimensions && <AnalysisDimensions dimensions={source.analysis.dimensions} />}
            <Button className="mt-2" variant="outline" size="sm" onClick={analyse} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {source.analysis?.dimensions ? "Re-analyse" : "Analyse"}
            </Button>
          </Section>
          <Section title="Find similar">
            {source.analysis?.dimensions ? (
              <FindSimilar
                source={source}
                onSaved={() => {
                  reload();
                  onChanged();
                }}
                onOpenSource={(sourceId) => {
                  onChanged();
                  onOpen("sources", sourceId);
                }}
              />
            ) : (
              <p className="text-[13px] text-gray-400">Analyse this source to find similar content.</p>
            )}
          </Section>
          <Section title="Viral patterns">
            <LinkedList kind="patterns" items={source.patterns} empty="No patterns yet." />
            <Button className="mt-2" variant="outline" size="sm" onClick={() => onAdd("patterns", source.id)}>
              Add pattern
            </Button>
          </Section>
          <Section title="Similar content">
            <LinkedList kind="similar" items={source.similar_content} empty="No similar content yet." />
            <Button className="mt-2" variant="outline" size="sm" onClick={() => onAdd("similar", source.id)}>
              Add similar content
            </Button>
          </Section>
        </>
      )}

      {pattern && (
        <>
          <p className="whitespace-pre-wrap text-[13px] text-gray-700">{pattern.description || "No description."}</p>
          {pattern.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {pattern.tags.map((tag) => (
                <span key={tag} className="rounded-full bg-gray-100 px-2 py-0.5 text-[12px] text-gray-600">
                  {tag}
                </span>
              ))}
            </div>
          )}
          <Section title="Use this pattern">
            <Textarea
              rows={3}
              placeholder="Describe the new product or campaign brief"
              value={brief}
              onChange={(event) => setBrief(event.target.value)}
            />
            <div className="mt-2 flex gap-2">
              <select
                aria-label="Platform"
                className={SELECT_CLASS}
                value={applyPlatform}
                onChange={(event) => setApplyPlatform(event.target.value)}
              >
                {platforms
                  .filter((platform) => platform.supports_copy_writes)
                  .map((platform) => (
                    <option key={platform.id} value={platform.id}>
                      {platform.display_name}
                    </option>
                  ))}
              </select>
              <Button onClick={applyPattern} disabled={busy || !brief.trim()}>
                {busy ? <Loader2 className="animate-spin" /> : null}
                Generate
              </Button>
            </div>
          </Section>
          <Section title="Generated content">
            <LinkedList kind="contents" items={pattern.contents} empty="Nothing generated yet." />
          </Section>
        </>
      )}

      {content && (
        <>
          <p className="whitespace-pre-wrap text-[13px] text-gray-700">Brief: {content.brief}</p>
          <p className="text-[13px] text-gray-600">
            Platform: {platformName(platforms, content.platform)}
            {content.model_name && ` · Model: ${content.model_name}`}
          </p>
          <Section title="Copy">
            <dl className="space-y-2">
              {contentFields.map(([key, label]) => (
                <div key={key}>
                  <dt className="text-[12px] text-gray-400">{label}</dt>
                  <dd className="whitespace-pre-wrap text-[13px] text-gray-800">
                    {key === "description" ? (
                      <ClampedText text={content.body[key] || "—"} />
                    ) : (
                      content.body[key] || "—"
                    )}
                    <CopyFieldMessage issue={content.validation_warning} field={key} />
                  </dd>
                </div>
              ))}
            </dl>
          </Section>
          <Section title="Evaluation">
            {content.score === null && !content.evaluation ? (
              <p className="text-[13px] text-gray-400">No evaluation yet.</p>
            ) : (
              <div className="space-y-1 text-[13px] text-gray-700">
                {content.score !== null && <p>Score: {content.score} / 100</p>}
                {content.evaluation?.notes && <p className="whitespace-pre-wrap">{content.evaluation.notes}</p>}
              </div>
            )}
          </Section>
          <Section title="Pattern">
            <LinkedList kind="patterns" items={content.pattern ? [content.pattern] : []} empty="—" />
          </Section>
          {content.parent && (
            <Section title="Improved from">
              <LinkedList kind="contents" items={[content.parent]} empty="—" />
            </Section>
          )}
          <Section title="Improved versions">
            <LinkedList kind="contents" items={content.versions} empty="No improved versions yet." />
          </Section>
        </>
      )}

      {linkedSource !== undefined && (
        <Section title="Source">
          <LinkedList kind="sources" items={linkedSource ? [linkedSource] : []} empty="—" />
        </Section>
      )}

      <ConfirmModal
        isOpen={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={remove}
        loading={busy}
        title={`Delete this ${KIND_LABELS[kind].toLowerCase()}?`}
        message="This cannot be undone. Items that still depend on it must be deleted first."
        confirmText="Delete"
      />
    </div>
  );
}
