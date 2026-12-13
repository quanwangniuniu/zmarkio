import { useEffect } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import type { AppDispatch, RootState } from '@/store';
import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import { selectMeetingsConfig, setMeetingsConfig } from '@/store/modules/orgCustomization';

export function useMeetingsConfig(projectId?: number | string | null) {
  const dispatch = useDispatch<AppDispatch>();
  const hasMeetingsConfig = useSelector((state: RootState) => Boolean(selectMeetingsConfig(state, projectId ?? undefined)));

  useEffect(() => {
    if (!projectId || hasMeetingsConfig) return;
    fetchOptionConfig('meetings', projectId)
      .then((config) => dispatch(setMeetingsConfig({ projectId, options: config.options })))
      .catch(() => {});
  }, [projectId, hasMeetingsConfig, dispatch]);
}
