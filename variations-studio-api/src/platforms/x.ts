import { selectionOnlyDefaults } from './selectionOnly';
import type { PlatformSpec } from './types';

// Website card titles have a character cap separate from the weighted post limit.
// https://help.x.com/en/business-and-advertising/creative-ad-specifications
export const xSpec = {
  ...selectionOnlyDefaults,
  id: 'x',
  displayName: 'X',
  fields: [
    { key: 'text', label: 'Post text', type: 'string', required: true,
      limits: { maxChars: 280, characterCounting: 'x-weighted' } },
    { key: 'headline', label: 'Website card headline', type: 'string', required: false, limits: { maxChars: 70 } },
  ],
  cta: { kind: 'none' },
  slugSource: { field: 'text' },
} as const satisfies PlatformSpec;
