import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import type { CalendarViewType } from '@/lib/api/calendarApi';
import type { BookingScope } from '@/lib/bookingLinkScope';
import { createConfigLoader } from '@/lib/orgCustomization/configLoader';
import { applyOptionConfig, createOptionTarget, preferredOption } from '@/lib/orgCustomization/optionConfig';
import { VIEW_LABELS } from '@/components/calendar/utils';

export const CALENDAR_TAB = createOptionTarget({ ...VIEW_LABELS });

export const CALENDAR_SCOPE = createOptionTarget({ team: 'Team', personal: 'Personal' });

export const CALENDAR_TOOLBAR = createOptionTarget({ booking_links: 'Create Booking link' });

const calendarConfigLoader = createConfigLoader(
  (projectId) => fetchOptionConfig('calendar', projectId),
  (config) => applyOptionConfig(config.options, {
    tab: CALENDAR_TAB,
    scope: CALENDAR_SCOPE,
    toolbar: CALENDAR_TOOLBAR,
  }),
);

export const loadCalendarConfig = calendarConfigLoader.load;
export const storeCalendarConfig = calendarConfigLoader.store;

export const visibleCalendarViews = (): CalendarViewType[] => CALENDAR_TAB.values as CalendarViewType[];

export const calendarViewLabel = (view: CalendarViewType): string => CALENDAR_TAB.labels[view];

export const resolveCalendarView = (view: CalendarViewType): CalendarViewType =>
  (CALENDAR_TAB.values.includes(view) ? view : preferredOption(CALENDAR_TAB, 'week')) as CalendarViewType;

export const enabledBookingScopes = (): BookingScope[] => CALENDAR_SCOPE.values as BookingScope[];

export const isBookingLinksEnabled = (): boolean => CALENDAR_TOOLBAR.values.includes('booking_links');
