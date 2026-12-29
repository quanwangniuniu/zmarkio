import { randomUUID } from 'crypto';

import { withStudioRedis } from '@/lib/redis';
import * as store from '@/src/domains/generate/batchRedis';
import { getGenerationBatch, getLatestGenerationBatch, registerGenerationBatch, takeOverInterruptedBatch } from '@/src/domains/generate/batchStore';
import { findBatchVariations, insertVariations, type VariationRow } from '@/src/repo';

jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: (run: (tx: object) => unknown) => run({}) } }));
jest.mock('@/src/repo', () => ({
  lockBatch: jest.fn(), findBatchVariations: jest.fn(async () => []), insertVariations: jest.fn(),
}));

const input = {
  schema: 'tenant', organizationId: BigInt('9007199254740993'), projectId: BigInt(1),
  platform: 'meta', count: 3, batchId: 'aabbccdd-1111-4222-8333-444455556666',
};
const preview = { status: 'preview', fields: { headline: 'First draft' } } as const;
const success = { count_succeeded: 3, count_failed: 0, failed_indices: [] };
const request = { userId: 7, source_mode: 'custom', instruction: 'Focus on value' };

const owners: Awaited<ReturnType<typeof registerGenerationBatch>>[] = [];
async function start(key = input, token = randomUUID()) {
  expect(await store.reserve(key, token)).toBe('reserved');
  const owner = await registerGenerationBatch(key, token, request);
  owners.push(owner);
  return owner;
}

beforeEach(() => { input.projectId += BigInt(2); });
afterEach(() => {
  for (const owner of owners.splice(0)) owner.stop();
  jest.clearAllMocks();
});

it('shares a registration across connections and UUID casing, excluding expired admissions', async () => {
  const key = store.batchKeys(input);
  const stale = randomUUID();
  expect(await store.reserve(input, stale)).toBe('reserved');
  expect(await getLatestGenerationBatch(input)).toBeUndefined();
  const other = await withStudioRedis(client => client.duplicate().connect());
  try {
    await other.pExpire(key.admission, 0);
    const current = randomUUID();
    expect(await store.reserve(input, current)).toBe('reserved');
    await store.release(input, stale);
    await expect(registerGenerationBatch(input, stale, request)).rejects.toMatchObject({ status: 503 });
    const owner = await registerGenerationBatch(input, current, request);
    owners.push(owner);
    expect(await other.get(key.lease)).toBe(current);
    const retry = { ...input, batchId: input.batchId.toUpperCase() };
    expect(await store.reserve(retry, stale)).toBe('known');
    expect(await getGenerationBatch(retry)).toEqual({
      ...input, state: { status: 'running', items: [null, null, null] },
    });
    await owner.finish(success);
  } finally {
    other.destroy();
  }
});

it('keeps the same UUID independent across tenants and projects, including large IDs', async () => {
  const otherTenant = { ...input, organizationId: input.organizationId - BigInt(1) };
  const otherProject = { ...input, projectId: input.projectId + BigInt(1) };
  const owner = await start();
  expect(await getGenerationBatch(otherTenant)).toBeUndefined();
  expect(await getGenerationBatch(otherProject)).toBeUndefined();
  const second = await start(otherTenant);
  const third = await start(otherProject);
  await owner.fail('Save failed');
  await second.finish(success);
  for (const [key, expected] of [[input, 'failed'], [otherTenant, 'completed'], [otherProject, 'running']] as const) {
    expect((await getGenerationBatch(key))?.state.status).toBe(expected);
    expect((await getLatestGenerationBatch(key))?.state.status).toBe(expected);
  }
  await third.finish(success);
});

it('orders by acceptance rather than UUID and skips expired members', async () => {
  const latest = () => getLatestGenerationBatch(input);
  const first = await start();
  const other = { ...input, batchId: '11111111-2222-3333-4444-555555555555' };
  const second = await start(other);
  expect((await latest())?.batchId).toBe(other.batchId);
  await second.fail('No drafts');
  expect((await latest())?.batchId).toBe(other.batchId);
  await withStudioRedis(client => client.pExpire(store.batchKeys(other).data, 0));
  expect((await latest())?.batchId).toBe(input.batchId);
  await first.finish(success);
  await withStudioRedis(client => client.pExpire(store.batchKeys(input).data, 0));
  expect(await latest()).toBeUndefined();
  expect(await withStudioRedis(client => client.zCard(store.batchKeys(input).latest))).toBe(0);
});

it('prunes expired older IDs on admission while a newer batch stays live', async () => {
  const first = await start();
  await first.finish(success);
  await start({ ...input, batchId: randomUUID() });
  const { data, latest } = store.batchKeys(input);
  await withStudioRedis(client => client.pExpire(data, 0));
  await start({ ...input, batchId: randomUUID() });
  expect(await withStudioRedis(client => client.zCard(latest))).toBe(2);
});

it('keeps original positions and releases request and preview data after partial success', async () => {
  const owner = await start();
  const violations = [{ field: 'headline', rule: 'max_chars' as const, limit: 30, actual: 31 }];
  const failure = { status: 'failed' as const, violations };
  await Promise.all([owner.record(2, preview), owner.record(1, failure)]);
  await owner.record(1, preview);
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'running', items: [null, failure, preview] });
  await owner.record(0, preview);
  expect((await getGenerationBatch(input))?.state.status).toBe('running');

  const result = {
    count_succeeded: 2, count_failed: 1, failed_indices: [1], field_failures: [{ index: 1, violations }],
  };
  const response = { ...result, results: [{ fields: preview.fields }] };
  await owner.finish(response);
  await expect(owner.record(1, preview)).rejects.toBeInstanceOf(store.BatchUnavailable);
  await owner.fail('Late error');
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'completed', ...result });
  const raw = await store.snapshot(input);
  expect(raw?.fields.request).toBeUndefined();
  expect(JSON.stringify(raw)).not.toContain(preview.fields.headline);
});

it('clears previews on a fatal error and ignores late results', async () => {
  const owner = await start();
  await owner.record(0, preview);
  await owner.fail('Save failed');
  await expect(owner.record(2, preview)).rejects.toBeInstanceOf(store.BatchUnavailable);
  await owner.finish(success);
  expect((await getGenerationBatch(input))?.state).toEqual({
    status: 'failed', count_succeeded: 0, count_failed: 3, failed_indices: [0, 1, 2], error: 'Save failed',
  });
});

it('renews the lease and recovery keys on heartbeat and isolates a reused ID from stale callbacks', async () => {
  const { data, lease, latest } = store.batchKeys(input);
  const expectTtl = (actual: number, expected: number) => {
    expect(actual).toBeGreaterThanOrEqual(expected - 2_000);
    expect(actual).toBeLessThanOrEqual(expected);
  };
  const intervals = jest.spyOn(globalThis, 'setInterval');
  const cancellations = jest.spyOn(globalThis, 'clearInterval');
  let owner;
  try {
    owner = await start();
    const index = intervals.mock.calls.findIndex(([, delay]) => delay === 10_000);
    expect(index).toBeGreaterThanOrEqual(0);
    const [heartbeat] = intervals.mock.calls[index];

    // Run the scheduled callback without advancing the clock used by the Redis connection.
    await withStudioRedis(client => client.multi()
      .pExpire(lease, 5_000).pExpire(data, 5_000).pExpire(latest, 5_000).exec());
    await heartbeat();
    expect(cancellations).not.toHaveBeenCalledWith(intervals.mock.results[index].value);
    const [leaseTtl, dataTtl, latestTtl] = await withStudioRedis(client => client.multi()
      .pTTL(lease).pTTL(data).pTTL(latest).execTyped());
    expectTtl(leaseTtl, 30_000);
    expectTtl(dataTtl, 630_000);
    expectTtl(latestTtl, 630_000);
  } finally {
    cancellations.mockRestore();
    intervals.mockRestore();
  }

  await owner.finish(success);
  expect(await withStudioRedis(client => client.exists(lease))).toBe(0);
  expectTtl(await withStudioRedis(client => client.pTTL(data)), 600_000);
  expect((await getGenerationBatch(input))?.state.status).toBe('completed');
  await withStudioRedis(client => client.pExpire(data, 0));
  expect(await getGenerationBatch(input)).toBeUndefined();

  const next = await start();
  await expect(owner.record(0, preview)).rejects.toBeInstanceOf(store.BatchUnavailable);
  await owner.fail('Obsolete');
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'running', items: [null, null, null] });
  await next.finish(success);
});

it('keeps confirmed previews after lease loss without extending the recovery window', async () => {
  const token = randomUUID();
  const owner = await start(input, token);
  await owner.record(2, preview);
  const { data, lease } = store.batchKeys(input);
  const until = await withStudioRedis(client => client.pExpireTime(data));
  await withStudioRedis(client => client.del(lease));
  expect(await store.renew(input, token)).toBe(false);
  const interrupted = await getLatestGenerationBatch(input);
  expect(interrupted).toMatchObject({
    userId: 7, retryUntil: until, state: { status: 'interrupted', items: [null, null, preview] },
  });
  await expect(owner.save([])).rejects.toBeInstanceOf(store.BatchUnavailable);
  expect(insertVariations).not.toHaveBeenCalled();
  await owner.fail('Stale failure');
  expect(await getGenerationBatch(input)).toEqual(interrupted);
  await withStudioRedis(client => client.del(data));
  expect(await getGenerationBatch(input)).toBeUndefined();
});

it('reconciles a committed row before reporting an interruption, even with no batch position', async () => {
  const owner = await start();
  await withStudioRedis(client => client.del(store.batchKeys(input).lease));
  jest.mocked(findBatchVariations).mockResolvedValueOnce([{ batchPosition: null } as VariationRow]);
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'stored' });
  await owner.fail('Not a rollback');
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'stored' });
});

it('grants a single takeover without losing successful previews or changing acceptance order', async () => {
  const original = await start();
  await original.record(2, preview);
  await original.record(0, { status: 'failed', error: 'busy' });
  const newer = { ...input, batchId: randomUUID() };
  await start(newer);
  const { data, lease } = store.batchKeys(input);
  await withStudioRedis(client => client.pExpire(data, 5000));
  await withStudioRedis(client => client.del(lease));
  const until = (await getGenerationBatch(input))!.retryUntil!;
  const resume = () => takeOverInterruptedBatch(input, 7, until);
  await expect(takeOverInterruptedBatch(input, 8, until)).rejects.toMatchObject({ status: 403 });
  const [a, b] = await Promise.all([resume(), resume()]);
  if (a) owners.push(a);
  if (b) owners.push(b);
  expect([a, b].filter(Boolean)).toHaveLength(1);
  await expect(original.check()).rejects.toBeInstanceOf(store.BatchUnavailable);
  expect((await getGenerationBatch(input))?.state).toEqual({ status: 'running', items: [null, null, preview] });
  expect((await getLatestGenerationBatch(input))?.batchId).toBe(newer.batchId);
  await withStudioRedis(client => client.del(lease));
  const nextUntil = (await getGenerationBatch(input))!.retryUntil!;
  expect(nextUntil).toBeGreaterThan(until);
  expect(await resume()).toBeUndefined();
  jest.mocked(findBatchVariations).mockResolvedValueOnce([{ batchPosition: null } as VariationRow]);
  expect(await takeOverInterruptedBatch(input, 7, nextUntil)).toBeUndefined();
});

it('rejects a retry that expires between checking saved rows and taking over', async () => {
  const owner = await start();
  await owner.record(0, preview);
  await owner.interrupt('Fetch failed');
  const { data } = store.batchKeys(input);
  const until = await withStudioRedis(client => client.pExpireTime(data));
  jest.mocked(findBatchVariations).mockImplementationOnce(async () => {
    await withStudioRedis(client => client.pExpire(data, 0));
    return [];
  });
  await expect(takeOverInterruptedBatch(input, request.userId, until)).rejects.toMatchObject({ status: 404 });
  expect(await getGenerationBatch(input)).toBeUndefined();
});

it('rejects a transaction if the lease disappears during insertion', async () => {
  const owner = await start();
  jest.mocked(insertVariations).mockImplementationOnce(async () => {
    await withStudioRedis(client => client.del(store.batchKeys(input).lease));
    return [];
  });
  await expect(owner.save([])).rejects.toBeInstanceOf(store.BatchUnavailable);
  expect((await getGenerationBatch(input))?.state.status).toBe('interrupted');
});
