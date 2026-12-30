import { POST as analyseRoute } from '@/app/api/ad_copy_variation/library/[kind]/[id]/analyse/route';
import { GET as findSimilarRoute } from '@/app/api/ad_copy_variation/library/[kind]/[id]/find-similar/route';
import { POST as promoteRoute } from '@/app/api/ad_copy_variation/library/[kind]/[id]/promote/route';
import { GET as getItem } from '@/app/api/ad_copy_variation/library/[kind]/[id]/route';
import { POST as createItem } from '@/app/api/ad_copy_variation/library/[kind]/route';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import { fetchUrlText } from '@/lib/urlFetch';
import { OllamaError, callOllamaStructured, embedTexts } from '@/src/ai/providers/ollama';
import { analyseSource, promoteSimilar } from '@/src/domains/library';
import { countSourceDimensions, findLibraryItem, insertLibraryItem, type LibraryRow } from '@/src/repo';

import { addMember, setupStudioFixture, teardownStudioFixture, type StudioFixture } from './support/fixtures';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

jest.mock('@/src/ai/providers/ollama', () => ({
  ...jest.requireActual('@/src/ai/providers/ollama'),
  callOllamaStructured: jest.fn(),
  embedTexts: jest.fn(),
}));

jest.mock('@/lib/urlFetch', () => ({
  ...jest.requireActual('@/lib/urlFetch'),
  fetchUrlText: jest.fn(),
}));

const analysisMock = callOllamaStructured as jest.MockedFunction<typeof callOllamaStructured>;
const embedMock = embedTexts as jest.MockedFunction<typeof embedTexts>;
const fetchMock = fetchUrlText as jest.MockedFunction<typeof fetchUrlText>;
const BASE = '/api/ad_copy_variation/library';

const BASE_DIMENSIONS = {
  platform: 'tiktok',
  content_format: 'short_video',
  content_objective: 'conversion',
  industry: 'beauty',
  topic: 'topic-source',
  audience: 'audience-source',
  creative_concept: 'concept-source',
  hook: 'hook-source',
  narrative_structure: 'narrative-source',
  emotional_mechanism: 'emotion-source',
  messaging: 'messaging-source',
};

type ResultBody = {
  score: number;
  summary: string;
  source: { id: number; title: string };
  reasons: { dimension: string }[];
  shared_patterns: { dimension: string }[];
  differences: unknown[];
};

const vectorIndex = new Map<string, number>();

function vectorFor(text: string): number[] {
  if (!vectorIndex.has(text)) vectorIndex.set(text, vectorIndex.size);
  const vector = new Array(768).fill(0);
  vector[vectorIndex.get(text)!] = 1;
  return vector;
}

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
  analysisMock.mockReset();
  embedMock.mockReset();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue('Rendered page text');
  embedMock.mockImplementation(async (texts) => texts.map(vectorFor));
});

async function analysed(
  label: string,
  overrides: Partial<typeof BASE_DIMENSIONS> = {},
  options: { projectId?: bigint; url?: string } = {},
): Promise<LibraryRow> {
  const source = await insertLibraryItem(fixture.schema, 'sources', {
    project_id: options.projectId ?? fixture.projectA,
    url: options.url ?? `https://example.test/${label}`,
    platform: 'tiktok',
    title: `${label} title`,
  });
  analysisMock.mockResolvedValueOnce({ ...BASE_DIMENSIONS, ...overrides });
  return analyseSource(fixture.schema, source);
}

function call(
  handler: typeof analyseRoute,
  kind: string,
  id: unknown,
  path: string,
  method = 'POST',
) {
  return handler(
    studioRequest(`${BASE}/${kind}/${id}/${path}`, { token, method }),
    { params: { kind, id: String(id) } },
  );
}

function findSimilar(id: unknown, query = '') {
  return call(findSimilarRoute, 'sources', id, `find-similar/${query}`, 'GET');
}

describe('analysing a source', () => {
  it('saves the eleven dimensions and one vector per described dimension, keeping the notes', async () => {
    const source = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA,
      url: 'https://example.test/analyse',
      title: 'Morning routine',
      analysis: { notes: 'Transcript: wait for the last step' },
    });
    analysisMock.mockResolvedValueOnce(BASE_DIMENSIONS);

    const response = await call(analyseRoute, 'sources', source.id, 'analyse/');

    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({
      analysis: { notes: 'Transcript: wait for the last step', dimensions: BASE_DIMENSIONS },
    });
    const prompt = analysisMock.mock.calls[0][1];
    expect(prompt).toContain('Rendered page text');
    expect(prompt).toContain('Transcript: wait for the last step');
    expect(prompt).toContain('Morning routine');
    expect(embedMock).toHaveBeenCalledWith([
      'topic-source', 'audience-source', 'concept-source', 'hook-source',
      'narrative-source', 'emotion-source', 'messaging-source',
    ]);
    expect(await countSourceDimensions(fixture.schema, source.id)).toBe(7);
  });

  it('falls back to the title and notes when the page cannot be read', async () => {
    const source = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA, url: 'https://example.test/unreadable', title: 'Only a title',
    });
    fetchMock.mockRejectedValue(new Error('blocked'));
    analysisMock.mockResolvedValueOnce(BASE_DIMENSIONS);

    expect((await call(analyseRoute, 'sources', source.id, 'analyse/')).status).toBe(200);
    expect(analysisMock.mock.calls[0][1]).toContain('(the page could not be read)');
  });

  it('refuses when there is nothing to analyse', async () => {
    const source = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA, url: 'https://example.test/empty',
    });
    fetchMock.mockRejectedValue(new Error('blocked'));

    const response = await call(analyseRoute, 'sources', source.id, 'analyse/');

    expect(response.status).toBe(422);
    expect(analysisMock).not.toHaveBeenCalled();
  });

  it('saves nothing when the model fails', async () => {
    const source = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA, url: 'https://example.test/model-down', title: 'Model down',
    });
    analysisMock.mockRejectedValueOnce(new OllamaError('Unable to connect to Ollama at http://ollama.test.', 'connection'));

    const response = await call(analyseRoute, 'sources', source.id, 'analyse/');

    expect(response.status).toBe(502);
    expect(await readJson(response)).toEqual({ error: 'Unable to connect to Ollama at http://ollama.test.' });
    expect(await countSourceDimensions(fixture.schema, source.id)).toBe(0);
  });

  it('only analyses sources the user can open', async () => {
    const other = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectB, url: 'https://example.test/other-project', title: 'Other',
    });
    const pattern = await insertLibraryItem(fixture.schema, 'patterns', {
      project_id: fixture.projectB, source_id: other.id, name: 'Pattern',
    });

    expect((await call(analyseRoute, 'sources', other.id, 'analyse/')).status).toBe(403);
    expect((await call(analyseRoute, 'patterns', pattern.id, 'analyse/')).status).toBe(404);
  });
});

describe('finding similar content', () => {
  let source: LibraryRow;

  it('asks for an analysis first', async () => {
    const unanalysed = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA, url: 'https://example.test/not-analysed',
    });

    const response = await findSimilar(unanalysed.id);

    expect(response.status).toBe(409);
    expect(await readJson(response)).toEqual({ error: 'Analyse this source before finding similar content.' });
  });

  it('gives an honest message instead of weak results while the library is small', async () => {
    source = await analysed('source');

    const response = await findSimilar(source.id);

    expect(response.status).toBe(200);
    const body = await readJson(response);
    expect(body.results).toEqual([]);
    expect(body.message).toMatch(/^Only \d+ other analysed sources? (is|are) in your projects\. Analyse at least 5/);
  });

  it('ranks by pattern similarity and explains every result', async () => {
    const close = await analysed('close', { emotional_mechanism: 'emotion-close' });
    const partial = await analysed('partial', {
      narrative_structure: 'narrative-partial',
      emotional_mechanism: 'emotion-partial',
      topic: 'topic-partial',
      audience: 'audience-partial',
      messaging: 'messaging-partial',
      industry: 'finance',
    });
    const textual = await analysed('textual', {
      hook: 'hook-textual',
      creative_concept: 'concept-textual',
      narrative_structure: 'narrative-textual',
      emotional_mechanism: 'emotion-textual',
    });
    const duplicate = await analysed('duplicate');
    await analysed('same-url', { emotional_mechanism: 'emotion-close' }, { url: 'https://example.test/source/' });
    const otherPlatform = await analysed('other-platform', { platform: 'youtube', emotional_mechanism: 'emotion-close' });

    const response = await findSimilar(source.id);

    expect(response.status).toBe(200);
    const body = await readJson(response);
    const results = body.results as ResultBody[];
    const ids = results.map((result) => result.source.id);
    expect(body.message).toBeNull();
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining([Number(close.id), Number(otherPlatform.id)]));
    expect(ids[2]).toBe(Number(partial.id));
    expect(ids).not.toContain(Number(textual.id));
    expect(ids).not.toContain(Number(duplicate.id));
    expect(results[0].score).toBeGreaterThan(results[2].score);

    const closeResult = results.find((result) => result.source.id === Number(close.id))!;
    expect(closeResult).toMatchObject({
      score: 0.85,
      summary: 'Shares your hook, creative concept and narrative structure, but differs on emotional mechanism.',
      source: { project_id: Number(fixture.projectA), project_name: 'Studio test a', url: 'https://example.test/close' },
    });
    expect(closeResult.reasons.map((reason) => reason.dimension))
      .toEqual(['hook', 'creative_concept', 'narrative_structure']);
    expect(closeResult.shared_patterns.map((item) => item.dimension))
      .toEqual(['hook', 'creative_concept', 'narrative_structure']);
    expect(closeResult.differences).toEqual([{
      dimension: 'emotional_mechanism',
      label: 'Emotional mechanism',
      similarity: 0,
      source: 'emotion-source',
      match: 'emotion-close',
    }]);
  });

  it('never returns a match on wording alone, in either preset', async () => {
    for (const preset of ['default', 'market']) {
      const body = await readJson(await findSimilar(source.id, `?preset=${preset}`));
      const titles = (body.results as ResultBody[]).map((result) => result.source.title);
      expect(titles).not.toContain('textual title');
    }
  });

  it('filters by platform on request and rejects unknown presets', async () => {
    const body = await readJson(await findSimilar(source.id, '?same_platform=true'));
    const titles = (body.results as ResultBody[]).map((result) => result.source.title);
    expect(titles).toContain('close title');
    expect(titles).not.toContain('other-platform title');

    expect((await findSimilar(source.id, '?preset=loudest')).status).toBe(400);
  });

  it('searches every project the user belongs to and no others', async () => {
    const otherProject = await analysed('other-project', { emotional_mechanism: 'emotion-close' }, {
      projectId: fixture.projectB,
    });
    const titles = async () => ((await readJson(await findSimilar(source.id))).results as ResultBody[])
      .map((result) => result.source.title);

    expect(await titles()).not.toContain('other-project title');

    await addMember(fixture.schema, fixture.projectB, fixture.memberUserId);
    try {
      const body = await readJson(await findSimilar(source.id));
      expect(body.results).toEqual(expect.arrayContaining([
        expect.objectContaining({
          source: expect.objectContaining({ id: Number(otherProject.id), project_name: 'Studio test b' }),
        }),
      ]));
    } finally {
      await prisma.$executeRaw`
        DELETE FROM ${tenantTable(fixture.schema, 'core_projectmember')}
        WHERE project_id = ${fixture.projectB} AND user_id = ${BigInt(fixture.memberUserId)}`;
    }
  });
});

describe('saving and promoting results', () => {
  function postSimilar(sourceId: bigint, body: Record<string, unknown>) {
    return createItem(
      studioRequest(`${BASE}/similar/`, {
        token,
        body: { project_id: Number(fixture.projectA), source_id: Number(sourceId), title: 'Saved', ...body },
      }),
      { params: { kind: 'similar' } },
    );
  }

  async function saveSimilar(sourceId: bigint, url: string, extra: Record<string, unknown> = {}) {
    const response = await postSimilar(sourceId, { url, ...extra });
    expect(response.status).toBe(201);
    return readJson(response);
  }

  it('works out the explanation on the server and ignores one sent by the caller', async () => {
    const source = await analysed('save-source');
    const candidate = await analysed('save-candidate', { emotional_mechanism: 'emotion-save' });
    const forged = { summary: 'Made up.', reasons: [], shared_patterns: [], differences: [] };

    const saved = await saveSimilar(source.id, 'https://example.test/ignored', {
      match_source_id: Number(candidate.id), match_preset: 'default', similarity: 1, match: forged,
    });

    expect(saved).toMatchObject({
      url: 'https://example.test/save-candidate',
      title: 'save-candidate title',
      platform: 'tiktok',
      match: {
        summary: expect.stringMatching(/^Shares your .+, but differs on emotional mechanism\.$/),
        differences: [expect.objectContaining({ dimension: 'emotional_mechanism' })],
      },
    });
    expect(saved.similarity).toBeLessThan(1);
    expect(saved.match).not.toHaveProperty('score');
    const detail = await readJson(await getItem(
      studioRequest(`${BASE}/similar/${saved.id}/`, { token }),
      { params: { kind: 'similar', id: String(saved.id) } },
    ));
    expect(detail.match).toEqual(saved.match);

    const manual = await saveSimilar(source.id, 'https://example.test/manual', { similarity: 0.5, match: forged });
    expect(manual).toMatchObject({ similarity: 0.5, match: null });
  });

  it('refuses to save a match the server cannot confirm', async () => {
    const source = await analysed('confirm-source');
    const unrelated = await analysed('confirm-unrelated', {
      hook: 'hook-unrelated',
      creative_concept: 'concept-unrelated',
      narrative_structure: 'narrative-unrelated',
      emotional_mechanism: 'emotion-unrelated',
    });
    const hidden = await analysed('confirm-hidden', { emotional_mechanism: 'emotion-hidden' }, {
      projectId: fixture.projectB,
    });
    const close = await analysed('confirm-close', { emotional_mechanism: 'emotion-confirm' });

    for (const body of [
      { match_source_id: Number(unrelated.id) },
      { match_source_id: Number(hidden.id) },
      { match_source_id: Number(close.id), match_preset: 'loudest' },
      { match_source_id: 'abc' },
    ]) {
      expect((await postSimilar(source.id, body)).status).toBe(400);
    }
  });

  it('turns a result into a new analysed source, once', async () => {
    const source = await analysed('promote-source');
    const similar = await saveSimilar(source.id, 'https://example.test/promoted');
    analysisMock.mockResolvedValueOnce(BASE_DIMENSIONS);

    const first = await call(promoteRoute, 'similar', similar.id, 'promote/');

    expect(first.status).toBe(201);
    const promoted = await readJson(first);
    expect(promoted).toMatchObject({
      url: 'https://example.test/promoted',
      project_id: Number(fixture.projectA),
      analysis: { dimensions: BASE_DIMENSIONS },
      created: true,
      analysis_error: null,
    });
    expect(await countSourceDimensions(fixture.schema, BigInt(promoted.id as number))).toBe(7);

    const again = await call(promoteRoute, 'similar', similar.id, 'promote/');
    expect(again.status).toBe(200);
    expect(await readJson(again)).toMatchObject({ id: promoted.id, created: false });
    expect(analysisMock).toHaveBeenCalledTimes(2);
  });

  it('finds the existing source when the same URL is written differently', async () => {
    const source = await analysed('normalise-source');
    const existing = await insertLibraryItem(fixture.schema, 'sources', {
      project_id: fixture.projectA, url: 'https://example.test/normalise-target',
    });
    const similar = await saveSimilar(source.id, ' HTTPS://Example.test/normalise-target/#top');

    const response = await call(promoteRoute, 'similar', similar.id, 'promote/');

    expect(response.status).toBe(200);
    expect(await readJson(response)).toMatchObject({ id: Number(existing.id), created: false });
    expect(analysisMock).toHaveBeenCalledTimes(1);
  });

  it('creates one source when the same result is promoted several times at once', async () => {
    const source = await analysed('concurrent-source');
    const similar = await saveSimilar(source.id, 'https://example.test/concurrent');
    const row = await findLibraryItem(fixture.schema, 'similar', BigInt(similar.id as number));
    analysisMock.mockResolvedValue(BASE_DIMENSIONS);
    const table = tenantTable(fixture.schema, 'viral_source');
    const slowInsert = tenantTable(fixture.schema, 'slow_source_insert');
    await prisma.$executeRaw`
      CREATE FUNCTION ${slowInsert}() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_sleep(0.2); RETURN NEW; END $$`;
    await prisma.$executeRaw`
      CREATE TRIGGER slow_source_insert BEFORE INSERT ON ${table}
      FOR EACH ROW EXECUTE FUNCTION ${slowInsert}()`;

    let results: Awaited<ReturnType<typeof promoteSimilar>>[];
    try {
      results = await Promise.all(Array.from({ length: 4 }, () =>
        promoteSimilar({ schema: fixture.schema, userId: fixture.memberUserId, similar: row! })));
    } finally {
      await prisma.$executeRaw`DROP TRIGGER slow_source_insert ON ${table}`;
      await prisma.$executeRaw`DROP FUNCTION ${slowInsert}()`;
    }

    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(new Set(results.map((result) => result.source.id)).size).toBe(1);
  });

  it('keeps the new source when its analysis fails', async () => {
    const source = await analysed('promote-fail-source');
    const similar = await saveSimilar(source.id, 'https://example.test/promote-fail');
    analysisMock.mockRejectedValueOnce(new OllamaError('Ollama request timed out after 5000 ms.', 'timeout'));

    const response = await call(promoteRoute, 'similar', similar.id, 'promote/');

    expect(response.status).toBe(201);
    const body = await readJson(response);
    expect(body).toMatchObject({
      url: 'https://example.test/promote-fail',
      analysis: {},
      analysis_error: 'Ollama request timed out after 5000 ms.',
    });
  });

  it('only promotes similar content', async () => {
    const source = await analysed('promote-kind');
    expect((await call(promoteRoute, 'sources', source.id, 'promote/')).status).toBe(404);
  });
});
