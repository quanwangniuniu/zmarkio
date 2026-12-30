"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Id } from "@/types/common";
import { useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import * as yup from "yup";
import { ArrowLeft, Download, Loader2, Pencil } from "lucide-react";

import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { CopyFieldMessage } from "@/components/variations-studio/CopyFieldMessage";
import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  bulkDeleteVariations,
  bulkReviewVariations,
  exportVariationsCsv,
  getLatestVariationBatch,
  initializeStudio,
  listAiVariations,
  listPlatforms,
  reviewVariationBatch,
  updateVariation,
} from "@/lib/api/adCopyVariationApi";
import { facebookApi, type MetaCreativeDetail } from "@/lib/api/facebookApi";
import { getCreationDetail } from "@/lib/api/tiktokApi";
import { downloadBlob } from "@/lib/downloadBlob";
import { useProjectStore } from "@/lib/projectStore";
import { useBuildUrl } from "@/lib/buildUrl";
import { useVariationBatch } from "@/hooks/useVariationBatch";
import type {
  AdCopyVariation,
  AdCopyVariationCopy,
  AdCopyVariationSourceMode,
  AdCopyVariationStatus,
  BatchFieldFailure,
  CopyWarning,
  StudioPlatformSpec,
  VariationBatchProgress,
} from "@/types/adCopyVariation";

const externalUrlSchema = yup
  .string()
  .trim()
  .transform((value) => {
    if (!value) return value;

    // Preserve an explicitly supplied protocol.
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(value)) {
      return value;
    }

    // Default to HTTPS when no protocol is provided.
    return `https://${value}`;
  })
  .required("Enter a URL.")
  .url("Enter a valid URL.")
  .test(
    "http-or-https",
    "URL must use HTTP or HTTPS.",
    (value) => {
      if (!value) return true;

      try {
        const parsedUrl = new URL(value);
        return parsedUrl.protocol === "http:" || parsedUrl.protocol === "https:";
      } catch {
        return false;
      }
    }
  );

const SECTION_LABEL =
  "text-[11px] font-semibold uppercase tracking-wider text-gray-400 mb-2";

const TEXTAREA_BASE =
  "mt-2 w-full resize-none bg-transparent text-[14px] text-gray-700 placeholder:text-gray-400 outline-none border-0 leading-5 py-1 focus:ring-0";

const TAB_TRIGGER_BASE =
  "px-1 pb-2 rounded-none bg-transparent text-[14px] font-medium text-gray-700 border-b-2 border-transparent shadow-none transition hover:text-gray-900 focus-visible:outline-none data-[state=active]:bg-transparent data-[state=active]:text-gray-900 data-[state=active]:border-[#3CCED7] data-[state=active]:shadow-none disabled:opacity-100";

const STUDIO_TAB_BUTTON_BASE =
  "inline-flex h-9 min-w-[116px] items-center justify-center rounded-lg px-4 text-[13px] font-semibold ring-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3CCED7]/40";

const STUDIO_TAB_ACTIVE =
  "bg-gradient-to-br from-[#3CCED7] to-[#A6E661] text-white shadow-sm ring-transparent";

const STUDIO_TAB_INACTIVE =
  "bg-white text-gray-600 ring-gray-200 hover:bg-[#3CCED7]/10 hover:text-[#1a9ba3] hover:ring-[#3CCED7]/40";

const COUNT_PILL_PRESETS = [5, 10, 20] as const;
const MAX_COUNT = 50;

const TIKTOK_DRAFT_PREFIX = "tiktok_draft:";
const DRAFT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DRAFT_UNAVAILABLE =
  "This source draft is unavailable. Open one of your TikTok drafts and select Generate variations.";
const DRAFT_NEEDS_TEXT = "Add ad text to the TikTok draft before generating variations.";

type TikTokPreview = { adText: string; cta: string } | { error: string };

interface CardState {
  key: string;
  id: number;
  slug: string;
  platform: string;
  batch_id: string;
  source_mode: AdCopyVariationSourceMode;
  source_ref: string;
  creative_id: number | null;
  warning?: CopyWarning | null;
  copy: AdCopyVariationCopy;
  draft: AdCopyVariationCopy;
  status: AdCopyVariationStatus;
  selected: boolean;
  editing: boolean;
  saving: boolean;
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === "object" && err !== null) {
    const maybeAxios = err as {
      response?: { data?: { detail?: unknown; error?: unknown } };
      message?: unknown;
    };
    const detail = maybeAxios.response?.data?.detail;
    if (typeof detail === "string" && detail.trim()) return detail;
    const apiError = maybeAxios.response?.data?.error;
    if (typeof apiError === "string" && apiError.trim()) return apiError;
    if (typeof maybeAxios.message === "string" && maybeAxios.message.trim()) {
      return maybeAxios.message;
    }
  }
  return fallback;
}

function copyFromVariation(row: AdCopyVariation): AdCopyVariationCopy {
  return Object.fromEntries(
    Object.entries(row.fields).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  );
}

function hasCopyChanges(original: AdCopyVariationCopy, draft: AdCopyVariationCopy) {
  return Object.keys(draft).some((key) => draft[key] !== (original[key] ?? ""));
}

function cardFromVariation(row: AdCopyVariation): CardState {
  const copy = copyFromVariation(row);
  return {
    key: `draft-${row.id}`,
    id: row.id,
    slug: row.slug,
    platform: row.platform,
    batch_id: row.batch_id || "",
    source_mode: row.source_mode,
    source_ref: row.source_ref || "",
    creative_id: row.creative,
    warning: row.validation_warning,
    copy,
    draft: { ...copy },
    status: row.status,
    selected: false,
    editing: false,
    saving: false,
  };
}

export default function VariationsStudioPage() {
  const projectId = useProjectStore((state) => state.activeProject?.id ?? null);
  const searchParams = useSearchParams();
  const creativeId = searchParams.get("creative") || null;
  const tikTokDraftId = creativeId ? null : searchParams.get("tiktok_draft")?.toLowerCase() || null;
  return (
    <ProtectedRoute>
      <DashboardLayout>
        <VariationsStudioContent
          key={`${projectId}:${tikTokDraftId ?? ""}`}
          projectId={projectId}
          initialCreativeId={creativeId}
          tikTokDraftId={tikTokDraftId}
        />
      </DashboardLayout>
    </ProtectedRoute>
  );
}

function VariationsStudioContent({ projectId, initialCreativeId, tikTokDraftId }: {
  projectId: Id | null;
  initialCreativeId: string | null;
  tikTokDraftId: string | null;
}) {
  const buildUrl = useBuildUrl();
  const hasProjectStoreHydrated = useProjectStore((state) => state.hasHydrated);
  const initialMode: AdCopyVariationSourceMode =
    initialCreativeId || tikTokDraftId ? "existing" : "custom";

  const [studioTab, setStudioTab] = useState<"generate" | "drafts">("generate");
  const [mode, setMode] = useState<AdCopyVariationSourceMode>(initialMode);
  const [creativeMeta, setCreativeMeta] = useState<MetaCreativeDetail | null>(null);
  const [creativeMetaLoading, setCreativeMetaLoading] = useState<boolean>(false);
  const [tikTokPreview, setTikTokPreview] = useState<TikTokPreview | null>(null);
  const [platforms, setPlatforms] = useState<StudioPlatformSpec[] | null>(null);
  const [platformId, setPlatformId] = useState("");
  const [draftsEntryPlatform, setDraftsEntryPlatform] = useState("");
  const [customSources, setCustomSources] = useState<Record<string, AdCopyVariationCopy>>({});
  const target = platforms?.find((spec) => spec.id === platformId);
  const customBase = customSources[platformId] ?? {};
  const [externalUrl, setExternalUrl] = useState<string>("");
  const [externalUrlError, setExternalUrlError] = useState<string>("");
  const [instruction, setInstruction] = useState<string>("");
  const [count, setCount] = useState<number>(10);
  const [lastBatchSummary, setLastBatchSummary] = useState<{
    requested: number;
    succeeded: number;
    failed: number;
    error?: string;
    fieldFailures: BatchFieldFailure[];
  } | null>(null);
  const [cards, setCards] = useState<CardState[]>([]);
  const [activeBatchId, setActiveBatchId] = useState<string>("");
  const [bulkReviewing, setBulkReviewing] = useState<boolean>(false);
  const batch = useVariationBatch((res, append) => {
    setLastBatchSummary(res.count_requested === null || res.count_succeeded === null || res.count_failed === null
      ? null
      : {
          requested: res.count_requested,
          succeeded: res.count_succeeded,
          failed: res.count_failed,
          error: res.error,
          fieldFailures: res.field_failures ?? [],
        });
    if (res.error) toast.error(res.error);
    if (!res.results.length && res.status === "completed") {
      toast("No drafts remain in this batch.");
    }
    setActiveBatchId(res.batch_id);
    const newCards = res.results.map(cardFromVariation);
    setCards((prev) =>
      append ? [...prev.map((c) => ({ ...c, selected: false })), ...newCards] : newCards
    );
  }, (err) => toast.error(extractErrorMessage(err, "Failed to generate variations.")));
  const isGenerating = batch.pendingId !== null;

  useEffect(() => {
    let active = true;
    listPlatforms()
      .then((specs) => {
        if (!active) return;
        setPlatforms(specs);
        setPlatformId(tikTokDraftId ? "tiktok" : specs[0]?.id ?? "");
      })
      .catch((err) => {
        if (!active) return;
        setPlatforms([]);
        toast.error(extractErrorMessage(err, "Failed to load platforms."));
      });
    return () => {
      active = false;
    };
  }, [tikTokDraftId]);

  useEffect(() => {
    if (!tikTokDraftId) return;
    if (!DRAFT_UUID.test(tikTokDraftId)) {
      setTikTokPreview({ error: DRAFT_UNAVAILABLE });
      return;
    }
    let active = true;
    getCreationDetail({ ad_draft_ids: [tikTokDraftId] })
      .then(({ ad_drafts }) => {
        if (!active) return;
        const draft = ad_drafts?.find((row) => row.id === tikTokDraftId);
        if (!draft) {
          setTikTokPreview({ error: DRAFT_UNAVAILABLE });
        } else if (!draft.ad_text?.trim()) {
          setTikTokPreview({ error: DRAFT_NEEDS_TEXT });
        } else {
          const cta = draft.call_to_action;
          setTikTokPreview({ adText: draft.ad_text, cta: cta == null ? "Off" : cta || "Dynamic" });
        }
      })
      .catch((err) => {
        if (!active) return;
        setTikTokPreview({ error: err?.response?.status === 400
          ? DRAFT_UNAVAILABLE
          : extractErrorMessage(err, "Failed to load the TikTok draft.") });
      });
    return () => {
      active = false;
    };
  }, [tikTokDraftId]);

  useEffect(() => {
    if (!initialCreativeId) return;
    let active = true;
    setCreativeMetaLoading(true);
    facebookApi
      .getMetaCreativeDetail(initialCreativeId, 28)
      .then((detail) => {
        if (active) setCreativeMeta(detail);
      })
      .catch((err) => {
        if (!active) return;
        toast.error(extractErrorMessage(err, "Failed to load creative."));
      })
      .finally(() => {
        if (active) setCreativeMetaLoading(false);
      });
    return () => {
      active = false;
    };
  }, [initialCreativeId]);

  const sourceHook = creativeMeta
    ? (creativeMeta.body || "").split("\n", 1)[0]
    : "";

  const externalUrlValid = externalUrlSchema.isValidSync(externalUrl);

  const sourceInputValid =
    (mode === "existing" && (!!creativeMeta || (!!tikTokPreview && "adText" in tikTokPreview))) ||
    mode === "custom" ||
    (mode === "external_url" && externalUrlValid);

  const generateLabel = isGenerating
    ? "Generating…"
    : `Generate ${count} variation${count === 1 ? "" : "s"}`;

  const moreLabel = isGenerating
    ? "Generating more…"
    : `Generate ${count} more`;

  const currentBatchId = activeBatchId || cards[0]?.batch_id || "";
  const selectedDraftCards = cards.filter(
    (c) => c.selected && c.status === "draft" && c.batch_id === currentBatchId
  );
  const draftCardCount = cards.filter(
    (c) => c.status === "draft" && c.batch_id === currentBatchId
  ).length;

  const handleCountInput = (value: string) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return;
    const clamped = Math.max(1, Math.min(MAX_COUNT, Math.floor(n)));
    setCount(clamped);
  };

  const generateDisabled = !projectId || !target?.supports_copy_writes || !sourceInputValid ||
    isGenerating || !!batch.retry || !hasProjectStoreHydrated;

  const runGenerate = async (append: boolean) => {
    if (!target?.supports_copy_writes) return;
    if (!projectId) {
      toast.error("Select an active project before generating variations.");
      return;
    }
    if (!sourceInputValid) {
      if (mode === "external_url") {
        try {
          externalUrlSchema.validateSync(externalUrl);
          setExternalUrlError("");
        } catch (error) {
          setExternalUrlError(
            error instanceof yup.ValidationError
              ? error.message
              : "Enter a valid URL."
          );
        }
      }
      toast.error("Source input is incomplete.");
      return;
    }
    const url = mode === "external_url" ? externalUrlSchema.validateSync(externalUrl) : undefined;
    setLastBatchSummary(null);
    await batch.generate({
      project_id: projectId,
      platform: target.id,
      source_mode: mode,
      count,
      instruction,
      creative_id: mode === "existing" ? creativeMeta?.id : undefined,
      ...(mode === "existing" && tikTokDraftId ? { tiktok_draft_id: tikTokDraftId } : {}),
      base_copy: mode === "custom" ? customBase : undefined,
      url,
    }, append);
  };

  const updateCard = (key: string, patch: Partial<CardState>) => {
    setCards((prev) =>
      prev.map((c) => (c.key === key ? { ...c, ...patch } : c))
    );
  };

  const startEdit = (key: string) => {
    setCards((prev) =>
      prev.map((c) =>
        c.key === key ? { ...c, editing: true, draft: c.copy } : c
      )
    );
  };

  const cancelEdit = (key: string) => {
    setCards((prev) =>
      prev.map((c) => (c.key === key ? { ...c, editing: false, draft: c.copy } : c))
    );
  };

  const saveCard = async (key: string) => {
    const card = cards.find((c) => c.key === key);
    if (!card) return;
    updateCard(key, { saving: true });
    try {
      const updated = await updateVariation(card.slug, { fields: card.draft });
      const copy = copyFromVariation(updated);
      setCards((prev) =>
        prev.map((c) =>
          c.key === key
            ? {
                ...c,
                copy,
                draft: { ...copy },
                status: updated.status,
                warning: updated.validation_warning,
                editing: false,
                saving: false,
              }
            : c
        )
      );
      toast.success("Draft updated");
    } catch (err) {
      updateCard(key, { saving: false });
      toast.error(extractErrorMessage(err, "Failed to update draft."));
    }
  };

  const toggleSelected = (key: string) => {
    setCards((prev) =>
      prev.map((c) =>
        c.key === key && c.status === "draft" && c.batch_id === currentBatchId
          ? { ...c, selected: !c.selected }
          : c
      )
    );
  };

  const openDrafts = (platform: string) => {
    setDraftsEntryPlatform(platform);
    setStudioTab("drafts");
  };

  const handleBulkReview = async () => {
    if (!projectId || !currentBatchId || selectedDraftCards.length === 0) return;
    setBulkReviewing(true);
    try {
      const result = await reviewVariationBatch({
        project_id: projectId,
        batch_id: currentBatchId,
        selected_ids: selectedDraftCards.map((c) => c.id),
      });
      const survivingCurrentBatch = result.results.map(cardFromVariation);
      setCards((prev) =>
        prev
          .filter((c) => c.batch_id !== currentBatchId)
          .concat(survivingCurrentBatch)
      );
      toast.success(
        `Reviewed ${result.reviewed_count} draft${result.reviewed_count === 1 ? "" : "s"}.`
      );
      openDrafts(selectedDraftCards[0].platform);
    } catch (err) {
      toast.error(extractErrorMessage(err, "Failed to review selected drafts."));
    } finally {
      setBulkReviewing(false);
    }
  };

  const handleClearAll = () => {
    batch.clear();
    setCards([]);
    setActiveBatchId("");
    setLastBatchSummary(null);
  };

  return (
    <div className="min-h-[calc(100vh-3rem)] bg-gray-50">
      <div className="mx-auto flex min-h-[calc(100vh-3rem)] max-w-[1440px] flex-col px-6 py-4">
        {initialCreativeId !== null && (
          <Link
            href={buildUrl("/meta-ads?tab=creatives")}
            className="mb-4 inline-flex w-fit items-center gap-1 text-[14px] text-gray-500 transition-colors hover:text-gray-900"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to creatives
          </Link>
        )}
        <header className="shrink-0">
          <h1 className="text-[24px] font-semibold text-gray-900">
            Variations Studio
          </h1>
          <p className="mt-1 text-[14px] text-gray-500">
            Generate AI ad copy variations in batches of 1 to 50.
          </p>
        </header>

        <div className="mt-5 flex h-11 shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => setStudioTab("generate")}
            className={
              studioTab === "generate"
                ? `${STUDIO_TAB_BUTTON_BASE} ${STUDIO_TAB_ACTIVE}`
                : `${STUDIO_TAB_BUTTON_BASE} ${STUDIO_TAB_INACTIVE}`
            }
            aria-current={studioTab === "generate" ? "page" : undefined}
          >
            Generate
          </button>
          <button
            type="button"
            onClick={() => openDrafts(platformId)}
            className={
              studioTab === "drafts"
                ? `${STUDIO_TAB_BUTTON_BASE} ${STUDIO_TAB_ACTIVE}`
                : `${STUDIO_TAB_BUTTON_BASE} ${STUDIO_TAB_INACTIVE}`
            }
            aria-current={studioTab === "drafts" ? "page" : undefined}
          >
            AI Drafts
          </button>
          <Link
            href={buildUrl("/variations-studio/library")}
            className={`${STUDIO_TAB_BUTTON_BASE} ${STUDIO_TAB_INACTIVE}`}
          >
            Content Library
          </Link>
        </div>

        {studioTab === "generate" && (
          <div className="mt-5 min-h-[720px] space-y-5">

        <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-5">
          <div className="mb-4">
            <label htmlFor="studio-target-platform" className="mr-3 text-[14px] font-medium text-gray-700">Platform</label>
            <select
              id="studio-target-platform"
              value={platformId}
              onChange={(event) => setPlatformId(event.target.value)}
              disabled={!platforms?.length}
              className="rounded-md border border-gray-200 bg-white px-3 py-1.5 text-[14px] text-gray-900 focus:border-[#3CCED7] disabled:opacity-60"
            >
              {platforms?.map((spec) => (
                <option key={spec.id} value={spec.id}>{spec.display_name}</option>
              ))}
            </select>
            {platforms === null && <p role="status" className="mt-2 text-[12px] text-gray-500">Loading platforms…</p>}
            {target && !target.supports_copy_writes && (
              <p role="status" className="mt-2 text-[13px] text-gray-600">
                You can view the fields for {target.display_name}. Copy generation is unavailable.
              </p>
            )}
          </div>
          <Tabs
            value={mode}
            onValueChange={(value) => {
              if (isGenerating) batch.clear();
              setMode(value as AdCopyVariationSourceMode);
            }}
          >
            <TabsList className="h-auto w-full justify-start gap-4 rounded-none bg-transparent p-0 border-b border-gray-200">
              <TabsTrigger value="existing" className={TAB_TRIGGER_BASE}>
                Existing creative
              </TabsTrigger>
              <TabsTrigger value="custom" className={TAB_TRIGGER_BASE}>
                Custom content
              </TabsTrigger>
              <TabsTrigger value="external_url" className={TAB_TRIGGER_BASE}>
                External URL
              </TabsTrigger>
            </TabsList>

            <TabsContent value="existing" className="pt-4 mt-0">
              {tikTokDraftId ? (
                !tikTokPreview ? (
                  <p role="status" className="text-[12px] text-gray-500">Loading TikTok draft…</p>
                ) : "error" in tikTokPreview ? (
                  <p role="alert" className="text-[13px] text-amber-800">{tikTokPreview.error}</p>
                ) : (
                  <div>
                    <div className={SECTION_LABEL}>Source preview</div>
                    <dl className="grid grid-cols-[88px_1fr] gap-2 text-[14px] leading-5">
                      <dt className="text-gray-500">Ad text</dt>
                      <dd className="whitespace-pre-wrap text-gray-900">{tikTokPreview.adText}</dd>
                      <dt className="text-gray-500">CTA</dt>
                      <dd className="text-gray-900">{tikTokPreview.cta}</dd>
                    </dl>
                  </div>
                )
              ) : creativeMetaLoading ? (
                <div className="text-[12px] text-gray-500">Loading creative…</div>
              ) : creativeMeta ? (
                <div>
                  <div className={SECTION_LABEL}>Source preview</div>
                  <dl className="space-y-1.5 text-[14px] leading-5">
                    <div className="grid grid-cols-[88px_1fr] gap-2">
                      <dt className="text-gray-500">Hook</dt>
                      <dd className="text-gray-900">{sourceHook || "—"}</dd>
                    </div>
                    <div className="grid grid-cols-[88px_1fr] gap-2">
                      <dt className="text-gray-500">Headline</dt>
                      <dd className="text-gray-900">{creativeMeta.title || "—"}</dd>
                    </div>
                    <div className="grid grid-cols-[88px_1fr] gap-2">
                      <dt className="text-gray-500">Description</dt>
                      <dd className="whitespace-pre-wrap text-gray-900">
                        {creativeMeta.body || "—"}
                      </dd>
                    </div>
                    <div className="grid grid-cols-[88px_1fr] gap-2">
                      <dt className="text-gray-500">CTA</dt>
                      <dd className="text-gray-900">
                        {creativeMeta.call_to_action_type || "—"}
                      </dd>
                    </div>
                  </dl>
                </div>
              ) : (
                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-800">
                  Open a Meta creative or one of your TikTok drafts and select
                  &ldquo;Generate variations&rdquo;. Or pick Custom content / External URL above.
                </p>
              )}
            </TabsContent>

            <TabsContent value="custom" className="pt-4 mt-0">
              {target && (target.supports_copy_writes ? (
                <>
                  <div className={SECTION_LABEL}>Custom base copy</div>
                  <CopyEditor
                    spec={target}
                    copy={customBase}
                    onChange={(copy) => setCustomSources((prev) => ({ ...prev, [platformId]: copy }))}
                    source
                  />
                </>
              ) : (
                <PlatformFieldPreview spec={target} />
              ))}
            </TabsContent>

            <TabsContent value="external_url" className="pt-4 mt-0">
              <div className={SECTION_LABEL}>Ad URL</div>
              <input
                type="text"
                inputMode="url"
                value={externalUrl}
                onChange={(e) => {
                  const value = e.target.value;
                  setExternalUrl(value);

                  if (externalUrlError) {
                    try {
                      externalUrlSchema.validateSync(value);
                      setExternalUrlError("");
                    } catch (error) {
                      setExternalUrlError(
                        error instanceof yup.ValidationError
                          ? error.message
                          : "Enter a valid URL."
                      );
                    }
                  }
                }}
                onBlur={() => {
                  try {
                    externalUrlSchema.validateSync(externalUrl);
                    setExternalUrlError("");
                  } catch (error) {
                    setExternalUrlError(
                      error instanceof yup.ValidationError
                        ? error.message
                        : "Enter a valid URL."
                    );
                  }
                }}
                placeholder="https://www.facebook.com/ads/library/?id=..."
                aria-invalid={!!externalUrlError}
                aria-describedby={
                  externalUrlError ? "external-url-error" : undefined
                }
                className={`w-full bg-transparent text-[14px] text-gray-700 placeholder:text-gray-400 outline-none border-0 border-b transition py-1 ${
                  externalUrlError
                    ? "border-red-500 focus:border-red-500"
                    : "border-gray-200 focus:border-[#3CCED7]"
                }`}
              />
              {externalUrlError && (
                <p
                  id="external-url-error"
                  role="alert"
                  className="mt-1 text-[12px] text-red-600"
                >
                  {externalUrlError}
                </p>
              )}
              <p className="mt-1 text-[11px] text-gray-400">
                Paste a public Meta Ad Library URL. The page is fetched via a
                managed headless browser, then ad copy is extracted and rewritten.
              </p>
            </TabsContent>
          </Tabs>
        </section>

        <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-5">
          <div className={SECTION_LABEL}>
            Instruction
            <span className="ml-1.5 text-gray-300 normal-case tracking-normal font-normal">
              optional
            </span>
          </div>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="Focus the rewrite, e.g. 'rewrite only the Hook' or 'make it more urgent'"
            rows={3}
            className={TEXTAREA_BASE}
          />
        </section>

        <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-5">
          <div className={SECTION_LABEL}>How many variations</div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap gap-1.5">
              {COUNT_PILL_PRESETS.map((preset) => {
                const active = count === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setCount(preset)}
                    className={
                      active
                        ? "px-3 py-1 rounded-full text-[12px] font-medium border border-transparent shadow-sm bg-gradient-to-br from-[#3CCED7] to-[#A6E661] text-white"
                        : "px-3 py-1 rounded-full text-[12px] font-medium border border-transparent bg-gray-100 text-gray-700 hover:border-[#3CCED7]/40 hover:bg-white transition"
                    }
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] text-gray-400">or</span>
              <input
                type="number"
                min={1}
                max={MAX_COUNT}
                step={1}
                value={count}
                onChange={(e) => handleCountInput(e.target.value)}
                aria-label="Custom count"
                className="h-8 w-20 bg-transparent text-[14px] text-gray-900 placeholder:text-gray-300 outline-none border-0 border-b border-gray-200 focus:border-[#3CCED7] transition py-1 text-center"
              />
              <span className="text-[11px] text-gray-400">1-50</span>
            </div>
            <button
              type="button"
              onClick={() => runGenerate(false)}
              disabled={generateDisabled}
              className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-br from-[#3CCED7] to-[#A6E661] px-4 py-1.5 text-[14px] font-semibold text-white shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {generateLabel}
            </button>
          </div>
        </section>

        {batch.retry && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
            <span>We couldn’t confirm submission. Retry the original request with the same batch ID.</span>
            <button type="button" onClick={batch.retry} className="font-semibold underline">Retry submission</button>
            <button type="button" onClick={batch.clear} className="underline">Dismiss</button>
          </div>
        )}

        {(isGenerating || batch.progress) && (
          <BatchProgress
            progress={batch.progress}
            pending={isGenerating}
            onResume={batch.resume}
            reconnecting={batch.reconnecting}
            platforms={platforms}
            onClear={cards.length ? undefined : handleClearAll}
          />
        )}

        {lastBatchSummary?.error && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-[13px] text-amber-900">
            {lastBatchSummary.error}
          </div>
        )}

        {lastBatchSummary && lastBatchSummary.failed > 0 &&
          (!lastBatchSummary.error || lastBatchSummary.fieldFailures.length > 0) && (
          <div className="rounded-md border border-yellow-200 bg-yellow-50 px-3 py-2 text-[13px] text-yellow-800">
            {lastBatchSummary.succeeded} of {lastBatchSummary.requested}
            {" succeeded. "}
            {lastBatchSummary.failed} failed.
            {target?.supports_copy_writes && !lastBatchSummary.error && (lastBatchSummary.fieldFailures.length === 0 || cards.length > 0) && (
              <> Click &ldquo;Generate {count} more&rdquo; to retry.</>
            )}
            {lastBatchSummary.fieldFailures.length > 0 && (
              <ul aria-label="Copy limit violations" className="mt-2 space-y-1">
                {lastBatchSummary.fieldFailures.map(({ index, violations }) => (
                  <li key={index}>
                    <span className="font-medium">Item {index + 1} in this batch was not saved</span>
                    <ul className="ml-5 list-disc">
                      {violations.map((issue) => (
                        <li key={`${issue.field}-${issue.rule}`}>
                          <CopyFieldMessage issue={issue} />
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {cards.length > 0 && (
          <>
            <section className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:sticky md:top-2 md:z-10 md:flex-row md:items-center md:justify-between md:bg-white/95 md:px-5 md:shadow-sm md:backdrop-blur">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <div className="mr-2">
                  <h2 className="text-[15px] font-semibold leading-5 text-slate-900">Generated results</h2>
                  <p className="mt-0.5 text-xs text-slate-500">{cards.length} total · {draftCardCount} drafts in current batch</p>
                </div>
                {selectedDraftCards.length > 0 && (
                  <span className="rounded-full bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800 ring-1 ring-inset ring-teal-200">
                    {selectedDraftCards.length} selected
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 md:flex-nowrap">
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="rounded-lg px-3 py-2 text-[13px] font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
                >
                  Clear all
                </button>
                <button
                  type="button"
                  onClick={() => runGenerate(true)}
                  disabled={generateDisabled}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-[13px] font-medium text-slate-700 transition hover:bg-slate-50 hover:border-slate-300 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {isGenerating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {moreLabel}
                </button>
                <button
                  type="button"
                  onClick={handleBulkReview}
                  disabled={selectedDraftCards.length === 0 || bulkReviewing}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#168B91] px-4 py-2 text-[13px] font-semibold text-white transition hover:bg-[#11777D] disabled:cursor-not-allowed disabled:opacity-50 md:w-auto"
                >
                  {bulkReviewing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {bulkReviewing
                    ? "Reviewing…"
                    : `Review selected (${selectedDraftCards.length})`}
                </button>
              </div>
          </section>
            <section className="grid grid-cols-1 gap-5 md:grid-cols-2">
              {cards.map((card, index) => (
                <ResultCard
                  key={card.key}
                  card={card}
                  spec={platforms?.find((spec) => spec.id === card.platform)}
                  resultNumber={index + 1}
                  currentBatchId={currentBatchId}
                  onToggleSelect={() => toggleSelected(card.key)}
                  onStartEdit={() => startEdit(card.key)}
                  onCancelEdit={() => cancelEdit(card.key)}
                  onChangeDraft={(draft) => updateCard(card.key, { draft })}
                  onSave={() => saveCard(card.key)}
                />
              ))}
            </section>
          </>
        )}
          </div>
        )}

        {studioTab === "drafts" && (
          <div className="mt-5 min-h-[720px]">
            {platforms === null ? (
              <p role="status" className="text-[12px] text-gray-500">Loading platforms…</p>
            ) : platforms.length === 0 ? (
              <p role="status" className="text-[12px] text-gray-500">Platform information is unavailable. AI drafts cannot be displayed.</p>
            ) : (
              <AiDraftsTab
                projectId={projectId}
                pendingBatchId={batch.pendingId}
                onLatestBatch={(id, hasDrafts, rowChanged, pendingAtClick) => {
                  const needsStatus = batch.needsStatus(id);
                  if (!projectId || (hasDrafts && !needsStatus)) return;
                  // The original poll may have finished while Latest was in flight.
                  const alreadyTracked = id === batch.pendingId || (id === pendingAtClick && id === activeBatchId);
                  const replaceCards = !alreadyTracked && !needsStatus;
                  const discardCardEdits = replaceCards && cards.some((card) =>
                    card.editing && hasCopyChanges(card.copy, card.draft)
                  );
                  if (!hasDrafts && (rowChanged || discardCardEdits) &&
                      !window.confirm("You have unsaved changes that will be lost if you continue. Continue anyway?")) return;

                  // Latest can confirm a submission or refresh an interrupted batch.
                  if (needsStatus || !alreadyTracked) {
                    if (replaceCards) handleClearAll();
                    batch.track(projectId, id);
                  }
                  if (!hasDrafts) setStudioTab("generate");
                }}
                initialCreativeId={initialCreativeId}
                initialPlatform={draftsEntryPlatform || platformId}
                platforms={platforms}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface ResultCardProps {
  card: CardState;
  spec?: StudioPlatformSpec;
  resultNumber: number;
  currentBatchId: string;
  onToggleSelect: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onChangeDraft: (draft: AdCopyVariationCopy) => void;
  onSave: () => void;
}

function VariationStatusPill({ status }: { status: AdCopyVariationStatus }) {
  const className =
    status === "reviewed"
      ? "bg-emerald-100 text-emerald-800 ring-1 ring-inset ring-emerald-200"
      : "bg-sky-100 text-sky-800 ring-1 ring-inset ring-sky-200";
  const label = status === "reviewed" ? "Reviewed" : "Draft";
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${className}`}>
      {label}
    </span>
  );
}

function ResultCard({
  card,
  spec,
  resultNumber,
  currentBatchId,
  onToggleSelect,
  onStartEdit,
  onCancelEdit,
  onChangeDraft,
  onSave,
}: ResultCardProps) {
  const sourceBadgeLabel = useMemo(() => {
    switch (card.source_mode) {
      case "existing":
        return "Existing";
      case "custom":
        return "Custom";
      case "external_url":
        return "External URL";
    }
  }, [card.source_mode]);

  const selectable = card.status === "draft" && card.batch_id === currentBatchId;
  const colorPosition = (resultNumber - 1) % 4;
  const cardColorClass =
    colorPosition === 0
      ? "bg-white"
      : colorPosition === 1
        ? "bg-slate-50"
        : colorPosition === 2
          ? "bg-white md:bg-slate-50"
          : "bg-slate-50 md:bg-white";

  return (
    <article
      className={
        card.selected
          ? "rounded-2xl border-2 border-teal-500 bg-teal-50 p-5 sm:p-6"
          : `rounded-2xl border border-slate-200 ${cardColorClass} p-5 transition-colors hover:border-slate-300 sm:p-6`
      }
    >
      <div className="mb-5 flex min-h-10 items-center justify-between gap-3 border-b border-slate-200/80 pb-4">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-800">Variation {resultNumber}</span>
          <label className={`inline-flex h-9 items-center gap-2 rounded-lg border px-2.5 text-xs font-medium transition ${selectable ? "cursor-pointer border-slate-200 bg-white/70 text-slate-700 hover:bg-white" : "cursor-not-allowed border-slate-200/70 text-slate-400"}`}>
            <input
              type="checkbox"
              aria-label={`Select variation ${resultNumber} for review`}
              checked={card.selected}
              disabled={!selectable}
              onChange={onToggleSelect}
              className="h-4 w-4 rounded accent-[#168B91] focus:outline-none focus:ring-2 focus:ring-teal-500/30 disabled:opacity-40"
            />
            Select
          </label>
        </div>
        <div className="flex items-center gap-1.5">
          <VariationStatusPill status={card.status} />
          {!card.editing && spec && (
            <button
              type="button"
              onClick={onStartEdit}
              aria-label={`Edit variation ${resultNumber}`}
              title="Edit"
              className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 bg-white/70 text-slate-600 transition-colors hover:bg-white hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/30"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {spec && (card.editing ? (
        <CopyEditor spec={spec} copy={card.draft} warning={card.warning} onChange={onChangeDraft} />
      ) : (
        <CopyFields spec={spec} copy={card.copy} warning={card.warning} />
      ))}

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200/80 pt-4">
        <span className="text-xs font-medium text-slate-500">Source: {sourceBadgeLabel}</span>
        {card.editing && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancelEdit}
              disabled={card.saving}
              className="rounded-lg px-3 py-2 text-[13px] font-medium text-slate-600 transition hover:bg-white/80 hover:text-slate-900 disabled:opacity-60"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={card.saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#168B91] px-3 py-2 text-[13px] font-semibold text-white shadow-sm transition hover:bg-[#11777D] disabled:cursor-not-allowed disabled:opacity-60"
            >
              {card.saving && <Loader2 className="h-3 w-3 animate-spin" />}
              {card.saving ? "Saving…" : "Update"}
            </button>
          </div>
        )}
      </div>
    </article>
  );
}

function CopyFields({ spec, copy, warning }: {
  spec: StudioPlatformSpec;
  copy: AdCopyVariationCopy;
  warning?: CopyWarning | null;
}) {
  return (
    <div className="space-y-4">
      {spec.fields.filter((field) => field.type === "string").map((field) => (
        <CardField
          key={field.key}
          field={field}
          warning={warning}
          value={copy[field.key] ?? ""}
          isCta={spec.cta.kind !== "none" && spec.cta.field === field.key}
        />
      ))}
    </div>
  );
}

function BatchProgress({ progress, pending, reconnecting, platforms, onResume, onClear }: {
  progress: VariationBatchProgress | null;
  pending: boolean;
  onResume: (() => void) | null;
  reconnecting: boolean;
  platforms: StudioPlatformSpec[] | null;
  onClear?: () => void;
}) {
  const spec = platforms?.find((platform) => platform.id === progress?.platform);
  const interrupted = progress?.status === "interrupted" ? progress : null;
  const ready = interrupted?.items.filter((item) => item?.status === "preview").length;
  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5">
      <div className="flex items-start justify-between gap-3">
        <div role="status">
          {!pending && interrupted ? (
            <>
              <h2 className="text-[15px] font-semibold text-amber-900">Generation was interrupted.</h2>
              <p className="mt-1 text-sm text-slate-600">
                {ready} of {interrupted.count_requested} ready. Previews haven’t been saved.
              </p>
              {interrupted.error && <p className="mt-1 text-sm text-amber-900">{interrupted.error}</p>}
            </>
          ) : (
            <>
              <h2 className="text-[15px] font-semibold text-slate-900">
                {progress?.status === "running" ? `${progress.count_completed} of ${progress.count_requested} completed` : "Checking batch…"}
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                {reconnecting ? "Connection interrupted. Retrying…" :
                  progress?.status === "running" && progress.count_completed === progress.count_requested
                    ? "Finishing batch…"
                    : "Larger batches can take a minute or more."}
              </p>
            </>
          )}
        </div>
        {onResume && (
          <button type="button" onClick={onResume} className="ml-auto shrink-0 rounded-lg bg-[#168B91] px-3 py-2 text-sm font-semibold text-white hover:bg-[#11777D]">
            Resume batch
          </button>
        )}
        {onClear && (
          <button type="button" onClick={onClear} className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100">
            Clear all
          </button>
        )}
      </div>
      {progress && (
        <>
          <progress aria-label="Batch progress" value={ready ?? progress.count_completed} max={progress.count_requested}
            className="block h-2 w-full overflow-hidden rounded-full accent-teal-600" />
          <div className="grid gap-4 lg:grid-cols-2">
            {progress.items.map((item, index) => item && (
              <article key={`${progress.batch_id}-${index}`} className="rounded-xl border border-slate-200 p-4">
                <div className="mb-3 flex items-center justify-between text-sm font-semibold text-slate-800">
                  <h3>Variation {index + 1}</h3>
                  {item.status === "preview" && (
                    <span className="rounded-full bg-teal-50 px-2 py-1 text-xs text-teal-800">Preview</span>
                  )}
                </div>
                {item.status === "failed" ? (
                  <div className="text-sm text-amber-900">
                    <p>{item.error || "This variation could not be generated."}</p>
                    {item.violations?.map((issue) => (
                      <p key={`${issue.field}-${issue.rule}`}><CopyFieldMessage issue={issue} /></p>
                    ))}
                  </div>
                ) : spec && <CopyFields spec={spec} copy={item.fields} warning={item.validation_warning} />}
              </article>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function PlatformFieldPreview({ spec }: { spec: StudioPlatformSpec }) {
  return (
    <dl className="space-y-3 text-[14px]">
      {spec.fields.map((field) => {
        const repeated = field.type === "string[]";
        const limits = repeated ? field.item_limits : field.limits;
        const details = [field.required ? "Required" : "Optional"];
        const each = repeated ? " each" : "";
        if (repeated) details.push(`${field.min_items}–${field.max_items} items`);
        if (limits.max_chars !== undefined) {
          const unit = limits.character_counting === "x-weighted" ? "weighted characters" : "characters";
          details.push(`up to ${limits.max_chars} ${unit}${each}`);
        }
        if (limits.max_words !== undefined) details.push(`up to ${limits.max_words} words${each}`);
        if (limits.character_counting === "double-width") details.push("double-width characters count as 2");
        return (
          <div key={field.key} className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <dt className="font-medium text-gray-700">{field.label}</dt>
            <dd className="text-gray-600">
              {details.join(" · ")}
              {spec.cta.kind === "enum" && spec.cta.field === field.key && (
                <details className="mt-1">
                  <summary className="cursor-pointer">View {spec.cta.values.length} options</summary>
                  <p className="mt-1 text-[13px]">{spec.cta.values.join(", ")}</p>
                </details>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function CopyEditor({ spec, copy, onChange, source = false, warning }: {
  spec: StudioPlatformSpec;
  copy: AdCopyVariationCopy;
  onChange: (copy: AdCopyVariationCopy) => void;
  source?: boolean;
  warning?: CopyWarning | null;
}) {
  return (
    <div className="space-y-3">
      {spec.fields.filter((field) => field.type === "string").map(({ key, label }) => (
        <label key={key} className={source ? "grid grid-cols-[88px_1fr] items-start gap-2" : "block"}>
          <span className={source ? "pt-1 text-[14px] text-gray-500" : "text-xs font-semibold text-slate-500"}>{label}</span>
          <textarea
            aria-label={label}
            value={copy[key] ?? ""}
            onChange={(e) => onChange({ ...copy, [key]: e.target.value })}
            rows={2}
            className={source || (spec.cta.kind !== "none" && spec.cta.field === key)
              ? TEXTAREA_BASE
              : "mt-1 w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm leading-6 text-slate-800 outline-none transition focus:border-teal-600 focus:ring-2 focus:ring-teal-600/15"}
          />
          <CopyFieldMessage issue={warning} field={key} />
        </label>
      ))}
    </div>
  );
}

function CardField({ field, value, isCta, warning }: {
  field: StudioPlatformSpec["fields"][number];
  value: string;
  isCta: boolean;
  warning?: CopyWarning | null;
}) {
  const valueClass = "min-h-9 whitespace-pre-wrap text-[14px] leading-6 text-slate-800";
  return (
    <div>
      <div className="mb-1.5 text-xs font-semibold text-slate-500">{field.label}</div>
      {isCta ? (
        value ? (
          <span className="inline-flex rounded bg-gray-100 px-2 py-0.5 font-mono text-[12px] text-gray-700">{value}</span>
        ) : (
          <span className="text-[14px] text-gray-400">—</span>
        )
      ) : value.length > 180 ? (
        <details className="group">
          <summary className="cursor-pointer list-none rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600/30">
            <div className={`${valueClass} line-clamp-4 group-open:line-clamp-none`}>
              {value}
            </div>
            <span className="mt-1 inline-block text-xs font-medium text-teal-700 group-open:hidden">
              Show more
            </span>
            <span className="mt-1 hidden text-xs font-medium text-teal-700 group-open:inline-block">
              Show less
            </span>
          </summary>
        </details>
      ) : (
        <div className={valueClass}>{value || "—"}</div>
      )}
      <CopyFieldMessage issue={warning} field={field.key} />
    </div>
  );
}

type DraftStatusFilter = "all" | AdCopyVariationStatus;

function statusParamForFilter(filter: DraftStatusFilter): string | undefined {
  if (filter === "all") return undefined;
  return filter;
}

function sourceModeLabel(mode: AdCopyVariationSourceMode): string {
  switch (mode) {
    case "existing":
      return "Existing";
    case "custom":
      return "Custom";
    case "external_url":
      return "External URL";
  }
}

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return "";
  const diff = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diff < 60) return `${diff}s ago`;
  const m = Math.floor(diff / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

function AiDraftsTab({
  projectId,
  pendingBatchId,
  onLatestBatch,
  initialCreativeId,
  initialPlatform,
  platforms,
}: {
  projectId: Id | null;
  pendingBatchId: string | null;
  onLatestBatch: (batchId: string, hasDrafts: boolean, rowChanged: boolean, pendingAtClick: string | null) => void;
  initialCreativeId: string | null;
  initialPlatform: string;
  platforms: StudioPlatformSpec[];
}) {
  const buildUrl = useBuildUrl();
  const [rows, setRows] = useState<AdCopyVariation[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [platformFilter, setPlatformFilter] = useState(initialPlatform);
  const [statusFilter, setStatusFilter] = useState<DraftStatusFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<AdCopyVariationSourceMode | "all">("all");
  const [creativeFilter, setCreativeFilter] = useState<string>(
    initialCreativeId ? String(initialCreativeId) : ""
  );
  const [batchFilter, setBatchFilter] = useState<string>("");
  const [loadingLatestBatch, setLoadingLatestBatch] = useState<boolean>(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkAction, setBulkAction] = useState<"review" | "delete-draft" | "delete-reviewed" | null>(null);
  const [exporting, setExporting] = useState<boolean>(false);
  const [refreshKey, setRefreshKey] = useState<number>(0);
  const [rowEdit, setRowEdit] = useState<{ id: number; original: AdCopyVariationCopy } | null>(null);
  const [editingDraft, setEditingDraft] = useState<AdCopyVariationCopy>({});
  const [savingEditId, setSavingEditId] = useState<number | null>(null);
  const [page, setPage] = useState<number>(1);
  const [total, setTotal] = useState<number>(0);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const creativeIdFilter = creativeFilter.trim() ? Number(creativeFilter.trim()) : null;
  const selectedRows = rows.filter((row) => selectedIds.has(row.id));
  const selectedDraftRows = selectedRows.filter((row) => row.status === "draft");
  const selectedReviewedRows = selectedRows.filter((row) => row.status === "reviewed");
  const selectedCount = selectedRows.length;
  const canReviewSelectedDrafts = selectedCount > 0 && selectedCount === selectedDraftRows.length;
  const canDeleteSelectedDrafts = selectedCount > 0 && selectedCount === selectedDraftRows.length;
  const canDeleteSelectedReviewed = selectedCount > 0 && selectedCount === selectedReviewedRows.length;
  const allVisibleSelected = rows.length > 0 && rows.every((row) => selectedIds.has(row.id));

  const listParams = useMemo(
    () => ({
      project_id: projectId ?? undefined,
      platform: platformFilter,
      status: statusParamForFilter(statusFilter),
      source_mode: sourceFilter === "all" ? ("" as const) : sourceFilter,
      creative:
        creativeIdFilter !== null && Number.isFinite(creativeIdFilter) ? creativeIdFilter : undefined,
      batch_id: batchFilter || undefined,
    }),
    [projectId, platformFilter, statusFilter, sourceFilter, creativeIdFilter, batchFilter]
  );

  const refreshList = useCallback(() => {
    setRefreshKey((prev) => prev + 1);
  }, []);

  useEffect(() => {
    if (!projectId) return;
    let active = true;
    setLoading(true);
    initializeStudio(projectId)
      .then(async () => {
        if (!active) return;
        const res = await listAiVariations({
          ...listParams,
          page,
          page_size: pageSize,
        });
        if (!active) return;
        setRows(res.results);
        setTotal(res.total);
        const visibleIds = new Set(res.results.map((row) => row.id));
        setSelectedIds((prev) => new Set([...prev].filter((id) => visibleIds.has(id))));
      })
      .catch((err) => {
        if (!active) return;
        toast.error(extractErrorMessage(err, "Failed to load AI drafts."));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [projectId, listParams, page, refreshKey]);

  const resetToFirstPage = () => setPage(1);

  const toggleRowSelection = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        rows.forEach((row) => next.delete(row.id));
      } else {
        rows.forEach((row) => next.add(row.id));
      }
      return next;
    });
  };

  const applyCreativeFilter = (creativeId: number) => {
    setSourceFilter("existing");
    setCreativeFilter(String(creativeId));
    setPage(1);
  };

  const startRowEdit = (row: AdCopyVariation) => {
    const original = copyFromVariation(row);
    setRowEdit({ id: row.id, original });
    setEditingDraft(original);
  };

  const cancelRowEdit = () => {
    setRowEdit(null);
    setEditingDraft({});
  };

  const saveRowEdit = async () => {
    const editingRow = rows.find((row) => row.id === rowEdit?.id);
    if (!editingRow) return;
    setSavingEditId(editingRow.id);
    try {
      const updated = await updateVariation(editingRow.slug, { fields: editingDraft });
      setRows((prev) => prev.map((row) => (row.id === updated.id ? updated : row)));
      cancelRowEdit();
      toast.success("Draft updated");
    } catch (err) {
      toast.error(extractErrorMessage(err, "Failed to update draft."));
    } finally {
      setSavingEditId(null);
    }
  };

  const handleExportCsv = async () => {
    if (!projectId) return;
    setExporting(true);
    const toastId = toast.loading("Preparing export…");
    try {
      const { blob, filename } = await exportVariationsCsv(listParams);
      downloadBlob(blob, filename);
      toast.success("Export ready.", { id: toastId });
    } catch (err) {
      toast.error(extractErrorMessage(err, "Failed to export drafts."), { id: toastId });
    } finally {
      setExporting(false);
    }
  };

  const handleBulkReviewDrafts = async () => {
    if (!projectId || !canReviewSelectedDrafts) return;
    setBulkAction("review");
    try {
      const res = await bulkReviewVariations({
        project_id: projectId,
        selected_ids: selectedDraftRows.map((row) => row.id),
      });
      setSelectedIds(new Set());
      toast.success(`Reviewed ${res.reviewed_count} draft${res.reviewed_count === 1 ? "" : "s"}.`);
      refreshList();
    } catch (err) {
      toast.error(extractErrorMessage(err, "Failed to review selected drafts."));
    } finally {
      setBulkAction(null);
    }
  };

  const handleBulkDelete = async (targetStatus: AdCopyVariationStatus) => {
    const targetRows = targetStatus === "draft" ? selectedDraftRows : selectedReviewedRows;
    const enabled = targetStatus === "draft" ? canDeleteSelectedDrafts : canDeleteSelectedReviewed;
    if (!projectId || !enabled) return;
    setBulkAction(targetStatus === "draft" ? "delete-draft" : "delete-reviewed");
    try {
      const res = await bulkDeleteVariations({
        project_id: projectId,
        selected_ids: targetRows.map((row) => row.id),
        status: targetStatus,
      });
      setSelectedIds(new Set());
      toast.success(`Deleted ${res.deleted_count} ${targetStatus} draft${res.deleted_count === 1 ? "" : "s"}.`);
      refreshList();
    } catch (err) {
      toast.error(extractErrorMessage(err, `Failed to delete selected ${targetStatus} drafts.`));
    } finally {
      setBulkAction(null);
    }
  };

  const applyPlatformFilter = (platform: string, batchId = "") => {
    if (platform !== platformFilter) {
      setRows([]);
      setTotal(0);
      setSelectedIds(new Set());
      cancelRowEdit();
      setLoading(true);
    }
    setPlatformFilter(platform);
    setBatchFilter(batchId);
    setPage(1);
  };

  const latestRequest = useRef<AbortController | null>(null);
  useEffect(() => () => latestRequest.current?.abort(), []);

  // Edits and the active batch can change while the latest-batch request is in flight.
  const latest = useRef({ onLatestBatch, rowChanged: false });
  useEffect(() => {
    latest.current = { onLatestBatch, rowChanged: !!rowEdit && hasCopyChanges(rowEdit.original, editingDraft) };
  }, [onLatestBatch, rowEdit, editingDraft]);

  const handleLatestBatch = async () => {
    if (!projectId) return;
    const request = new AbortController();
    latestRequest.current = request;
    setLoadingLatestBatch(true);
    try {
      const res = await getLatestVariationBatch(projectId);
      if (request.signal.aborted) return;
      if (!res.batch_id) {
        toast("No generated batches yet.");
        return;
      }
      latest.current.onLatestBatch(res.batch_id, res.results.length > 0, latest.current.rowChanged, pendingBatchId);
      if (!res.results.length) return;
      // A creative prefilled from the URL can hide a batch from another source.
      setCreativeFilter("");
      applyPlatformFilter(res.results[0].platform, res.batch_id);
    } catch (err) {
      if (!request.signal.aborted) toast.error(extractErrorMessage(err, "Failed to load latest batch."));
    } finally {
      if (!request.signal.aborted) setLoadingLatestBatch(false);
    }
  };

  if (!projectId) {
    return (
      <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-8 text-center">
        <p className="text-[14px] text-gray-700">Select an active project to view AI drafts.</p>
      </section>
    );
  }

  return (
    <section className="rounded-xl border-[0.5px] border-gray-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 p-5">
        <div>
          <h2 className="text-[16px] font-semibold text-gray-900">AI Drafts</h2>
          <p className="mt-1 text-[12px] text-gray-500">
            Persisted AI-generated drafts scoped to the active project.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLatestBatch}
            disabled={loading || loadingLatestBatch}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-[12px] font-medium text-gray-700 transition hover:border-[#3CCED7] hover:text-[#1a9ba3] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loadingLatestBatch && <Loader2 className="h-3 w-3 animate-spin" />}
            Latest batch
          </button>
          <label className="flex items-center gap-2 text-[12px] text-gray-700">
            Platform
            <select
              value={platformFilter}
              onChange={(e) => applyPlatformFilter(e.target.value)}
              disabled={loadingLatestBatch}
              className="rounded-md border border-gray-200 bg-white px-2 py-1.5 text-[12px] text-gray-700 outline-none focus:ring-2 focus:ring-[#3CCED7]/30"
            >
              {platformFilter && !platforms.some((spec) => spec.id === platformFilter) && (
                <option value={platformFilter}>{platformFilter}</option>
              )}
              {platforms.map((spec) => (
                <option key={spec.id} value={spec.id}>{spec.display_name}</option>
              ))}
            </select>
          </label>
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value as DraftStatusFilter);
              resetToFirstPage();
            }}
            className="rounded-md border border-gray-200 bg-white px-2 py-1.5 text-[12px] text-gray-700 outline-none focus:ring-2 focus:ring-[#3CCED7]/30"
          >
            <option value="all">All statuses</option>
            <option value="draft">Draft</option>
            <option value="reviewed">Reviewed</option>
          </select>
          <select
            value={sourceFilter}
            onChange={(e) => {
              setSourceFilter(e.target.value as AdCopyVariationSourceMode | "all");
              resetToFirstPage();
            }}
            className="rounded-md border border-gray-200 bg-white px-2 py-1.5 text-[12px] text-gray-700 outline-none focus:ring-2 focus:ring-[#3CCED7]/30"
          >
            <option value="all">All sources</option>
            <option value="existing">Existing creative</option>
            <option value="custom">Custom content</option>
            <option value="external_url">External URL</option>
          </select>
          <input
            value={creativeFilter}
            onChange={(e) => {
              setCreativeFilter(e.target.value);
              resetToFirstPage();
            }}
            inputMode="numeric"
            placeholder="Creative ID"
            className="h-8 w-28 rounded-md border border-gray-200 bg-white px-2 text-[12px] text-gray-700 outline-none focus:ring-2 focus:ring-[#3CCED7]/30"
          />
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!projectId || exporting}
            title="Download the drafts matching these filters as CSV."
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-[12px] font-medium text-gray-700 transition hover:border-[#3CCED7] hover:text-[#1a9ba3] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {exporting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Download className="h-3 w-3" />
            )}
            {exporting ? "Exporting…" : "Export CSV"}
          </button>
        </div>
      </div>

      {batchFilter && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 bg-gray-50 px-5 py-2">
          <div className="min-w-0 text-[12px] text-gray-500">
            Batch filter:{" "}
            <span className="font-mono text-gray-700">{batchFilter}</span>
          </div>
          <button
            type="button"
            onClick={() => {
              setBatchFilter("");
              setPage(1);
            }}
            className="rounded-md px-2 py-1 text-[12px] font-medium text-gray-600 transition hover:bg-white hover:text-gray-900"
          >
            Clear batch
          </button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 bg-white px-5 py-3">
        <div className="flex items-center gap-3">
          <label className="inline-flex items-center gap-2 text-[12px] font-medium text-gray-700">
            <input
              type="checkbox"
              checked={allVisibleSelected}
              onChange={toggleAllVisible}
              disabled={rows.length === 0 || loading}
              className="h-4 w-4 rounded border-gray-300 text-[#1a9ba3] focus:ring-[#3CCED7]"
            />
            Select visible
          </label>
          <span className="text-[12px] text-gray-500">
            {selectedCount} selected
          </span>
        </div>
        {selectedCount > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleBulkReviewDrafts}
              disabled={!canReviewSelectedDrafts || bulkAction !== null}
              title={!canReviewSelectedDrafts ? "Only draft rows can be reviewed." : undefined}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#1a9ba3] px-2.5 text-[12px] font-semibold text-white transition hover:bg-[#168992] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkAction === "review" && <Loader2 className="h-3 w-3 animate-spin" />}
              Review selected drafts
            </button>
            <button
              type="button"
              onClick={() => handleBulkDelete("draft")}
              disabled={!canDeleteSelectedDrafts || bulkAction !== null}
              title={!canDeleteSelectedDrafts ? "Select only draft rows to delete drafts." : undefined}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-[12px] font-medium text-gray-700 transition hover:border-red-200 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkAction === "delete-draft" && <Loader2 className="h-3 w-3 animate-spin" />}
              Delete selected drafts
            </button>
            <button
              type="button"
              onClick={() => handleBulkDelete("reviewed")}
              disabled={!canDeleteSelectedReviewed || bulkAction !== null}
              title={!canDeleteSelectedReviewed ? "Select only reviewed rows to delete reviewed drafts." : undefined}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gray-200 bg-white px-2.5 text-[12px] font-medium text-gray-700 transition hover:border-red-200 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {bulkAction === "delete-reviewed" && <Loader2 className="h-3 w-3 animate-spin" />}
              Delete selected reviewed
            </button>
          </div>
        )}
      </div>

      <div className="divide-y divide-gray-100">
        {loading ? (
          <div className="p-5 text-[14px] text-gray-500">Loading drafts…</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-[14px] text-gray-500">
            No AI drafts match these filters.
          </div>
        ) : (
          rows.map((row) => {
            const isEditing = rowEdit?.id === row.id;
            const savingThisRow = savingEditId === row.id;
            const creativeId = row.creative;
            const isTikTokDraft = row.source_mode === "existing" && creativeId === null &&
              row.source_ref?.startsWith(TIKTOK_DRAFT_PREFIX) && DRAFT_UUID.test(row.source_ref.slice(TIKTOK_DRAFT_PREFIX.length));
            const spec = platforms.find((platform) => platform.id === row.platform);
            return (
              <article key={row.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(row.id)}
                      onChange={() => toggleRowSelection(row.id)}
                      className="mt-1 h-4 w-4 rounded border-gray-300 text-[#1a9ba3] focus:ring-[#3CCED7]"
                      aria-label={`Select draft ${row.id}`}
                    />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <VariationStatusPill status={row.status} />
                        <span className="text-[12px] text-gray-500">
                          Platform: {spec?.display_name ?? row.platform}
                        </span>
                        <span className="text-[12px] text-gray-500">
                          {sourceModeLabel(row.source_mode)}
                        </span>
                        <span className="text-[12px] text-gray-300">Draft #{row.id}</span>
                        {creativeId !== null && (
                          <button
                            type="button"
                            onClick={() => applyCreativeFilter(creativeId)}
                            className="inline-flex items-center rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] text-gray-700 transition hover:bg-[#3CCED7]/10 hover:text-[#1a9ba3]"
                            aria-label={`Filter drafts by creative ${creativeId}`}
                            title="Filter AI drafts by this Creative ID"
                          >
                            Creative ID {creativeId}
                          </button>
                        )}
                        <span className="text-[12px] text-gray-300">
                          {relativeTime(row.created_at)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {!isEditing ? (
                      <button
                        type="button"
                        onClick={() => startRowEdit(row)}
                        disabled={!spec?.supports_copy_writes}
                        aria-label={`Edit draft ${row.id}`}
                        title={spec?.supports_copy_writes ? "Edit" : "Copy editing is unavailable for this platform."}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-gray-500 ring-1 ring-gray-200 transition hover:text-gray-900 hover:ring-gray-300 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={cancelRowEdit}
                          disabled={savingThisRow}
                          className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-gray-600 transition hover:bg-gray-100 hover:text-gray-900 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={saveRowEdit}
                          disabled={savingThisRow}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-br from-[#3CCED7] to-[#A6E661] px-3 py-1.5 text-[12px] font-semibold text-white shadow-sm transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {savingThisRow && <Loader2 className="h-3 w-3 animate-spin" />}
                          {savingThisRow ? "Saving…" : "Update"}
                        </button>
                      </>
                    )}
                    {creativeId !== null ? (
                      <Link
                        href={buildUrl(`/meta-ads/creatives/${creativeId}`)}
                        className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-gray-700 ring-1 ring-gray-200 transition hover:text-[#1a9ba3] hover:ring-[#3CCED7]"
                      >
                        Creative detail
                      </Link>
                    ) : (
                      <span className="rounded-lg bg-gray-100 px-3 py-1.5 text-[12px] text-gray-500">
                        {isTikTokDraft ? "TikTok draft" : "Project-scoped"}
                      </span>
                    )}
                  </div>
                </div>
                {isEditing && spec ? (
                  <div className="mt-4 rounded-lg border border-gray-100 bg-gray-50/60 p-4">
                    <CopyEditor spec={spec} copy={editingDraft} warning={row.validation_warning} onChange={setEditingDraft} />
                  </div>
                ) : (
                  <div className="mt-3 grid gap-3 text-[12px] text-gray-500 md:grid-cols-2">
                    {spec?.fields.map((field) => (
                      <div key={field.key} className="min-w-0">
                        <span className="font-medium text-gray-700">{field.label}:</span>{" "}
                        <span className="whitespace-pre-wrap break-words">{row.fields[field.key] || "—"}</span>
                        <CopyFieldMessage issue={row.validation_warning} field={field.key} />
                      </div>
                    ))}
                    {row.source_ref && !isTikTokDraft && (
                      <div className="md:col-span-2">
                        <span className="font-medium text-gray-700">Source:</span>{" "}
                        <span className="break-all">{row.source_ref}</span>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 p-5">
        <div className="text-[12px] text-gray-500">
          {total} draft{total === 1 ? "" : "s"} · page {page} of {pageCount}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPage((prev) => Math.max(1, prev - 1))}
            disabled={page <= 1 || loading}
            className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Previous
          </button>
          <button
            type="button"
            onClick={() => setPage((prev) => Math.min(pageCount, prev + 1))}
            disabled={page >= pageCount || loading}
            className="rounded-lg px-3 py-1.5 text-[12px] font-medium text-gray-700 ring-1 ring-gray-200 transition hover:ring-gray-300 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </div>
    </section>
  );
}
