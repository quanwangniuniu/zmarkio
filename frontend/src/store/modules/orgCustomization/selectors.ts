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

export const selectMeetingTypes = (state: RootState, projectId?: number | string) =>
  projectId === undefined ? undefined : state.orgCustomization.meetingTypes[String(projectId)];

export const selectMeetingTypeOptions = createSelector([selectMeetingTypes], (meetingTypes) => meetingTypes ?? []);
