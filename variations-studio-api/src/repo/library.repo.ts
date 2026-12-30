import { tenantTable } from "@/lib/tenant";

import { Prisma, prisma, type SqlClient } from "./internals";

export type LibraryKind = "sources" | "patterns" | "similar" | "contents";

export type LibraryRow = Record<string, unknown> & {
  id: bigint;
  project_id: bigint;
};

type Relation =
  | { key: string; kind: LibraryKind; one: string }
  | { key: string; kind: LibraryKind; many: string };

type KindConfig = {
  table: string;
  columns: Prisma.Sql;
  search: Prisma.Sql;
  filters: ReadonlyArray<"platform" | "tag">;
  relations: ReadonlyArray<Relation>;
};

export const LIBRARY_KINDS: Record<LibraryKind, KindConfig> = {
  sources: {
    table: "viral_source",
    columns: Prisma.raw(
      "id, project_id, url, platform, title, analysis, created_by_id, created_at, updated_at",
    ),
    search: Prisma.raw("concat_ws(' ', url, title, analysis::text)"),
    filters: ["platform"],
    relations: [
      { key: "patterns", kind: "patterns", many: "source_id" },
      { key: "similar_content", kind: "similar", many: "source_id" },
    ],
  },
  patterns: {
    table: "viral_pattern",
    columns: Prisma.raw(
      "id, project_id, source_id, name, description, tags, created_by_id, created_at, updated_at",
    ),
    search: Prisma.raw("concat_ws(' ', name, description, array_to_string(tags, ' '))"),
    filters: ["tag"],
    relations: [
      { key: "source", kind: "sources", one: "source_id" },
      { key: "contents", kind: "contents", many: "pattern_id" },
    ],
  },
  similar: {
    table: "viral_similar_content",
    columns: Prisma.raw(
      "id, project_id, source_id, url, platform, title, similarity::float8 AS similarity, created_by_id, created_at, updated_at",
    ),
    search: Prisma.raw("concat_ws(' ', url, title)"),
    filters: ["platform"],
    relations: [{ key: "source", kind: "sources", one: "source_id" }],
  },
  contents: {
    table: "viral_content",
    columns: Prisma.raw(
      "id, project_id, pattern_id, parent_id, brief, platform, body, validation_warning, score::float8 AS score, evaluation, model_name, created_by_id, created_at, updated_at",
    ),
    search: Prisma.raw("concat_ws(' ', brief, body::text)"),
    filters: ["platform"],
    relations: [
      { key: "pattern", kind: "patterns", one: "pattern_id" },
      { key: "parent", kind: "contents", one: "parent_id" },
      { key: "versions", kind: "contents", many: "parent_id" },
    ],
  },
};

export function isLibraryKind(value: string): value is LibraryKind {
  return Object.prototype.hasOwnProperty.call(LIBRARY_KINDS, value);
}

export type LibraryFilter = {
  projectId: bigint;
  q?: string;
  platform?: string;
  tag?: string;
};

function from(schema: string, kind: LibraryKind): Prisma.Sql {
  return tenantTable(schema, LIBRARY_KINDS[kind].table);
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function libraryWhere(kind: LibraryKind, filter: LibraryFilter): Prisma.Sql {
  const config = LIBRARY_KINDS[kind];
  const parts: Prisma.Sql[] = [Prisma.sql`project_id = ${filter.projectId}`];
  if (filter.q) {
    parts.push(Prisma.sql`${config.search} ILIKE ${`%${escapeLike(filter.q)}%`}`);
  }
  if (filter.platform && config.filters.includes("platform")) {
    parts.push(Prisma.sql`platform = ${filter.platform}`);
  }
  if (filter.tag && config.filters.includes("tag")) {
    parts.push(Prisma.sql`tags @> ARRAY[${filter.tag}]::text[]`);
  }
  return Prisma.join(parts, " AND ");
}

export async function listLibraryItems(
  schema: string,
  kind: LibraryKind,
  filter: LibraryFilter,
  page: number,
  pageSize: number,
  db: SqlClient = prisma,
): Promise<{ count: number; rows: LibraryRow[] }> {
  const where = libraryWhere(kind, filter);
  const [countRows, rows] = await Promise.all([
    db.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count FROM ${from(schema, kind)} WHERE ${where}`,
    db.$queryRaw<LibraryRow[]>`
      SELECT ${LIBRARY_KINDS[kind].columns} FROM ${from(schema, kind)}
      WHERE ${where}
      ORDER BY created_at DESC, id DESC
      OFFSET ${(page - 1) * pageSize} LIMIT ${pageSize}`,
  ]);
  return { count: Number(countRows[0]?.count ?? 0), rows };
}

export async function findLibraryItem(
  schema: string,
  kind: LibraryKind,
  id: bigint,
  db: SqlClient = prisma,
): Promise<LibraryRow | null> {
  const rows = await db.$queryRaw<LibraryRow[]>`
    SELECT ${LIBRARY_KINDS[kind].columns} FROM ${from(schema, kind)}
    WHERE id = ${id}`;
  return rows[0] ?? null;
}

export async function findLibraryItemForProject(
  schema: string,
  kind: LibraryKind,
  id: bigint,
  projectId: bigint,
  db: SqlClient = prisma,
): Promise<LibraryRow | null> {
  const rows = await db.$queryRaw<LibraryRow[]>`
    SELECT ${LIBRARY_KINDS[kind].columns} FROM ${from(schema, kind)}
    WHERE id = ${id} AND project_id = ${projectId}`;
  return rows[0] ?? null;
}

export async function findLibraryItemsBy(
  schema: string,
  kind: LibraryKind,
  column: string,
  value: bigint,
  projectId: bigint,
  db: SqlClient = prisma,
): Promise<LibraryRow[]> {
  return db.$queryRaw<LibraryRow[]>`
    SELECT ${LIBRARY_KINDS[kind].columns} FROM ${from(schema, kind)}
    WHERE ${Prisma.raw(column)} = ${value} AND project_id = ${projectId}
    ORDER BY created_at DESC, id DESC`;
}

function sqlValue(value: unknown): Prisma.Sql {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return Prisma.sql`${JSON.stringify(value)}::jsonb`;
  }
  return Prisma.sql`${value}`;
}

export async function insertLibraryItem(
  schema: string,
  kind: LibraryKind,
  values: Record<string, unknown>,
  db: SqlClient = prisma,
): Promise<LibraryRow> {
  const keys = Object.keys(values);
  const rows = await db.$queryRaw<LibraryRow[]>`
    INSERT INTO ${from(schema, kind)} (${Prisma.raw(keys.join(", "))})
    VALUES (${Prisma.join(keys.map((key) => sqlValue(values[key])))})
    RETURNING ${LIBRARY_KINDS[kind].columns}`;
  return rows[0];
}

export async function updateLibraryItem(
  schema: string,
  kind: LibraryKind,
  id: bigint,
  values: Record<string, unknown>,
  db: SqlClient = prisma,
): Promise<LibraryRow> {
  const sets = Object.keys(values).map(
    (key) => Prisma.sql`${Prisma.raw(key)} = ${sqlValue(values[key])}`,
  );
  const rows = await db.$queryRaw<LibraryRow[]>`
    UPDATE ${from(schema, kind)}
    SET ${Prisma.join([...sets, Prisma.sql`updated_at = now()`])}
    WHERE id = ${id}
    RETURNING ${LIBRARY_KINDS[kind].columns}`;
  return rows[0];
}

export async function deleteLibraryItem(
  schema: string,
  kind: LibraryKind,
  id: bigint,
  db: SqlClient = prisma,
): Promise<void> {
  await db.$executeRaw`DELETE FROM ${from(schema, kind)} WHERE id = ${id}`;
}

export function isForeignKeyViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.meta?.code === "23503";
}
