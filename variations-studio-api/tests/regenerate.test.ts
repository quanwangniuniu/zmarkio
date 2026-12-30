import { randomUUID } from 'crypto';

import { GET as getVariation } from '@/app/api/ad_copy_variation/variations/[id]/route';
import { POST as generate } from '@/app/api/ad_copy_variation/variations/generate/route';
import { POST as moreLikeThis } from '@/app/api/ad_copy_variation/variations/[id]/more_like_this/route';
import { POST as regenerate } from '@/app/api/ad_copy_variation/variations/[id]/regenerate/route';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import { BrowserlessError, fetchUrlText } from '@/lib/urlFetch';
import { findBatchVariations, findVariationById, insertVariation, VARIATION_TABLE } from '@/lib/variationStore';
import { callOllamaJson } from '@/src/ai/providers/ollama';
import { ApiError } from '@/src/platform/http';

import {
  addMember,
  createTestVariation,
  createTikTokDraft,
  createUser,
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
let teammateId: number | undefined;

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
});

afterAll(async () => {
  await teardownStudioFixture(fixture);
  if (teammateId !== undefined) {
    await prisma.$executeRaw`DELETE FROM public.core_customuser WHERE id = ${BigInt(teammateId)}`;
  }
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

function callRegenerate(slug: string, body: Record<string, unknown> = {}, callerToken = token) {
  return regenerate(
    studioRequest(`/api/ad_copy_variation/variations/${slug}/regenerate/`, { token: callerToken, body }),
    { params: { id: slug } }
  );
}

function callMoreLikeThis(slug: string, body: Record<string, unknown>, callerToken = token) {
  return moreLikeThis(
    studioRequest(`/api/ad_copy_variation/variations/${slug}/more_like_this/`, { token: callerToken, body }),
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

  it('clears the fallback warning when a replacement supplies the same CTA directly', async () => {
    const { batchId, rows: [draft] } = await createBatch(['draft']);
    ollamaMock.mockResolvedValueOnce({ ...copy('First'), cta: 'Unsupported' })
      .mockResolvedValueOnce({ ...copy('Second'), cta: 'SHOP_NOW' });

    const first = await readJson(await callRegenerate(draft.slug));
    expect(first.results).toMatchObject([{
      cta: 'SHOP_NOW', validation_warning: { field: 'cta', rule: 'cta_fallback', replacement: 'SHOP_NOW' },
    }]);

    const second = await readJson(await callRegenerate(draft.slug));
    expect(second.results).toMatchObject([{ cta: 'SHOP_NOW', validation_warning: null }]);
    expect(await batchRows(batchId)).toMatchObject([{ id: draft.id, validationWarning: null }]);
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

describe('regenerating from a TikTok draft', () => {
  const privateText = 'Original caption from the personal draft';
  const sharedCopy = { ad_text: 'Caption shared with the project', call_to_action: 'SHOP_NOW' };
  const unavailable = { detail: 'This source draft is unavailable. Open one of your TikTok drafts and select Generate variations.' };
  let draftId = '';
  let slug: string;
  let batchId: string;

  beforeEach(async () => {
    draftId = await createTikTokDraft(fixture.memberUserId, privateText, 'Shop now');
    ollamaMock.mockResolvedValue(sharedCopy);
    const response = await generate(studioRequest('/api/ad_copy_variation/variations/generate/', {
      token, body: {
        project_id: String(fixture.projectA), platform: 'tiktok', source_mode: 'existing', tiktok_draft_id: draftId,
      },
    }));
    const batch = await finishedBatch(response, token, fixture.projectA);
    expect(batch.status).toBe('completed');
    batchId = String(batch.batch_id);
    slug = (batch.results as { slug: string }[])[0].slug;
    ollamaMock.mockClear();
  });

  afterEach(async () => {
    if (draftId) await prisma.tikTokAdDraft.deleteMany({ where: { id: draftId } });
  });

  async function expectDeniedInBothModes(callerToken: string) {
    const before = await batchRows(batchId);
    for (const mode of ['replace', 'sibling']) {
      const response = await callRegenerate(slug, { mode }, callerToken);
      expect(response.status).toBe(404);
      await expect(readJson(response)).resolves.toEqual(unavailable);
    }
    expect(ollamaMock).not.toHaveBeenCalled();
    expect(await batchRows(batchId)).toEqual(before);
  }

  it('uses the latest source for replace, sibling and regeneration of that sibling', async () => {
    const source = { sourceRef: `tiktok_draft:${draftId}`, creativeId: null, baseCopy: { source_kind: 'tiktok_draft' } };
    const revisedCta = 'Book a tea tasting';
    await prisma.tikTokAdDraft.update({
      where: { id: draftId }, data: { adText: 'New source caption', callToAction: revisedCta },
    });
    const rewritten = { ...sharedCopy, ad_text: 'Rewritten project caption' };
    ollamaMock.mockResolvedValue(rewritten);

    for (const mode of ['replace', 'sibling']) {
      const response = await callRegenerate(slug, { mode });
      expect(response.status).toBe(200);
      expect(ollamaMock.mock.lastCall?.[1]).toContain('New source caption');
      expect(ollamaMock.mock.lastCall?.[1]).toContain(revisedCta);
    }
    expect(ollamaMock).toHaveBeenCalledTimes(2);
    const rows = await batchRows(batchId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ ...source, slug, fields: rewritten });
    expect(rows[1]).toMatchObject({ ...source, fields: rewritten });
    expect(rows[1].slug).not.toBe(slug);

    await prisma.tikTokAdDraft.update({ where: { id: draftId }, data: { adText: 'Latest caption for the sibling' } });
    const response = await callRegenerate(rows[1].slug);
    expect(response.status).toBe(200);
    expect(ollamaMock.mock.lastCall?.[1]).toContain('Latest caption for the sibling');
    expect(await batchRows(batchId)).toHaveLength(2);
  });

  it('lets a teammate read and vary shared copy while protecting the personal source', async () => {
    teammateId = await createUser(fixture.organizationId, true);
    await addMember(fixture.schema, fixture.projectA, teammateId);
    const teammateToken = await accessToken(teammateId);
    const detail = await getVariation(
      studioRequest(`/api/ad_copy_variation/variations/${slug}/`, { token: teammateToken }), { params: { id: slug } }
    );
    expect(detail.status).toBe(200);
    await expect(readJson(detail)).resolves.toMatchObject({ fields: sharedCopy });
    await expectDeniedInBothModes(teammateToken);

    const response = await callMoreLikeThis(slug, { count: 1 }, teammateToken);
    expect(response.status).toBe(200);
    const prompt = ollamaMock.mock.calls[0][1];
    expect(prompt).toContain(sharedCopy.ad_text);
    expect(prompt).not.toContain(privateText);
    const rows = await batchRows(batchId);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      sourceMode: 'custom', sourceRef: '', baseCopy: sharedCopy, createdById: BigInt(teammateId),
    });
  });

  it('preserves the batch in both modes if the author deleted the original draft', async () => {
    await prisma.tikTokAdDraft.delete({ where: { id: draftId } });
    await expectDeniedInBothModes(token);
  });

  it('keeps a pre-existing manual reference inert and honors its Meta creative if present', async () => {
    const table = tenantTable(fixture.schema, VARIATION_TABLE);
    // The old manual-create API allowed this exact source_ref with no source marker.
    await prisma.$executeRaw`UPDATE ${table} SET base_copy = NULL WHERE slug = ${slug}`;
    const before = await batchRows(batchId);
    expect((await callRegenerate(slug)).status).toBe(400);
    expect(ollamaMock).not.toHaveBeenCalled();
    expect(await batchRows(batchId)).toEqual(before);

    await prisma.$executeRaw`UPDATE ${table} SET creative_id = ${fixture.creativeA} WHERE slug = ${slug}`;
    expect((await callRegenerate(slug)).status).toBe(200);
    const prompt = ollamaMock.mock.calls[0][1];
    expect(prompt).toContain('Fixture creative title');
    expect(prompt).not.toContain(privateText);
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
