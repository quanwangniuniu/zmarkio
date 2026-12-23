import type { MeetingStatusConfig, OptionConfig } from '@/types/orgCustomization';

export const hiddenMeetingOptions = (options: OptionConfig[] = []): string[] =>
  options.filter((option) => !option.enabled).map((option) => option.value);

export const meetingStatusLabels = (statuses: MeetingStatusConfig[] = []): Record<string, string> =>
  Object.fromEntries(statuses.map((status) => [status.key, status.label || status.default_label]));
