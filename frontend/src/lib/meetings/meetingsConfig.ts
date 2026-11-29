import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import { createConfigLoader } from '@/lib/orgCustomization/configLoader';
import { applyOptionConfig, createOptionTarget } from '@/lib/orgCustomization/optionConfig';
import { MEETING_TYPE_FILTER_OPTIONS } from '@/lib/meetings/meetingTypeSlugs';

export const MEETINGS_FILTER = createOptionTarget({
  date_from: 'Date from',
  date_to: 'Date to',
  has_generated_decisions: 'Has generated decisions',
  has_generated_tasks: 'Has generated tasks',
  is_archived: 'Archived',
});

export const MEETINGS_FILTER_TYPE = createOptionTarget(
  Object.fromEntries(MEETING_TYPE_FILTER_OPTIONS.map((option) => [option.slug, option.label])),
);

export const MEETINGS_PANEL = createOptionTarget({ knowledge_nav: 'Contextual knowledge' });

const meetingsConfigLoader = createConfigLoader(
  (projectId) => fetchOptionConfig('meetings', projectId),
  (config) => applyOptionConfig(config.options, {
    filter: MEETINGS_FILTER,
    filter_type: MEETINGS_FILTER_TYPE,
    panel: MEETINGS_PANEL,
  }),
);

export const loadMeetingsConfig = meetingsConfigLoader.load;
export const storeMeetingsConfig = meetingsConfigLoader.store;

export const isMeetingFilterVisible = (field: string): boolean => MEETINGS_FILTER.values.includes(field);

export const isKnowledgeNavEnabled = (): boolean => MEETINGS_PANEL.values.includes('knowledge_nav');

/** Applies the configured order, labels and visibility; project types the config does not know stay last. */
export const meetingTypeOptions = <T extends { slug: string; label: string }>(options: T[]): T[] => [
  ...MEETINGS_FILTER_TYPE.values.flatMap((slug) =>
    options.filter((option) => option.slug === slug).map((option) => ({ ...option, label: MEETINGS_FILTER_TYPE.labels[slug] })),
  ),
  ...options.filter((option) => !(option.slug in MEETINGS_FILTER_TYPE.defaults)),
];
