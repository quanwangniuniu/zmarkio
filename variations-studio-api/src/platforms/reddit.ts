import { selectionOnlyDefaults } from './selectionOnly';
import type { PlatformSpec } from './types';

// https://business.reddithelp.com/s/article/free-form-ad-specifications
export const redditSpec = {
  ...selectionOnlyDefaults,
  id: 'reddit',
  displayName: 'Reddit',
  fields: [
    { key: 'headline', label: 'Title', type: 'string', required: true, limits: { maxChars: 300 } },
    { key: 'body', label: 'Body', type: 'string', required: false, limits: { maxChars: 40_000 } },
  ],
  cta: { kind: 'none' },
  slugSource: { field: 'headline' },
} as const satisfies PlatformSpec;
