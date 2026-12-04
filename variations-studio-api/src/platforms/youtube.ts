import { selectionOnlyDefaults } from './selectionOnly';
import type { PlatformSpec } from './types';

// Multi-format efficient reach ads: https://support.google.com/google-ads/answer/10510238
export const youtubeSpec = {
  ...selectionOnlyDefaults,
  id: 'youtube',
  displayName: 'YouTube',
  fields: [
    { key: 'short_headline', label: 'Short headline', type: 'string', required: false, limits: { maxChars: 15 } },
    { key: 'long_headline', label: 'Long headline', type: 'string', required: true, limits: { maxChars: 90 } },
    { key: 'description', label: 'Description', type: 'string', required: true, limits: { maxChars: 90 } },
    { key: 'call_to_action', label: 'Call to action', type: 'string', required: false, limits: { maxChars: 10 } },
  ],
  cta: { kind: 'freeText', field: 'call_to_action' },
  slugSource: { field: 'long_headline' },
} as const satisfies PlatformSpec;
