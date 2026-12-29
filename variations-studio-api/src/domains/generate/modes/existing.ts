import {
  creativeToTemplate,
  loadCreativeForProject,
  parseCreativeId,
} from '@/lib/creatives';
import { ApiError } from '@/src/platform/http';
import { loadTikTokDraftForUser, TIKTOK_DRAFT_SOURCE_KIND } from '@/lib/tiktokDrafts';
import { buildUserPrompt } from '@/src/ai/prompts';
import { metaSpec } from '@/src/platforms/meta';
import { tiktokSpec } from '@/src/platforms/tiktok';

import type { GenerateContext, SourceModeHandler, SourceModeResult } from '../types';

function hasSourceId(value: unknown): boolean {
  return typeof value === 'string' ? value.trim() !== '' : value != null;
}

export const existingMode: SourceModeHandler = {
  mode: 'existing',
  async resolve(ctx: GenerateContext, body: Record<string, unknown>): Promise<SourceModeResult> {
    if (hasSourceId(body.tiktok_draft_id)) {
      if (hasSourceId(body.creative_id)) {
        throw new ApiError(400, 'Choose either creative_id or tiktok_draft_id.');
      }
      const draft = await loadTikTokDraftForUser(body.tiktok_draft_id, ctx.userId);
      return {
        userPrompt: buildUserPrompt(draft.copy, ctx.instruction, ctx.spec, tiktokSpec.fields),
        creativeId: null,
        sourceRef: draft.sourceRef,
        // Historical manual rows could set any source_ref. Tag an authorized read
        // without storing a private copy of the original text.
        baseCopy: { source_kind: TIKTOK_DRAFT_SOURCE_KIND },
      };
    }
    const loaded = await loadCreativeForProject(
      parseCreativeId(body.creative_id),
      ctx.projectId,
      ctx.organizationId
    );
    return {
      userPrompt: buildUserPrompt(creativeToTemplate(loaded), ctx.instruction, ctx.spec, metaSpec.fields),
      creativeId: loaded.id,
      sourceRef: '',
    };
  },
};
