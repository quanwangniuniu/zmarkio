import { randomUUID } from 'crypto';
import { setTimeout as wait } from 'node:timers/promises';

import { prisma } from '@/lib/prisma';
import { ApiError } from '@/src/platform/http';
import type { CopyJson } from '@/src/ai/types';
import type { CopyViolation } from '@/src/platforms/validateCopy';
import { findBatchVariations, insertVariations, lockBatch, type SqlClient, type VariationInsert } from '@/src/repo';
import * as store from './batchRedis';
import type { DraftFields, GenerateBatchResponse, GenerateResponse } from './orchestrator';

type BatchKey = store.BatchKey & { schema: string };
type Registration = BatchKey & { platform: string; count: number };
type RecoveryRequest = {
  userId: number;
  source_mode: string;
  instruction: string;
  base_copy?: CopyJson;
  creative_id?: string;
  tiktok_draft_id?: string;
  url?: string;
};
export type BatchItem =
  | ({ status: 'preview' } & DraftFields)
  | { status: 'failed'; error?: string; violations?: CopyViolation[] };

type Summary = Pick<GenerateBatchResponse,
  'count_succeeded' | 'count_failed' | 'failed_indices' | 'field_failures' | 'error'
>;

type Batch = Registration & {
  state:
    | { status: 'running' | 'interrupted'; items: (BatchItem | null)[]; error?: string }
    | ({ status: 'completed' | 'failed' } & Summary)
    | { status: 'stored' };
  retryUntil?: number;
  userId?: number;
};

function withBatchLock<T>(key: BatchKey, run: (tx: SqlClient) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await lockBatch(key.batchId, tx);
    return run(tx);
  }, { timeout: 10_000 });
}

async function hasRows(key: BatchKey, tx: SqlClient) {
  // A soft-deleted or unpositioned row also proves the ID has been used.
  return (await findBatchVariations(key.schema, key.projectId, key.batchId, tx)).length > 0;
}

function batchItems(fields: Record<string, string>, count: number): (BatchItem | null)[] {
  return Array.from({ length: count }, (_, i) => fields[i] ? JSON.parse(fields[i]) : null);
}

export async function getGenerationBatch(key: BatchKey): Promise<Batch | undefined> {
  let snapshot = await store.snapshot(key);
  if (snapshot?.fields.status === 'running' && !snapshot.alive) {
    // A writer may already be committing. Wait for it before declaring an interruption.
    await withBatchLock(key, async tx => {
      const current = await store.snapshot(key);
      if (current?.fields.status === 'running' && !current.alive) {
        await store.reconcile(key, await hasRows(key, tx));
      }
    });
    snapshot = await store.snapshot(key);
  }
  if (!snapshot) return;

  const { fields, expires } = snapshot;
  const count = Number(fields.count);
  const batch = { ...key, batchId: key.batchId.toLowerCase(), count, platform: fields.platform };
  if (fields.summary) return { ...batch, state: JSON.parse(fields.summary) };

  const items = batchItems(fields, count);
  if (fields.status === 'interrupted') {
    return {
      ...batch, state: { status: 'interrupted', items, error: fields.error },
      userId: JSON.parse(fields.request).userId, retryUntil: expires,
    };
  }
  return { ...batch, state: { status: 'running', items } };
}

export async function getLatestGenerationBatch(project: Omit<BatchKey, 'batchId'>) {
  for (;;) {
    const batchId = await store.latestId(project);
    if (!batchId) return;
    const key = { ...project, batchId };
    const batch = await getGenerationBatch(key);
    if (batch) return batch;
    await store.removeExpired(key);
  }
}

export async function acceptGenerationBatch(key: BatchKey, accept: (token: string) => Promise<GenerateResponse>) {
  const token = randomUUID();
  const deadline = Date.now() + 3_000;
  const receipt = { batch_id: key.batchId };
  for (;;) {
    const claim = await store.reserve(key, token);
    if (claim === 'reserved') break;
    if (claim === 'known' && await getGenerationBatch(key)) return receipt;
    if (Date.now() >= deadline) throw new store.BatchUnavailable();
    await wait(50);
  }

  try {
    if (await withBatchLock(key, tx => hasRows(key, tx))) {
      await store.release(key, token);
      return receipt;
    }
    // Source checks run outside the transaction. Registration consumes the reservation.
    return await accept(token);
  } catch (error) {
    await store.release(key, token);
    throw error;
  }
}

export async function registerGenerationBatch(input: Registration, token: string, request: RecoveryRequest) {
  await store.register(input, token, input.platform, input.count, request);
  return execution(input, token);
}

// Check twice, on either side of reloading the source outside the transaction.
async function recoverableBatch(key: BatchKey, userId: number, retryUntil: number, tx: SqlClient) {
  const current = await store.snapshot(key);
  if (!current) {
    if (await hasRows(key, tx)) return;
    throw new ApiError(404, 'Not found.', 'detail');
  }
  const { fields } = current;
  if (fields.status !== 'interrupted') return;
  const request: RecoveryRequest = JSON.parse(fields.request);
  if (request.userId !== userId) {
    throw new ApiError(403, 'Only the original requester can resume this batch.');
  }
  if (current.expires !== retryUntil) return;
  // A manual draft may have claimed the batch ID since the interruption.
  if (await hasRows(key, tx)) {
    await store.reconcile(key, true);
    return;
  }
  return { request, count: Number(fields.count), platform: fields.platform, fields };
}

export async function readBatchRecovery(key: BatchKey, userId: number, retryUntil: number) {
  const current = await withBatchLock(key, tx => recoverableBatch(key, userId, retryUntil, tx));
  if (!current) return;
  const { request, count, platform, fields } = current;
  return {
    body: { ...request, count, platform },
    previews: batchItems(fields, count).map(item => item?.status === 'preview' ? item : null),
  };
}

export async function takeOverInterruptedBatch(key: BatchKey, userId: number, retryUntil: number) {
  const token = randomUUID();
  const input = await withBatchLock(key, async tx => {
    const current = await recoverableBatch(key, userId, retryUntil, tx);
    if (!current || !await store.takeOver(key, token, retryUntil)) return;
    return { ...key, count: current.count, platform: current.platform };
  });
  if (input) return execution(input, token);
}

function execution(input: Registration, token: string) {
  let stopped = false;
  let alreadySaved = false;
  const heartbeat = setInterval(async () => {
    try {
      if (!await store.renew(input, token)) clearInterval(heartbeat);
    } catch {
      // Never infer ownership from a failed heartbeat. Dispatch and save check Redis themselves.
    }
  }, store.LEASE_MS / 3);
  heartbeat.unref();

  // Only retry reads and guarded, write-once progress updates. Never replay a save.
  async function whileOwned(operation: () => Promise<boolean>) {
    const until = Date.now() + store.LEASE_MS;
    while (!stopped) {
      try {
        if (await operation() && !stopped) return;
        break;
      } catch (error) {
        if (!(error instanceof store.BatchUnavailable) || Date.now() >= until) throw error;
        await wait(1000);
      }
    }
    throw new store.BatchUnavailable();
  }

  async function checkBeforeCommit() {
    if (!await store.ownsBatch(input, token)) throw new store.BatchUnavailable();
  }

  async function save(rows: VariationInsert[]) {
    await whileOwned(() => store.ownsBatch(input, token));
    let inserted = false;
    try {
      const saved = await withBatchLock(input, async tx => {
        await checkBeforeCommit();
        if (await hasRows(input, tx)) return;
        const result = await insertVariations(input.schema, rows, tx);
        // A slow insert can outlive the lease. Roll back before releasing the database lock.
        await checkBeforeCommit();
        inserted = true;
        return result;
      });
      if (saved) return saved;
    } catch (error) {
      // The transaction may have committed even if its acknowledgement was lost.
      if (!inserted) throw error;
      const stored = await withBatchLock(input, tx => hasRows(input, tx))
        .catch(() => { throw new store.BatchUnavailable(); });
      if (!stored) throw error;
    }
    alreadySaved = true;
    return [];
  }

  function finish({ count_succeeded, count_failed, failed_indices, field_failures, error }: Summary) {
    if (alreadySaved) return store.complete(input, token, { status: 'stored' });
    return store.complete(input, token, {
      status: count_succeeded > 0 ? 'completed' : 'failed',
      count_succeeded, count_failed, failed_indices, field_failures, error,
    });
  }

  return {
    check: () => whileOwned(() => store.ownsBatch(input, token)),
    save,
    record(index: number, item: BatchItem) {
      return whileOwned(() => store.recordItem(input, token, index, JSON.stringify(item)));
    },
    finish,
    interrupt: (error: string) => store.interrupt(input, token, error),
    fail(error: string) {
      return finish({
        count_succeeded: 0, count_failed: input.count,
        failed_indices: Array.from({ length: input.count }, (_, index) => index),
        error,
      });
    },
    stop() {
      stopped = true;
      clearInterval(heartbeat);
    },
  };
}
