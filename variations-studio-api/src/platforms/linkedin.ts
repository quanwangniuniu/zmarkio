import { selectionOnlyDefaults } from './selectionOnly';
import type { PlatformSpec } from './types';

// https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/post-api-schema?view=li-lms-2026-10
// https://www.linkedin.com/help/lms/answer/a420758
export const linkedinSpec = {
  ...selectionOnlyDefaults,
  id: 'linkedin',
  displayName: 'LinkedIn',
  fields: [
    { key: 'commentary', label: 'Introductory text', type: 'string', required: true, limits: { maxChars: 3_000 } },
    { key: 'headline', label: 'Headline', type: 'string', required: true, limits: { maxChars: 200 } },
    { key: 'call_to_action', label: 'Call to action', type: 'string', required: false, limits: {} },
  ],
  cta: {
    kind: 'enum', field: 'call_to_action',
    values: [
      'APPLY', 'DOWNLOAD', 'VIEW_QUOTE', 'LEARN_MORE', 'SIGN_UP', 'SUBSCRIBE', 'REGISTER',
      'JOIN', 'ATTEND', 'REQUEST_DEMO', 'SEE_MORE', 'BUY_NOW', 'SHOP_NOW',
    ],
    normalization: 'trim-uppercase-underscores', fallback: 'LEARN_MORE',
  },
  language: { mode: 'source', excludedFields: ['call_to_action'] },
  slugSource: { field: 'headline' },
} as const satisfies PlatformSpec;
