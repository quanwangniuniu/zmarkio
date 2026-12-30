import { prisma } from '@/lib/prisma';
import { ApiError, isUuid } from '@/src/platform/http';
import type { VariationRow } from '@/src/repo';

export const TIKTOK_DRAFT_SOURCE_KIND = 'tiktok_draft';
export const TIKTOK_DRAFT_REF_PREFIX = `${TIKTOK_DRAFT_SOURCE_KIND}:`;
const DRAFT_UNAVAILABLE =
  'This source draft is unavailable. Open one of your TikTok drafts and select Generate variations.';

export function savedTikTokDraftId(row: VariationRow): string | undefined {
  if (
    row.sourceMode !== 'existing' ||
    row.creativeId !== null ||
    row.baseCopy?.source_kind !== TIKTOK_DRAFT_SOURCE_KIND ||
    !row.sourceRef.startsWith(TIKTOK_DRAFT_REF_PREFIX)
  ) {
    return undefined;
  }

  return row.sourceRef.slice(TIKTOK_DRAFT_REF_PREFIX.length);
}

export async function loadTikTokDraftForUser(rawId: unknown, userId: number) {
  if (typeof rawId !== 'string' || !isUuid(rawId.trim())) {
    throw new ApiError(400, 'tiktok_draft_id must be a UUID');
  }
  const id = rawId.trim().toLowerCase();
  const draft = await prisma.tikTokAdDraft.findFirst({
    where: { id, createdById: BigInt(userId) },
    select: { adText: true, callToAction: true },
  });
  if (!draft) {
    throw new ApiError(404, DRAFT_UNAVAILABLE, 'detail');
  }
  if (!draft.adText?.trim()) {
    throw new ApiError(400, 'Add ad text to the TikTok draft before generating variations.');
  }
  return {
    sourceRef: TIKTOK_DRAFT_REF_PREFIX + id,
    copy: { ad_text: draft.adText, call_to_action: draft.callToAction ?? '' },
  };
}
