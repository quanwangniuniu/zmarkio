import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/store';
import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import { MeetingsAPI } from '@/lib/api/meetingsApi';
import { selectMeetingTypes, selectMeetingsConfig, setMeetingTypes, setMeetingsConfig } from '@/store/modules/orgCustomization';

export function useMeetingsConfig(projectId?: number | string | null) {
  const dispatch = useDispatch<AppDispatch>();
  const hasMeetingsConfig = useSelector((state: RootState) => Boolean(selectMeetingsConfig(state, projectId ?? undefined)));
  const hasMeetingTypes = useSelector((state: RootState) => Boolean(selectMeetingTypes(state, projectId ?? undefined)));

  useEffect(() => {
    if (!projectId || hasMeetingsConfig) return;
    fetchOptionConfig('meetings', projectId)
      .then((config) => dispatch(setMeetingsConfig({ projectId, options: config.options })))
      .catch(() => {});
  }, [projectId, hasMeetingsConfig, dispatch]);

  useEffect(() => {
    if (!projectId || hasMeetingTypes) return;
    MeetingsAPI.listMeetingTypes(projectId)
      .then((meetingTypes) => dispatch(setMeetingTypes({ projectId, meetingTypes })))
      .catch(() => {});
  }, [projectId, hasMeetingTypes, dispatch]);
}
