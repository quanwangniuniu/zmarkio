'use client';

import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/store';
import { selectMeetingTypes } from './selectors';
import { loadSystemConfig } from './slice';

/** The project's meeting type config from the store, loaded on first use. */
export function useMeetingTypes(projectId?: number | string | null) {
  const dispatch = useDispatch<AppDispatch>();
  const id = projectId ?? undefined;
  const meetingTypes = useSelector((state: RootState) => selectMeetingTypes(state, id));

  useEffect(() => {
    if (id !== undefined && !meetingTypes) dispatch(loadSystemConfig(id));
  }, [dispatch, id, meetingTypes]);

  return meetingTypes;
}
