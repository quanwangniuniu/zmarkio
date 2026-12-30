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

import { findBatchVariations } from '@/lib/variationStore';

import { createTestVariation, setupStudioFixture, teardownStudioFixture, type StudioFixture } from './support/fixtures';
import { finishedBatch, interruptBatch } from './support/generation';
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
  actor_id: string | null; request_route: string;
  model_digest: string | null; before_snapshot: Record<string, unknown> | null;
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
           project_id::text AS project_id, actor_id::text AS actor_id, request_route,
           model_digest, before_snapshot
    FROM ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
    WHERE audit_event.variation_id = ${BigInt(variationId)}
    ORDER BY audit_event.id`;
}

async function hasAuditEventsForBatch(batchId: string) {
  const [row] = await prisma.$queryRaw<{ present: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM ${tenantTable(fixture.schema, AUDIT_TABLE)}
      WHERE batch_id = ${batchId}::uuid
    ) AS present`;
  return row.present;
}

function generateCustom(extra: Record<string, unknown> = {}) {
  return generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
    token, body: { project_id: String(fixture.projectA), source_mode: 'custom', base_copy: COPY, ...extra },
  }));
}

async function generateAndFinish(extra: Record<string, unknown> = {}) {
  const response = await generateCustom(extra);
  const body = await finishedBatch(response, token, fixture.projectA, ['completed']);
  if (extra.batch_id) expect(body.batch_id).toBe(extra.batch_id);
  return body;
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
  const body = await generateAndFinish();
  const [row] = body.results as Array<{ id: number }>;
  expect(await variationSnapshot(BigInt(row.id))).toEqual(expect.objectContaining({ model_digest: DIGEST }));
  expect(await auditEvents(row.id)).toEqual([
    expect.objectContaining({
      action: 'generate', model_digest: DIGEST,
      actor_id: String(fixture.memberUserId),
      request_route: '/api/ad_copy_variation/variations/generate/',
    }),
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
    const body = await generateAndFinish();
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

it('does not duplicate saved variations or audit events when a completed batch is retried', async () => {
  const batchId = randomUUID();
  const body = await generateAndFinish({ batch_id: batchId });
  const [row] = body.results as Array<{ id: number }>;
  const firstEvents = await auditEvents(row.id);
  expect(firstEvents).toHaveLength(1);

  const replay = await generateCustom({ batch_id: batchId });
  expect(await finishedBatch(replay, token, fixture.projectA)).toMatchObject({
    batch_id: batchId, status: 'completed',
  });
  expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(1);
  expect(await auditEvents(row.id)).toEqual(firstEvents);
});

it('records the original requester on resumed generation without duplicating audit events', async () => {
  const { batchId, resume } = await interruptBatch(fixture, token, {
    userId: fixture.memberUserId, source_mode: 'custom', instruction: '', base_copy: COPY,
  }, [null]);
  const done = await finishedBatch(await resume(), token, fixture.projectA);
  const rows = await findBatchVariations(fixture.schema, fixture.projectA, batchId);
  expect(done).toMatchObject({ batch_id: batchId, status: 'completed', count_succeeded: 1 });
  expect(rows).toHaveLength(1);
  const events = await auditEvents(rows[0].id);
  expect(events).toEqual([
    expect.objectContaining({
      action: 'generate', model_digest: DIGEST,
      actor_id: String(fixture.memberUserId),
      request_route: '/api/ad_copy_variation/variations/batch/[batch_id]/retry/',
    }),
  ]);

  expect(await finishedBatch(await resume(), token, fixture.projectA)).toMatchObject({
    batch_id: batchId, status: 'completed',
  });
  expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(1);
  expect(await auditEvents(rows[0].id)).toEqual(events);
});

it('rolls back generated variations when audit insertion fails', async () => {
  const batchId = randomUUID();
  const constraint = Prisma.raw(`med512_fail_generate_${batchId.replace(/-/g, '')}`);
  try {
    await prisma.$executeRaw`
      ALTER TABLE ${tenantTable(fixture.schema, AUDIT_TABLE)} ADD CONSTRAINT ${constraint}
      CHECK (${Prisma.raw(`batch_id IS DISTINCT FROM '${batchId}'::uuid OR action <> 'generate'`)})`;
    const failed = await finishedBatch(await generateCustom({ batch_id: batchId }), token, fixture.projectA, ['failed']);
    expect(failed).toMatchObject({ batch_id: batchId, status: 'failed', results: [] });
    expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(0);
    expect(await hasAuditEventsForBatch(batchId)).toBe(false);
  } finally {
    await prisma.$executeRaw`
      ALTER TABLE ${tenantTable(fixture.schema, AUDIT_TABLE)} DROP CONSTRAINT IF EXISTS ${constraint}`;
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

    for (const [query, page, page_size] of [
      ['page=1.5&page_size=7', 1, 7],
      ['page=Infinity&page_size=1.5', 1, 20],
      ['page=2&page_size=Infinity', 2, 20],
      ['page=9007199254740992&page_size=9007199254740992', 1, 20],
      ['page=-1&page_size=200', 1, 100],
      ['page_size=0', 1, 1],
    ] as const) {
      const response = await readAudit(studioRequest(`/api/ad_copy_variation/audit/?${query}`, { token }));
      expect(await readJson(response)).toMatchObject({ page, page_size });
    }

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

it('orders same-timestamp audit events by numeric id', async () => {
  const sequence = `"${fixture.schema}".ad_copy_variation_variationauditevent_id_seq`;
  await prisma.$executeRaw`
    INSERT INTO public.core_organizationmembership (
      created_at, updated_at, is_deleted, user_id, organization_id, role, joined_at, is_active
    ) VALUES (now(), now(), false, ${BigInt(fixture.memberUserId)}, ${fixture.organizationId}, 'admin', now(), true)`;
  try {
    await prisma.$executeRaw`DELETE FROM ${tenantTable(fixture.schema, AUDIT_TABLE)}`;
    await prisma.$executeRaw`SELECT setval(${sequence}::regclass, ${BigInt(9)}, false)`;

    const row = await draft();
    const selected_ids = [Number(row.id)];
    await bulkReview(studioRequest('/api/ad_copy_variation/variations/bulk_review/', {
      token, body: { project_id: Number(fixture.projectA), selected_ids },
    }));
    await bulkDelete(studioRequest('/api/ad_copy_variation/variations/bulk_delete/', {
      token, body: { project_id: Number(fixture.projectA), selected_ids, status: 'reviewed' },
    }));
    await prisma.$executeRaw`
      UPDATE ${tenantTable(fixture.schema, AUDIT_TABLE)} AS audit_event
      SET occurred_at = '2021-02-03T04:05:06Z'::timestamptz
      WHERE audit_event.variation_id = ${row.id}`;

    const response = await readAudit(studioRequest(
      `/api/ad_copy_variation/audit/?project_id=${fixture.projectA}&page_size=100`, { token }
    ));
    expect(response.status).toBe(200);
    const events = ((await readJson(response)).results as AuditEvent[])
      .filter((event) => event.variation_id === String(row.id));
    expect(events.map((event) => event.action)).toEqual(['delete', 'review']);
    expect(events.map((event) => event.id)).toEqual(['10', '9']);
  } finally {
    await prisma.$executeRaw`DELETE FROM public.core_organizationmembership
      WHERE organization_id = ${fixture.organizationId} AND user_id = ${BigInt(fixture.memberUserId)}`;
  }
});

describe('organization role audit access', () => {
  const name = randomUUID();
  const roles = () => tenantTable(fixture.schema, 'core_role');
  const teams = () => tenantTable(fixture.schema, 'core_team');
  const grants = () => tenantTable(fixture.schema, 'access_control_userrole');
  let roleId: bigint;
  let teamId: bigint;

  beforeAll(async () => {
    const [role] = await prisma.$queryRaw<{ id: bigint }[]>`
      INSERT INTO ${roles()} (created_at, updated_at, is_deleted, organization_id, name, level)
      VALUES (now(), now(), false, ${fixture.organizationId}, ${name}, 2) RETURNING id`;
    roleId = role.id;
    const [team] = await prisma.$queryRaw<{ id: bigint }[]>`
      INSERT INTO ${teams()} (created_at, updated_at, is_deleted, organization_id, name, is_parent)
      VALUES (now(), now(), false, ${fixture.organizationId}, ${name}, false) RETURNING id`;
    teamId = team.id;
  });

  afterAll(async () => {
    await prisma.$executeRaw`DELETE FROM ${teams()} WHERE id = ${teamId}`;
    await prisma.$executeRaw`DELETE FROM ${roles()} WHERE id = ${roleId}`;
  });

  it.each([
    ['active', 200], ['expired', 403], ['future', 403], ['deleted grant', 403],
    ['team', 403], ['deleted role', 403],
  ] as const)('checks %s level-2 access', async (state, status) => {
    try {
      if (state === 'deleted role') {
        await prisma.$executeRaw`UPDATE ${roles()} SET is_deleted = true WHERE id = ${roleId}`;
      }
      await prisma.$executeRaw`
        INSERT INTO ${grants()} (created_at, updated_at, is_deleted, user_id, role_id, team_id, valid_from, valid_to)
        VALUES (now(), now(), ${state === 'deleted grant'}, ${BigInt(fixture.memberUserId)}, ${roleId},
          ${state === 'team' ? teamId : null},
          now() + CASE WHEN ${state === 'future'} THEN interval '1 day' ELSE interval '-2 days' END,
          CASE WHEN ${state === 'expired'} THEN now() - interval '1 day' END)`;
      expect((await readAudit(studioRequest('/api/ad_copy_variation/audit/', { token }))).status).toBe(status);
    } finally {
      await prisma.$executeRaw`DELETE FROM ${grants()} WHERE role_id = ${roleId}`;
      await prisma.$executeRaw`UPDATE ${roles()} SET is_deleted = false WHERE id = ${roleId}`;
    }
  });
});
