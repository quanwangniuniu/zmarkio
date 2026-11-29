import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import {
  calendarViewLabel,
  enabledBookingScopes,
  isBookingLinksEnabled,
  loadCalendarConfig,
  resolveCalendarView,
  storeCalendarConfig,
  visibleCalendarViews,
} from '@/lib/calendar/calendarConfig';
import { VIEW_LABELS } from '@/components/calendar/utils';
import type { OptionConfig, OptionModuleConfig } from '@/types/orgCustomization';

jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchOptionConfig: jest.fn() }));

const option = (field: string, value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field, value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

const moduleConfig = (options: OptionConfig[]): OptionModuleConfig => ({ options, can_edit: true });

describe('calendar config', () => {
  beforeAll(async () => {
    (fetchOptionConfig as jest.Mock).mockResolvedValueOnce(moduleConfig([]));
    await loadCalendarConfig(1);
  });

  afterEach(() => {
    storeCalendarConfig(1, moduleConfig([]));
  });

  it('shows every view, scope and the booking link entry by default', () => {
    expect(visibleCalendarViews()).toEqual(['day', 'week', 'month', 'year', 'agenda']);
    expect(enabledBookingScopes()).toEqual(['team', 'personal']);
    expect(isBookingLinksEnabled()).toBe(true);
  });

  it('renames, hides and reorders views', () => {
    storeCalendarConfig(1, moduleConfig([
      option('tab', 'agenda', { label: 'List', order: 0 }),
      option('tab', 'day', { order: 1 }),
      option('tab', 'week', { order: 2 }),
      option('tab', 'month', { order: 3 }),
      option('tab', 'year', { enabled: false, order: 4 }),
    ]));

    expect(visibleCalendarViews()).toEqual(['agenda', 'day', 'week', 'month']);
    expect(calendarViewLabel('agenda')).toBe('List');
    expect(VIEW_LABELS.agenda).toBe('Agenda');
  });

  it('falls back to an enabled view when the selected one is hidden', () => {
    storeCalendarConfig(1, moduleConfig([option('tab', 'year', { enabled: false, order: 3 })]));

    expect(resolveCalendarView('year')).toBe('week');
    expect(resolveCalendarView('month')).toBe('month');
  });

  it('hides the team scope and the booking link entry', () => {
    storeCalendarConfig(1, moduleConfig([
      option('scope', 'team', { enabled: false }),
      option('toolbar', 'booking_links', { enabled: false }),
    ]));

    expect(enabledBookingScopes()).toEqual(['personal']);
    expect(isBookingLinksEnabled()).toBe(false);
  });
});
