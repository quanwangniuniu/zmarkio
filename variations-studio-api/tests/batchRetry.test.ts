import { randomUUID } from 'crypto';
import { setImmediate } from 'node:timers/promises';

import { requireProjectForUser } from '@/lib/projects';
import { getGenerationBatch } from '@/src/domains/generate/batchStore';
import { customMode } from '@/src/domains/generate/modes/custom';
import { runCustomGenerate } from '@/src/domains/generate/orchestrator';
import { ApiError } from '@/src/platform/http';
import { findBatchVariations, insertVariations, type VariationRow } from '@/src/repo';

jest.mock('@/lib/projects', () => ({ requireProjectForUser: jest.fn() }));
jest.mock('@/src/repo', () => ({ findBatchVariations: jest.fn(), insertVariations: jest.fn() }));

const tenant = { schema: 'test_tenant', organizationId: BigInt(3) };
const projectId = BigInt(12);
const lookup = jest.mocked(findBatchVariations);
const generateCopy = jest.fn(async () => ({
  hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'SHOP_NOW',
}));

function submit(batchId: string, userId: number, org = tenant, project = projectId) {
  return runCustomGenerate({
    ...org, userId,
    body: { project_id: String(project), batch_id: batchId, source_mode: 'custom' },
    generator: { modelName: 'test-model', generateCopy, getErrorMessage: () => null },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireProjectForUser).mockImplementation(async (_schema, _userId, id) =>
    ({ ok: true, projectId: BigInt(id!) }));
  lookup.mockResolvedValue([]);
  jest.mocked(insertVariations).mockResolvedValue([]);
});

afterEach(() => { jest.restoreAllMocks(); });

it('shares a paused lookup and the accepted batch across members even after an organization rename', async () => {
  const id = randomUUID();
  let release!: (rows: VariationRow[]) => void;
  lookup.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const resolve = jest.spyOn(customMode, 'resolve');
  const first = submit(id, 7);
  await setImmediate();
  expect(lookup).toHaveBeenCalledTimes(1);
  const renamed = { ...tenant, schema: 'renamed_tenant' };
  const retry = submit(id.toUpperCase(), 8, renamed);
  await setImmediate();
  expect(requireProjectForUser).toHaveBeenCalledTimes(2);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(resolve).not.toHaveBeenCalled();
  expect(getGenerationBatch({ organizationId: tenant.organizationId, projectId, batchId: id })).toBeUndefined();

  release([]);
  expect(await Promise.all([first, retry])).toEqual([{ batch_id: id }, { batch_id: id }]);
  await setImmediate();
  expect(await submit(id, 8, renamed)).toEqual({ batch_id: id });
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(generateCopy).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledWith(tenant.schema, [
    expect.objectContaining({ batchId: id, createdById: BigInt(7) }),
  ]);
});

it('releases a refused admission before waiters retry with their own source permissions', async () => {
  const id = randomUUID();
  const source = jest.spyOn(customMode, 'resolve')
    .mockRejectedValueOnce(new ApiError(404, 'First member source missing'))
    .mockRejectedValueOnce(new ApiError(400, 'Second member input invalid'));
  const attempts = await Promise.allSettled([submit(id, 7), submit(id, 8)]);
  expect(attempts).toMatchObject([
    { status: 'rejected', reason: { status: 404, message: 'First member source missing' } },
    { status: 'rejected', reason: { status: 400, message: 'Second member input invalid' } },
  ]);
  expect(getGenerationBatch({ organizationId: tenant.organizationId, projectId, batchId: id })).toBeUndefined();
  expect(generateCopy).not.toHaveBeenCalled();

  source.mockRejectedValueOnce(new ApiError(404, 'Private source'));
  const [denied, accepted, retry] = await Promise.allSettled([submit(id, 7), submit(id, 8), submit(id, 9)]);
  expect(denied).toMatchObject({ status: 'rejected', reason: { status: 404 } });
  expect(accepted).toEqual({ status: 'fulfilled', value: { batch_id: id } });
  expect(retry).toEqual(accepted);
  await setImmediate();
  expect(source.mock.calls.map(([ctx]) => ctx.userId)).toEqual([7, 8, 7, 8]);
  expect(generateCopy).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledWith(tenant.schema, [
    expect.objectContaining({ batchId: id, createdById: BigInt(8) }),
  ]);
});

it('does not merge the same ID across projects or tenants', async () => {
  const id = randomUUID();
  const otherTenant = { schema: 'other_tenant', organizationId: BigInt(4) };
  await Promise.all([submit(id, 7), submit(id, 7, tenant, BigInt(13)), submit(id, 7, otherTenant)]);
  await setImmediate();
  expect(lookup.mock.calls).toEqual([
    [tenant.schema, projectId, id], [tenant.schema, BigInt(13), id], [otherTenant.schema, projectId, id],
  ]);
  expect(generateCopy).toHaveBeenCalledTimes(3);
  expect(insertVariations).toHaveBeenCalledTimes(3);
});
