'use client';

import { useMemo } from 'react';
import { useDispatch } from 'react-redux';
import type { AppDispatch } from '@/store';
import {
  createEvent,
  listEventAttendees,
  splitEventSeries,
  updateEvent,
  updateEventInstance,
} from './requests';

export function useCalendarRequests() {
  const dispatch = useDispatch<AppDispatch>();

  return useMemo(() => ({
    createEvent: (...args: Parameters<typeof createEvent>[0]) =>
      dispatch(createEvent(args)).unwrap(),
    updateEvent: (...args: Parameters<typeof updateEvent>[0]) =>
      dispatch(updateEvent(args)).unwrap(),
    updateEventInstance: (...args: Parameters<typeof updateEventInstance>[0]) =>
      dispatch(updateEventInstance(args)).unwrap(),
    splitEventSeries: (...args: Parameters<typeof splitEventSeries>[0]) =>
      dispatch(splitEventSeries(args)).unwrap(),
    listEventAttendees: (...args: Parameters<typeof listEventAttendees>[0]) =>
      dispatch(listEventAttendees(args)).unwrap(),
  }), [dispatch]);
}
