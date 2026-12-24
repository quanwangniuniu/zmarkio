import { setImmediate } from 'node:timers/promises';
import { GET as getStatus } from '@/app/api/ad_copy_variation/variations/batch/[batch_id]/status/route';
import { GET as latestBatch } from '@/app/api/ad_copy_variation/variations/latest_batch/route';
import { readJson, studioRequest } from './requests';

export function batchStatus(batchId: string, token: string, projectId: bigint) {
  const path = `/api/ad_copy_variation/variations/batch/${batchId}/status/?project_id=${projectId}`;
  return getStatus(studioRequest(path, { token }), { params: { batch_id: batchId } });
}

export async function readLatestBatch(token: string, projectId: bigint) {
  const path = `/api/ad_copy_variation/variations/latest_batch/?project_id=${projectId}`;
  const response = await latestBatch(studioRequest(path, { token }));
  expect(response.status).toBe(200);
  return readJson(response);
}

export async function finishedBatch(response: Response, token: string, projectId: bigint) {
  expect(response.status).toBe(202);
  const accepted = await readJson(response);
  expect(accepted).toEqual({ batch_id: expect.any(String) });
  const deadline = Date.now() + 10_000;
  do {
    const status = await batchStatus(String(accepted.batch_id), token, projectId);
    expect(status.status).toBe(200);
    const body = await readJson(status);
    expect(body.batch_id).toBe(accepted.batch_id);
    if (body.status !== 'running') {
      expect(['completed', 'failed']).toContain(body.status);
      return body;
    }
    await setImmediate();
  } while (Date.now() < deadline);
  throw new Error(`Batch ${accepted.batch_id} did not finish`);
}
