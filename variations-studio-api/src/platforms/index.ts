import { googleRsaSpec } from './googleRsa';
import { linkedinSpec } from './linkedin';
import { metaSpec } from './meta';
import { redditSpec } from './reddit';
import { createPlatformRegistry } from './registry';
import { tiktokSpec } from './tiktok';
import { xSpec } from './x';
import { youtubeSpec } from './youtube';

export type { CtaPolicy, PlatformField, PlatformSpec, TextLimits } from './types';
export { assertPlatformSpec, createPlatformRegistry } from './registry';

export const DEFAULT_PLATFORM_ID = metaSpec.id;
export const { getPlatformSpec, listPlatformIds } = createPlatformRegistry([
  metaSpec, tiktokSpec, youtubeSpec, redditSpec, xSpec, linkedinSpec, googleRsaSpec,
]);
