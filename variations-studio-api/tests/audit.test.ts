import { randomUUID } from 'crypto';
import { Prisma } from '@prisma/client';

import { GET as readAudit } from '@/app/api/ad_copy_variation/audit/route';
import { DELETE as deleteVariation, PATCH as patchVariation } from '@/app/api/ad_copy_variation/variations/[id]/route';
import { POST as moreLikeThis } from '@/app/api/ad_copy_variation/variations/[id]/more_like_this/route';
import { POST as regenerate } from '@/app/api/ad_copy_variation/variations/[id]/regenerate/route';
import { POST as bulkDelete } from '@/app/api/ad_copy_variation/variations/bulk_delete/route';
import { POST as bulkReview } from '@/app/api/ad_copy_variation/variations/bulk_review/route';
import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { POST as reviewBatch } from '@/app/api/ad_copy_variation/variations/review_batch/route';
import { POST as createVariation } from '@/app/api/ad_copy_variation/variations/route';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import { VARIATION_TABLE } from '@/lib/variationSchema';
import { callOllamaJson } from '@/src/ai/providers/ollama';

import { createTestVariation, setupStudioFixture, teardownStudioFixture, type StudioFixture } from './support/fixtures';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

jest.mock('@/src/ai/providers/ollama', () => {
  const actual = jest.requireActual('@/src/ai/providers/ollama');
  return {
    ...actual,
    callOllamaJson: jest.fn(),
    getOllamaConfig: jest.fn(() => ({
      baseUrl: 'http://ollama.test:11434', model: 'test-model', timeoutMs: 5000,
    })),
  };
});

const AUDIT_TABLE = 'ad_copy_variation_variationauditevent';
const DIGEST = 'a'.repeat(64);
const COPY = { hook: 'Generated hook', headline: 'Generated headline', description: 'Generated description', cta: 'LEARN_MORE' };

type AuditEvent = {
  id: string; action: string; variation_id: string; project_id: string | null;
  model_digest: string | null; before_snapshot: Record<string, unknown> | null;
  occurred_at?: string;
};

let fixture: StudioFixture;
let token: string;

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
});

afterAll(async () => {
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

beforeEach(() => {
  jest.mocked(callOllamaJson).mockReset();
  jest.mocked(callOllamaJson).mockResolvedValue(COPY);
});

function draft(extra: { batchId?: string; batchPosition?: number } = {}) {
  return createTestVariation({
    schema: fixture.schema, projectId: fixture.projectA, userId: fixture.memberUserId, status: 'draft', ...extra,
  });
}

function manualBody(project: bigint, headline: string) {
  return {
    project: Number(project), source_mode: 'custom',
    hook: headline, headline, description: headline, cta: 'LEARN_MORE',
  };
}

async function auditEvents(variationId: bigint | string | number) {
  return prisma.$queryRaw<AuditEvent[]>`
    SELECT id::text AS id, action, variation_id::text AS variation_id,
           project_id::text AS project_id, model_digest, before_snapshot
    FROM ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
    WHERE audit_event.variation_id = ${BigInt(variationId)}
    ORDER BY audit_event.id`;
}

/**
 * Clear this tenant's audit history and make the next audit event ID exactly
 * `nextId`, so the following events cross a known digit boundary.
 */
async function resetAuditIds(nextId: bigint) {
  const sequence = `"${fixture.schema}".ad_copy_variation_variationauditevent_id_seq`;
  await prisma.$executeRaw`DELETE FROM ${tenantTable(fixture.schema, AUDIT_TABLE)}`;
  await prisma.$executeRaw`SELECT setval(${sequence}::regclass, ${nextId}, false)`;
}

async function grantOrganizationAdmin() {
  await prisma.$executeRaw`
    INSERT INTO public.core_organizationmembership (
      created_at, updated_at, is_deleted, user_id, organization_id, role, joined_at, is_active
    ) VALUES (now(), now(), false, ${BigInt(fixture.memberUserId)}, ${fixture.organizationId}, 'admin', now(), true)`;
}

async function revokeOrganizationAdmin() {
  await prisma.$executeRaw`DELETE FROM public.core_organizationmembership
    WHERE organization_id = ${fixture.organizationId} AND user_id = ${BigInt(fixture.memberUserId)}`;
}

async function readAuditPage(query: string) {
  const response = await readAudit(studioRequest(`/api/ad_copy_variation/audit/?${query}`, { token }));
  expect(response.status).toBe(200);
  return (await readJson(response)).results as AuditEvent[];
}

async function variationSnapshot(id: bigint) {
  const rows = await prisma.$queryRaw<{ snapshot: Record<string, unknown> }[]>`
    SELECT to_jsonb(v) || jsonb_build_object(
      'id', v.id::text, 'project_id', v.project_id::text,
      'creative_id', v.creative_id::text, 'created_by_id', v.created_by_id::text
    ) AS snapshot
    FROM ${tenantTable(fixture.schema, VARIATION_TABLE)} v WHERE id = ${id}`;
  return rows[0]?.snapshot ?? null;
}
// tests for the audit events
it('records generate audit events with the model digest', async () => {
  const response = await generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
    token, body: { project_id: String(fixture.projectA), source_mode: 'custom', base_copy: COPY },
  }));
  const [row] = (await readJson(response)).results as Array<{ id: number }>;
  expect(await auditEvents(row.id)).toEqual([
    expect.objectContaining({ action: 'generate', model_digest: DIGEST }),
  ]);
});

it('generates variations with a null model digest when digest lookup fails', async () => {
  const fetchMock = jest.mocked(global.fetch);
  const originalFetch = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input, init) => {
    if (input === 'http://ollama.test:11434/api/tags') return new Response(null, { status: 500 });
    return originalFetch(input, init);
  });
  try {
    const response = await generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token, body: { project_id: String(fixture.projectA), source_mode: 'custom', base_copy: COPY },
    }));
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.count_succeeded).toBe(1);
    const [row] = body.results as Array<{ id: number }>;
    expect(await variationSnapshot(BigInt(row.id))).toEqual(expect.objectContaining({ model_digest: null }));
    expect(await auditEvents(row.id)).toEqual([
      expect.objectContaining({ action: 'generate', model_digest: null }),
    ]);
  } finally {
    fetchMock.mockImplementation(originalFetch);
  }
});

it('audits the variation lifecycle and preserves deleted data', async () => {
  const created = await createVariation(studioRequest('/api/ad_copy_variation/variations/', {
    token, body: manualBody(fixture.projectA, 'Manual headline'),
  }));
  const { id, slug } = await readJson(created);
  const variationId = BigInt(id as number);
  expect((await auditEvents(variationId)).map((event) => event.action)).toEqual(['generate']);

  await patchVariation(studioRequest(`/api/ad_copy_variation/variations/${slug}/`, {
    token, method: 'PATCH', body: { headline: 'Edited headline', status: 'reviewed' },
  }), { params: { id: slug as string } });
  expect((await auditEvents(variationId)).filter((event) => event.action !== 'generate')
    .map((event) => event.action).sort()).toEqual(['edit', 'review']);

  const beforeDelete = await variationSnapshot(variationId);
  await deleteVariation(studioRequest(`/api/ad_copy_variation/variations/${slug}/`, {
    token, method: 'DELETE',
  }), { params: { id: slug as string } });
  const deleted = (await auditEvents(variationId)).filter((event) => event.action === 'delete');
  expect(deleted).toHaveLength(1);
  expect(deleted[0].before_snapshot).toEqual(beforeDelete);
});

it('audits bulk review and bulk delete operations', async () => {
  const rows = [await draft(), await draft()];
  const selected_ids = rows.map((row) => Number(row.id));
  await bulkReview(studioRequest('/api/ad_copy_variation/variations/bulk_review/', {
    token, body: { project_id: Number(fixture.projectA), selected_ids },
  }));
  for (const row of rows) {
    expect((await auditEvents(row.id)).map((event) => event.action)).toEqual(['review']);
  }
  await bulkDelete(studioRequest('/api/ad_copy_variation/variations/bulk_delete/', {
    token, body: { project_id: Number(fixture.projectA), selected_ids, status: 'reviewed' },
  }));
  for (const row of rows) {
    expect((await auditEvents(row.id)).map((event) => event.action)).toEqual(['review', 'delete']);
  }
});

it('audits reviewed and deleted variations in a batch', async () => {
  const batchId = randomUUID();
  const selected = await draft({ batchId, batchPosition: 0 });
  const unselected = await draft({ batchId, batchPosition: 1 });
  await reviewBatch(studioRequest('/api/ad_copy_variation/variations/review_batch/', {
    token, body: { project_id: Number(fixture.projectA), batch_id: batchId, selected_ids: [Number(selected.id)] },
  }));
  expect((await auditEvents(selected.id)).map((event) => event.action)).toEqual(['review']);
  expect((await auditEvents(unselected.id)).map((event) => event.action)).toEqual(['delete']);
});

it('records a generate audit event with the digest on regeneration', async () => {
  const created = await createVariation(studioRequest('/api/ad_copy_variation/variations/', {
    token, body: manualBody(fixture.projectA, 'Regen source'),
  }));
  const { id, slug } = await readJson(created);
  const priorIds = new Set((await auditEvents(id as number)).map((event) => event.id));
  await regenerate(studioRequest(`/api/ad_copy_variation/variations/${slug}/regenerate/`, {
    token, body: { mode: 'replace' },
  }), { params: { id: slug as string } });
  const fresh = (await auditEvents(id as number)).filter((event) => !priorIds.has(event.id));
  expect(fresh).toEqual([expect.objectContaining({ action: 'generate', model_digest: DIGEST })]);
});

it('records generate audit events with the digest for more-like-this', async () => {
  const row = await draft({ batchId: randomUUID(), batchPosition: 0 });
  const response = await moreLikeThis(studioRequest(
    `/api/ad_copy_variation/variations/${row.slug}/more_like_this/`, { token, body: { count: 1 } }
  ), { params: { id: row.slug } });
  const [created] = (await readJson(response)).results as Array<{ id: number }>;
  expect(await auditEvents(created.id)).toEqual([
    expect.objectContaining({ action: 'generate', model_digest: DIGEST }),
  ]);
});

it('rolls back the variation mutation when audit insertion fails', async () => {
  const row = await draft();
  const before = await variationSnapshot(row.id);
  const constraint = Prisma.raw(`med512_fail_audit_${row.id}`);
  try {
    await prisma.$executeRaw`
      ALTER TABLE ${tenantTable(fixture.schema, AUDIT_TABLE)} ADD CONSTRAINT ${constraint}
      CHECK (${Prisma.raw(`variation_id <> ${row.id} OR action <> 'edit'`)})`;
    await expect(patchVariation(studioRequest(`/api/ad_copy_variation/variations/${row.slug}/`, {
      token, method: 'PATCH', body: { headline: 'Should roll back' },
    }), { params: { id: row.slug } })).rejects.toThrow();
    expect(await variationSnapshot(row.id)).toEqual(before);
    expect(await auditEvents(row.id)).toEqual([]);
  } finally {
    await prisma.$executeRaw`
      ALTER TABLE ${tenantTable(fixture.schema, AUDIT_TABLE)} DROP CONSTRAINT IF EXISTS ${constraint}`;
  }
});

it('restricts audit access to admins and filters by project and date', async () => {
  expect((await readAudit(studioRequest('/api/ad_copy_variation/audit/'))).status).toBe(401);
  expect((await readAudit(studioRequest('/api/ad_copy_variation/audit/', { token }))).status).toBe(403);
  try {
    await prisma.$executeRaw`
      INSERT INTO public.core_organizationmembership (
        created_at, updated_at, is_deleted, user_id, organization_id, role, joined_at, is_active
      ) VALUES (now(), now(), false, ${BigInt(fixture.memberUserId)}, ${fixture.organizationId}, 'admin', now(), true)`;
    await prisma.$executeRaw`
      INSERT INTO ${tenantTable(fixture.schema, 'core_projectmember')} (
        created_at, updated_at, is_deleted, role, is_active, project_id, user_id
      ) VALUES (now(), now(), false, 'member', true, ${fixture.projectB}, ${BigInt(fixture.memberUserId)})`;
    expect((await readAudit(studioRequest('/api/ad_copy_variation/audit/', { token }))).status).toBe(200);

    const idA = String((await readJson(await createVariation(studioRequest(
      '/api/ad_copy_variation/variations/', { token, body: manualBody(fixture.projectA, 'Audit A') }
    )))).id);
    const idB = String((await readJson(await createVariation(studioRequest(
      '/api/ad_copy_variation/variations/', { token, body: manualBody(fixture.projectB, 'Audit B') }
    )))).id);
    await prisma.$executeRaw`
      UPDATE ${tenantTable(fixture.schema, AUDIT_TABLE)}
      SET occurred_at = '2020-01-15T12:00:00Z' WHERE variation_id = ${BigInt(idB)}`;

    const byProject = await readJson(await readAudit(studioRequest(
      `/api/ad_copy_variation/audit/?project_id=${fixture.projectA}&page_size=100`, { token }
    )));
    const projectRows = byProject.results as AuditEvent[];
    expect(projectRows.map((event) => event.variation_id)).toContain(idA);
    expect(projectRows.map((event) => event.variation_id)).not.toContain(idB);
    expect(projectRows.every((event) => event.project_id === fixture.projectA.toString())).toBe(true);

    const byDate = await readJson(await readAudit(studioRequest(
      '/api/ad_copy_variation/audit/?from=2020-01-15&to=2020-01-15&page_size=100', { token }
    )));
    const dateIds = (byDate.results as AuditEvent[]).map((event) => event.variation_id);
    expect(dateIds).toContain(idB);
    expect(dateIds).not.toContain(idA);
  } finally {
    await prisma.$executeRaw`DELETE FROM public.core_organizationmembership
      WHERE organization_id = ${fixture.organizationId} AND user_id = ${BigInt(fixture.memberUserId)}`;
    await prisma.$executeRaw`DELETE FROM ${tenantTable(fixture.schema, 'core_projectmember')}
      WHERE project_id = ${fixture.projectB} AND user_id = ${BigInt(fixture.memberUserId)}`;
  }
});

describe('audit event ordering across digit boundaries', () => {
  const SAME_TIME = '2021-02-03T04:05:06Z';
  const compareIds = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);

  beforeEach(async () => {
    await grantOrganizationAdmin();
  });

  afterEach(async () => {
    await resetAuditIds(BigInt(1));
    await revokeOrganizationAdmin();
  });

  async function bulkReviewAndDelete(rows: { id: bigint }[]) {
    const selected_ids = rows.map((row) => Number(row.id));
    const reviewed = await bulkReview(studioRequest('/api/ad_copy_variation/variations/bulk_review/', {
      token, body: { project_id: Number(fixture.projectA), selected_ids },
    }));
    expect(reviewed.status).toBe(200);
    const deleted = await bulkDelete(studioRequest('/api/ad_copy_variation/variations/bulk_delete/', {
      token, body: { project_id: Number(fixture.projectA), selected_ids, status: 'reviewed' },
    }));
    expect(deleted.status).toBe(200);
  }

  async function pinSameTimestamp(variationIds: bigint[]) {
    for (const id of variationIds) {
      await prisma.$executeRaw`
        UPDATE ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
        SET occurred_at = ${SAME_TIME}::timestamptz
        WHERE audit_event.variation_id = ${id}`;
    }
  }

  function newestFirst(ids: string[]) {
    return [...ids].sort((a, b) => (BigInt(a) > BigInt(b) ? -1 : BigInt(a) < BigInt(b) ? 1 : 0));
  }

  it.each([BigInt(9), BigInt(99)])('orders bulk review and bulk delete events numerically from audit ID %s', async (boundary) => {
    const rows = [await draft(), await draft()];
    const firstId = boundary;
    await resetAuditIds(firstId);
    await bulkReviewAndDelete(rows);
    await pinSameTimestamp(rows.map((row) => row.id));

    const events = (await Promise.all(rows.map((row) => auditEvents(row.id)))).flat();
    expect(events.map((event) => event.id).sort(compareIds)).toEqual(
      [BigInt(0), BigInt(1), BigInt(2), BigInt(3)].map((offset) => String(firstId + offset))
    );
    for (const row of rows) {
      expect((await auditEvents(row.id)).map((event) => event.action)).toEqual(['review', 'delete']);
    }

    const apiRows = (await readAuditPage(`project_id=${fixture.projectA}&page_size=100`))
      .filter((event) => rows.some((row) => event.variation_id === String(row.id)));
    const expectedIds = newestFirst(events.map((event) => event.id));
    expect(apiRows.map((event) => event.id)).toEqual(expectedIds);
    expect(apiRows.every((event) => typeof event.id === 'string')).toBe(true);
    expect(apiRows.every((event) => typeof event.variation_id === 'string')).toBe(true);
    expect(apiRows.map((event) => event.occurred_at)).toEqual(
      apiRows.map(() => new Date(SAME_TIME).toISOString())
    );
  });

  it.each([
    [BigInt(9), '2022-03-04'],
    [BigInt(99), '2022-03-05'],
  ])('returns newest audit events first across audit ID %s', async (boundary, day) => {
    const row = await draft();
    const firstId = boundary;
    await resetAuditIds(firstId);
    await patchVariation(studioRequest(`/api/ad_copy_variation/variations/${row.slug}/`, {
      token, method: 'PATCH', body: { headline: 'Boundary edit', status: 'reviewed' },
    }), { params: { id: row.slug } });
    await deleteVariation(studioRequest(`/api/ad_copy_variation/variations/${row.slug}/`, {
      token, method: 'DELETE',
    }), { params: { id: row.slug } });
    await prisma.$executeRaw`
      UPDATE ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
      SET occurred_at = ${`${day}T04:05:06Z`}::timestamptz
      WHERE audit_event.variation_id = ${row.id}`;

    const events = await auditEvents(row.id);
    const chronological = events.map((event) => event.id);
    expect(chronological).toEqual([BigInt(0), BigInt(1), BigInt(2)].map((offset) => String(firstId + offset)));
    expect(events.map((event) => event.action)).toEqual(['review', 'edit', 'delete']);

    const query = `project_id=${fixture.projectA}&from=${day}&to=${day}`;
    const all = await readAuditPage(`${query}&page_size=100`);
    expect(all.map((event) => event.id)).toEqual([...chronological].reverse());
    expect(all.map((event) => event.action)).toEqual(['delete', 'edit', 'review']);

    const pages: string[] = [];
    for (let page = 1; page <= 3; page += 1) {
      const pageRows = await readAuditPage(`${query}&page_size=1&page=${page}`);
      pages.push(...pageRows.map((event) => event.id));
    }
    expect(pages).toEqual([...chronological].reverse());
  });

  it('keeps occurred_at ahead of the numeric ID in the audit API', async () => {
    const row = await draft();
    const firstId = BigInt(9);
    await resetAuditIds(firstId);
    await bulkReviewAndDelete([row]);
    const [review, deletion] = await auditEvents(row.id);
    expect([review.id, deletion.id]).toEqual([String(firstId), String(firstId + BigInt(1))]);

    await prisma.$executeRaw`
      UPDATE ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
      SET occurred_at = CASE WHEN audit_event.action = 'review'
        THEN '2023-04-05T04:05:07Z'::timestamptz ELSE '2023-04-05T04:05:06Z'::timestamptz END
      WHERE audit_event.variation_id = ${row.id}`;

    const apiRows = await readAuditPage(
      `project_id=${fixture.projectA}&from=2023-04-05&to=2023-04-05&page_size=100`
    );
    expect(apiRows.map((event) => event.action)).toEqual(['review', 'delete']);
  });
});
