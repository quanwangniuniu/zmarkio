import { getGenerationBatch, getLatestGenerationBatch, registerGenerationBatch } from '@/src/domains/generate/batchStore';

const input = {
  organizationId: BigInt(3), projectId: BigInt(1), platform: 'meta', count: 3,
  batchId: 'aabbccdd-1111-4222-8333-444455556666',
};
const preview = { status: 'preview', fields: { headline: 'First draft' } } as const;
const success = { count_succeeded: 3, count_failed: 0, failed_indices: [] };

describe('in-process generation batches', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it('shares a single registration across module loads and UUID casing', () => {
    const owner = registerGenerationBatch(input)!;
    const retry = { ...input, batchId: input.batchId.toUpperCase() };
    jest.isolateModules(() => {
      const otherRoute = jest.requireActual<typeof import('@/src/domains/generate/batchStore')>(
        '@/src/domains/generate/batchStore'
      );
      expect(otherRoute.registerGenerationBatch(retry)).toBeUndefined();
      expect(otherRoute.getGenerationBatch(retry)).toEqual({
        ...input, acceptedAt: Date.now(), state: { status: 'running', items: [null, null, null] },
      });
    });
    owner.finish(success);
  });

  it('keeps the same UUID independent across tenants and projects', () => {
    const otherTenant = { ...input, organizationId: BigInt(4) };
    const otherProject = { ...input, projectId: BigInt(2) };
    const owner = registerGenerationBatch(input)!;
    expect(getGenerationBatch(otherTenant)).toBeUndefined();
    expect(getGenerationBatch(otherProject)).toBeUndefined();
    const second = registerGenerationBatch(otherTenant)!;
    const third = registerGenerationBatch(otherProject)!;
    owner.fail('Save failed');
    second.finish(success);
    expect(getGenerationBatch(input)?.state.status).toBe('failed');
    expect(getGenerationBatch(otherTenant)?.state.status).toBe('completed');
    expect(getGenerationBatch(otherProject)?.state.status).toBe('running');
    expect(getLatestGenerationBatch(input.organizationId, input.projectId)?.state.status).toBe('failed');
    expect(getLatestGenerationBatch(otherTenant.organizationId, input.projectId)?.state.status).toBe('completed');
    expect(getLatestGenerationBatch(input.organizationId, otherProject.projectId)?.state.status).toBe('running');
    third.finish(success);
  });

  it('breaks same-millisecond ties by acceptance and falls back when the newer batch expires', () => {
    const latest = () => getLatestGenerationBatch(input.organizationId, input.projectId);
    const first = registerGenerationBatch(input)!;
    const secondId = '11111111-2222-3333-4444-555555555555';
    const second = registerGenerationBatch({ ...input, batchId: secondId })!;
    expect(latest()?.batchId).toBe(secondId);
    second.fail('No drafts');
    expect(latest()?.batchId).toBe(secondId);
    jest.advanceTimersByTime(10 * 60 * 1000);
    expect(latest()?.batchId).toBe(input.batchId);
    first.finish(success);
    jest.advanceTimersByTime(10 * 60 * 1000);
    expect(latest()).toBeUndefined();
  });

  it('keeps original positions until save and retains only the summary after partial success', () => {
    const owner = registerGenerationBatch(input)!;
    const violations = [{ field: 'headline', rule: 'max_chars' as const, limit: 30, actual: 31 }];
    const failure = { status: 'failed' as const, violations };
    owner.record(2, preview);
    owner.record(1, failure);
    owner.record(1, preview);
    expect(getGenerationBatch(input)?.state).toEqual({ status: 'running', items: [null, failure, preview] });
    owner.record(0, preview);
    expect(getGenerationBatch(input)?.state.status).toBe('running');

    const result = {
      count_succeeded: 2, count_failed: 1, failed_indices: [1], field_failures: [{ index: 1, violations }],
    };
    const response = { ...result, results: [{ fields: preview.fields }] };
    owner.finish(response);
    owner.record(1, preview);
    owner.fail('Late error');
    expect(getGenerationBatch(input)?.state).toEqual({ status: 'completed', ...result });
  });

  it('clears previews on a fatal error and ignores late worker results', () => {
    const owner = registerGenerationBatch(input)!;
    owner.record(0, preview);
    owner.fail('Save failed');
    owner.record(2, preview);
    owner.finish(success);
    expect(getGenerationBatch(input)?.state).toEqual({
      status: 'failed', count_succeeded: 0, count_failed: 3, failed_indices: [0, 1, 2], error: 'Save failed',
    });
  });

  it('expires only terminal records and isolates a reused ID from old callbacks', () => {
    const owner = registerGenerationBatch(input)!;
    jest.advanceTimersByTime(60 * 60 * 1000);
    expect(getGenerationBatch(input)?.state.status).toBe('running');
    owner.finish(success);
    jest.advanceTimersByTime(10 * 60 * 1000 - 1);
    expect(getGenerationBatch(input)?.state.status).toBe('completed');
    jest.advanceTimersByTime(1);
    expect(getGenerationBatch(input)).toBeUndefined();

    const next = registerGenerationBatch(input)!;
    owner.record(0, preview);
    owner.fail('Obsolete');
    expect(getGenerationBatch(input)?.state).toEqual({ status: 'running', items: [null, null, null] });
    next.finish(success);
  });
});
