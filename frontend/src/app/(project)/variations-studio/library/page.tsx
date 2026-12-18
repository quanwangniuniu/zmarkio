"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import toast from "react-hot-toast";
import { ArrowLeft, Loader2, Plus, Search } from "lucide-react";

import { ProtectedRoute } from "@/components/auth/ProtectedRoute";
import AddItemDialog, { SELECT_CLASS, type AddableKind } from "@/components/content-library/AddItemDialog";
import ItemDetail, { KIND_LABELS, itemTitle } from "@/components/content-library/ItemDetail";
import DashboardLayout from "@/components/dashboard/DashboardLayout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { initializeStudio, listPlatforms } from "@/lib/api/adCopyVariationApi";
import { libraryErrorMessage, listLibraryItems } from "@/lib/api/contentLibraryApi";
import { useBuildUrl } from "@/lib/buildUrl";
import { useProjectStore } from "@/lib/projectStore";
import { cn } from "@/lib/utils";
import type { StudioPlatformSpec } from "@/types/adCopyVariation";
import type { LibraryItem, LibraryKind } from "@/types/contentLibrary";

const TABS: { kind: LibraryKind; label: string }[] = [
  { kind: "sources", label: "Sources" },
  { kind: "patterns", label: "Viral patterns" },
  { kind: "similar", label: "Similar content" },
  { kind: "contents", label: "Generated content" },
];

const PAGE_SIZE = 20;

const TAB_BASE =
  "inline-flex h-9 items-center justify-center rounded-lg px-4 text-[13px] font-semibold ring-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3CCED7]/40";
const TAB_ACTIVE = "bg-gradient-to-br from-[#3CCED7] to-[#A6E661] text-white shadow-sm ring-transparent";
const TAB_INACTIVE =
  "bg-white text-gray-600 ring-gray-200 hover:bg-[#3CCED7]/10 hover:text-[#1a9ba3] hover:ring-[#3CCED7]/40";

export default function ContentLibraryPage() {
  return (
    <ProtectedRoute>
      <DashboardLayout>
        <ContentLibraryContent />
      </DashboardLayout>
    </ProtectedRoute>
  );
}

function ContentLibraryContent() {
  const buildUrl = useBuildUrl();
  const activeProject = useProjectStore((state) => state.activeProject);
  const hasHydrated = useProjectStore((state) => state.hasHydrated);
  const projectId = activeProject?.id ?? null;
  const searchParams = useSearchParams();
  const linkedKind = TABS.find((tab) => tab.kind === searchParams.get("kind"))?.kind;

  const [ready, setReady] = useState(false);
  const [platforms, setPlatforms] = useState<StudioPlatformSpec[]>([]);
  const [kind, setKind] = useState<LibraryKind>(linkedKind ?? "sources");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [platform, setPlatform] = useState("");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(1);
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(
    linkedKind ? Number(searchParams.get("id")) || null : null,
  );
  const [adding, setAdding] = useState<{ kind: AddableKind; sourceId?: number } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    listPlatforms()
      .then(setPlatforms)
      .catch((err) => toast.error(libraryErrorMessage(err, "Failed to load platforms.")));
  }, []);

  useEffect(() => {
    if (!projectId) return;
    setReady(false);
    initializeStudio(projectId)
      .then(() => setReady(true))
      .catch((err) => toast.error(libraryErrorMessage(err, "Failed to prepare the library.")));
  }, [projectId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (!projectId || !ready) return;
    let cancelled = false;
    setLoading(true);
    listLibraryItems(kind, {
      project_id: projectId,
      q: search,
      platform: kind === "patterns" ? undefined : platform,
      tag: kind === "patterns" ? tag.trim() : undefined,
      page,
      page_size: PAGE_SIZE,
    })
      .then((res) => {
        if (cancelled) return;
        setItems(res.results);
        setCount(res.count);
      })
      .catch((err) => !cancelled && toast.error(libraryErrorMessage(err, "Failed to load the library.")))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [projectId, ready, kind, search, platform, tag, page, refreshKey]);

  const switchTab = (next: LibraryKind) => {
    if (next !== kind) setItems([]);
    setKind(next);
    setQuery("");
    setSearch("");
    setPlatform("");
    setTag("");
    setPage(1);
    setSelectedId(null);
  };

  const openItem = (nextKind: LibraryKind, id: number) => {
    if (nextKind !== kind) switchTab(nextKind);
    setSelectedId(id);
  };

  const refresh = () => setRefreshKey((key) => key + 1);
  const pageCount = Math.max(1, Math.ceil(count / PAGE_SIZE));

  return (
    <div className="min-h-[calc(100vh-3rem)] bg-gray-50">
      <div className="mx-auto flex max-w-[1440px] flex-col px-6 py-4">
        <Link
          href={buildUrl("/variations-studio")}
          className="mb-4 inline-flex w-fit items-center gap-1 text-[14px] text-gray-500 transition-colors hover:text-gray-900"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Variations Studio
        </Link>
        <header>
          <h1 className="text-[24px] font-semibold text-gray-900">Content Library</h1>
          <p className="mt-1 text-[14px] text-gray-500">
            Save sources, viral patterns and generated content, and reuse a saved pattern on a new brief.
          </p>
        </header>

        {!hasHydrated ? null : !projectId ? (
          <p className="mt-6 text-[14px] text-gray-500">Select a project to use the Content Library.</p>
        ) : (
          <>
            <div className="mt-5 flex flex-wrap items-center gap-2">
              {TABS.map((tab) => (
                <button
                  key={tab.kind}
                  type="button"
                  onClick={() => switchTab(tab.kind)}
                  className={`${TAB_BASE} ${kind === tab.kind ? TAB_ACTIVE : TAB_INACTIVE}`}
                  aria-current={kind === tab.kind ? "page" : undefined}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <div className="relative w-full max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
                <Input
                  className="bg-white pl-9"
                  placeholder={`Search ${KIND_LABELS[kind].toLowerCase()}`}
                  aria-label="Search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              {kind === "patterns" ? (
                <Input
                  className="w-48 bg-white"
                  placeholder="Filter by tag"
                  aria-label="Tag"
                  value={tag}
                  onChange={(event) => {
                    setTag(event.target.value);
                    setPage(1);
                  }}
                />
              ) : (
                <select
                  aria-label="Platform filter"
                  className={cn(SELECT_CLASS, "w-48 bg-white")}
                  value={platform}
                  onChange={(event) => {
                    setPlatform(event.target.value);
                    setPage(1);
                  }}
                >
                  <option value="">All platforms</option>
                  {platforms.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.display_name}
                    </option>
                  ))}
                </select>
              )}
              {kind !== "contents" && (
                <Button className="ml-auto" onClick={() => setAdding({ kind })}>
                  <Plus /> Add {KIND_LABELS[kind].toLowerCase()}
                </Button>
              )}
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
              <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-3">
                {loading || !ready ? (
                  <div className="flex h-32 items-center justify-center text-gray-400">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </div>
                ) : items.length === 0 ? (
                  <p className="p-4 text-[13px] text-gray-500">
                    {kind === "contents"
                      ? "Nothing yet. Open a viral pattern and use it on a new brief."
                      : "Nothing saved here yet."}
                  </p>
                ) : (
                  <ul className="divide-y divide-gray-100">
                    {items.map((item) => (
                      <li key={item.id}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(item.id)}
                          className={`w-full rounded-md px-3 py-2.5 text-left transition ${
                            selectedId === item.id ? "bg-[#3CCED7]/10" : "hover:bg-gray-50"
                          }`}
                        >
                          <div className="truncate text-[14px] font-medium text-gray-900">{itemTitle(kind, item)}</div>
                          <div className="text-[12px] text-gray-400">{new Date(item.created_at).toLocaleDateString()}</div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {pageCount > 1 && (
                  <div className="mt-2 flex items-center justify-between px-2 text-[13px] text-gray-500">
                    <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                      Previous
                    </Button>
                    <span>
                      Page {page} of {pageCount}
                    </span>
                    <Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
                      Next
                    </Button>
                  </div>
                )}
              </section>

              <section className="rounded-xl border-[0.5px] border-gray-200 bg-white p-5">
                {selectedId === null ? (
                  <p className="text-[13px] text-gray-500">Select an item to see it with everything linked to it.</p>
                ) : (
                  <ItemDetail
                    key={`${kind}-${selectedId}`}
                    kind={kind}
                    id={selectedId}
                    platforms={platforms}
                    onOpen={openItem}
                    onAdd={(addKind, sourceId) => setAdding({ kind: addKind, sourceId })}
                    onChanged={refresh}
                    onDeleted={() => {
                      setSelectedId(null);
                      refresh();
                    }}
                  />
                )}
              </section>
            </div>

            <AddItemDialog
              kind={adding?.kind ?? null}
              projectId={projectId}
              platforms={platforms}
              defaultSourceId={adding?.sourceId}
              onClose={() => setAdding(null)}
              onCreated={(createdKind, item) => {
                setAdding(null);
                refresh();
                openItem(createdKind, item.id);
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}
