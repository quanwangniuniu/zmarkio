import { POST as applyPattern } from '@/app/api/ad_copy_variation/library/[kind]/[id]/apply/route';
import {
  DELETE as deleteItem,
  GET as getItem,
  PATCH as patchItem,
} from '@/app/api/ad_copy_variation/library/[kind]/[id]/route';
import { GET as listItems, POST as createItem } from '@/app/api/ad_copy_variation/library/[kind]/route';
import { fetchUrlText } from '@/lib/urlFetch';
import { prisma } from '@/lib/prisma';
import { callOllamaJson, OllamaError } from '@/src/ai/providers/ollama';
import { insertLibraryItem } from '@/src/repo';

import { setupStudioFixture, teardownStudioFixture, type StudioFixture } from './support/fixtures';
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
const fetchMock = fetchUrlText as jest.MockedFunction<typeof fetchUrlText>;
const BASE = '/api/ad_copy_variation/library';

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
  fetchMock.mockReset();
});

async function create(kind: string, body: Record<string, unknown>) {
  return createItem(
    studioRequest(`${BASE}/${kind}/`, { token, body: { project_id: Number(fixture.projectA), ...body } }),
    { params: { kind } },
  );
}

async function createOk(kind: string, body: Record<string, unknown>) {
  const response = await create(kind, body);
  expect(response.status).toBe(201);
  return readJson(response);
}

function list(kind: string, query = '') {
  return listItems(
    studioRequest(`${BASE}/${kind}/?project_id=${fixture.projectA}${query}`, { token }),
    { params: { kind } },
  );
}

function item(kind: string, id: unknown, method = 'GET', body?: Record<string, unknown>) {
  const request = studioRequest(`${BASE}/${kind}/${id}/`, { token, method, body });
  const context = { params: { kind, id: String(id) } };
  if (method === 'DELETE') return deleteItem(request, context);
  if (method === 'PATCH') return patchItem(request, context);
  return getItem(request, context);
}

async function createChain(label: string) {
  const source = await createOk('sources', {
    url: `https://example.test/${label}`,
    platform: 'tiktok',
    title: `${label} source`,
    analysis: { notes: `${label} analysis` },
  });
  const pattern = await createOk('patterns', {
    source_id: source.id,
    name: `${label} pattern`,
    description: 'Open with a question, then reveal the answer',
    tags: ['question', label],
  });
  const content = await createOk('contents', {
    pattern_id: pattern.id,
    brief: `${label} brief`,
    platform: 'meta',
    body: { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'LEARN_MORE' },
  });
  return { source, pattern, content };
}

describe('saving and retrieving', () => {
  it('saves every type and opens a generation with its pattern, source and evaluation', async () => {
    const { source, pattern, content } = await createChain('retrieve');
    const similar = await createOk('similar', {
      source_id: source.id, url: 'https://example.test/similar', title: 'Look-alike', similarity: 0.82,
    });
    expect(similar).toMatchObject({ similarity: 0.82, source: { id: source.id } });

    const evaluated = await item('contents', content.id, 'PATCH', { score: 74.5, evaluation: { notes: 'Strong hook' } });
    expect(evaluated.status).toBe(200);

    const improved = await createOk('contents', {
      parent_id: content.id,
      body: { hook: 'Better hook', headline: 'Headline', description: 'Description', cta: 'LEARN_MORE' },
    });
    expect(improved).toMatchObject({
      pattern_id: pattern.id, parent_id: content.id, brief: 'retrieve brief', platform: 'meta',
    });

    const detail = await readJson(await item('contents', content.id));
    expect(detail).toMatchObject({
      score: 74.5,
      evaluation: { notes: 'Strong hook' },
      created_by_id: fixture.memberUserId,
      pattern: { id: pattern.id, name: 'retrieve pattern' },
      source: { id: source.id, url: 'https://example.test/retrieve', analysis: { notes: 'retrieve analysis' } },
      parent: null,
      versions: [{ id: improved.id }],
    });

    const sourceDetail = await readJson(await item('sources', source.id));
    expect(sourceDetail).toMatchObject({
      patterns: [{ id: pattern.id }],
      similar_content: [{ id: similar.id }],
    });
  });

  it('searches and filters within the project', async () => {
    await createChain('alpha');
    await createChain('beta');

    const bySearch = await readJson(await list('patterns', '&q=ALPHA'));
    expect(bySearch.count).toBe(1);
    expect(bySearch.results).toEqual([expect.objectContaining({ name: 'alpha pattern' })]);

    const byTag = await readJson(await list('patterns', '&tag=beta'));
    expect((byTag.results as { name: string }[]).map(row => row.name)).toEqual(['beta pattern']);

    const byPlatform = await readJson(await list('sources', '&platform=tiktok&q=beta'));
    expect(byPlatform.count).toBe(1);
    const wrongPlatform = await readJson(await list('sources', '&platform=youtube&q=beta'));
    expect(wrongPlatform.count).toBe(0);

    const literal = await readJson(await list('sources', '&q=%25'));
    expect(literal.count).toBe(0);
  });

  it('rejects invalid input and unknown types', async () => {
    expect((await create('sources', { url: 'ftp://example.test' })).status).toBe(400);
    expect((await create('patterns', { name: 'No source' })).status).toBe(400);
    expect((await create('contents', { pattern_id: 1, brief: 'b', platform: 'nope', body: {} })).status).toBe(400);
    expect((await create('unknown', { url: 'https://example.test' })).status).toBe(404);
    expect((await item('sources', 'abc')).status).toBe(404);
  });

  it('only lets generated content be updated', async () => {
    const { source } = await createChain('patch');
    expect((await item('sources', source.id, 'PATCH', { score: 1 })).status).toBe(405);
  });
});

describe('project scoping', () => {
  async function otherProjectPattern(label: string) {
    const source = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectB, url: `https://example.test/${label}-other`,
    });
    return insertLibraryItem(fixture.schema, 'patterns', {
      project_id: fixture.projectB, source_id: source.id, name: 'Other project pattern',
    });
  }

  it('keeps other projects out', async () => {
    const otherSource = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectB, url: 'https://example.test/other',
    });

    expect((await listItems(
      studioRequest(`${BASE}/sources/?project_id=${fixture.projectB}`, { token }),
      { params: { kind: 'sources' } },
    )).status).toBe(403);
    expect((await item('sources', otherSource.id)).status).toBe(403);
    expect((await create('patterns', { source_id: Number(otherSource.id), name: 'Cross project' })).status).toBe(400);
    expect((await createItem(
      studioRequest(`${BASE}/sources/`, { token, body: { project_id: Number(fixture.projectB), url: 'https://x.test' } }),
      { params: { kind: 'sources' } },
    )).status).toBe(403);
  });

  it('rejects links to another project in the database itself', async () => {
    const { source, pattern, content } = await createChain('db-scope');
    const otherPattern = await otherProjectPattern('db-scope');
    const inProjectB = { project_id: fixture.projectB };
    const copy = { brief: 'Brief', platform: 'meta', body: {} };
    const crossProjectInserts = [
      () => insertLibraryItem(fixture.schema, 'patterns', { ...inProjectB, source_id: BigInt(source.id as number), name: 'Cross' }),
      () => insertLibraryItem(fixture.schema, 'similar', {
        ...inProjectB, source_id: BigInt(source.id as number), url: 'https://example.test/cross',
      }),
      () => insertLibraryItem(fixture.schema, 'contents', { ...inProjectB, ...copy, pattern_id: BigInt(pattern.id as number) }),
      () => insertLibraryItem(fixture.schema, 'contents', {
        ...inProjectB, ...copy, pattern_id: otherPattern.id, parent_id: BigInt(content.id as number),
      }),
    ];

    for (const insert of crossProjectInserts) {
      await expect(insert()).rejects.toMatchObject({ meta: { code: '23503' } });
    }
  });

  it('only improves generated content from the same project', async () => {
    const otherPattern = await otherProjectPattern('parent');
    const otherContent = await insertLibraryItem(fixture.schema, 'contents', {
      project_id: fixture.projectB, pattern_id: otherPattern.id, brief: 'Other brief', platform: 'meta', body: {},
    });
    const body = { hook: 'Hook', headline: 'Headline', description: 'Description', cta: 'LEARN_MORE' };

    for (const parentId of [Number(otherContent.id), 999999999]) {
      const response = await create('contents', { parent_id: parentId, body });
      expect(response.status).toBe(400);
      expect(await readJson(response)).toEqual({
        error: 'parent_id does not match a generated content in this project',
      });
    }
  });

  it('requires authentication', async () => {
    const response = await listItems(
      studioRequest(`${BASE}/sources/?project_id=${fixture.projectA}`),
      { params: { kind: 'sources' } },
    );
    expect(response.status).toBe(401);
  });
});

describe('deleting', () => {
  it('blocks deleting a source that patterns still use, then allows it once they are gone', async () => {
    const { source, pattern, content } = await createChain('delete');

    const blocked = await item('sources', source.id, 'DELETE');
    expect(blocked.status).toBe(409);
    expect(await readJson(blocked)).toEqual({
      error: 'This source still has linked items (patterns: 1). Delete those first.',
      dependents: { patterns: 1 },
    });

    expect((await item('patterns', pattern.id, 'DELETE')).status).toBe(409);
    expect((await item('contents', content.id, 'DELETE')).status).toBe(204);
    expect((await item('patterns', pattern.id, 'DELETE')).status).toBe(204);
    expect((await item('sources', source.id, 'DELETE')).status).toBe(204);
    expect((await item('sources', source.id)).status).toBe(404);
  });
});

describe('applying a saved pattern', () => {
  const tooLong = { hook: 'Hook', headline: 'H'.repeat(60), description: 'Description', cta: 'learn more' };

  function apply(id: unknown, body: Record<string, unknown>, kind = 'patterns') {
    return applyPattern(
      studioRequest(`${BASE}/${kind}/${id}/apply/`, { token, body }),
      { params: { kind, id: String(id) } },
    );
  }

  it('generates from the stored pattern without analysing the source again', async () => {
    const { source, pattern } = await createChain('apply');
    ollamaMock.mockResolvedValue({
      hook: 'New hook', headline: 'New headline', description: 'New description', cta: 'learn more',
    });

    const response = await apply(pattern.id, { brief: 'Launch our new running shoe', platform: 'meta' });

    expect(response.status).toBe(201);
    expect(await readJson(response)).toMatchObject({
      pattern_id: pattern.id,
      brief: 'Launch our new running shoe',
      platform: 'meta',
      model_name: 'test-model',
      body: { hook: 'New hook', headline: 'New headline', cta: 'LEARN_MORE' },
      validation_warning: null,
      source: { id: source.id },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ollamaMock).toHaveBeenCalledTimes(1);
    const prompt = ollamaMock.mock.calls[0][1];
    expect(prompt).toContain('apply pattern');
    expect(prompt).toContain('Open with a question, then reveal the answer');
    expect(prompt).toContain('Launch our new running shoe');
  });

  it('keeps the fallback warning when reopening generated content', async () => {
    const { pattern } = await createChain('apply-fallback');
    ollamaMock.mockResolvedValue({ ...tooLong, headline: 'Short headline', cta: 'Unsupported' });

    const content = await readJson(await apply(pattern.id, { brief: 'Brief', platform: 'meta' }));
    const expected = {
      body: { cta: 'SHOP_NOW' },
      validation_warning: { field: 'cta', rule: 'cta_fallback', replacement: 'SHOP_NOW' },
    };
    expect(content).toMatchObject(expected);
    expect(await readJson(await item('contents', content.id))).toMatchObject(expected);
    expect(ollamaMock).toHaveBeenCalledTimes(1);
  });

  it('retries copy that breaks a platform limit once', async () => {
    const { pattern } = await createChain('apply-retry');
    ollamaMock.mockResolvedValueOnce(tooLong).mockResolvedValueOnce({ ...tooLong, headline: 'Short headline' });

    const response = await apply(pattern.id, { brief: 'Brief', platform: 'meta' });

    expect(response.status).toBe(201);
    expect(await readJson(response)).toMatchObject({ body: { headline: 'Short headline' } });
    expect(ollamaMock).toHaveBeenCalledTimes(2);
  });

  it('saves nothing when the retry still breaks a limit or the provider is down', async () => {
    const { pattern, content } = await createChain('apply-fail');

    ollamaMock.mockResolvedValue(tooLong);
    const overLimit = await apply(pattern.id, { brief: 'Brief', platform: 'meta' });
    expect(overLimit.status).toBe(502);
    expect((await readJson(overLimit)).error).toMatch(/^Generated copy did not meet the platform limits: /);
    expect(ollamaMock).toHaveBeenCalledTimes(2);

    ollamaMock.mockReset();
    ollamaMock.mockRejectedValue(new Error('offline'));
    const outage = await apply(pattern.id, { brief: 'Brief', platform: 'meta' });
    expect(outage.status).toBe(502);
    expect(await readJson(outage)).toEqual({ error: 'Generation failed. Please try again.' });

    const providerError = new OllamaError('Ollama request failed: model unavailable', 'request_failed', 500);
    ollamaMock.mockRejectedValue(providerError);
    const failed = await apply(pattern.id, { brief: 'Brief', platform: 'meta' });
    expect(failed.status).toBe(502);
    expect(await readJson(failed)).toEqual({ error: providerError.message });

    const detail = await readJson(await item('patterns', pattern.id));
    expect(detail.contents).toEqual([expect.objectContaining({ id: content.id })]);
  });

  it('returns 502 before calling the model when concurrency is invalid', async () => {
    const { pattern } = await createChain('apply-concurrency');
    const env = jest.replaceProperty(process, 'env', { ...process.env, OLLAMA_CONCURRENCY: '0' });
    try {
      const response = await apply(pattern.id, { brief: 'Brief', platform: 'meta' });
      expect(response.status).toBe(502);
      expect(await readJson(response)).toEqual({ error: 'OLLAMA_CONCURRENCY must be a positive integer.' });
      expect(ollamaMock).not.toHaveBeenCalled();
    } finally {
      env.restore();
    }
  });

  it('requires a brief and a pattern', async () => {
    const { source, pattern } = await createChain('apply-errors');

    expect((await apply(pattern.id, { brief: ' ' })).status).toBe(400);
    expect((await apply(source.id, { brief: 'x' }, 'sources')).status).toBe(404);
  });
});
