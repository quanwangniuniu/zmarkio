import { setImmediate } from 'node:timers/promises';
import { Prisma } from '@prisma/client';
import { requireProjectForUser } from '@/lib/projects';
import { createVariation } from '@/lib/variationCreate';
import { AI_QUOTA_MESSAGE, OllamaError, getOllamaErrorMessage } from '@/src/ai';
import { buildSystemPrompt, buildUserPrompt } from '@/src/ai/prompts';
import type { CopyGenerator, CopyJson } from '@/src/ai/types';
import { getGenerationBatch } from '@/src/domains/generate/batchStore';
import { runCustomGenerate } from '@/src/domains/generate/orchestrator';
import { createPlatformRegistry, getPlatformSpec, listPlatformIds, type PlatformSpec } from '@/src/platforms';
import { metaSpec } from '@/src/platforms/meta';
import { insertVariation, insertVariations } from '@/src/repo';
import { testTextSpec } from './support/textPlatform';

jest.mock('@/lib/projects', () => ({
  ...jest.requireActual('@/lib/projects'),
  requireProjectForUser: jest.fn(),
}));
jest.mock('@/src/platforms', () => ({
  ...jest.requireActual('@/src/platforms'),
  getPlatformSpec: jest.fn(),
  listPlatformIds: jest.fn(),
}));
jest.mock('@/lib/prisma', () => ({ prisma: { $transaction: (run: (tx: object) => unknown) => run(mockTx) } }));
jest.mock('@/src/repo', () => ({
  lockBatch: jest.fn(), findBatchVariations: jest.fn(async () => []),
  insertVariation: jest.fn(), insertVariations: jest.fn(),
}));

const mockTx = {};

async function waitForState(batchId: string | null, until: 'terminal' | 'first item' = 'terminal') {
  if (!batchId) throw new Error('Expected an accepted generation');
  const key = { schema: 'test_tenant', organizationId: BigInt(3), projectId: BigInt(12), batchId };
  const deadline = Date.now() + 5_000;
  do {
    const batch = await getGenerationBatch(key);
    if (!batch) throw new Error('Missing generation record');
    const { state } = batch;
    if (state.status !== 'running' || (until === 'first item' && state.items[0])) return state;
    await setImmediate();
  } while (Date.now() < deadline);
  throw new Error(`Batch ${batchId} did not reach ${until}`);
}

describe('platform configuration in generation and creation', () => {
  const registry = createPlatformRegistry([metaSpec, testTextSpec]);
  afterEach(() => { jest.restoreAllMocks(); });
  beforeEach(() => {
    jest.mocked(listPlatformIds).mockImplementation(registry.listPlatformIds);
    jest.mocked(getPlatformSpec).mockImplementation(registry.getPlatformSpec);
    jest.mocked(requireProjectForUser).mockResolvedValue({ ok: true, projectId: BigInt(12) });
  });

  it('takes the prompt, version, CTA policy and slug source from the platform spec', async () => {
    const spec: PlatformSpec = {
      ...metaSpec,
      fields: [...metaSpec.fields].reverse(),
      promptFragment: 'Use the alternate platform prompt.\n\n',
      promptVersion: 'alternate-v2',
      cta: { kind: 'enum', field: 'cta', values: ['JOIN_US', 'SKIP'], normalization: 'exact', fallback: 'SKIP' },
      slugSource: { field: 'hook' },
    };
    const baseCopy: CopyJson = {
      hook: 'Source hook', headline: 'Source headline', description: 'Source description', cta: 'SHOP_NOW',
    };
    const generateCopy = jest.fn<Promise<CopyJson>, Parameters<CopyGenerator['generateCopy']>>()
      .mockResolvedValue({ ...baseCopy, hook: 'Hook for the slug', cta: 'join us' });
    const generator: CopyGenerator = { modelName: 'test-model', generateCopy, getErrorMessage: () => null };

    jest.mocked(getPlatformSpec).mockReturnValue(spec);
    jest.mocked(insertVariations).mockResolvedValueOnce([]);

    const accepted = await runCustomGenerate({
      schema: 'test_tenant',
      organizationId: BigInt(3),
      userId: 7,
      body: { project_id: '12', source_mode: 'custom', base_copy: baseCopy, instruction: 'Focus on value' },
      generator,
    });

    const result = await waitForState(accepted.batch_id);
    expect(getPlatformSpec).toHaveBeenCalledWith('meta');
    expect(generateCopy).toHaveBeenCalledWith(
      buildSystemPrompt(spec), buildUserPrompt(baseCopy, 'Focus on value', spec), spec
    );
    expect(result.status).toBe('completed');
    expect(insertVariations).toHaveBeenLastCalledWith('test_tenant', [expect.objectContaining({
      fields: expect.objectContaining({ cta: 'SKIP' }), promptVersion: 'alternate-v2', slug: 'hook-for-the-slug',
    })], mockTx);
  });

  it('uses the requested platform for custom source fields, retry feedback and the saved draft', async () => {
    const baseCopy = { ad_text: 'Source ad', action: 'JOIN_US', tagline: 'Source tagline' };
    const generateCopy = jest.fn<Promise<CopyJson>, Parameters<CopyGenerator['generateCopy']>>()
      .mockResolvedValueOnce({ ad_text: 'a'.repeat(31), action: 'JOIN_US' })
      .mockResolvedValueOnce({ ad_text: 'A shorter offer', action: 'Unknown action' });
    jest.mocked(insertVariations).mockResolvedValueOnce([]);

    const accepted = await runCustomGenerate({
      schema: 'test_tenant', organizationId: BigInt(3), userId: 7,
      body: { project_id: '12', platform: testTextSpec.id, source_mode: 'custom', base_copy: baseCopy },
      generator: { modelName: 'test-model', generateCopy, getErrorMessage: () => null },
    });

    const result = await waitForState(accepted.batch_id);
    expect(result.status).toBe('completed');
    const [system, prompt, spec] = generateCopy.mock.calls[0];
    expect(spec).toEqual(testTextSpec);
    expect(system).toBe(buildSystemPrompt(testTextSpec));
    expect(prompt).toContain('- Ad text: Source ad');
    expect(prompt).toContain('- Tagline: Source tagline');
    expect(generateCopy).toHaveBeenNthCalledWith(
      2, system, expect.stringContaining('ad_text: 31 characters (maximum 30)'), testTextSpec
    );
    expect(insertVariations).toHaveBeenLastCalledWith('test_tenant', [expect.objectContaining({
      platform: testTextSpec.id, slug: 'a-shorter-offer', promptVersion: testTextSpec.promptVersion,
      fields: { ad_text: 'A shorter offer', action: 'SKIP', tagline: '' },
      validationWarning: { field: 'action', rule: 'cta_fallback', replacement: 'SKIP' },
    })], mockTx);
  });

  it('fails the entire batch before saving any item for unsupported validation rules', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(getPlatformSpec).mockReturnValue({
      ...metaSpec,
      fields: [...metaSpec.fields, {
        key: 'post', label: 'Post', type: 'string', required: false,
        limits: { maxChars: 280, characterCounting: 'x-weighted' },
      }],
    });
    jest.mocked(insertVariations).mockClear();
    const copy = { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'SHOP_NOW' };
    const generateCopy = jest.fn()
      .mockResolvedValueOnce(copy)
      .mockResolvedValueOnce({ ...copy, post: 'Offer' });
    const getErrorMessage = jest.fn(() => null);

    const accepted = await runCustomGenerate({
      schema: 'test_tenant', organizationId: BigInt(3), userId: 7,
      body: { project_id: '12', source_mode: 'custom', count: 2, base_copy: copy },
      generator: { modelName: 'test-model', generateCopy, getErrorMessage },
    });
    const result = await waitForState(accepted.batch_id);
    expect(result).toMatchObject({
      status: 'failed', count_succeeded: 0, failed_indices: [0, 1], error: 'Batch generation failed.',
    });
    expect(log).toHaveBeenCalledWith('Studio batch generation failed', expect.objectContaining({
      error: 'UnsupportedCopyRulesError',
      batchId: accepted.batch_id, message: 'Unsupported copy validation rules for meta.post',
    }));
    expect(getErrorMessage).not.toHaveBeenCalled();
    expect(insertVariations).not.toHaveBeenCalled();
  });

  it.each([
    { status: 500, expected: 'Ollama request failed with HTTP 500.' },
    { status: 429, expected: AI_QUOTA_MESSAGE },
    { status: 503, expected: AI_QUOTA_MESSAGE },
    { status: 'timeout' as const, expected: 'Ollama request timed out after 60000 ms.' },
  ])('shows the safe Ollama message for $status in running and finished batches', async ({ status, expected }) => {
    const copy = { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'SHOP_NOW' };
    const error = status === 'timeout'
      ? new OllamaError(expected, 'timeout')
      : new OllamaError('Ollama request failed: private detail', 'request_failed', status);
    let rejectSecond!: (error: Error) => void;
    const pending = new Promise<never>((_, reject) => { rejectSecond = reject; });
    const generateCopy = jest.fn().mockRejectedValueOnce(error).mockReturnValueOnce(pending);
    const { batch_id } = await runCustomGenerate({
      schema: 'test_tenant', organizationId: BigInt(3), userId: 7,
      body: { project_id: '12', source_mode: 'custom', count: 2, base_copy: copy },
      generator: { modelName: 'test-model', generateCopy, getErrorMessage: getOllamaErrorMessage },
    });
    const progress = await waitForState(batch_id, 'first item').finally(() => rejectSecond(error));
    const result = await waitForState(batch_id);
    expect(progress).toEqual({ status: 'running', items: [{ status: 'failed', error: expected }, null] });
    expect(result).toMatchObject({ status: 'failed', error: expected });
  });

  it.each([
    { dbCode: '23503', sqlState: '23503' },
    { dbCode: 'private database detail', sqlState: undefined },
  ])('keeps the preview pending until rollback and logs only a valid SQLSTATE for $dbCode', async ({ dbCode, sqlState }) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.mocked(getPlatformSpec).mockReturnValue(metaSpec);
    const copy = { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'SHOP_NOW' };
    let saving!: () => void;
    const started = new Promise<void>(resolve => { saving = resolve; });
    let rollback!: (error: Error) => void;
    const pendingSave = new Promise<never>((_, reject) => { rollback = reject; });
    jest.mocked(insertVariations).mockImplementationOnce(() => {
      saving();
      return pendingSave;
    });

    const { batch_id } = await runCustomGenerate({
      schema: 'test_tenant', organizationId: BigInt(3), userId: 7,
      body: { project_id: '12', source_mode: 'custom', base_copy: copy },
      generator: { modelName: 'test-model', generateCopy: async () => copy, getErrorMessage: () => null },
    });
    await started;
    const failure = new Prisma.PrismaClientKnownRequestError('Private database detail', {
      code: 'P2010', clientVersion: Prisma.prismaVersion.client,
      meta: { code: dbCode, message: 'Private SQL detail' },
    });
    const progress = await waitForState(batch_id, 'first item').finally(() => rollback(failure));
    const result = await waitForState(batch_id);
    expect(progress).toEqual({ status: 'running', items: [{ status: 'preview', fields: copy }] });
    expect(result).toEqual({
      status: 'failed', count_succeeded: 0, count_failed: 1, failed_indices: [0],
      error: 'Batch generation failed.',
    });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Studio batch generation failed', {
      batchId: batch_id, platform: 'meta', error: 'PrismaClientKnownRequestError', code: 'P2010', sqlState,
    });
  });

  it.each([
    { label: 'default', input: {}, expected: 'alternate-v2' },
    { label: 'explicit', input: { prompt_version: 'request-v3' }, expected: 'request-v3' },
  ])('uses the platform slug source and $label prompt version for manual create', async ({ input, expected }) => {
    jest.mocked(getPlatformSpec).mockReturnValue({
      ...metaSpec,
      promptVersion: 'alternate-v2',
      slugSource: { field: 'hook' },
    });

    await createVariation({
      schema: 'test_tenant',
      organizationId: BigInt(3),
      projectId: BigInt(12),
      userId: 7,
      body: { source_mode: 'custom', hook: 'Hook for manual slug', headline: 'Unused headline', ...input },
    });

    expect(insertVariation).toHaveBeenLastCalledWith('test_tenant', expect.objectContaining({
      slug: 'hook-for-manual-slug',
      promptVersion: expected,
    }));
  });
});
