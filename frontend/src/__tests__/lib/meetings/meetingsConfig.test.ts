import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import {
  isKnowledgeNavEnabled,
  isMeetingFilterVisible,
  loadMeetingsConfig,
  meetingTypeOptions,
  storeMeetingsConfig,
} from '@/lib/meetings/meetingsConfig';
import type { OptionConfig, OptionModuleConfig } from '@/types/orgCustomization';

jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchOptionConfig: jest.fn() }));

const option = (field: string, value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field, value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

const moduleConfig = (options: OptionConfig[]): OptionModuleConfig => ({ options, can_edit: true });

const typeOptions = [
  { slug: 'client-meeting', label: 'Client Meeting' },
  { slug: 'planning', label: 'Planning' },
  { slug: 'stand-up', label: 'Stand-up' },
  { slug: 'offsite', label: 'Offsite' },
];

describe('meetings config', () => {
  beforeAll(async () => {
    (fetchOptionConfig as jest.Mock).mockResolvedValueOnce(moduleConfig([]));
    await loadMeetingsConfig(3);
  });

  afterEach(() => {
    storeMeetingsConfig(3, moduleConfig([]));
  });

  it('shows every filter, meeting type and panel by default', () => {
    expect(fetchOptionConfig).toHaveBeenCalledWith('meetings', 3);
    expect(['date_from', 'date_to', 'has_generated_decisions', 'has_generated_tasks', 'is_archived'].every(isMeetingFilterVisible)).toBe(true);
    expect(meetingTypeOptions(typeOptions).map((o) => o.slug)).toEqual(['planning', 'client-meeting', 'stand-up', 'offsite']);
    expect(isKnowledgeNavEnabled()).toBe(true);
  });

  it('hides filters and the knowledge panel', () => {
    storeMeetingsConfig(3, moduleConfig([
      option('filter', 'is_archived', { enabled: false, order: 4 }),
      option('panel', 'knowledge_nav', { enabled: false }),
    ]));

    expect(isMeetingFilterVisible('is_archived')).toBe(false);
    expect(isMeetingFilterVisible('date_from')).toBe(true);
    expect(isKnowledgeNavEnabled()).toBe(false);
  });

  it('renames, reorders and hides meeting types but keeps project-only types', () => {
    storeMeetingsConfig(3, moduleConfig([
      option('filter_type', 'stand-up', { label: 'Daily', order: 0 }),
      option('filter_type', 'planning', { order: 1 }),
      option('filter_type', 'client-meeting', { enabled: false, order: 2 }),
    ]));

    expect(meetingTypeOptions(typeOptions)).toEqual([
      { slug: 'stand-up', label: 'Daily' },
      { slug: 'planning', label: 'Planning' },
      { slug: 'offsite', label: 'Offsite' },
    ]);
  });
});
