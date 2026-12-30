import type { PlatformSpec } from './types';

// Auction non-Spark single-video ads with a fixed CTA. Omit objective-, LIVE- and R&F-only options.
// https://business-api.tiktok.com/portal/docs/create-ads/v1.3
// https://business-api.tiktok.com/portal/docs/enumerations-appendix/v1.3
const ctaValues = [
  'APPLY_NOW', 'BOOK_NOW', 'CALL_NOW', 'CHECK_AVAILABILITY', 'CONTACT_US', 'DOWNLOAD_NOW',
  'EXPERIENCE_NOW', 'GET_QUOTE', 'GET_SHOWTIMES', 'GET_TICKETS_NOW', 'INSTALL_NOW', 'INTERESTED',
  'LEARN_MORE', 'LISTEN_NOW', 'ORDER_NOW', 'PLAY_GAME', 'PREORDER_NOW', 'READ_MORE',
  'SEND_MESSAGE', 'SHOP_NOW', 'SIGN_UP', 'SUBSCRIBE', 'VIEW_NOW', 'VISIT_STORE', 'WATCH_NOW',
] as const;

// TikTok counts Chinese and Japanese characters twice. Studio also counts Korean and full-width punctuation twice.
const adTextLimits = { maxChars: 100, characterCounting: 'double-width' } as const;

export const tiktokSpec = {
  id: 'tiktok',
  displayName: 'TikTok',
  fields: [
    { key: 'ad_text', label: 'Ad text', type: 'string', required: true, limits: adTextLimits },
    { key: 'call_to_action', label: 'Call to action', type: 'string', required: true, limits: {} },
  ],
  cta: {
    kind: 'enum', field: 'call_to_action', values: ctaValues,
    normalization: 'trim-uppercase-underscores', fallback: 'LEARN_MORE',
  },
  aspectRatios: [],
  language: { mode: 'source', excludedFields: ['call_to_action'] },
  promptIntro: 'Write a short, conversational caption for a TikTok in-feed video ad.\n\n',
  promptFragment: (
    `Keep ad_text within ${adTextLimits.maxChars} units. English letters count as 1. `
    + 'Double-width characters, including Chinese, Japanese, Korean and full-width punctuation, count as 2. '
    + 'Do not use emoji.\n'
    + `Choose the call_to_action that best matches the offer. Use an exact value from this list: ${ctaValues.join(', ')}.\n\n`
  ),
  promptVersion: 'v1',
  slugSource: { field: 'ad_text' },
} as const satisfies PlatformSpec;
