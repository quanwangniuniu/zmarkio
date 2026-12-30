import { randomUUID } from 'crypto';
import { setImmediate } from 'node:timers/promises';
import { POST as retry } from '@/app/api/ad_copy_variation/variations/batch/[batch_id]/retry/route';
import { GET as getStatus } from '@/app/api/ad_copy_variation/variations/batch/[batch_id]/status/route';
import { GET as latestBatch } from '@/app/api/ad_copy_variation/variations/latest_batch/route';
import { withStudioRedis } from '@/lib/redis';
import { batchKeys, reserve } from '@/src/domains/generate/batchRedis';
import { registerGenerationBatch, type BatchItem } from '@/src/domains/generate/batchStore';
import type { StudioFixture } from './fixtures';
import { readJson, studioRequest } from './requests';

export function batchStatus(batchId: string, token: string, projectId: bigint) {
  const path = `/api/ad_copy_variation/variations/batch/${batchId}/status/?project_id=${projectId}`;
  return getStatus(studioRequest(path, { token }), { params: { batch_id: batchId } });
}

export function retryBatch(batchId: string, token: string, body: Record<string, unknown>) {
  const path = `/api/ad_copy_variation/variations/batch/${batchId}/retry/`;
  return retry(studioRequest(path, { token, body }), { params: { batch_id: batchId } });
}

export async function interruptBatch(
  fixture: StudioFixture, token: string, request: Parameters<typeof registerGenerationBatch>[2],
  items: (BatchItem | null)[],
) {
  const { schema, organizationId, projectA: projectId } = fixture;
  const batchId = randomUUID();
  const key = { schema, organizationId, projectId, batchId, platform: 'meta', count: items.length };
  const claim = randomUUID();
  expect(await reserve(key, claim)).toBe('reserved');
  const owner = await registerGenerationBatch(key, claim, request);
  try {
    await Promise.all(items.map((item, index) => item && owner.record(index, item)));
  } finally {
    owner.stop();
  }
  // Simulate lease expiry with a shorter remaining window than a fresh takeover.
  const { data, lease } = batchKeys(key);
  await withStudioRedis(client => client.multi().del(lease).pExpire(data, 60_000).exec());
  const status = async () => readJson(await batchStatus(batchId, token, projectId));
  const before = await status();
  expect(before).toMatchObject({ status: 'interrupted', items });
  const resume = (overrides: Record<string, unknown> = {}) => retryBatch(batchId, token, {
    project_id: String(projectId), retry_until: before.retry_until, ...overrides,
  });
  return { batchId, data, before, status, resume };
}

export async function readLatestBatch(token: string, projectId: bigint) {
  const path = `/api/ad_copy_variation/variations/latest_batch/?project_id=${projectId}`;
  const response = await latestBatch(studioRequest(path, { token }));
  expect(response.status).toBe(200);
  return readJson(response);
}

export async function expectBatchReceipt(response: Response, id?: string) {
  expect(response.status).toBe(202);
  const accepted = await readJson(response);
  expect(accepted).toEqual({ batch_id: id ?? expect.any(String) });
  return accepted;
}

export async function finishedBatch(
  response: Response, token: string, projectId: bigint, expected = ['completed', 'failed'],
) {
  const accepted = await expectBatchReceipt(response);
  const deadline = Date.now() + 10_000;
  do {
    const status = await batchStatus(String(accepted.batch_id), token, projectId);
    expect(status.status).toBe(200);
    const body = await readJson(status);
    expect(body.batch_id).toBe(accepted.batch_id);
    if (body.status !== 'running') {
      expect(expected).toContain(body.status);
      return body;
    }
    await setImmediate();
  } while (Date.now() < deadline);
  throw new Error(`Batch ${accepted.batch_id} did not finish`);
}
