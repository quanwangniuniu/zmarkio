import { randomUUID } from 'crypto';

import { GET as exportVariations } from '@/app/api/ad_copy_variation/variations/export/route';
import { CSV_BOM } from '@/lib/csv';
import { prisma } from '@/lib/prisma';
import { tenantTable } from '@/lib/tenant';
import {
  VARIATION_TABLE,
  deleteVariationsByIds,
  insertVariation,
  listVariations,
} from '@/lib/variationStore';
import { getPlatformSpec } from '@/src/platforms';

import {
  createTestVariation,
  setupStudioFixture,
  teardownStudioFixture,
  type StudioFixture,
  type TestVariation,
} from './support/fixtures';
import { studioRequest } from './support/requests';
import { accessToken } from './support/tokens';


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
const FORMULA = {
  hook: '=HYPERLINK("http://evil","Open")',
  headline: '@SUM(1+1)',
  description: '-50% off this week',
  cta: '+1 free gift',
};

const GOOGLE_RSA_FIELDS = {
  headlines: ['First headline', 'Second, headline'],
  descriptions: ['Only description'],
};

let fixture: StudioFixture;
let token: string;
let batchId: string;
let draft: TestVariation;
let reviewed: TestVariation;
let tricky: TestVariation;
let unicode: TestVariation;
let googleRsa: TestVariation;
let formula: TestVariation;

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
  tricky = await createRowWithFields(TRICKY);
  unicode = await createRowWithFields(UNICODE);
  formula = await createRowWithFields(FORMULA);
  googleRsa = await createRowWithFields({}, 'google_rsa');
  await prisma.$executeRaw`
    UPDATE ${tenantTable(fixture.schema, VARIATION_TABLE)}
    SET fields = ${JSON.stringify(GOOGLE_RSA_FIELDS)}::jsonb
    WHERE id = ${googleRsa.id}`;
});

afterAll(async () => {
  await deleteVariationsByIds(
    fixture.schema,
    [draft, reviewed, tricky, unicode, formula, googleRsa].map((row) => row.id)
  );
  await teardownStudioFixture(fixture);
  await prisma.$disconnect();
});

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
    rowFor(slug: string): string[] {
      const found = body.find((cells) => cells[slugIndex] === slug);
      if (!found) throw new Error(`slug ${slug} is not in the export`);
      return found;
    },
  };
}

const projectA = () => `project_id=${fixture.projectA}`;

describe('export filters', () => {
  it('exports exactly the rows the list reports for the same filters', async () => {
    const { slugs } = await exportCsv(`${projectA()}&status=draft`);
    const listed = await listVariations(
      fixture.schema,
      { platform: 'meta', projectId: fixture.projectA, statuses: ['draft'] },
      1,
      500
    );

    expect(slugs).toEqual(listed.map((row) => row.slug));
    expect(slugs).toContain(draft.slug);
    expect(slugs).not.toContain(reviewed.slug);
  });
});

describe('export access control', () => {
  it('refuses a project the user is not an active member of', async () => {
    const response = await exportResponse(`project_id=${fixture.projectB}`);

    expect(response.status).toBe(403);
  });
});

describe('export response shape', () => {
  it('is a downloadable UTF-8 CSV, spec columns first', async () => {
    const { response, bytes, header } = await exportCsv(projectA());
    const specKeys = getPlatformSpec('meta').fields.map((field) => field.key);

    expect(response.headers.get('content-type')).toBe('text/csv; charset=utf-8');
    expect(response.headers.get('content-disposition')).toMatch(
      /^attachment; filename="variations-meta-[\dTZ:.-]+\.csv"$/
    );
    expect([...bytes.slice(0, 3)]).toEqual([...new TextEncoder().encode(CSV_BOM)]);
    expect(header).toEqual([
      ...specKeys,
      'slug',
      'batch_id',
      'created_at',
      'created_by',
    ]);
  });
});

describe('export escaping', () => {
  it('round-trips commas, quotes, newlines and non-English text', async () => {
    const { header, rowFor } = await exportCsv(projectA());
    const cell = (slug: string, name: string) => rowFor(slug)[header.indexOf(name)];

    expect(cell(tricky.slug, 'hook')).toBe(TRICKY.hook);
    expect(cell(tricky.slug, 'headline')).toBe(TRICKY.headline);
    expect(cell(tricky.slug, 'description')).toBe(TRICKY.description);
    expect(cell(unicode.slug, 'hook')).toBe(UNICODE.hook);
    expect(cell(unicode.slug, 'description')).toBe(UNICODE.description);
  });
});

describe('export formula neutralisation', () => {
  it('neutralises copy a spreadsheet would execute', async () => {
    const { header, rowFor } = await exportCsv(projectA());
    const cells = rowFor(formula.slug);
    const cell = (name: string) => cells[header.indexOf(name)];

    expect(cell('hook')).toBe(`'${FORMULA.hook}`);
    expect(cell('cta')).toBe(`'${FORMULA.cta}`);
  });
});

describe('export across platforms', () => {
  it("uses the platform's own field keys, a repeated field in one cell", async () => {
    const { header, rowFor } = await exportCsv(`${projectA()}&platform=google_rsa`);

    expect(header).toEqual([
      'headlines',
      'descriptions',
      'slug',
      'batch_id',
      'created_at',
      'created_by',
    ]);
    const cells = rowFor(googleRsa.slug);
    expect(cells[0]).toBe('First headline | Second, headline');
    expect(cells[1]).toBe('Only description');
  });
});
