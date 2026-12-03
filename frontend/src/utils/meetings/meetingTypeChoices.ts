import { MEETING_TYPE_FILTER_OPTIONS } from '@/lib/meetings/meetingTypeSlugs';
import type { MeetingTypeConfig } from '@/types/orgCustomization';

export type MeetingTypeChoice = {
  /** Matches the backend config key and `MeetingTypeDefinition.slug`. */
  slug: string;
  /** Sent as `meeting_type`; stays the built-in label so a rename never creates a new type. */
  value: string;
  /** Shown to the user: the project's label, or the built-in one. */
  label: string;
};

const SYSTEM_CHOICES: MeetingTypeChoice[] = MEETING_TYPE_FILTER_OPTIONS.map((option) => ({
  slug: option.slug,
  value: option.label,
  label: option.label,
}));

/**
 * Built-in meeting types in the project's order and labels. Disabled types are left out,
 * except `keepSlug` so an existing meeting can still show its current type.
 */
export function meetingTypeChoices(config?: MeetingTypeConfig[], keepSlug?: string): MeetingTypeChoice[] {
  if (!config) return SYSTEM_CHOICES;
  return [...config]
    .sort((a, b) => a.order - b.order)
    .filter((item) => item.enabled || item.key === keepSlug)
    .flatMap((item) => {
      const choice = SYSTEM_CHOICES.find((c) => c.slug === item.key);
      return choice ? [{ ...choice, label: item.label || choice.label }] : [];
    });
}

export const isSystemMeetingType = (slug: string): boolean => SYSTEM_CHOICES.some((c) => c.slug === slug);

/** Turns a picked label back into the value to send (a renamed built-in type sends its built-in value). */
export function meetingTypeValue(choices: MeetingTypeChoice[], label: string): string {
  return choices.find((c) => c.label === label)?.value ?? label;
}
