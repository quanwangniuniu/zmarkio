import { NextResponse } from "next/server";

import { isAuthFailure } from "@/lib/auth";
import { isActiveProjectMember, requireProjectForUser } from "@/lib/projects";
import { requireStudioContext, type StudioContext } from "@/lib/tenant";
import { ApiError, projectIdParam, readJsonBody } from "@/src/platform/http";
import { listPlatformIds } from "@/src/platforms";
import {
  LIBRARY_KINDS,
  findLibraryItem,
  findLibraryItemForProject,
  findLibraryItemsBy,
  isLibraryKind,
  type LibraryFilter,
  type LibraryKind,
  type LibraryRow,
} from "@/src/repo";

import { matchSimilar } from "./discover";
import { isWeightPreset } from "./similarity";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const KIND_LABELS: Record<LibraryKind, string> = {
  sources: "source",
  patterns: "pattern",
  similar: "similar content",
  contents: "generated content",
};

type Failure = { ok: false; response: NextResponse };

function fail(status: number, field: "error" | "detail", message: string): Failure {
  return { ok: false, response: NextResponse.json({ [field]: message }, { status }) };
}

export function serializeLibraryRow(row: LibraryRow): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (typeof value === "bigint") return [key, Number(value)];
      if (value instanceof Date) return [key, value.toISOString()];
      return [key, value];
    }),
  );
}

async function requireContext(request: Request): Promise<Failure | { ok: true; auth: StudioContext }> {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) return fail(auth.status, "detail", auth.error);
  return { ok: true, auth };
}

function parseKind(raw: string): LibraryKind | null {
  return isLibraryKind(raw) ? raw : null;
}

function parseId(raw: unknown): bigint | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw > 0) return BigInt(raw);
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return BigInt(raw.trim());
  return null;
}

export async function startLibraryRequest(
  request: Request,
  kindParam: string,
  withBody: boolean,
): Promise<
  | Failure
  | { ok: true; auth: StudioContext; kind: LibraryKind; projectId: bigint; body: Record<string, unknown> }
> {
  const context = await requireContext(request);
  if (!context.ok) return context;
  const kind = parseKind(kindParam);
  if (!kind) return fail(404, "detail", "Not found.");

  let body: Record<string, unknown> = {};
  if (withBody) {
    const json = await readJsonBody(request);
    if (!json.ok) return json;
    body = json.body;
  }
  const rawProjectId = withBody ? body.project_id : new URL(request.url).searchParams.get("project_id");
  const project = await requireProjectForUser(
    context.auth.schema,
    context.auth.userId,
    projectIdParam(rawProjectId),
  );
  if (!project.ok) return fail(project.status, project.field, project.error);
  return { ok: true, auth: context.auth, kind, projectId: project.projectId, body };
}

export async function loadLibraryItem(
  request: Request,
  kindParam: string,
  idParam: string,
): Promise<Failure | { ok: true; auth: StudioContext; kind: LibraryKind; row: LibraryRow }> {
  const context = await requireContext(request);
  if (!context.ok) return context;
  const kind = parseKind(kindParam);
  const id = parseId(idParam);
  if (!kind || !id) return fail(404, "detail", "Not found.");

  const row = await findLibraryItem(context.auth.schema, kind, id);
  if (!row) return fail(404, "detail", "Not found.");

  const allowed = await isActiveProjectMember(context.auth.schema, context.auth.userId, row.project_id);
  if (!allowed) return fail(403, "error", "You are not a member of this project.");
  return { ok: true, auth: context.auth, kind, row };
}

export function parseLibraryFilter(url: URL, projectId: bigint) {
  const params = url.searchParams;
  const filter: LibraryFilter = { projectId };
  const q = params.get("q")?.trim();
  if (q) filter.q = q;
  const platform = params.get("platform")?.trim();
  if (platform) filter.platform = platform;
  const tag = params.get("tag")?.trim();
  if (tag) filter.tag = tag;

  const page = Math.max(1, Number(params.get("page") || 1) || 1);
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(params.get("page_size") || DEFAULT_PAGE_SIZE) || DEFAULT_PAGE_SIZE),
  );
  return { filter, page, pageSize };
}

function readText(
  body: Record<string, unknown>,
  key: string,
  options: { required?: boolean; max?: number } = {},
): string {
  const raw = body[key];
  if (raw === undefined || raw === null) {
    if (options.required) throw new ApiError(400, `${key} is required`);
    return "";
  }
  if (typeof raw !== "string") throw new ApiError(400, `${key} must be a string`);
  const value = raw.trim();
  if (options.required && !value) throw new ApiError(400, `${key} is required`);
  if (options.max && value.length > options.max) {
    throw new ApiError(400, `${key} must be at most ${options.max} characters`);
  }
  return value;
}

function readUrl(body: Record<string, unknown>): string {
  const value = readText(body, "url", { required: true });
  if (!URL.canParse(value) || !["http:", "https:"].includes(new URL(value).protocol)) {
    throw new ApiError(400, "url must be a valid HTTP or HTTPS URL");
  }
  return value;
}

function readObject(body: Record<string, unknown>, key: string, required = false): Record<string, unknown> | null {
  const raw = body[key];
  if (raw === undefined || raw === null) {
    if (required) throw new ApiError(400, `${key} is required`);
    return null;
  }
  if (typeof raw !== "object" || Array.isArray(raw)) throw new ApiError(400, `${key} must be an object`);
  return raw as Record<string, unknown>;
}

function readNumber(body: Record<string, unknown>, key: string, min: number, max: number): number | null {
  const raw = body[key];
  if (raw === undefined || raw === null || raw === "") return null;
  const value = typeof raw === "string" ? Number(raw) : raw;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new ApiError(400, `${key} must be a number between ${min} and ${max}`);
  }
  return value;
}

function readTags(body: Record<string, unknown>): string[] {
  const raw = body.tags;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((tag) => typeof tag !== "string")) {
    throw new ApiError(400, "tags must be a list of strings");
  }
  return [...new Set((raw as string[]).map((tag) => tag.trim()).filter(Boolean))];
}

function readPlatform(body: Record<string, unknown>, registered: boolean): string {
  const value = readText(body, "platform", { required: registered, max: 32 });
  if (registered && !listPlatformIds().includes(value)) {
    throw new ApiError(400, "platform must be a registered platform");
  }
  return value;
}

function readCopy(body: Record<string, unknown>): Record<string, string> {
  const copy = readObject(body, "body", true)!;
  if (Object.values(copy).some((value) => typeof value !== "string")) {
    throw new ApiError(400, "body values must be strings");
  }
  return copy as Record<string, string>;
}

export async function requireLinkedItem(
  schema: string,
  kind: LibraryKind,
  key: string,
  raw: unknown,
  projectId: bigint,
): Promise<LibraryRow> {
  const id = parseId(raw);
  if (!id) throw new ApiError(400, `${key} is required`);
  const row = await findLibraryItemForProject(schema, kind, id, projectId);
  if (!row) {
    throw new ApiError(400, `${key} does not match a ${KIND_LABELS[kind]} in this project`);
  }
  return row;
}

async function readMatchedSimilar(
  schema: string,
  userId: number,
  source: LibraryRow,
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const candidateId = parseId(body.match_source_id);
  if (!candidateId) throw new ApiError(400, "match_source_id must be a source id");
  const preset = body.match_preset ?? "default";
  if (typeof preset !== "string" || !isWeightPreset(preset)) {
    throw new ApiError(400, "match_preset must be default or market");
  }
  const matched = await matchSimilar({ schema, userId, source, candidateId, preset });
  if (!matched) throw new ApiError(400, "match_source_id is not similar content for this source");
  const { score, ...match } = matched.match;
  return {
    url: matched.row.url,
    platform: matched.row.platform,
    title: matched.row.title,
    similarity: score,
    match,
  };
}

export async function readCreateValues(
  schema: string,
  kind: LibraryKind,
  projectId: bigint,
  body: Record<string, unknown>,
  userId: number,
): Promise<Record<string, unknown>> {
  if (kind === "sources") {
    return {
      url: readUrl(body),
      platform: readPlatform(body, false),
      title: readText(body, "title"),
      analysis: readObject(body, "analysis") ?? {},
    };
  }
  if (kind === "patterns") {
    const source = await requireLinkedItem(schema, "sources", "source_id", body.source_id, projectId);
    return {
      source_id: source.id,
      name: readText(body, "name", { required: true, max: 200 }),
      description: readText(body, "description"),
      tags: readTags(body),
    };
  }
  if (kind === "similar") {
    const source = await requireLinkedItem(schema, "sources", "source_id", body.source_id, projectId);
    if (body.match_source_id != null) {
      return { source_id: source.id, ...(await readMatchedSimilar(schema, userId, source, body)) };
    }
    return {
      source_id: source.id,
      url: readUrl(body),
      platform: readPlatform(body, false),
      title: readText(body, "title"),
      similarity: readNumber(body, "similarity", 0, 1),
    };
  }

  const parent = body.parent_id == null
    ? null
    : await requireLinkedItem(schema, "contents", "parent_id", body.parent_id, projectId);
  const pattern = parent
    ? { id: parent.pattern_id as bigint }
    : await requireLinkedItem(schema, "patterns", "pattern_id", body.pattern_id, projectId);
  return {
    pattern_id: pattern.id,
    parent_id: parent?.id ?? null,
    brief: parent ? parent.brief : readText(body, "brief", { required: true }),
    platform: parent ? parent.platform : readPlatform(body, true),
    body: readCopy(body),
    score: readNumber(body, "score", 0, 100),
    evaluation: readObject(body, "evaluation"),
    model_name: readText(body, "model_name", { max: 64 }),
  };
}

export function readEvaluationPatch(kind: LibraryKind, body: Record<string, unknown>): Record<string, unknown> {
  if (kind !== "contents") {
    throw new ApiError(405, "Only generated content can be updated", "detail");
  }
  const values: Record<string, unknown> = {};
  if ("score" in body) values.score = readNumber(body, "score", 0, 100);
  if ("evaluation" in body) values.evaluation = readObject(body, "evaluation");
  if (Object.keys(values).length === 0) {
    throw new ApiError(400, "Provide score or evaluation");
  }
  return values;
}

async function relatedItems(schema: string, kind: LibraryKind, row: LibraryRow) {
  const related: Record<string, unknown> = {};
  for (const relation of LIBRARY_KINDS[kind].relations) {
    if ("one" in relation) {
      const id = row[relation.one] as bigint | null;
      const linked = id === null ? null : await findLibraryItemForProject(schema, relation.kind, id, row.project_id);
      related[relation.key] = linked ? serializeLibraryRow(linked) : null;
    } else {
      const linked = await findLibraryItemsBy(schema, relation.kind, relation.many, row.id, row.project_id);
      related[relation.key] = linked.map(serializeLibraryRow);
    }
  }
  if (kind === "contents") {
    const pattern = related.pattern as Record<string, unknown> | null;
    const source = pattern
      ? await findLibraryItemForProject(schema, "sources", BigInt(pattern.source_id as number), row.project_id)
      : null;
    related.source = source ? serializeLibraryRow(source) : null;
  }
  return related;
}

export async function libraryDetail(schema: string, kind: LibraryKind, row: LibraryRow) {
  return { ...serializeLibraryRow(row), ...(await relatedItems(schema, kind, row)) };
}

export async function dependentCounts(
  schema: string,
  kind: LibraryKind,
  row: LibraryRow,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const relation of LIBRARY_KINDS[kind].relations) {
    if ("many" in relation) {
      const rows = await findLibraryItemsBy(schema, relation.kind, relation.many, row.id, row.project_id);
      if (rows.length) counts[relation.key] = rows.length;
    }
  }
  return counts;
}

export function blockedDeleteResponse(kind: LibraryKind, counts: Record<string, number>) {
  const uses = Object.entries(counts)
    .map(([key, count]) => `${key.replace("_", " ")}: ${count}`)
    .join(", ");
  return NextResponse.json(
    {
      error: `This ${KIND_LABELS[kind]} still has linked items (${uses}). Delete those first.`,
      dependents: counts,
    },
    { status: 409 },
  );
}
