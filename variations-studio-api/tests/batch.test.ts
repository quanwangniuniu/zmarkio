import { randomUUID } from 'crypto';
import { setImmediate } from 'node:timers/promises';
import { GET as getVariation } from '@/app/api/ad_copy_variation/variations/[id]/route';
import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { callOllamaJson, getOllamaErrorMessage, } from '@/src/ai/providers/ollama';
import type { CopyJson } from '@/src/ai/types';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import {
  countVariations,
  findVariationsByIdsAnyProject,
  findBatchVariations,
  insertVariations,
} from '@/lib/variationStore';

import {
  addMember,
  createTikTokDraft,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
} from './support/fixtures';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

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

function generateBatch(count: number, options: { platform?: unknown; base_copy?: CopyJson } = {}) {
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
    expect(response.status).toBe(200);
    await expect(readJson(response)).resolves.toMatchObject({ results: [{ platform: 'meta' }] });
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
      { ad_text: adText + '茶', call_to_action: 'SHOP_NOW' },
      { ad_text: 'Join our tea tasting', call_to_action: 'unlisted button' },
    ], () => ({ ad_text: adText, call_to_action: 'download now' }));

    const response = await generateBatch(2, { platform: 'tiktok', base_copy: baseCopy });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({ count_succeeded: 2, count_failed: 0 });
    expect(ollamaMock).toHaveBeenCalledTimes(3);
    const prompts = ollamaMock.mock.calls.map(([, prompt]) => prompt);
    expect(prompts[0]).toContain(baseCopy.ad_text);
    expect(prompts).toContainEqual(expect.stringContaining('ad_text: 102 characters (maximum 100)'));

    const rows = await findBatchVariations(fixture.schema, fixture.projectA, String(body.batch_id));
    expect(rows).toMatchObject([
      { platform: 'tiktok', fields: { ad_text: adText, call_to_action: 'DOWNLOAD_NOW' } },
      { platform: 'tiktok', fields: { ad_text: 'Join our tea tasting', call_to_action: 'LEARN_MORE' } },
    ]);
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
        expect(response.status).toBe(200);
        const batch = await readJson(response);
        expect(batch).toMatchObject({ count_succeeded: 1, count_failed: 0 });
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
    expect(response.status).toBe(200);
    expect(ollamaMock.mock.calls[0][1]).toContain(sourceText);
    expect(ollamaMock.mock.calls[0][1]).toContain(sourceCta);
  });

  it.each([null, ''])('uses a draft with CTA %j as a caption source', async cta => {
    const id = await createDraft(fixture.memberUserId, sourceText, cta);
    ollamaMock.mockResolvedValue(generated);
    expect((await generateExisting({ tiktok_draft_id: id, creative_id: null })).status).toBe(200);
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
    expect(response.status).toBe(200);
    const batch = await readJson(response);
    expect(ollamaMock.mock.calls[0][1]).toContain('Fixture creative title');
    const rows = await findBatchVariations(fixture.schema, fixture.projectA, String(batch.batch_id));
    expect(rows).toMatchObject([{
      platform: 'tiktok', fields: generated, creativeId: fixture.creativeA, sourceRef: '', baseCopy: null,
    }]);
  });
});

describe('batch generate failure handling', () => {
  it('reports a partial failure as 200 and persists only what succeeded', async () => {
    // This case checks provider failure counts regardless of which item succeeds.
    let call = 0;
    ollamaMock.mockImplementation(async () => {
      call += 1;
      if (call > 1) throw new Error('model exploded');
      return copy('Generated');
    });

    const response = await generateBatch(4);

    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({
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
    const direct = copy('Direct');
    const corrected = copy('Corrected');
    mockBatchReplies([
      direct,
      { ...copy('Rejected'), hook: Array(11).fill('a').join(' ') },
      { ...copy('First draft'), headline: 'x'.repeat(41) },
    ], feedback => feedback.includes('hook:')
      ? { ...copy('Rejected again'), description: 'x'.repeat(126) }
      : corrected);

    const response = await generateBatch(3);
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({
      count_succeeded: 2, count_failed: 1, failed_indices: [1],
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
    expect(rows).toMatchObject([{ ...direct, batchPosition: 0 }, { ...corrected, batchPosition: 1 }]);
  });

  it('returns 502 with both hook violations when only length checks fail', async () => {
    ollamaMock.mockResolvedValue({ ...copy('Long'), hook: Array(11).fill('word').join(' ') });
    const response = await generateBatch(1);
    expect(response.status).toBe(502);
    const body = await readJson(response);
    expect(body).toMatchObject({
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

  it('returns 502 with sorted failures and saves no drafts after mixed retry failures', async () => {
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
    expect(response.status).toBe(502);
    const body = await readJson(response);
    expect(body).toMatchObject({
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

  it('returns 502 and persists nothing when the whole batch fails', async () => {
    ollamaMock.mockRejectedValue(new Error('model exploded'));
    const before = await countVariations(fixture.schema, {
      projectId: fixture.projectA,
    });

    const response = await generateBatch(3);

    expect(response.status).toBe(502);
    await expect(readJson(response)).resolves.toMatchObject({
      count_requested: 3,
      count_succeeded: 0,
      count_failed: 3,
      results: [],
    });

    const after = await countVariations(fixture.schema, {
      projectId: fixture.projectA,
    });
    expect(after).toBe(before);
  });

  it('surfaces the Ollama provider error', async () => {
    ollamaMock.mockRejectedValue(
      new Error('Unable to connect to Ollama.')
    );
    errorMessageMock.mockReturnValue(
      'Unable to connect to Ollama.'
    );

    const response = await generateBatch(2);

    expect(response.status).toBe(502);
    const body = await readJson(response);

    expect(body).toMatchObject({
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

    expect(response.status).toBe(200);
    const body = await readJson(response);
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

    const [firstResponse, secondResponse] = await Promise.all([
      generateBatch(50),
      generateBatch(50),
    ]);

    expect(firstResponse.status).toBe(200);
    expect(secondResponse.status).toBe(200);

    const [firstBody, secondBody] = await Promise.all([
      readJson(firstResponse),
      readJson(secondResponse),
    ]);

    expect(firstBody.count_succeeded).toBe(50);
    expect(secondBody.count_succeeded).toBe(50);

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
