"use client";

import { useEffect, useState } from "react";
import toast from "react-hot-toast";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { createLibraryItem, libraryErrorMessage, listLibraryItems } from "@/lib/api/contentLibraryApi";
import type { Id } from "@/types/common";
import type { StudioPlatformSpec } from "@/types/adCopyVariation";
import type { LibraryItem, LibrarySource } from "@/types/contentLibrary";

export type AddableKind = "sources" | "patterns" | "similar";

const TITLES: Record<AddableKind, string> = {
  sources: "Add source",
  patterns: "Add viral pattern",
  similar: "Add similar content",
};

export const SELECT_CLASS =
  "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

interface AddItemDialogProps {
  kind: AddableKind | null;
  projectId: Id;
  platforms: StudioPlatformSpec[];
  defaultSourceId?: number | null;
  onClose: () => void;
  onCreated: (kind: AddableKind, item: LibraryItem) => void;
}

function requestBody(kind: AddableKind, form: Record<string, string>): Record<string, unknown> {
  if (kind === "sources") {
    return {
      url: form.url,
      title: form.title,
      platform: form.platform,
      analysis: form.notes ? { notes: form.notes } : {},
    };
  }
  if (kind === "patterns") {
    return {
      source_id: Number(form.source_id),
      name: form.name,
      description: form.description,
      tags: (form.tags ?? "").split(",").map((tag) => tag.trim()).filter(Boolean),
    };
  }
  return {
    source_id: Number(form.source_id),
    url: form.url,
    title: form.title,
    platform: form.platform,
    similarity: form.similarity === undefined || form.similarity === "" ? null : Number(form.similarity),
  };
}

export default function AddItemDialog({
  kind,
  projectId,
  platforms,
  defaultSourceId,
  onClose,
  onCreated,
}: AddItemDialogProps) {
  const [form, setForm] = useState<Record<string, string>>({});
  const [sources, setSources] = useState<LibrarySource[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!kind) return;
    setForm(defaultSourceId ? { source_id: String(defaultSourceId) } : {});
    if (kind === "sources") return;
    listLibraryItems("sources", { project_id: projectId, page_size: 100 })
      .then((res) => setSources(res.results))
      .catch((err) => toast.error(libraryErrorMessage(err, "Failed to load sources.")));
  }, [kind, projectId, defaultSourceId]);

  const set = (key: string) => (event: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!kind) return;
    setSaving(true);
    try {
      const item = await createLibraryItem(kind, { project_id: projectId, ...requestBody(kind, form) });
      toast.success("Saved to the library.");
      onCreated(kind, item);
    } catch (err) {
      toast.error(libraryErrorMessage(err, "Failed to save."));
    } finally {
      setSaving(false);
    }
  };

  const field = (key: string, label: string, input: React.ReactNode) => (
    <div className="space-y-1.5">
      <Label htmlFor={`library-${key}`}>{label}</Label>
      {input}
    </div>
  );

  const sourceSelect = field(
    "source_id",
    "Source *",
    <select id="library-source_id" required className={SELECT_CLASS} value={form.source_id ?? ""} onChange={set("source_id")}>
      <option value="" disabled>
        {sources.length ? "Select a source" : "Add a source first"}
      </option>
      {sources.map((source) => (
        <option key={source.id} value={source.id}>
          {source.title || source.url}
        </option>
      ))}
    </select>
  );

  const platformSelect = field(
    "platform",
    "Platform",
    <select id="library-platform" className={SELECT_CLASS} value={form.platform ?? ""} onChange={set("platform")}>
      <option value="">Not set</option>
      {platforms.map((platform) => (
        <option key={platform.id} value={platform.id}>
          {platform.display_name}
        </option>
      ))}
    </select>
  );

  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{kind ? TITLES[kind] : ""}</DialogTitle>
        </DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          {kind === "sources" && (
            <>
              {field("url", "URL *", <Input id="library-url" required type="url" value={form.url ?? ""} onChange={set("url")} />)}
              {field("title", "Title", <Input id="library-title" value={form.title ?? ""} onChange={set("title")} />)}
              {platformSelect}
              {field(
                "notes",
                "Analysis notes",
                <Textarea id="library-notes" rows={4} value={form.notes ?? ""} onChange={set("notes")} />
              )}
            </>
          )}
          {kind === "patterns" && (
            <>
              {sourceSelect}
              {field("name", "Name *", <Input id="library-name" required maxLength={200} value={form.name ?? ""} onChange={set("name")} />)}
              {field(
                "description",
                "What makes it work",
                <Textarea id="library-description" rows={4} value={form.description ?? ""} onChange={set("description")} />
              )}
              {field(
                "tags",
                "Tags (comma separated)",
                <Input id="library-tags" value={form.tags ?? ""} onChange={set("tags")} />
              )}
            </>
          )}
          {kind === "similar" && (
            <>
              {sourceSelect}
              {field("url", "URL *", <Input id="library-url" required type="url" value={form.url ?? ""} onChange={set("url")} />)}
              {field("title", "Title", <Input id="library-title" value={form.title ?? ""} onChange={set("title")} />)}
              {platformSelect}
              {field(
                "similarity",
                "Similarity (0 to 1)",
                <Input
                  id="library-similarity"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={form.similarity ?? ""}
                  onChange={set("similarity")}
                />
              )}
            </>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
