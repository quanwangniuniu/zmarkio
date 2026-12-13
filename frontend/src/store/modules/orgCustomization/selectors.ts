import { createSelector } from '@reduxjs/toolkit';
import type { RootState } from '@/store';

export const selectSystemConfig = (state: RootState, projectId?: number | string) =>
  projectId === undefined ? undefined : state.orgCustomization.systemConfigs[String(projectId)];

export const selectSystemConfigSaving = (state: RootState) => state.orgCustomization.saving;

export const selectMeetingsConfig = (state: RootState, projectId?: number | string) =>
  projectId === undefined ? undefined : state.orgCustomization.meetingsConfigs[String(projectId)];

export const selectHiddenMeetingOptions = createSelector(
  [selectMeetingsConfig],
  (options) => (options ?? []).filter((o) => !o.enabled).map((o) => o.value),
);

type MeetingTypeOption = { slug: string; label: string };

export const selectMeetingTypeFilterOptions = createSelector(
  [selectMeetingsConfig, (_state: RootState, _projectId: number | string | undefined, types: MeetingTypeOption[]) => types],
  (options, types) => {
    const config = new Map((options ?? []).filter((o) => o.field === 'filter_type').map((o) => [o.value, o]));
    const order = (slug: string) => config.get(slug)?.order ?? Number.MAX_SAFE_INTEGER;
    return types
      .filter((type) => config.get(type.slug)?.enabled !== false)
      .map((type) => ({ slug: type.slug, label: config.get(type.slug)?.label || type.label }))
      .sort((a, b) => order(a.slug) - order(b.slug));
  },
);
