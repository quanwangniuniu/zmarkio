import { randomUUID } from 'crypto';

import { GET as exportVariations } from '@/app/api/ad_copy_variation/variations/export/route';
import { CSV_BOM, csvRow } from '@/lib/csv';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import {
  VARIATION_TABLE,
  deleteVariationsByIds,
  insertVariation,
  listVariations,
} from '@/lib/variationStore';
import { getPlatformSpec, listPlatformIds } from '@/src/platforms';

import {
  createTestVariation,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
  type TestVariation,
} from './support/fixtures';
import { readJson, studioRequest } from './support/requests';
import { accessToken } from './support/tokens';

/**
 * Delimiters and non-ASCII text that must survive the round trip. Kept as the
 * literal expectation so a failure prints the exact byte that was mangled.
 */
const TRICKY = {
  hook: 'Hook, with comma',
  headline: 'She said "ship it"',
  description: 'Line one\r\nLine two',
  cta: 'LEARN_MORE',
};
const UNICODE = {
  hook: '咖啡馆发现，就在身边',
  headline: 'Café ☕ naïve — prêt',
  description: 'Ограничено: 50% скидка',
  cta: 'LEARN_MORE',
};
/**
 * Copy a spreadsheet would execute if the export did not neutralise it. The
 * last two lead with characters that are ordinary in ad copy, so they also pin
 * the cost of the prefix set lib/csv.ts shares with the csm report.
 */
const FORMULA = {
  hook: '=HYPERLINK("http://evil","Open")',
  headline: '@SUM(1+1)',
  description: '-50% off this week',
  cta: '+1 free gift',
};

/** TikTok generates, and its field keys are not Meta's. */
const GOOGLE_RSA_FIELDS = {
  headlines: ['First headline', 'Second, headline'],
  descriptions: ['Only description'],
};
const TIKTOK = {
  ad_text: 'Swipe up, "free" today',
  call_to_action: 'SHOP_NOW',
};

let fixture: StudioFixture;
let token: string;
let batchId: string;
let draft: TestVariation;
let reviewed: TestVariation;
let external: TestVariation;
let withCreative: TestVariation;
let inOtherProject: TestVariation;
let tricky: TestVariation;
let unicode: TestVariation;
let tiktok: TestVariation;
let googleRsa: TestVariation;
let formula: TestVariation;

/** Insert a row with copy this test controls, bypassing the fixture's fixed text. */
async function createRowWithFields(
  fields: Record<string, string>,
  platform = 'meta'
): Promise<TestVariation> {
  const row = await insertVariation(fixture.schema, {
    sourceMode: 'custom',
    sourceRef: '',
    platform,
    fields,
    instruction: '',
    modelName: 'fixture',
    promptVersion: 'fixture',
    batchId: randomUUID(),
    batchPosition: 0,
    status: 'draft',
    createdById: BigInt(fixture.memberUserId),
    creativeId: null,
    projectId: fixture.projectA,
    slug: `studio-test-${randomUUID()}`,
  });
  return { id: row.id, slug: row.slug };
}

beforeAll(async () => {
  fixture = await setupStudioFixture();
  token = await accessToken(fixture.memberUserId);
  batchId = randomUUID();

  draft = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    batchId,
  });
  reviewed = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'reviewed',
  });
  external = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    sourceMode: 'external_url',
  });
  withCreative = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectA,
    userId: fixture.memberUserId,
    status: 'draft',
    creativeId: fixture.creativeA,
  });
  inOtherProject = await createTestVariation({
    schema: fixture.schema,
    projectId: fixture.projectB,
    userId: fixture.memberUserId,
    status: 'draft',
  });
  tricky = await createRowWithFields(TRICKY);
  unicode = await createRowWithFields(UNICODE);
  formula = await createRowWithFields(FORMULA);
  tiktok = await createRowWithFields(TIKTOK, 'tiktok');
  googleRsa = await createRowWithFields({}, 'google_rsa');
  // VariationInsert carries only string values, so write the repeated
  // field straight into the jsonb to exercise the string[] path.
  await prisma.$executeRaw`
    UPDATE ${tenantTable(fixture.schema, VARIATION_TABLE)}
    SET fields = ${JSON.stringify(GOOGLE_RSA_FIELDS)}::jsonb
    WHERE id = ${googleRsa.id}`;
});

afterAll(async () => {
  await deleteVariationsByIds(
    fixture.schema,
    [
      draft,
      reviewed,
      external,
      withCreative,
      inOtherProject,
      tricky,
      unicode,
      tiktok,
      googleRsa,
      formula,
    ].map((row) => row.id)
  );
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

/**
 * RFC 4180 reader, deliberately independent of lib/csv so the round trip is
 * checked by a second implementation rather than by the writer's own rules.
 */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
      i += 2;
      continue;
    }
    cell += ch;
    i += 1;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function exportResponse(query: string): Promise<Response> {
  return exportVariations(
    studioRequest(`/api/ad_copy_variation/variations/export?${query}`, { token })
  );
}

/**
 * Export, assert 200, and hand back both the raw bytes and the decoded body.
 *
 * The bytes matter: Response.text() utf-8-decodes, which swallows a leading
 * BOM, so asserting the BOM on the string would pass even if the route never
 * wrote one. Everything else reads the decoded text, which is BOM-free.
 */
async function exportCsv(query: string) {
  const response = await exportResponse(query);
  expect(response.status).toBe(200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const raw = new TextDecoder('utf-8').decode(bytes).replace(/^﻿/, '');
  const [header, ...body] = parseCsv(raw);
  const slugIndex = header.indexOf('slug');
  return {
    response,
    bytes,
    raw,
    header,
    body,
    slugs: body.map((cells) => cells[slugIndex]),
    /** The data row for a slug, as cells. */
    rowFor(slug: string): string[] {
      const found = body.find((cells) => cells[slugIndex] === slug);
      if (!found) throw new Error(`slug ${slug} is not in the export`);
      return found;
    },
  };
}

const projectA = () => `project_id=${fixture.projectA}`;

describe('export filters', () => {
  it('scopes rows to the requested project', async () => {
    const { slugs } = await exportCsv(projectA());

    expect(slugs).toContain(draft.slug);
    expect(slugs).not.toContain(inOtherProject.slug);
  });

  it('filters by a single status', async () => {
    const { slugs } = await exportCsv(`${projectA()}&status=reviewed`);

    expect(slugs).toContain(reviewed.slug);
    expect(slugs).not.toContain(draft.slug);
  });

  it('accepts a comma-separated status list', async () => {
    const { slugs } = await exportCsv(`${projectA()}&status=draft,reviewed`);

    expect(slugs).toContain(draft.slug);
    expect(slugs).toContain(reviewed.slug);
  });

  it('filters by source_mode', async () => {
    const { slugs } = await exportCsv(`${projectA()}&source_mode=external_url`);

    expect(slugs).toEqual([external.slug]);
  });

  it('filters by creative', async () => {
    const { slugs } = await exportCsv(`${projectA()}&creative=${fixture.creativeA}`);

    expect(slugs).toEqual([withCreative.slug]);
  });

  it('filters by batch_id', async () => {
    const { slugs } = await exportCsv(`${projectA()}&batch_id=${batchId}`);

    expect(slugs).toEqual([draft.slug]);
  });

  it('combines filters the same way the list does', async () => {
    const { slugs } = await exportCsv(`${projectA()}&status=draft&source_mode=custom`);

    expect(slugs).toContain(draft.slug);
    expect(slugs).not.toContain(external.slug);
    expect(slugs).not.toContain(reviewed.slug);
  });

  it('falls back to the projects the user belongs to when project_id is absent', async () => {
    const { slugs } = await exportCsv('');

    expect(slugs).toContain(draft.slug);
    expect(slugs).not.toContain(inOtherProject.slug);
  });

  it('exports exactly the rows the list reports for the same filters', async () => {
    const { slugs } = await exportCsv(`${projectA()}&status=draft`);
    const listed = await listVariations(
      fixture.schema,
      { platform: 'meta', projectId: fixture.projectA, statuses: ['draft'] },
      1,
      500
    );

    expect(slugs).toEqual(listed.map((row) => row.slug));
  });
});

describe('export access control', () => {
  it('rejects an unauthenticated request', async () => {
    const response = await exportVariations(
      studioRequest(`/api/ad_copy_variation/variations/export?${projectA()}`)
    );

    expect(response.status).toBe(401);
  });

  it('refuses a project the user is not an active member of', async () => {
    const response = await exportResponse(`project_id=${fixture.projectB}`);

    expect(response.status).toBe(403);
  });

  it('rejects an unregistered platform with 400 rather than a 500', async () => {
    const response = await exportResponse(`${projectA()}&platform=bogus`);

    expect(response.status).toBe(400);
    expect(await readJson(response)).toEqual({ error: 'unknown platform: bogus' });
  });
});

describe('export response shape', () => {
  it('is served as a downloadable UTF-8 CSV', async () => {
    const { response } = await exportCsv(projectA());

    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="variations-meta-[\dTZ:.-]+\.csv"$/
    );
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('opens with the UTF-8 BOM so Excel detects the encoding', async () => {
    const { bytes } = await exportCsv(projectA());

    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect([...bytes.slice(0, 3)]).toEqual([...new TextEncoder().encode(CSV_BOM)]);
  });

  it('terminates every row with CRLF', async () => {
    const { raw } = await exportCsv(projectA());

    expect(raw.endsWith('\r\n')).toBe(true);
    expect(raw.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('orders columns by the platform spec, then the provenance columns', async () => {
    const { header } = await exportCsv(projectA());
    const specKeys = getPlatformSpec('meta').fields.map((field) => field.key);

    expect(header.slice(0, specKeys.length)).toEqual([...specKeys]);
    expect(header).toEqual([
      'hook',
      'headline',
      'description',
      'cta',
      'slug',
      'batch_id',
      'created_at',
      'created_by',
    ]);
  });
});

describe('export escaping', () => {
  it('round-trips commas, quotes and newlines', async () => {
    const { header, rowFor } = await exportCsv(projectA());
    const cells = rowFor(tricky.slug);
    const cell = (name: string) => cells[header.indexOf(name)];

    expect(cell('hook')).toBe(TRICKY.hook);
    expect(cell('headline')).toBe(TRICKY.headline);
    expect(cell('description')).toBe(TRICKY.description);
  });

  it('round-trips non-English text', async () => {
    const { header, rowFor } = await exportCsv(projectA());
    const cells = rowFor(unicode.slug);
    const cell = (name: string) => cells[header.indexOf(name)];

    expect(cell('hook')).toBe(UNICODE.hook);
    expect(cell('headline')).toBe(UNICODE.headline);
    expect(cell('description')).toBe(UNICODE.description);
  });

  it('quotes only the cells that need it, and doubles inner quotes', async () => {
    const { raw } = await exportCsv(`${projectA()}&batch_id=${batchId}`);

    // The fixture row has no delimiters, so none of its copy may be quoted.
    expect(raw).toContain('Fixture hook,Fixture headline,Fixture description,LEARN_MORE,');

    const all = await exportCsv(projectA());
    expect(all.raw).toContain('"Hook, with comma"');
    expect(all.raw).toContain('"She said ""ship it"""');
    expect(all.raw).toContain('"Line one\r\nLine two"');
  });

  it('does not let an embedded newline add a row', async () => {
    const { body } = await exportCsv(`${projectA()}&status=draft`);
    const listed = await listVariations(
      fixture.schema,
      { platform: 'meta', projectId: fixture.projectA, statuses: ['draft'] },
      1,
      500
    );

    expect(body).toHaveLength(listed.length);
    body.forEach((cells) => expect(cells).toHaveLength(8));
  });

  it('escapes at the cell level, independent of the route', () => {
    expect(csvRow(['plain', 'a,b', 'say "hi"', 'one\r\ntwo'])).toBe(
      'plain,"a,b","say ""hi""","one\r\ntwo"\r\n'
    );
  });

  it('writes an empty cell for null and undefined rather than the word', () => {
    expect(csvRow([null, undefined, ''])).toBe(',,\r\n');
  });

  it('renders dates as ISO-8601 and bigints without a suffix', () => {
    expect(csvRow([new Date('2026-12-05T04:40:26.505Z'), BigInt(42)])).toBe(
      '2026-12-05T04:40:26.505Z,42\r\n'
    );
  });
});

describe('export formula neutralisation', () => {
  it('neutralises copy a spreadsheet would execute', async () => {
    const { header, rowFor } = await exportCsv(projectA());
    const cells = rowFor(formula.slug);
    const cell = (name: string) => cells[header.indexOf(name)];

    expect(cell('hook')).toBe(`'${FORMULA.hook}`);
    expect(cell('headline')).toBe(`'${FORMULA.headline}`);
    expect(cell('description')).toBe(`'${FORMULA.description}`);
    expect(cell('cta')).toBe(`'${FORMULA.cta}`);
  });

  it('neutralises every prefix a spreadsheet treats as a formula', () => {
    expect(csvRow(['=1+1', '@SUM(A1)', '-1+1', '+1+1', '\tx', '\rx'])).toBe(
      `'=1+1,'@SUM(A1),'-1+1,'+1+1,'\tx,"'\rx"\r\n`
    );
  });

  /**
   * The apostrophe is part of the file, so copy that legitimately leads with
   * '-' or '+' reaches the platform upload carrying it. Pinned deliberately:
   * narrowing the prefix set is a product decision, not a cleanup.
   */
  it('carries the apostrophe into copy that legitimately leads with - or +', () => {
    expect(csvRow(['-50% off', '+1 free gift'])).toBe(
      `'-50% off,'+1 free gift\r\n`
    );
  });

  it('leaves a formula character that does not lead the cell alone', () => {
    expect(csvRow(['price = 10', 'a@b.com'])).toBe('price = 10,a@b.com\r\n');
  });
});

describe('export across platforms', () => {
  /**
   * The columns come from the registry, so a platform added upstream must not
   * be able to break the export. An earlier version mapped Meta's four columns
   * by hand and threw on any other field key, which surfaced as a 500.
   */
  it('exports a non-Meta platform using its own field keys', async () => {
    const { header, rowFor } = await exportCsv(`${projectA()}&platform=tiktok`);

    expect(header).toEqual([
      'ad_text',
      'call_to_action',
      'slug',
      'batch_id',
      'created_at',
      'created_by',
    ]);
    const cells = rowFor(tiktok.slug);
    expect(cells[0]).toBe(TIKTOK.ad_text);
    expect(cells[1]).toBe(TIKTOK.call_to_action);
  });

  it('keeps each platform to its own rows', async () => {
    const { slugs } = await exportCsv(`${projectA()}&platform=tiktok`);

    expect(slugs).toEqual([tiktok.slug]);
    expect(slugs).not.toContain(draft.slug);
  });

  it('collapses a repeated field into one cell', async () => {
    const { header, rowFor } = await exportCsv(`${projectA()}&platform=google_rsa`);

    expect(header.slice(0, 2)).toEqual(['headlines', 'descriptions']);
    const cells = rowFor(googleRsa.slug);
    expect(cells[0]).toBe('First headline | Second, headline');
    expect(cells[1]).toBe('Only description');
  });

  it('answers 200 for every registered platform', async () => {
    for (const platform of listPlatformIds()) {
      const response = await exportResponse(`${projectA()}&platform=${platform}`);

      expect([platform, response.status]).toEqual([platform, 200]);
      await response.text();
    }
  });
});
