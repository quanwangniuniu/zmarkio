import type { CopyJson } from '@/src/ai/types';
import type { CopyViolation } from '@/src/platforms/validateCopy';
import type { GenerateBatchResponse, GenerateResponse } from './orchestrator';

const TERMINAL_TTL_MS = 10 * 60 * 1000;

type BatchKey = { organizationId: bigint; projectId: bigint; batchId: string };
type Registration = BatchKey & { platform: string; count: number };
export type BatchItem =
  | { status: 'preview'; fields: CopyJson }
  | { status: 'failed'; error?: string; violations?: CopyViolation[] };

type Summary = Pick<GenerateBatchResponse,
  'count_succeeded' | 'count_failed' | 'failed_indices' | 'field_failures' | 'error'
>;

type Batch = Registration & {
  acceptedAt: number;
  state:
    | { status: 'running'; items: (BatchItem | null)[] }
    | ({ status: 'completed' | 'failed' } & Summary);
};

// Next.js can bundle the same module into separate routes, including in production.
const studio = globalThis as typeof globalThis & {
  studioGenerationBatches?: Map<string, Batch>;
  studioBatchAdmissions?: Map<string, Promise<boolean>>;
};
const batches = studio.studioGenerationBatches ??= new Map<string, Batch>();
const admissions = studio.studioBatchAdmissions ??= new Map<string, Promise<boolean>>();

function keyFor({ organizationId, projectId, batchId }: BatchKey): string {
  return `${organizationId}:${projectId}:${batchId.toLowerCase()}`;
}

export function getGenerationBatch(key: BatchKey): Readonly<Batch> | undefined {
  return batches.get(keyFor(key));
}

export function getLatestGenerationBatch(organizationId: bigint, projectId: bigint): Readonly<Batch> | undefined {
  let latest: Batch | undefined;
  for (const batch of batches.values()) {
    if (batch.organizationId !== organizationId || batch.projectId !== projectId) continue;
    // Map insertion order breaks ties when two batches are accepted in the same millisecond.
    if (!latest || batch.acceptedAt >= latest.acceptedAt) latest = batch;
  }
  return latest;
}

// Wait only for acceptance. A rejected caller's source errors stay private.
export async function acceptGenerationBatch(input: BatchKey, accept: () => Promise<GenerateResponse>) {
  const key = keyFor(input);
  while (!batches.has(key)) {
    const pending = admissions.get(key);
    if (pending) {
      if (await pending) break;
      continue;
    }

    // Publish the reservation before the lookup, release it before waking waiters.
    const attempt = Promise.resolve().then(accept).finally(() => { admissions.delete(key); });
    admissions.set(key, attempt.then(() => true, () => false));
    return attempt;
  }
  return { batch_id: input.batchId };
}

// Only the caller that registers the batch gets its progress callbacks.
export function registerGenerationBatch(input: Registration) {
  const key = keyFor(input);
  if (batches.has(key)) return;

  const { organizationId, projectId, platform, count } = input;
  const batch: Batch = {
    organizationId, projectId, platform, count,
    batchId: input.batchId.toLowerCase(),
    acceptedAt: Date.now(),
    state: { status: 'running', items: Array(count).fill(null) },
  };
  batches.set(key, batch);

  // Call after persistence. Keep the summary, never draft bodies or stale previews.
  function finish({ count_succeeded, count_failed, failed_indices, field_failures, error }: Summary) {
    if (batch.state.status !== 'running') return;
    batch.state = {
      status: count_succeeded > 0 ? 'completed' : 'failed',
      count_succeeded, count_failed, failed_indices, field_failures, error,
    };
    setTimeout(() => batches.delete(key), TERMINAL_TTL_MS).unref();
  }

  return {
    record(index: number, item: BatchItem) {
      const { state } = batch;
      if (state.status === 'running' && state.items[index] === null) {
        state.items[index] = item;
      }
    },
    finish,
    fail(error: string) {
      finish({
        count_succeeded: 0,
        count_failed: count,
        failed_indices: Array.from({ length: count }, (_, index) => index),
        error,
      });
    },
  };
}
