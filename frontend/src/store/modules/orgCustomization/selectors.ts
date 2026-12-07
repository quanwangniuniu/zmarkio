import { createSelector } from '@reduxjs/toolkit';
import type { RootState } from '@/store';
import { MEETING_TYPE_FILTER_OPTIONS } from '@/lib/meetings/meetingTypeSlugs';

export const selectSystemConfig = (state: RootState, projectId?: number | string) =>
  projectId === undefined ? undefined : state.orgCustomization.systemConfigs[String(projectId)];

export const selectSystemConfigSaving = (state: RootState) => state.orgCustomization.saving;

export const selectMeetingTypes = (state: RootState, projectId?: number | string) =>
  selectSystemConfig(state, projectId)?.meeting?.meeting_types;

/** System Config's meeting type rows: the unsaved draft if there is one, otherwise the saved config. */
export const selectMeetingTypeDraft = (state: RootState, projectId?: number | string) =>
  projectId === undefined
    ? undefined
    : (state.orgCustomization.meetingTypeDrafts[String(projectId)] ?? selectMeetingTypes(state, projectId));

export type MeetingTypeChoice = {
  /** Matches the backend config key and `MeetingTypeDefinition.slug`. */
  slug: string;
  /** Sent as `meeting_type`; stays the built-in label so a rename never creates a new type. */
  value: string;
  /** Shown to the user: the project's label, or the built-in one. */
  label: string;
};

const SYSTEM_MEETING_TYPES: MeetingTypeChoice[] = MEETING_TYPE_FILTER_OPTIONS.map((option) => ({
  slug: option.slug,
  value: option.label,
  label: option.label,
}));

/**
 * Built-in meeting types in the project's order and labels. Disabled types are left out,
 * except `keepSlug` so an existing meeting can still show its current type.
 */
export const selectMeetingTypeChoices = createSelector(
  [selectMeetingTypes, (_state: RootState, _projectId?: number | string, keepSlug?: string) => keepSlug],
  (config, keepSlug): MeetingTypeChoice[] => {
    if (!config) return SYSTEM_MEETING_TYPES;
    return [...config]
      .sort((a, b) => a.order - b.order)
      .filter((item) => item.enabled || item.key === keepSlug)
      .flatMap((item) => {
        const choice = SYSTEM_MEETING_TYPES.find((c) => c.slug === item.key);
        return choice ? [{ ...choice, label: item.label || choice.label }] : [];
      });
  },
);

/** Turns a picked label back into the value to send (a renamed built-in type sends its built-in value). */
export const meetingTypeValue = (choices: MeetingTypeChoice[], label: string): string =>
  choices.find((c) => c.label === label)?.value ?? label;
