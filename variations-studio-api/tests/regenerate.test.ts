import { randomUUID } from 'crypto';

import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { POST as moreLikeThis } from '@/app/api/ad_copy_variation/variations/[id]/more_like_this/route';
import { POST as regenerate } from '@/app/api/ad_copy_variation/variations/[id]/regenerate/route';
import { prisma } from '@/lib/prisma';
import { BrowserlessError, fetchUrlText } from '@/lib/urlFetch';
import { findBatchVariations, findVariationById, insertVariation } from '@/lib/variationStore';
import { callOllamaJson } from '@/src/ai/providers/ollama';
import { ApiError } from '@/src/platform/http';

import {
  createTestVariation,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
  type TestVariation,
} from './support/fixtures';
import { finishedBatch } from './support/generation';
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
  };
});

jest.mock('@/lib/urlFetch', () => ({
  ...jest.requireActual('@/lib/urlFetch'),
  fetchUrlText: jest.fn(),
}));

const ollamaMock = callOllamaJson as jest.MockedFunction<typeof callOllamaJson>;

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
  ollamaMock.mockReset();
  ollamaMock.mockResolvedValue(copy('Generated'));
});

function copy(label: string) {
  return {
    hook: `${label} hook`,
    headline: `${label} headline`,
    description: `${label} description`,
    cta: 'LEARN_MORE',
  };
}

function callRegenerate(slug: string, body: Record<string, unknown> = {}) {
  return regenerate(
    studioRequest(`/api/ad_copy_variation/variations/${slug}/regenerate/`, { token, body }),
    { params: { id: slug } }
  );
}

function callMoreLikeThis(slug: string, body: Record<string, unknown>) {
  return moreLikeThis(
    studioRequest(`/api/ad_copy_variation/variations/${slug}/more_like_this/`, { token, body }),
    { params: { id: slug } }
  );
}

async function createBatch(statuses: string[], extra: { instruction?: string } = {}) {
  const batchId = randomUUID();
  const rows: TestVariation[] = [];
  for (const [index, status] of statuses.entries()) {
    rows.push(await createTestVariation({
      schema: fixture.schema,
      projectId: fixture.projectA,
      userId: fixture.memberUserId,
      status,
      batchId,
      batchPosition: index,
      ...extra,
    }));
  }
  return { batchId, rows };
}

function batchRows(batchId: string) {
  return findBatchVariations(fixture.schema, fixture.projectA, batchId);
}

describe('regenerate', () => {
  it('replaces one draft in place and leaves the rest of the batch untouched', async () => {
    const { batchId, rows } = await createBatch(['draft', 'draft', 'reviewed'], { instruction: 'Keep it short' });
    const before = await batchRows(batchId);

    const response = await callRegenerate(rows[1].slug, { instruction: 'Mention free shipping' });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({ batch_id: batchId, count_succeeded: 1, count_failed: 0 });

    const prompt = ollamaMock.mock.calls[0][1];
    expect(prompt).toContain('Fixture headline');
    expect(prompt).toContain('Keep it short\nMention free shipping');

    const after = await batchRows(batchId);
    expect(after).toHaveLength(3);
    expect(after[0]).toEqual(before[0]);
    expect(after[2]).toEqual(before[2]);
    expect(after[1]).toMatchObject({
      id: rows[1].id,
      slug: rows[1].slug,
      batchPosition: 1,
      status: 'draft',
      instruction: 'Keep it short\nMention free shipping',
      modelName: 'test-model',
      fields: copy('Generated'),
    });
  });

  it('adds a sibling at the same batch_position, including for a reviewed row', async () => {
    const { batchId, rows } = await createBatch(['draft', 'reviewed']);
    const before = await batchRows(batchId);

    const response = await callRegenerate(rows[1].slug, { mode: 'sibling' });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    const [sibling] = body.results as Array<Record<string, unknown>>;
    expect(sibling).toMatchObject({ batch_id: batchId, batch_position: 1, status: 'draft' });
    expect(sibling.slug).not.toBe(rows[1].slug);

    const after = await batchRows(batchId);
    expect(after).toHaveLength(3);
    expect(after.slice(0, 2)).toEqual(before);
  });

  it('rejects regenerating a reviewed row in place without calling the model', async () => {
    const { rows } = await createBatch(['reviewed']);

    const response = await callRegenerate(rows[0].slug);
    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({
      error: 'Only draft variations can be regenerated in place',
    });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('rejects an unknown mode', async () => {
    const { rows } = await createBatch(['draft']);
    const response = await callRegenerate(rows[0].slug, { mode: 'append' });
    expect(response.status).toBe(400);
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('reuses the saved custom base copy as the source', async () => {
    const baseCopy = copy('Original source');
    const generated = await generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token,
      body: { project_id: String(fixture.projectA), source_mode: 'custom', base_copy: baseCopy },
    }));
    const batch = await finishedBatch(generated, token, fixture.projectA);
    const [draft] = batch.results as Array<{ id: number; slug: string }>;
    expect((await findVariationById(fixture.schema, BigInt(draft.id)))?.baseCopy).toEqual(baseCopy);

    ollamaMock.mockClear();
    const response = await callRegenerate(draft.slug);
    expect(response.status).toBe(200);
    expect(ollamaMock.mock.calls[0][1]).toContain('Original source headline');
  });

  it('reloads the creative for existing-mode drafts', async () => {
    const draft = await createTestVariation({
      schema: fixture.schema,
      projectId: fixture.projectA,
      userId: fixture.memberUserId,
      status: 'draft',
      sourceMode: 'existing',
      creativeId: fixture.creativeA,
    });

    const response = await callRegenerate(draft.slug);
    expect(response.status).toBe(200);
    expect(ollamaMock.mock.calls[0][1]).toContain('Fixture creative title');
  });

  it.each([
    { status: 200, error: null },
    { status: 502, error: new BrowserlessError('Page fetch failed: status=404') },
    { status: 400, error: new ApiError(400, 'URL host resolves to a non-public address') },
  ])('resolves the saved URL synchronously and returns $status', async ({ status, error }) => {
    const batchId = randomUUID();
    const url = 'https://example.com/landing';
    const draft = await insertVariation(fixture.schema, {
      sourceMode: 'external_url', sourceRef: url, platform: 'meta', fields: copy('Original'),
      instruction: '', modelName: 'fixture', promptVersion: 'fixture',
      batchId, batchPosition: 0, status: 'draft', slug: `studio-test-${randomUUID()}`,
      createdById: BigInt(fixture.memberUserId), creativeId: null, projectId: fixture.projectA,
    });
    const fetchMock = jest.mocked(fetchUrlText).mockReset();
    if (error) fetchMock.mockRejectedValueOnce(error);
    else fetchMock.mockResolvedValueOnce('Original landing page');

    const response = await callRegenerate(draft.slug);
    expect(fetchMock).toHaveBeenCalledWith(url);
    expect(response.status).toBe(status);
    const body = await readJson(response);
    if (error) {
      expect(body.error).toBe(error.message);
      if (status === 502) expect(body).toMatchObject({ batch_id: batchId, count_failed: 1, results: [] });
      expect(ollamaMock).not.toHaveBeenCalled();
      expect(await batchRows(batchId)).toEqual([draft]);
    } else {
      expect(body).toMatchObject({ batch_id: batchId, count_succeeded: 1 });
      expect(ollamaMock.mock.calls[0][1]).toContain('Original landing page');
      expect(await batchRows(batchId)).toMatchObject([{ id: draft.id, fields: copy('Generated') }]);
    }
  });

  it('denies a draft in a project the user is not a member of', async () => {
    const response = await callRegenerate(fixture.draftB.slug);
    expect(response.status).toBe(403);
    expect(ollamaMock).not.toHaveBeenCalled();
  });
});

describe('more like this', () => {
  it('adds new drafts to the same batch after the last batch_position', async () => {
    const { batchId, rows } = await createBatch(['draft', 'reviewed', 'draft']);
    const before = await batchRows(batchId);

    const response = await callMoreLikeThis(rows[1].slug, { count: 2 });
    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body).toMatchObject({ batch_id: batchId, count_requested: 2, count_succeeded: 2 });
    expect(ollamaMock.mock.calls[0][1]).toContain('Fixture headline');

    const after = await batchRows(batchId);
    expect(after).toHaveLength(5);
    expect(after.slice(0, 3)).toEqual(before);
    expect(after.slice(3).map((row) => [row.batchPosition, row.status, row.sourceMode]))
      .toEqual([[3, 'draft', 'custom'], [4, 'draft', 'custom']]);
  });

  it('keeps positions unique when requests run at the same time', async () => {
    const { batchId, rows } = await createBatch(['draft']);

    const responses = await Promise.all([
      callMoreLikeThis(rows[0].slug, { count: 2 }),
      callMoreLikeThis(rows[0].slug, { count: 2 }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);

    const positions = (await batchRows(batchId)).map((row) => row.batchPosition);
    expect(positions).toEqual([0, 1, 2, 3, 4]);
  });

  it('rejects a draft that is not part of a batch', async () => {
    const row = await insertVariation(fixture.schema, {
      sourceMode: 'custom',
      sourceRef: '',
      platform: 'meta',
      fields: copy('Loose'),
      instruction: '',
      modelName: 'fixture',
      promptVersion: 'fixture',
      batchId: null,
      batchPosition: null,
      status: 'draft',
      createdById: BigInt(fixture.memberUserId),
      creativeId: null,
      projectId: fixture.projectA,
      slug: `studio-test-${randomUUID()}`,
    });

    const response = await callMoreLikeThis(row.slug, { count: 1 });
    expect(response.status).toBe(400);
    await expect(readJson(response)).resolves.toEqual({ error: 'variation is not part of a batch' });
    expect(ollamaMock).not.toHaveBeenCalled();
  });

  it('rejects an invalid count', async () => {
    const { rows } = await createBatch(['draft']);
    const response = await callMoreLikeThis(rows[0].slug, { count: 0 });
    expect(response.status).toBe(400);
    expect(ollamaMock).not.toHaveBeenCalled();
  });
});
