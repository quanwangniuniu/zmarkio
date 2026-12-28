import { randomUUID } from 'crypto';
import { tenantTable } from '@/lib/tenant';
import { VARIATION_TABLE } from '@/src/repo';
import { GET as getBatch } from '@/app/api/ad_copy_variation/batches/[batch_id]/route';
import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { prisma } from '@/lib/prisma';

import {
  createTestVariation,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
  type TestVariation,
} from './support/fixtures';
import { batchStatus, readLatestBatch } from './support/generation';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

type BatchDetailResponse = {
  batch_id: string;
  count: number;
  results: {
    id: number;
    batch_id: string | null;
    batch_position: number | null;
  }[];
};

let fixture: StudioFixture;
let token: string;
let batchId: string;
let positionTwo: TestVariation;
let positionZero: TestVariation;
let positionOne: TestVariation;
let deletedVariation: TestVariation;

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
  batchId = randomUUID();

  // Intentionally create the records out of position order.
  positionTwo = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    batchId,
    batchPosition: 2,
  });

  positionZero = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    batchId,
    batchPosition: 0,
  });

  positionOne = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'reviewed',
    batchId,
    batchPosition: 1,
  });

  deletedVariation = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    batchId,
    batchPosition: 3,
  });

  await prisma.$executeRaw`
    UPDATE ${tenantTable(fixture.schema, VARIATION_TABLE)}
    SET is_deleted = true
    WHERE id = ${deletedVariation.id}
  `;
});

afterAll(async () => {
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

function getBatchRequest(
  projectId: string,
  requestedBatchId = batchId
) {
  return getBatch(
    studioRequest(
      `/api/ad_copy_variation/batches/${requestedBatchId}?project_id=${projectId}`,
      { token }
    ),
    { params: { batch_id: requestedBatchId } }
  );
}

describe('generation status', () => {
  function retry(id: string, projectId = fixture.projectA) {
    return generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token, body: { project_id: String(projectId), batch_id: id, source_mode: 'existing' },
    }));
  }

  it('requires authentication, project membership and a valid batch ID', async () => {
    expect((await batchStatus(batchId, '', fixture.projectA)).status).toBe(401);
    expect((await batchStatus(batchId, token, fixture.projectB)).status).toBe(403);
    expect((await batchStatus('not-a-uuid', token, fixture.projectA)).status).toBe(400);
    expect((await batchStatus(randomUUID(), token, fixture.projectA)).status).toBe(404);
  });

  it('returns current drafts without reconstructing missing statistics for a historical batch', async () => {
    // No creative_id: only a known batch can succeed without resolving the source again.
    expect((await retry(batchId, fixture.projectB)).status).toBe(403);
    const accepted = await retry(batchId.toUpperCase());
    expect(accepted.status).toBe(202);
    expect(await readJson(accepted)).toEqual({ batch_id: batchId });
    const response = await batchStatus(batchId.toUpperCase(), token, fixture.projectA);
    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      batch_id: batchId, status: 'completed', count_requested: null, count_completed: null, count_succeeded: null,
      count_failed: null, failed_indices: null,
      results: [positionZero, positionOne, positionTwo].map(row => ({ id: Number(row.id) })),
    });
  });

  it('preserves soft-deleted rows in latest but hides them in generation status', async () => {
    expect(await readLatestBatch(token, fixture.projectA)).toMatchObject({
      batch_id: batchId, count: 4,
      results: [positionZero, positionOne, positionTwo, deletedVariation].map(row => ({ id: Number(row.id) })),
    });
    const id = randomUUID();
    const row = await createTestVariation({
      schema: fixture.schema, projectId: fixture.projectA,
      userId: fixture.memberUserId, status: 'draft', batchId: id,
    });
    await prisma.$executeRaw`
      UPDATE ${tenantTable(fixture.schema, VARIATION_TABLE)} SET is_deleted = true WHERE id = ${row.id}
    `;

    const accepted = await retry(id);
    expect(accepted.status).toBe(202);
    expect(await readJson(accepted)).toEqual({ batch_id: id });
    const status = await batchStatus(id, token, fixture.projectA);
    expect(status.status).toBe(200);
    expect(await readLatestBatch(token, fixture.projectA)).toMatchObject({ batch_id: id, count: 1, results: [{ id: Number(row.id) }] });
    expect(await readJson(status)).toMatchObject({
      batch_id: id, status: 'completed', platform: 'meta', results: [],
      count_requested: null, count_completed: null, count_succeeded: null, count_failed: null, failed_indices: null,
    });
  });
});

describe('batch detail', () => {
  it('returns only the requested batch, ordered by batch_position', async () => {
    const response = await getBatchRequest(String(fixture.projectA));
    expect(response.status).toBe(200);

    const body = (await readJson(response)) as BatchDetailResponse;

    expect(body.batch_id).toBe(batchId);
    expect(body.count).toBe(4);
    expect(body.results.map((row) => row.batch_position)).toEqual([0, 1, 2, 3]);
    expect(body.results.map((row) => row.id)).toEqual([
      Number(positionZero.id),
      Number(positionOne.id),
      Number(positionTwo.id),
      Number(deletedVariation.id),
    ]);
    expect(body.results.every((row) => row.batch_id === batchId)).toBe(true);
  });

  it('denies access to a project the user is not a member of', async () => {
    const response = await getBatchRequest(String(fixture.projectB));

    expect(response.status).toBe(403);
  });

  it('does not return a batch belonging to another project', async () => {
    const projectBBatchId = randomUUID();

    await createTestVariation({
      schema: fixture.schema,
      projectId: fixture.projectB,
      userId: fixture.memberUserId,
      status: 'draft',
      batchId: projectBBatchId,
      batchPosition: 0,
    });

    const response = await getBatchRequest(
      String(fixture.projectA),
      projectBBatchId
    );

    expect(response.status).toBe(200);

    const body = (await readJson(response)) as BatchDetailResponse;
    expect(body.count).toBe(0);
    expect(body.results).toHaveLength(0);
  });

  it('rejects an invalid batch UUID', async () => {
    const response = await getBatchRequest(
      String(fixture.projectA),
      'not-a-uuid'
    );

    expect(response.status).toBe(400);
  });

  it('rejects a missing project_id', async () => {
    const response = await getBatch(
      studioRequest(`/api/ad_copy_variation/batches/${batchId}`, { token }),
      { params: { batch_id: batchId } }
    );

    expect(response.status).toBe(400);
  });
});
