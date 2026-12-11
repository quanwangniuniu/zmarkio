import { NextResponse } from "next/server";

import { isAuthFailure } from "@/lib/auth";
import { jsonError } from "@/lib/bulk";
import { CSV_BOM, csvRow } from "@/lib/csv";
import { requireStudioContext } from "@/lib/tenant";
import { listVariationsAfter, type VariationRow } from "@/lib/variationStore";
import { parseListRequest } from "@/src/domains/list";
import {
  DEFAULT_PLATFORM_ID,
  getPlatformSpec,
  listPlatformIds,
  type PlatformField,
} from "@/src/platforms";

export const dynamic = "force-dynamic";

/** Rows per keyset step. Big enough that most exports are a single query. */
const PAGE = 500;

/** A repeated field (Google RSA headlines) collapses into one cell. */
const MULTI_VALUE_SEPARATOR = " | ";

const TRAILING_COLUMNS: ReadonlyArray<
  [string, (row: VariationRow) => unknown]
> = [
  ["slug", (row) => row.slug],
  ["batch_id", (row) => row.batchId],
  ["created_at", (row) => row.createdAt],
  ["created_by", (row) => row.createdById],
];

/**
 * Read one platform field out of the row's `fields` jsonb.
 *
 * Every platform is addressed the same way: for legacy Meta rows the repo
 * synthesises `fields` from the hook/headline/description/cta columns, so this
 * route needs no per-platform column map to keep in step with the registry —
 * adding a platform cannot turn an export into a 500.
 */
function readField(row: VariationRow, field: PlatformField): unknown {
  const value = row.fields?.[field.key];
  return Array.isArray(value) ? value.join(MULTI_VALUE_SEPARATOR) : value;
}

export async function GET(request: Request) {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) {
    return NextResponse.json({ detail: auth.error }, { status: auth.status });
  }

  // Same parsing and membership checks as the list, so the export can never
  // widen what the caller is allowed to see.
  const result = await parseListRequest(
    new URL(request.url),
    auth.schema,
    auth.userId,
  );
  if (!result.ok) return result.response;
  const { filter } = result.params;

  // getPlatformSpec throws a plain Error on an unknown id, which would surface
  // as a 500; check the registry first and answer with a 400.
  const platform = filter.platform ?? DEFAULT_PLATFORM_ID;
  if (!listPlatformIds().includes(platform)) {
    return jsonError(`unknown platform: ${platform}`, 400);
  }
  const spec = getPlatformSpec(platform);

  const columns: ReadonlyArray<[string, (row: VariationRow) => unknown]> = [
    ...spec.fields.map(
      (field) =>
        [field.key, (row: VariationRow) => readField(row, field)] as [
          string,
          (row: VariationRow) => unknown,
        ],
    ),
    ...TRAILING_COLUMNS,
  ];

  const header = columns.map(([name]) => name);
  const readRow = (row: VariationRow) => columns.map(([, read]) => read(row));
  const encoder = new TextEncoder();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const filename = `variations-${platform}-${stamp}.csv`;

  // Streamed and walked by keyset, so a large project never pays for a deep
  // OFFSET. One page per pull, rather than a loop in start(): the next query
  // runs only once the consumer has drained the last page, so a slow download
  // holds one page in memory instead of the whole export. Cancelling the
  // stream stops production on its own, since pull() is then never called
  // again, and a rejected pull() errors the stream the way the explicit
  // controller.error did.
  let after: { at: string; id: bigint } | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(CSV_BOM + csvRow(header)));
    },
    async pull(controller) {
      const rows = await listVariationsAfter(auth.schema, filter, PAGE, after);
      for (const row of rows) {
        controller.enqueue(encoder.encode(csvRow(readRow(row))));
      }
      if (rows.length < PAGE) {
        controller.close();
        return;
      }
      const last = rows[rows.length - 1];
      after = { at: last.cursorAt, id: last.id };
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
