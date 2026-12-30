import { randomUUID } from 'crypto';
import { setImmediate } from 'node:timers/promises';
import { GET as getVariation } from '@/app/api/ad_copy_variation/variations/[id]/route';
import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { POST as createVariation } from '@/app/api/ad_copy_variation/variations/route';
import { callOllamaJson, getOllamaConfig, getOllamaErrorMessage, OllamaError } from '@/src/ai/providers/ollama';
import type { CopyJson } from '@/src/ai/types';
import { prisma } from '@/lib/prisma';
import { withStudioRedis } from '@/lib/redis';
import { fetchUrlText } from '@/lib/urlFetch';
import { batchKeys } from '@/src/domains/generate/batchRedis';
import { tenantTable } from '@/lib/tenant';
import {
  countVariations,
  findVariationsByIdsAnyProject,
  findBatchVariations,
  insertVariations,
} from '@/lib/variationStore';

import {
  addMember,
  createTestVariation,
  createTikTokDraft,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
} from './support/fixtures';
import { batchStatus, expectBatchReceipt, finishedBatch, interruptBatch, readLatestBatch, retryBatch } from './support/generation';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

jest.mock('@/lib/urlFetch', () => ({
  ...jest.requireActual('@/lib/urlFetch'),
  fetchUrlText: jest.fn(),
}));

jest.mock('@/src/ai/providers/ollama', () => {
  const actual = jest.requireActual('@/src/ai/providers/ollama');

  return {
    ...actual,
    callOllamaJson: jest.fn(),
    getOllamaConfig: jest.fn(() => ({
      baseUrl: 'http://ollama.test:11434',
      model: 'test-model',
      timeoutMs: 5000,
    })),
    getOllamaErrorMessage: jest.fn(),
  };
});

const ollamaMock = callOllamaJson as jest.MockedFunction<
  typeof callOllamaJson
>;

const errorMessageMock = getOllamaErrorMessage as jest.MockedFunction<
  typeof getOllamaErrorMessage
>;

let fixture: StudioFixture;
let token: string;

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
});

afterAll(async () => {
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

beforeEach(() => {
  jest.clearAllMocks();
  ollamaMock.mockReset();
  errorMessageMock.mockImplementation((error) =>
    error instanceof Error ? error.message : null
  );
});

const metaWarning = { field: 'cta', rule: 'cta_fallback', replacement: 'SHOP_NOW' } as const;

function copy(label: string) {
  return {
    hook: `${label} hook`,
    headline: `${label} headline`,
    description: `${label} description`,
    cta: 'LEARN_MORE',
  };
}

// Workers send first attempts in request order with the same user prompt.
// Retries append field feedback to that prompt, so their responses can be matched in any order.
function mockBatchReplies(firstPass: CopyJson[], retry: (feedback: string) => CopyJson | Promise<CopyJson>) {
  let nextItem = 0;
  ollamaMock.mockImplementation(async (_system, prompt) => {
    const original = ollamaMock.mock.calls[0][1];
    if (prompt === original) return firstPass[nextItem++];
    return retry(prompt.slice(original.length));
  });
}

function generateBatch(count: number, options: { platform?: unknown; base_copy?: CopyJson; batch_id?: string } = {}) {
  return generate(
    studioRequest('/api/ad_copy_variation/variations/generate/', {
      token,
      body: {
        project_id: String(fixture.projectA),
        source_mode: 'custom',
        count,
        base_copy: copy('Base'),
        ...options,
      },
    })
  );
}

describe('generate platform selection', () => {
  it.each([null, ''])('uses Meta for platform %j', async (platform) => {
    ollamaMock.mockResolvedValue(copy('Generated'));
    const response = await generateBatch(1, { platform });
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({ status: 'completed', results: [{ platform: 'meta' }] });
  });

  it.each(['unregistered', 42])('rejects platform %j before calling the model', async (platform) => {
    const response = await generateBatch(1, { platform });
    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({ error: 'platform must be a registered platform' });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('rejects a selection-only platform before calling the model', async () => {
    const response = await generateBatch(1, { platform: 'google_rsa' });
    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({ error: 'Platform "google_rsa" is available for selection only.' });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('retries over-limit TikTok text and persists the platform CTA for each draft', async () => {
    const adText = '茶'.repeat(50);
    const baseCopy = { ad_text: 'Launch a new tea blend', call_to_action: 'SHOP_NOW' };
    mockBatchReplies([
      { ad_text: adText + '茶', call_to_action: 'unknown' },
      { ad_text: 'Join our tea tasting', call_to_action: 'unlisted button' },
    ], () => ({ ad_text: adText, call_to_action: 'download now' }));

    const response = await generateBatch(2, { platform: 'tiktok', base_copy: baseCopy });
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({ status: 'completed', count_succeeded: 2, count_failed: 0 });
    expect(ollamaMock).toHaveBeenCalledTimes(3);
    const prompts = ollamaMock.mock.calls.map(([, prompt]) => prompt);
    expect(prompts[0]).toContain(baseCopy.ad_text);
    expect(prompts).toContainEqual(expect.stringContaining('ad_text: 102 characters (maximum 100)'));

    const rows = await findBatchVariations(fixture.schema, fixture.projectA, String(body.batch_id));
    expect(body.results).toMatchObject(rows.map(row => ({ prompt_version: row.promptVersion })));
    expect(rows).toMatchObject([
      { platform: 'tiktok', fields: { ad_text: adText, call_to_action: 'DOWNLOAD_NOW' }, validationWarning: null },
      {
        platform: 'tiktok', fields: { ad_text: 'Join our tea tasting', call_to_action: 'LEARN_MORE' },
        validationWarning: { field: 'call_to_action', rule: 'cta_fallback', replacement: 'LEARN_MORE' },
      },
    ]);
  });
});

describe('generation progress', () => {
  afterEach(() => { jest.restoreAllMocks(); });

  it('returns before the first copy resolves and reports later items at their original indices', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: '3' });
    let release!: (copy: CopyJson) => void;
    const slow = new Promise<CopyJson>(resolve => { release = resolve; });
    const fast = { ...copy('Fast'), cta: 'Unsupported' };
    ollamaMock.mockReturnValueOnce(slow)
      .mockRejectedValueOnce(new Error('Model busy'))
      .mockResolvedValueOnce(fast);

    const id = randomUUID();
    const response = await generateBatch(3, { batch_id: id });
    try {
      expect(response.status).toBe(202);
      // Retry before reading the original response, with a different count and source copy.
      const retry = await generateBatch(1, { batch_id: ` ${id.toUpperCase()} `, base_copy: copy('Changed') });
      await expectBatchReceipt(retry, id);
      const deadline = Date.now() + 5_000;
      let progress;
      do {
        const status = await batchStatus(id, token, fixture.projectA);
        expect(status.status).toBe(200);
        progress = await readJson(status);
      } while (progress.count_completed !== 2 && Date.now() < deadline);
      expect(ollamaMock).toHaveBeenCalledTimes(3);
      expect(progress).toEqual({
        batch_id: id, platform: 'meta', status: 'running', count_requested: 3, count_completed: 2,
        items: [
          null,
          { status: 'failed', error: 'Model busy' },
          { status: 'preview', fields: { ...fast, cta: 'SHOP_NOW' }, validation_warning: metaWarning },
        ],
        results: [],
      });
      expect(await findBatchVariations(fixture.schema, fixture.projectA, id)).toHaveLength(0);
      expect(await readLatestBatch(token, fixture.projectA)).toEqual({ batch_id: id, count: 0, results: [] });
    } finally {
      release({ ...copy('Slow'), cta: 'shop now' });
    }

    const done = await finishedBatch(response, token, fixture.projectA);
    expect(done).not.toHaveProperty('items');
    expect(done).toMatchObject({
      status: 'completed', count_completed: 3, count_succeeded: 2, failed_indices: [1],
      results: [
        { batch_position: 0, headline: 'Slow headline', cta: 'SHOP_NOW', validation_warning: null },
        { batch_position: 1, headline: 'Fast headline', cta: 'SHOP_NOW', validation_warning: metaWarning },
      ],
    });
    const replay = await generateBatch(3, { batch_id: id });
    expect(await finishedBatch(replay, token, fixture.projectA)).toEqual(done);
    expect(ollamaMock).toHaveBeenCalledTimes(3);
    expect(await findBatchVariations(fixture.schema, fixture.projectA, id)).toHaveLength(2);
  });

  it('keeps the newer batch visible when an earlier batch finishes or is retried', async () => {
    let release!: (copy: CopyJson) => void;
    const slow = new Promise<CopyJson>(resolve => { release = resolve; });
    ollamaMock.mockReturnValueOnce(slow).mockResolvedValueOnce(copy('Second'));

    const firstId = randomUUID();
    const first = await generateBatch(1, { batch_id: firstId });
    let expectedLatest: Record<string, unknown>;
    try {
      expect(await readLatestBatch(token, fixture.projectA)).toEqual({ batch_id: firstId, count: 0, results: [] });
      const second = await finishedBatch(await generateBatch(1), token, fixture.projectA);
      expect(second.results).toMatchObject([{ id: expect.any(Number), headline: 'Second headline' }]);
      expectedLatest = { batch_id: second.batch_id, count: 1, results: second.results };
      expect(await readLatestBatch(token, fixture.projectA)).toEqual(expectedLatest);
    } finally {
      release(copy('First'));
      const done = await finishedBatch(first, token, fixture.projectA);
      expect(done).toMatchObject({ status: 'completed', results: [{ headline: 'First headline' }] });
    }
    expect(await readLatestBatch(token, fixture.projectA)).toEqual(expectedLatest);

    await expectBatchReceipt(await generateBatch(1, { batch_id: firstId }), firstId);
    expect(await readLatestBatch(token, fixture.projectA)).toEqual(expectedLatest);
    expect(ollamaMock).toHaveBeenCalledTimes(2);
  });

  it('recovers committed rows without replaying the save when the transaction receipt is lost', async () => {
    const id = randomUUID();
    const rows = () => findBatchVariations(fixture.schema, fixture.projectA, id);
    const transaction = prisma.$transaction.bind(prisma);
    let injected = false;
    jest.spyOn(prisma, '$transaction').mockImplementation(async (run, options) => {
      const result = await transaction(run, options);
      if (!injected && (await rows()).length) {
        injected = true;
        throw new Error('Connection lost after commit');
      }
      return result;
    });
    ollamaMock.mockResolvedValue(copy('Committed'));

    const done = await finishedBatch(await generateBatch(1, { batch_id: id }), token, fixture.projectA);
    expect(injected).toBe(true);
    expect(done).toMatchObject({
      status: 'completed', count_requested: null, count_completed: null,
      count_succeeded: null, count_failed: null, failed_indices: null,
      results: [{ batch_id: id, headline: 'Committed headline' }],
    });
    const replay = await generateBatch(1, { batch_id: id });
    expect(await finishedBatch(replay, token, fixture.projectA)).toEqual(done);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
    expect(await rows()).toHaveLength(1);
  });

  it('ends the batch on invalid concurrency before starting a model call', async () => {
    jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: '0' });
    const done = await finishedBatch(await generateBatch(2), token, fixture.projectA);
    expect(done).toMatchObject({
      status: 'failed', error: 'OLLAMA_CONCURRENCY must be a positive integer.',
      failed_indices: [0, 1], results: [],
    });
    expect(ollamaMock).not.toHaveBeenCalled();
  });
});

describe('recovering the original generation request', () => {
  let draftId: string | undefined;
  afterEach(async () => {
    jest.restoreAllMocks();
    jest.mocked(fetchUrlText).mockReset();
    if (draftId) await prisma.tikTokAdDraft.deleteMany({ where: { id: draftId } });
    draftId = undefined;
  });

  const base = copy('Original');
  it.each([
    { origin: 'custom', mode: 'custom', marker: base.headline },
    { origin: 'creative', mode: 'existing', marker: 'Fixture creative title' },
    { origin: 'TikTok draft', mode: 'existing', marker: 'Tea tasting notes' },
    { origin: 'URL', mode: 'external_url', marker: 'Original landing page text' },
  ])('resumes only the missing copy with the original $origin and instruction', async ({ origin, mode, marker }) => {
    jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: '1' });
    const { organizationId, projectA: projectId, memberUserId } = fixture;
    const batchId = randomUUID();
    const { lease } = batchKeys({ organizationId, projectId, batchId });
    const instruction = 'Mention the tasting date';
    const creativeId = origin === 'creative' ? fixture.creativeA : null;
    const url = origin === 'URL' ? 'https://example.com/tea' : undefined;
    const draft = origin === 'TikTok draft' ? await createTikTokDraft(memberUserId, marker, 'SHOP_NOW') : undefined;
    draftId = draft;
    const baseCopy = mode === 'custom' ? base : undefined;
    if (url) jest.mocked(fetchUrlText).mockResolvedValue(marker);
    const platform = draft ? 'tiktok' : 'meta';
    const first = draft ? { ad_text: 'First blend', call_to_action: 'SHOP_NOW' } : copy('First');
    const second = draft ? { ad_text: 'Second blend', call_to_action: 'SHOP_NOW' } : copy('Second');
    // A single worker has recorded the first preview before requesting the second copy.
    ollamaMock.mockResolvedValueOnce(first).mockImplementationOnce(async () => {
      await withStudioRedis(client => client.del(lease));
      return first;
    }).mockResolvedValueOnce(second);

    const response = await generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token, body: {
        project_id: String(projectId), batch_id: batchId, count: 2, platform, instruction, source_mode: mode, url,
        base_copy: baseCopy, creative_id: creativeId === null ? undefined : Number(creativeId),
        tiktok_draft_id: draft && ` ${draft.toUpperCase()} `,
      },
    }));
    const before = await finishedBatch(response, token, projectId, ['interrupted']);
    expect(before.items).toEqual([{ status: 'preview', fields: first }, null]);
    expect(ollamaMock).toHaveBeenCalledTimes(2);

    const retry = await retryBatch(batchId, token, { project_id: String(projectId), retry_until: before.retry_until });
    const done = await finishedBatch(retry, token, projectId);
    expect(done).toMatchObject({ batch_id: batchId, status: 'completed', count_succeeded: 2 });
    expect(ollamaMock).toHaveBeenCalledTimes(3);
    for (const [, prompt] of ollamaMock.mock.calls) {
      expect(prompt).toContain(marker);
      expect(prompt).toContain(instruction);
    }
    expect(jest.mocked(fetchUrlText).mock.calls).toEqual(url ? [[url], [url]] : []);
    const rows = await findBatchVariations(fixture.schema, projectId, batchId);
    expect(rows).toMatchObject([first, second].map((fields, batchPosition) => ({
      fields, batchPosition, platform, instruction, sourceMode: mode, creativeId,
      sourceRef: draft ? `tiktok_draft:${draft}` : url ?? '',
      baseCopy: draft ? { source_kind: 'tiktok_draft' } : baseCopy ?? null,
    })));
  });
});

describe('manual batch recovery', () => {
  const source = () => ({
    userId: fixture.memberUserId, source_mode: 'custom', instruction: 'Focus on value', base_copy: copy('Base'),
  });
  const preview = (index: number) => ({ status: 'preview' as const, fields: copy(`Saved ${index}`) });
  const failed = { status: 'failed', error: 'Busy' } as const;

  it('resumes 3 failures and 27 missing items once, preserving 20 interleaved previews', async () => {
    const items = Array.from({ length: 50 }, (_, i) => {
      if (i < 40 && i % 2 === 0) return preview(i);
      return i < 6 ? failed : null;
    });
    const { batchId, data, resume } = await interruptBatch(fixture, token, source(), items);
    ollamaMock.mockResolvedValue(copy('Recovered'));
    const [accepted, duplicate] = await Promise.all([resume(), resume()]);
    await expectBatchReceipt(duplicate, batchId);
    const done = await finishedBatch(accepted, token, fixture.projectA);
    expect(done).toMatchObject({
      batch_id: batchId, status: 'completed', count_requested: 50, count_succeeded: 50, failed_indices: [],
      results: items.map((item, index) => ({
        batch_position: index, fields: item?.status === 'preview' ? item.fields : copy('Recovered'),
      })),
    });
    expect(ollamaMock.mock.calls[0][1]).toContain('Base headline');
    expect(ollamaMock.mock.calls[0][1]).toContain('Focus on value');
    expect(await finishedBatch(await resume(), token, fixture.projectA)).toEqual(done);
    await withStudioRedis(client => client.del(data));
    expect(await finishedBatch(await resume(), token, fixture.projectA)).toMatchObject({
      batch_id: batchId, count_succeeded: null, results: done.results,
    });
    expect(ollamaMock).toHaveBeenCalledTimes(30);
  });

  it('keeps completed previews on a configuration error and saves them on the next resume', async () => {
    const items = [preview(0)];
    const { batchId, resume } = await interruptBatch(fixture, token, source(), items);
    const error = 'OLLAMA_NUM_CTX must be a positive integer.';
    jest.mocked(getOllamaConfig).mockImplementationOnce(() => {
      throw new OllamaError(error, 'configuration');
    });

    const stopped = await finishedBatch(await resume(), token, fixture.projectA, ['interrupted']);
    expect(stopped).toMatchObject({ batch_id: batchId, items, error, retry_until: expect.any(Number) });
    expect(await findBatchVariations(fixture.schema, fixture.projectA, batchId)).toHaveLength(0);

    const saved = await finishedBatch(await resume({ retry_until: stopped.retry_until }), token, fixture.projectA);
    expect(saved).toMatchObject({ batch_id: batchId, status: 'completed', results: [{ fields: items[0].fields }] });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('reports new failures at original indices and compacts only saved positions', async () => {
    const saved = { ...copy('Saved 2'), cta: 'SHOP_NOW' };
    const { resume } = await interruptBatch(fixture, token, source(), [
      preview(0), failed, { status: 'preview', fields: saved, validation_warning: metaWarning },
    ]);
    ollamaMock.mockResolvedValue({ ...copy('Long'), headline: 'x'.repeat(41) });
    const done = await finishedBatch(await resume(), token, fixture.projectA);
    expect(done).toMatchObject({
      status: 'completed', count_succeeded: 2, count_failed: 1, failed_indices: [1],
      field_failures: [{ index: 1, violations: [{ field: 'headline', actual: 41 }] }],
      results: [
        { batch_position: 0, fields: copy('Saved 0'), validation_warning: null },
        { batch_position: 1, fields: saved, validation_warning: metaWarning },
      ],
    });
    expect(ollamaMock).toHaveBeenCalledTimes(2);
  });

  it('recovers a draft added after interruption even if the original source is now gone', async () => {
    const { batchId, resume } = await interruptBatch(fixture, token, {
      userId: fixture.memberUserId, source_mode: 'existing', instruction: '', tiktok_draft_id: randomUUID(),
    }, [preview(0), null]);
    const row = await createTestVariation({
      schema: fixture.schema, projectId: fixture.projectA, userId: fixture.memberUserId, status: 'draft', batchId,
    });
    expect(await finishedBatch(await resume(), token, fixture.projectA)).toMatchObject({
      batch_id: batchId, status: 'completed', count_requested: null, count_succeeded: null,
      count_failed: null, failed_indices: null, results: [{ id: Number(row.id) }],
    });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('rejects client overrides, inaccessible projects and expired records without starting a batch', async () => {
    const { batchId, resume, status, before, data } = await interruptBatch(fixture, token, source(), [null]);
    const request = { project_id: String(fixture.projectA), retry_until: before.retry_until };
    expect((await retryBatch(batchId, '', request)).status).toBe(401);
    expect((await retryBatch('not-a-uuid', token, request)).status).toBe(400);
    for (const body of [
      { base_copy: copy('Replaced') }, { items: [preview(0)] }, { retry_until: undefined },
      { retry_until: String(before.retry_until) }, { retry_until: 1.5 }, { project_id: undefined },
    ]) {
      expect((await resume(body)).status).toBe(400);
    }
    expect((await resume({ project_id: String(fixture.projectB) })).status).toBe(403);
    const replay = await generateBatch(1, { batch_id: batchId });
    expect(replay.status).toBe(202);
    expect(await status()).toEqual(before);
    await withStudioRedis(client => client.del(data));
    expect((await resume()).status).toBe(404);
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('shares previews with other project members but denies recovery even with the exact deadline', async () => {
    const other = { ...source(), userId: fixture.inactiveUserId };
    const { resume, status, before, data } = await interruptBatch(fixture, token, other, [preview(0), null]);
    expect(before.retry_until).toBeNull();
    const deadline = await withStudioRedis(client => client.pExpireTime(data));
    expect((await resume({ retry_until: deadline })).status).toBe(403);
    expect(await status()).toEqual(before);
    expect(ollamaMock).not.toHaveBeenCalled();
  });
});

describe('TikTok drafts and Meta creatives as existing sources', () => {
  const draftIds: string[] = [];
  const sourceText = 'Taste our new tea after work.';
  const sourceCta = 'Reserve a tasting';
  const generated = { ad_text: 'Your next tea break is sorted', call_to_action: 'SHOP_NOW' };

  async function createDraft(author: number, text: string, cta: string | null) {
    const id = await createTikTokDraft(author, text, cta);
    draftIds.push(id);
    return id;
  }

  afterAll(async () => {
    await prisma.tikTokAdDraft.deleteMany({ where: { id: { in: draftIds } } });
  });

  function generateExisting(source: Record<string, unknown>, project = fixture.projectA) {
    return generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token,
      body: { project_id: String(project), platform: 'tiktok', source_mode: 'existing', ...source },
    }));
  }

  it('reads the caller\'s draft and saves a reference in each authorized project', async () => {
    const id = await createDraft(fixture.memberUserId, sourceText, sourceCta);
    const source = { tiktok_draft_id: id.toUpperCase(), creative_id: '' };
    const denied = await generateExisting({ tiktok_draft_id: randomUUID() }, fixture.projectB);
    expect(denied.status).toBe(403);
    expect(ollamaMock).not.toHaveBeenCalled();

    await addMember(fixture.schema, fixture.projectB, fixture.memberUserId);
    try {
      ollamaMock.mockResolvedValue(generated);
      for (const project of [fixture.projectA, fixture.projectB]) {
        const response = await generateExisting(source, project);
        const batch = await finishedBatch(response, token, project);
        expect(batch).toMatchObject({ status: 'completed', count_succeeded: 1, count_failed: 0 });
        const [row] = await findBatchVariations(fixture.schema, project, String(batch.batch_id));
        expect(row.baseCopy).toEqual({ source_kind: 'tiktok_draft' });

        const detail = await getVariation(
          studioRequest(`/api/ad_copy_variation/variations/${row.slug}/`, { token }),
          { params: { id: row.slug } }
        );
        expect(detail.status).toBe(200);
        const draft = await readJson(detail);
        expect(draft).toMatchObject({
          id: Number(row.id), project: Number(project), platform: 'tiktok', source_mode: 'existing',
          source_ref: `tiktok_draft:${id}`, creative: null,
        });
        expect(draft.fields).toEqual(generated);
        expect(draft).not.toHaveProperty('base_copy');
      }
      expect(ollamaMock).toHaveBeenCalledTimes(2);
      for (const [, prompt] of ollamaMock.mock.calls) {
        expect(prompt).toContain(sourceText);
        expect(prompt).toContain(sourceCta);
      }
    } finally {
      await prisma.$executeRaw`
        DELETE FROM ${tenantTable(fixture.schema, 'core_projectmember')}
        WHERE project_id = ${fixture.projectB} AND user_id = ${BigInt(fixture.memberUserId)}`;
    }
  });

  it('uses TikTok source fields when generating for Meta', async () => {
    const id = await createDraft(fixture.memberUserId, sourceText, sourceCta);
    ollamaMock.mockResolvedValue(copy('Rewritten'));
    const response = await generateExisting({ tiktok_draft_id: id, platform: 'meta' });
    const batch = await finishedBatch(response, token, fixture.projectA);
    expect(batch.status).toBe('completed');
    expect(ollamaMock.mock.calls[0][1]).toContain(sourceText);
    expect(ollamaMock.mock.calls[0][1]).toContain(sourceCta);
  });

  it.each([null, ''])('uses a draft with CTA %j as a caption source', async cta => {
    const id = await createDraft(fixture.memberUserId, sourceText, cta);
    ollamaMock.mockResolvedValue(generated);
    const response = await generateExisting({ tiktok_draft_id: id, creative_id: null });
    const batch = await finishedBatch(response, token, fixture.projectA);
    expect(batch.status).toBe('completed');
    expect(ollamaMock.mock.calls[0][1]).toContain(sourceText);
  });

  it('gives the same unavailable-source response for another author and a deleted draft', async () => {
    const other = await createDraft(fixture.inactiveUserId, sourceText, sourceCta);
    const deleted = await createDraft(fixture.memberUserId, sourceText, sourceCta);
    await prisma.tikTokAdDraft.delete({ where: { id: deleted } });
    for (const id of [other, deleted]) {
      const response = await generateExisting({ tiktok_draft_id: id });
      expect(response.status).toBe(404);
      expect(Object.values(await readJson(response))).toContain(
        'This source draft is unavailable. Open one of your TikTok drafts and select Generate variations.'
      );
    }
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('keeps the interruption unchanged if draft authorship or creative access fails on resume', async () => {
    const other = await createDraft(fixture.inactiveUserId, sourceText, sourceCta);
    for (const source of [{ tiktok_draft_id: other }, { creative_id: String(fixture.creativeB) }]) {
      const { resume, status, before } = await interruptBatch(fixture, token, {
        userId: fixture.memberUserId, source_mode: 'existing', instruction: '', ...source,
      }, [{ status: 'preview', fields: copy('Ready') }]);
      expect((await resume()).status).toBe(404);
      expect(await status()).toEqual(before);
    }
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('rejects blank source text, an invalid UUID and two sources before generation', async () => {
    const blank = await createDraft(fixture.memberUserId, ' \t\n ', null);
    const valid = await createDraft(fixture.memberUserId, sourceText, sourceCta);
    for (const source of [
      { tiktok_draft_id: blank },
      { tiktok_draft_id: 'invalid' },
      { tiktok_draft_id: valid, creative_id: Number(fixture.creativeA) },
    ]) {
      expect((await generateExisting(source)).status).toBe(400);
    }
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('keeps the missing-source error when both IDs are blank', async () => {
    const response = await generateExisting({ creative_id: '  ', tiktok_draft_id: null });
    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({ error: 'creative_id required for source_mode=existing' });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '  '])('uses Meta as the source with TikTok draft ID %j', async draftId => {
    ollamaMock.mockResolvedValue(generated);
    const response = await generateExisting({ creative_id: Number(fixture.creativeA), tiktok_draft_id: draftId });
    const batch = await finishedBatch(response, token, fixture.projectA);
    expect(batch.status).toBe('completed');
    expect(ollamaMock.mock.calls[0][1]).toContain('Fixture creative title');
    const rows = await findBatchVariations(fixture.schema, fixture.projectA, String(batch.batch_id));
    expect(rows).toMatchObject([{
      platform: 'tiktok', fields: generated, creativeId: fixture.creativeA, sourceRef: '', baseCopy: null,
    }]);
  });
});

describe('batch generate failure handling', () => {
  it('completes a partially failed batch and persists only what succeeded', async () => {
    // This case checks provider failure counts regardless of which item succeeds.
    let call = 0;
    ollamaMock.mockImplementation(async () => {
      call += 1;
      if (call > 1) throw new Error('model exploded');
      return copy('Generated');
    });

    const response = await generateBatch(4);
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({
      status: 'completed',
      count_requested: 4,
      count_succeeded: 1,
      count_failed: 3,
    });
    expect(body.results).toEqual([expect.objectContaining({ platform: 'meta' })]);
    expect(body.failed_indices).toHaveLength(3);
    expect(body).not.toHaveProperty('field_failures');

    const results = body.results as { id: number }[];
    const persisted = await findVariationsByIdsAnyProject(
      fixture.schema,
      results.map((row) => BigInt(row.id))
    );
    expect(persisted).toHaveLength(1);
  });

  it('retries only over-limit items and saves the two compliant copies', async () => {
    const direct = { ...copy('Direct'), cta: 'SHOP_NOW' };
    const corrected = { ...copy('Corrected'), cta: 'Unsupported' };
    mockBatchReplies([
      direct,
      { ...copy('Rejected'), hook: Array(11).fill('a').join(' ') },
      { ...copy('First draft'), headline: 'x'.repeat(41) },
    ], feedback => feedback.includes('hook:')
      ? { ...copy('Rejected again'), description: 'x'.repeat(126) }
      : corrected);

    const response = await generateBatch(3);
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({
      status: 'completed',
      count_succeeded: 2, count_failed: 1, failed_indices: [1],
      results: [
        { cta: 'SHOP_NOW', validation_warning: null },
        { cta: 'SHOP_NOW', validation_warning: metaWarning },
      ],
      field_failures: [
        { index: 1, violations: [{ field: 'description', rule: 'max_chars', actual: 126, limit: 125 }] },
      ],
    });
    expect(ollamaMock).toHaveBeenCalledTimes(5);
    const [system, original] = ollamaMock.mock.calls[0];
    const retries = ollamaMock.mock.calls.filter(([, prompt]) => prompt !== original);
    const feedback = retries.map(([systemPrompt, prompt]) => {
      expect(systemPrompt).toBe(system);
      expect(prompt.startsWith(original)).toBe(true);
      return prompt.slice(original.length);
    });
    const hookFeedback = feedback.find(text => text.includes('hook:'));
    const headlineFeedback = feedback.find(text => text.includes('headline:'));
    expect(hookFeedback).toContain('hook: 11 words (maximum 10)');
    expect(hookFeedback).not.toMatch(/headline|description|cta/);
    expect(headlineFeedback).toContain('headline: 41 characters (maximum 40)');
    expect(headlineFeedback).not.toMatch(/hook|description|cta/);

    const rows = await findBatchVariations(fixture.schema, fixture.projectA, String(body.batch_id));
    expect(rows).toMatchObject([{ ...direct, batchPosition: 0 }, { ...corrected, cta: 'SHOP_NOW', batchPosition: 1 }]);
  });

  it('reports both hook violations when only length checks fail', async () => {
    ollamaMock.mockResolvedValue({ ...copy('Long'), hook: Array(11).fill('word').join(' ') });
    const response = await generateBatch(1);
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({
      status: 'failed',
      count_succeeded: 0, count_failed: 1, results: [], failed_indices: [0],
      field_failures: [{ index: 0, violations: [
        { field: 'hook', rule: 'max_words', actual: 11, limit: 10 },
        { field: 'hook', rule: 'max_chars', actual: 54, limit: 50 },
      ] }],
    });
    expect(body).not.toHaveProperty('error');
    expect(ollamaMock).toHaveBeenCalledTimes(2);
    await expect(findBatchVariations(fixture.schema, fixture.projectA, String(body.batch_id)))
      .resolves.toHaveLength(0);
  });

  it('reports sorted failures and saves no drafts after mixed retry failures', async () => {
    const longHeadline = { ...copy('First'), headline: 'a'.repeat(41) };
    const longDescription = { ...copy('Third'), description: 'b'.repeat(127) };
    mockBatchReplies([
      longHeadline,
      { ...copy('Second'), hook: Array(11).fill('a').join(' ') },
      longDescription,
    ], async feedback => {
      if (feedback.includes('headline:')) {
        // Let the other retries finish before item 0 returns its headline.
        await setImmediate();
        return longHeadline;
      }
      if (feedback.includes('description:')) return longDescription;
      throw new Error('Ollama disconnected on retry');
    });

    const response = await generateBatch(3);
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({
      status: 'failed',
      count_succeeded: 0, count_failed: 3, results: [], failed_indices: [0, 1, 2],
      field_failures: [
        { index: 0, violations: [{ field: 'headline', rule: 'max_chars', actual: 41, limit: 40 }] },
        { index: 2, violations: [{ field: 'description', rule: 'max_chars', actual: 127, limit: 125 }] },
      ],
      error: 'Ollama disconnected on retry',
    });
    expect(ollamaMock).toHaveBeenCalledTimes(6);
    await expect(findBatchVariations(fixture.schema, fixture.projectA, String(body.batch_id)))
      .resolves.toHaveLength(0);
  });

  it('persists nothing when the whole batch fails', async () => {
    ollamaMock.mockRejectedValue(new Error('model exploded'));
    const before = await countVariations(fixture.schema, {
      projectId: fixture.projectA,
    });

    const id = randomUUID();
    const response = await generateBatch(3, { batch_id: id });
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body).toMatchObject({
      batch_id: id,
      status: 'failed',
      count_requested: 3,
      count_succeeded: 0,
      count_failed: 3,
      results: [],
    });
    expect(await readLatestBatch(token, fixture.projectA)).toEqual({ batch_id: id, count: 0, results: [] });
    const replay = await generateBatch(3, { batch_id: id });
    expect(await finishedBatch(replay, token, fixture.projectA)).toEqual(body);
    const resume = await retryBatch(id, token, {
      project_id: String(fixture.projectA), retry_until: Date.now() + 60_000,
    });
    expect(await finishedBatch(resume, token, fixture.projectA)).toEqual(body);
    expect(ollamaMock).toHaveBeenCalledTimes(3);

    const after = await countVariations(fixture.schema, {
      projectId: fixture.projectA,
    });
    expect(after).toBe(before);
  });

  it('shows a manual draft added to a failed batch without regenerating or changing the failure counts', async () => {
    ollamaMock.mockRejectedValue(new Error('model exploded'));
    const id = randomUUID();
    const first = await generateBatch(1, { batch_id: id });
    const failed = await finishedBatch(first, token, fixture.projectA);
    expect(failed).toMatchObject({ status: 'failed', count_succeeded: 0, count_failed: 1, results: [] });

    const created = await createVariation(studioRequest('/api/ad_copy_variation/variations/', {
      token,
      body: { project: String(fixture.projectA), source_mode: 'custom', batch_id: id, fields: copy('Manual') },
    }));
    expect(created.status).toBe(201);
    const draft = await readJson(created);
    const replay = await generateBatch(1, { batch_id: id });
    expect(await finishedBatch(replay, token, fixture.projectA)).toEqual({ ...failed, results: [draft] });
    expect(await readLatestBatch(token, fixture.projectA)).toEqual({ batch_id: id, count: 1, results: [draft] });
    expect(ollamaMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the Ollama provider error', async () => {
    ollamaMock.mockRejectedValue(
      new Error('Unable to connect to Ollama.')
    );
    errorMessageMock.mockReturnValue(
      'Unable to connect to Ollama.'
    );

    const response = await generateBatch(2);
    const body = await finishedBatch(response, token, fixture.projectA);

    expect(body).toMatchObject({
      status: 'failed',
      count_requested: 2,
      count_succeeded: 0,
      count_failed: 2,
      results: [],
      error: 'Unable to connect to Ollama.',
    });
  });

  it('keeps every batch member on one shared batch_id', async () => {
    ollamaMock
      .mockResolvedValueOnce(copy('Zebra'))
      .mockResolvedValueOnce(copy('Apple'))
      .mockResolvedValueOnce(copy('Mango'));

    const response = await generateBatch(3);
    const body = await finishedBatch(response, token, fixture.projectA);
    expect(body.status).toBe('completed');
    const results = body.results as { id: number; batch_position: number }[];
    expect(results.map((row) => row.batch_position)).toEqual([0, 1, 2]);
    const rows = await findVariationsByIdsAnyProject(
      fixture.schema,
      results.map((row) => BigInt(row.id))
    );

    expect(new Set(rows.map((row) => row.batchId)).size).toBe(1);
    expect(rows[0].batchId).toBe(body.batch_id);
    expect(rows.map((row) => row.batchPosition).sort()).toEqual([0, 1, 2]);
  });
});

describe('batch slug allocation', () => {
  it('persists two concurrent identical 50-item batches with unique slugs', async () => {
    ollamaMock.mockResolvedValue(copy('Same'));

    const firstId = randomUUID();
    const secondId = randomUUID();
    const [firstResponse, secondResponse] = await Promise.all([
      generateBatch(50, { batch_id: firstId }),
      generateBatch(50, { batch_id: secondId }),
    ]);

    const [firstBody, secondBody] = await Promise.all([
      finishedBatch(firstResponse, token, fixture.projectA),
      finishedBatch(secondResponse, token, fixture.projectA),
    ]);

    expect(firstBody).toMatchObject({ status: 'completed', count_succeeded: 50 });
    expect(secondBody).toMatchObject({ status: 'completed', count_succeeded: 50 });
    expect(firstBody.batch_id).toBe(firstId);
    expect(secondBody.batch_id).toBe(secondId);
    const replay = await generateBatch(50, { batch_id: firstId });
    expect(await finishedBatch(replay, token, fixture.projectA)).toEqual(firstBody);
    expect(ollamaMock).toHaveBeenCalledTimes(100);
    expect(await findBatchVariations(fixture.schema, fixture.projectA, firstId)).toHaveLength(50);

    const results = [
      ...(firstBody.results as { slug: string }[]),
      ...(secondBody.results as { slug: string }[]),
    ];

    expect(results).toHaveLength(100);
    results.forEach((row) => expect(row.slug).toMatch(/\S/));
    expect(new Set(results.map((row) => row.slug)).size).toBe(100);
  });
});

describe('batch persistence atomicity', () => {
  it('persists nothing when row 3 of 5 fails', async () => {
    const batchId = randomUUID();
    const rows = Array.from({ length: 5 }, (_, index) => ({
      platform: 'meta',
      fields: copy(`Atomic ${index}`),
      sourceMode: 'custom',
      sourceRef: '',
      instruction: '',
      modelName: 'test-model',
      promptVersion: 'v1',
      batchId,
      batchPosition: index,
      status: 'draft',
      createdById: BigInt(fixture.memberUserId),
      creativeId: null,
      projectId: fixture.projectA,
      slug: `atomic-${batchId}-${index}`,
    }));
    rows[2].fields.cta = 'X'.repeat(65);

    await expect(insertVariations(fixture.schema, rows)).rejects.toThrow();
    await expect(
      findBatchVariations(fixture.schema, fixture.projectA, batchId)
    ).resolves.toHaveLength(0);
  });
});
