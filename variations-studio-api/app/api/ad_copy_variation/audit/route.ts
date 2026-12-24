import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';

import { isAuthFailure } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { resolveProjectId } from '@/lib/projects';
import { requireStudioContext, tenantTable } from '@/lib/tenant';

export const dynamic = 'force-dynamic';

const AUDIT_TABLE = 'ad_copy_variation_variationauditevent';
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

type AuditEvent = {
  id: string;
  occurred_at: Date;
  actor_id: string | null;
  action: string;
  variation_id: string;
  variation_slug: string;
  project_id: string | null;
  batch_id: string | null;
  model_name: string;
  model_digest: string | null;
  prompt_version: string;
  source_mode: string;
  source_ref: string;
  before_snapshot: unknown;
  after_snapshot: unknown;
  request_route: string;
};

function badRequest(error: string) {
  return NextResponse.json({ error }, { status: 400 });
}

function parseDate(raw: string | null, name: string, endOfDay: boolean): Date | null | NextResponse {
  if (raw === null || raw === '') return null;
  const value = raw.trim();
  const dateOnly = DATE_PATTERN.test(value);
  const parsed = new Date(dateOnly ? `${value}T00:00:00.000Z` : value);
  if (Number.isNaN(parsed.getTime()) || (dateOnly && parsed.toISOString().slice(0, 10) !== value)) {
    return badRequest(`${name} must be a valid date`);
  }
  if (dateOnly && endOfDay) parsed.setUTCDate(parsed.getUTCDate() + 1);
  return parsed;
}

async function isOrganizationAdmin(schema: string, userId: number, organizationId: bigint): Promise<boolean> {
  const membership = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM public.core_organizationmembership
      WHERE user_id = ${BigInt(userId)}
        AND organization_id = ${organizationId}
        AND is_active = true
        AND is_deleted = false
        AND role = 'admin'
    ) AS present`;
  if (membership[0]?.present) return true;

  const roleTables = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT to_regclass(${`"${schema}".access_control_userrole`}) IS NOT NULL
       AND to_regclass(${`"${schema}".core_role`}) IS NOT NULL AS present`;
  if (!roleTables[0]?.present) return false;

  const role = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1
      FROM ${tenantTable(schema, 'access_control_userrole')} user_role
      JOIN ${tenantTable(schema, 'core_role')} role ON role.id = user_role.role_id
      WHERE user_role.user_id = ${BigInt(userId)}
        AND role.organization_id = ${organizationId}
        AND role.level = 2
        AND role.is_deleted = false
        AND user_role.is_deleted = false
        AND user_role.team_id IS NULL
        AND user_role.valid_from <= now()
        AND (user_role.valid_to IS NULL OR user_role.valid_to > now())
    ) AS present`;
  return role[0]?.present ?? false;
}

export async function GET(request: Request) {
  const auth = await requireStudioContext(request);
  if (isAuthFailure(auth)) {
    return NextResponse.json({ detail: auth.error }, { status: auth.status });
  }

  if (!(await isOrganizationAdmin(auth.schema, auth.userId, auth.organizationId))) {
    return NextResponse.json(
      { detail: 'You do not have permission to perform this action.' },
      { status: 403 }
    );
  }

  const url = new URL(request.url);
  const conditions: Prisma.Sql[] = [];

  const projectParam = url.searchParams.get('project_id');
  if (projectParam !== null && projectParam.trim() !== '') {
    const projectId = await resolveProjectId(auth.schema, projectParam);
    if (projectId === null) {
      if (/^\d+$/.test(projectParam.trim())) conditions.push(Prisma.sql`FALSE`);
      else return badRequest('project_id is required');
    } else {
      conditions.push(Prisma.sql`project_id = ${projectId}`);
    }
  }

  const from = parseDate(url.searchParams.get('from'), 'from', false);
  if (from instanceof NextResponse) return from;
  const to = parseDate(url.searchParams.get('to'), 'to', true);
  if (to instanceof NextResponse) return to;
  if (from) conditions.push(Prisma.sql`occurred_at >= ${from}`);
  if (to) {
    const toRaw = url.searchParams.get('to')?.trim() ?? '';
    conditions.push(DATE_PATTERN.test(toRaw)
      ? Prisma.sql`occurred_at < ${to}`
      : Prisma.sql`occurred_at <= ${to}`);
  }

  const parsedPage = Number(url.searchParams.get('page'));
  const page = Number.isSafeInteger(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const rawPageSize = url.searchParams.get('page_size');
  const parsedPageSize = Number(rawPageSize?.trim() || DEFAULT_PAGE_SIZE);
  const pageSize = Number.isSafeInteger(parsedPageSize)
    ? Math.min(MAX_PAGE_SIZE, Math.max(1, parsedPageSize))
    : DEFAULT_PAGE_SIZE;
  const where = conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty;
  const table = tenantTable(auth.schema, AUDIT_TABLE);
  const offset = (page - 1) * pageSize;

  const [countRows, rows] = await Promise.all([
    prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*)::bigint AS count FROM ${table} ${where}`,
    prisma.$queryRaw<AuditEvent[]>`
      SELECT
        id::text AS id,
        occurred_at,
        actor_id::text AS actor_id,
        action,
        variation_id::text AS variation_id,
        variation_slug,
        project_id::text AS project_id,
        batch_id::text AS batch_id,
        model_name,
        model_digest,
        prompt_version,
        source_mode,
        source_ref,
        before_snapshot,
        after_snapshot,
        request_route
      FROM ${table} AS audit_event
      ${where}
      ORDER BY audit_event.occurred_at DESC, audit_event.id DESC
      OFFSET ${offset} LIMIT ${pageSize}`,
  ]);

  return NextResponse.json({
    count: Number(countRows[0]?.count ?? 0),
    page,
    page_size: pageSize,
    results: rows.map((row) => ({
      ...row,
      occurred_at: row.occurred_at.toISOString(),
    })),
  });
}
