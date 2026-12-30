import { serializePlatform } from '@/lib/platforms';
import {
  assertPlatformSpec,
  createPlatformRegistry,
  getPlatformSpec,
  listPlatformIds,
  type PlatformSpec,
} from '@/src/platforms';
import { applyCtaPolicy, resolveCtaPolicy } from '@/src/platforms/cta';
import { googleRsaSpec } from '@/src/platforms/googleRsa';
import { metaSpec } from '@/src/platforms/meta';

const [rsaHeadlines] = googleRsaSpec.fields;

const freeTextSpec: PlatformSpec = {
  ...metaSpec,
  id: 'custom_free_text',
  fields: [
    { key: 'title', label: 'Title', type: 'string', required: true, limits: {} },
    { key: 'body', label: 'Body', type: 'string', required: false, limits: { maxWords: 100 } },
    { key: 'action', label: 'Action', type: 'string', required: true, limits: { maxChars: 20 } },
  ],
  cta: { kind: 'freeText', field: 'action' },
  language: { mode: 'source', excludedFields: [] },
  promptFragment: '',
  slugSource: { field: 'title' },
};

describe('platform registry', () => {
  it('lists Meta first followed by all six F platforms and rejects unknown ids', () => {
    expect(listPlatformIds()).toEqual(['meta', 'tiktok', 'youtube', 'reddit', 'x', 'linkedin', 'google_rsa']);
    expect(getPlatformSpec('meta')).toBe(metaSpec);
    expect(() => getPlatformSpec('unregistered')).toThrow('Unknown platform "unregistered"');
  });

  it('expresses Meta, RSA arrays, free-text CTA and no-CTA platforms', () => {
    const noCtaSpec: PlatformSpec = { ...freeTextSpec, id: 'custom_no_cta', cta: { kind: 'none' } };
    const registry = createPlatformRegistry([metaSpec, googleRsaSpec, freeTextSpec, noCtaSpec]);
    expect(registry.listPlatformIds())
      .toEqual(['meta', 'google_rsa', 'custom_free_text', 'custom_no_cta']);
  });

  it('serializes repeated fields and their counting rules using public API keys', () => {
    expect(serializePlatform(googleRsaSpec).fields[0]).toEqual({
      key: 'headlines', label: 'Headlines', type: 'string[]', required: true,
      min_items: 3, max_items: 15, item_limits: { max_chars: 30, character_counting: 'double-width' },
    });
  });

  it('rejects duplicate platform ids', () => {
    expect(() => createPlatformRegistry([metaSpec, metaSpec])).toThrow('Duplicate platform id');
  });
});

describe('platform spec validation', () => {
  const invalidCtaFields: [string, PlatformSpec['fields'], string][] = [
    ['missing', metaSpec.fields.filter((field) => field.key !== 'cta'), 'CTA must reference a string field'],
    ['repeated', metaSpec.fields.map((field) => field.key === 'cta'
      ? { ...field, type: 'string[]', minItems: 1, maxItems: 2, itemLimits: {} }
      : field), 'CTA must reference a string field'],
    ['optional', metaSpec.fields.map((field) => field.key === 'cta'
      ? { ...field, required: false }
      : field), 'CTA must reference a required string field'],
  ];

  it.each(invalidCtaFields)('rejects a %s CTA field on writable specs', (_name, fields, reason) => {
    const policies: PlatformSpec['cta'][] = [metaSpec.cta, { kind: 'freeText', field: 'cta' }];
    for (const cta of policies) {
      expect(() => assertPlatformSpec({ ...metaSpec, fields, cta }))
        .toThrow(new Error(`Invalid platform spec "meta": ${reason}`));
    }
  });

  it.each([['youtube', 'freeText'], ['linkedin', 'enum']])(
    'allows an optional %s CTA only on selection-only specs', (id, kind) => {
      const spec = getPlatformSpec(id);
      expect(spec.cta).toMatchObject({ kind, field: 'call_to_action' });
      expect(spec.fields).toContainEqual(expect.objectContaining({
        key: 'call_to_action', type: 'string', required: false,
      }));
      expect(() => assertPlatformSpec({ ...spec, selectionOnly: undefined }))
        .toThrow('CTA must reference a required string field');
    }
  );

  it.each<[string, PlatformSpec, string]>([
    ['duplicate field keys', { ...metaSpec, fields: [...metaSpec.fields, metaSpec.fields[0]] },
      'duplicate field key'],
    ['a negative minimum', { ...googleRsaSpec, fields: [{ ...rsaHeadlines, minItems: -2 }] },
      'invalid cardinality'],
    ['a fractional minimum', { ...googleRsaSpec, fields: [{ ...rsaHeadlines, minItems: 1.5 }] },
      'invalid cardinality'],
    ['an infinite maximum', { ...googleRsaSpec, fields: [{ ...rsaHeadlines, maxItems: Infinity }] },
      'invalid cardinality'],
    ['a minimum above the maximum', { ...googleRsaSpec, fields: [{ ...rsaHeadlines, minItems: 16 }] },
      'invalid cardinality'],
    ['an enum fallback outside the values', { ...metaSpec, cta: { ...metaSpec.cta, fallback: 'UNKNOWN' } },
      'CTA fallback is not in the enum'],
    ['a selection-only CTA pointing at an array', { ...googleRsaSpec, cta: { kind: 'freeText', field: 'headlines' } },
      'CTA must reference a string field'],
    ['an undeclared slug source', { ...metaSpec, slugSource: { field: 'missing' } },
      'slugSource must reference a required field'],
    ['an array slug without an index', { ...googleRsaSpec, slugSource: { field: 'headlines' } },
      'slugSource index does not fit the field'],
    ['an array slug index beyond the minimum', { ...googleRsaSpec, slugSource: { field: 'headlines', index: 3 } },
      'slugSource index does not fit the field'],
  ])('rejects %s', (_name, spec, message) => {
    expect(() => assertPlatformSpec(spec)).toThrow(message);
  });
});

describe('applyCtaPolicy', () => {
  it.each<[string, PlatformSpec['cta'], string, string, boolean]>([
    ['keeps a Meta value', metaSpec.cta, 'LEARN_MORE', 'LEARN_MORE', false],
    ['keeps an explicit SHOP_NOW without a fallback', metaSpec.cta, 'SHOP_NOW', 'SHOP_NOW', false],
    ['normalizes Meta case and spaces', metaSpec.cta, ' learn more ', 'LEARN_MORE', false],
    ['falls back for an unknown Meta value', metaSpec.cta, 'not a known CTA', 'SHOP_NOW', true],
    ['uses the TikTok fallback', getPlatformSpec('tiktok').cta, 'not a known CTA', 'LEARN_MORE', true],
    ['requires an exact match', { ...metaSpec.cta, normalization: 'exact' }, ' LEARN_MORE ', 'SHOP_NOW', true],
    ['leaves free text unchanged', { kind: 'freeText', field: 'action' }, ' Learn More ', ' Learn More ', false],
  ])('%s', (_name, policy, raw, expected, usedFallback) => {
    expect(resolveCtaPolicy(policy, raw)).toEqual({ value: expected, usedFallback });
    expect(applyCtaPolicy(policy, raw)).toBe(expected);
  });
});
