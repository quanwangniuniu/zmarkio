import { selectionOnlyDefaults } from './selectionOnly';
import type { PlatformSpec } from './types';

// https://developers.google.com/google-ads/api/docs/responsive-search-ads/create-responsive-search-ads
// https://support.google.com/google-ads/answer/7684791?hl=en
export const googleRsaSpec = {
  ...selectionOnlyDefaults,
  id: 'google_rsa',
  displayName: 'Google Responsive Search Ads',
  fields: [
    { key: 'headlines', label: 'Headlines', type: 'string[]', required: true,
      minItems: 3, maxItems: 15, itemLimits: { maxChars: 30, characterCounting: 'double-width' } },
    { key: 'descriptions', label: 'Descriptions', type: 'string[]', required: true,
      minItems: 2, maxItems: 4, itemLimits: { maxChars: 90, characterCounting: 'double-width' } },
  ],
  cta: { kind: 'none' },
  slugSource: { field: 'headlines', index: 0 },
} as const satisfies PlatformSpec;
