import {
  Prisma,
  COLUMNS,
  table,
  idList,
  prisma,
  type SqlClient,
  type VariationRow,
} from './internals';

export type BatchSummaryRow = {
  batchId: string;
  createdAt: Date;
  createdById: bigint | null;
  sourceMode: string;
  instruction: string;
  modelName: string;
  draftCount: bigint;
  reviewedCount: bigint;
};

export async function findBatchVariations(
  schema: string,
  projectId: bigint,
  batchId: string,
  db: SqlClient = prisma
): Promise<VariationRow[]> {
  return db.$queryRaw<VariationRow[]>`
    SELECT ${COLUMNS} FROM ${table(schema)}
    WHERE project_id = ${projectId}
    AND batch_id = ${batchId}::uuid
    ORDER BY batch_position ASC, id ASC`;
}

export async function findLatestBatchRow(
  schema: string,
  projectId: bigint,
  db: SqlClient = prisma
): Promise<VariationRow | null> {
  const rows = await db.$queryRaw<VariationRow[]>`
    SELECT ${COLUMNS} FROM ${table(schema)}
    WHERE project_id = ${projectId} AND batch_id IS NOT NULL
    ORDER BY created_at DESC, id DESC
    LIMIT 1`;
  return rows[0] ?? null;
}

export async function listBatchSummaries(
  schema: string,
  projectId: bigint,
  page: number,
  pageSize: number,
  db: SqlClient = prisma
): Promise<BatchSummaryRow[]> {
  const offset = (page - 1) * pageSize;

  return db.$queryRaw<BatchSummaryRow[]>`
    SELECT
      batch_rows.batch_id AS "batchId",
      batch_rows.created_at AS "createdAt",
      batch_rows.created_by_id AS "createdById",
      batch_rows.source_mode AS "sourceMode",
      batch_rows.instruction AS instruction,
      batch_rows.model_name AS "modelName",
      batch_rows."draftCount",
      batch_rows."reviewedCount"
    FROM (
      SELECT
        batch_id,
        created_at,
        created_by_id,
        source_mode,
        instruction,
        model_name,
        COUNT(*) FILTER (WHERE status = 'draft') OVER (
          PARTITION BY batch_id
        )::bigint AS "draftCount",
        COUNT(*) FILTER (WHERE status = 'reviewed') OVER (
          PARTITION BY batch_id
        )::bigint AS "reviewedCount",
        ROW_NUMBER() OVER (
          PARTITION BY batch_id
          ORDER BY batch_position ASC NULLS LAST, id ASC
        ) AS representative_rank
      FROM ${table(schema)}
      WHERE project_id = ${projectId}
        AND batch_id IS NOT NULL
        AND is_deleted = false
    ) batch_rows
    WHERE batch_rows.representative_rank = 1
    ORDER BY batch_rows.created_at DESC, batch_rows.batch_id DESC
    OFFSET ${offset}
    LIMIT ${pageSize}`;
}

export async function countBatchSummaries(
  schema: string,
  projectId: bigint,
  db: SqlClient = prisma
): Promise<number> {
  const rows = await db.$queryRaw<{ count: bigint }[]>`
    SELECT COUNT(*)::bigint AS count
    FROM (
      SELECT batch_id
      FROM ${table(schema)}
      WHERE project_id = ${projectId}
        AND batch_id IS NOT NULL
        AND is_deleted = false
      GROUP BY batch_id
    ) batches`;

  return Number(rows[0]?.count ?? 0);
}

export async function markReviewed(
  schema: string,
  projectId: bigint,
  ids: bigint[],
  db: SqlClient = prisma
): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db.$queryRaw<{ count: bigint }[]>`
    WITH updated AS (
      UPDATE ${table(schema)}
      SET status = 'reviewed', updated_at = ${new Date()}
      WHERE project_id = ${projectId} AND id IN (${idList(ids)})
      RETURNING id
    )
    SELECT COUNT(*)::bigint AS count FROM updated`;
  return Number(rows[0]?.count ?? 0);
}

export async function markBatchReviewed(
  schema: string,
  projectId: bigint,
  batchId: string,
  ids: bigint[],
  db: SqlClient = prisma
): Promise<number> {
  if (!ids.length) return 0;
  const rows = await db.$queryRaw<{ count: bigint }[]>`
    WITH updated AS (
      UPDATE ${table(schema)}
      SET status = 'reviewed', updated_at = ${new Date()}
      WHERE project_id = ${projectId}
        AND batch_id = ${batchId}::uuid
        AND status = 'draft'
        AND id IN (${idList(ids)})
      RETURNING id
    )
    SELECT COUNT(*)::bigint AS count FROM updated`;
  return Number(rows[0]?.count ?? 0);
}

export async function deleteUnselectedBatchDrafts(
  schema: string,
  projectId: bigint,
  batchId: string,
  keepIds: bigint[],
  db: SqlClient = prisma
): Promise<number> {
  const keepClause = keepIds.length
    ? Prisma.sql`AND id NOT IN (${idList(keepIds)})`
    : Prisma.empty;
  const rows = await db.$queryRaw<{ count: bigint }[]>`
    WITH deleted AS (
      DELETE FROM ${table(schema)}
      WHERE project_id = ${projectId}
        AND batch_id = ${batchId}::uuid
        AND status = 'draft'
        ${keepClause}
      RETURNING id
    )
    SELECT COUNT(*)::bigint AS count FROM deleted`;
  return Number(rows[0]?.count ?? 0);
}

export async function lockBatch(batchId: string, db: SqlClient): Promise<void> {
  await db.$executeRaw`
    SELECT pg_advisory_xact_lock(
      ('x' || substr(replace(${batchId}, '-', ''), 1, 8))::bit(32)::int,
      ('x' || substr(replace(${batchId}, '-', ''), 9, 8))::bit(32)::int
    )`;
}

export async function lockNextBatchPosition(
  schema: string,
  projectId: bigint,
  batchId: string,
  db: SqlClient
): Promise<number> {
  await lockBatch(batchId, db);
  const rows = await db.$queryRaw<{ next: number }[]>`
    SELECT (COALESCE(MAX(batch_position), -1) + 1)::int AS next
    FROM ${table(schema)}
    WHERE project_id = ${projectId}
      AND batch_id = ${batchId}::uuid`;
  return rows[0].next;
}
