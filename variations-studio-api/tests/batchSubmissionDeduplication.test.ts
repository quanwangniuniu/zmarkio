import { randomUUID } from 'crypto';

import { requireProjectForUser } from '@/lib/projects';
import { getGenerationBatch } from '@/src/domains/generate/batchStore';
import { customMode } from '@/src/domains/generate/modes/custom';
import { runCustomGenerate } from '@/src/domains/generate/orchestrator';
import { ApiError } from '@/src/platform/http';
import { findBatchVariations, insertVariations } from '@/src/repo';

jest.mock('@/lib/projects', () => ({ requireProjectForUser: jest.fn() }));
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: (run: (tx: object) => unknown) => run(mockTx) } }));
jest.mock('@/src/repo', () => ({ lockBatch: jest.fn(), findBatchVariations: jest.fn(), insertVariations: jest.fn() }));

const mockTx = {};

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

function gate() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

async function waitForCompletion(batchId: string, org = tenant, project = projectId) {
  const deadline = Date.now() + 5_000;
  let batch;
  do {
    batch = await getGenerationBatch({ ...org, projectId: project, batchId });
  } while (batch?.state.status === 'running' && Date.now() < deadline);
  expect(batch?.state.status).toBe('completed');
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
  const entered = gate();
  const release = gate();
  lookup.mockImplementationOnce(async () => {
    entered.open();
    await release.wait;
    return [];
  });
  const resolve = jest.spyOn(customMode, 'resolve');
  const first = submit(id, 7);
  await Promise.race([entered.wait, first]);
  expect(lookup).toHaveBeenCalledTimes(1);
  const renamed = { ...tenant, schema: 'renamed_tenant' };
  const retry = submit(id.toUpperCase(), 8, renamed);
  try {
    expect(await getGenerationBatch({ ...tenant, projectId, batchId: id })).toBeUndefined();
    expect(requireProjectForUser).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  } finally {
    release.open();
  }

  expect(await Promise.all([first, retry])).toEqual([{ batch_id: id }, { batch_id: id }]);
  await waitForCompletion(id);
  expect(await submit(id, 8, renamed)).toEqual({ batch_id: id });
  expect(lookup).toHaveBeenCalledTimes(2); // Admission and the pre-insert check.
  expect(resolve).toHaveBeenCalledTimes(1);
  expect(generateCopy).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledWith(tenant.schema, [
    expect.objectContaining({ batchId: id, createdById: BigInt(7) }),
  ], mockTx);
});

it('releases a refused admission before waiters retry with their own source permissions', async () => {
  const id = randomUUID();
  const resolve = customMode.resolve;
  const source = jest.spyOn(customMode, 'resolve').mockImplementation(async ({ userId }) => {
    if (userId === 7) throw new ApiError(404, 'First member source missing');
    throw new ApiError(400, 'Second member input invalid');
  });
  const attempts = await Promise.allSettled([submit(id, 7), submit(id, 8)]);
  expect(attempts).toMatchObject([
    { status: 'rejected', reason: { status: 404, message: 'First member source missing' } },
    { status: 'rejected', reason: { status: 400, message: 'Second member input invalid' } },
  ]);
  expect(await getGenerationBatch({ ...tenant, projectId, batchId: id })).toBeUndefined();
  expect(generateCopy).not.toHaveBeenCalled();

  const entered = gate();
  const release = gate();
  source.mockClear().mockImplementation(resolve).mockImplementationOnce(async () => {
    entered.open();
    await release.wait;
    throw new ApiError(404, 'Private source');
  });
  const first = submit(id, 7);
  await Promise.race([entered.wait, first]);
  const waiting = Promise.allSettled([first, submit(id, 8), submit(id, 9)]);
  release.open();
  const [denied, accepted, retry] = await waiting;
  expect(denied).toMatchObject({ status: 'rejected', reason: { status: 404 } });
  expect(accepted).toEqual({ status: 'fulfilled', value: { batch_id: id } });
  expect(retry).toEqual(accepted);
  await waitForCompletion(id);
  expect(source).toHaveBeenCalledTimes(2);
  const author = source.mock.calls[1][0].userId;
  expect([8, 9]).toContain(author);
  expect(generateCopy).toHaveBeenCalledTimes(1);
  expect(insertVariations).toHaveBeenCalledWith(tenant.schema, [
    expect.objectContaining({ batchId: id, createdById: BigInt(author) }),
  ], mockTx);
});

it('does not merge the same ID across projects or tenants', async () => {
  const id = randomUUID();
  const otherTenant = { schema: 'other_tenant', organizationId: BigInt(4) };
  const scopes = [[tenant, projectId], [tenant, BigInt(13)], [otherTenant, projectId]] as const;
  await Promise.all(scopes.map(async ([org, project]) => {
    await submit(id, 7, org, project);
    await waitForCompletion(id, org, project);
    expect(lookup).toHaveBeenCalledWith(org.schema, project, id, mockTx);
  }));
  expect(lookup).toHaveBeenCalledTimes(6);
  expect(generateCopy).toHaveBeenCalledTimes(3);
  expect(insertVariations).toHaveBeenCalledTimes(3);
});
