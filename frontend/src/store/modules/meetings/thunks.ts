import { createAsyncThunk } from '@reduxjs/toolkit';
import { MeetingsAPI } from '@/lib/api/meetingsApi';
import { formatMeetingsApiError } from '@/lib/meetingsApiErrors';
import type { RootState } from '@/store';
import { meetingTypeValue, selectMeetingTypeChoices } from '@/store/modules/orgCustomization';
import type { Meeting, MeetingCreateRequest, MeetingPartialUpdateRequest } from '@/types/meeting';

type ProjectId = number | string;

function getCreateMeetingError(err: unknown): string {
  const anyErr = err as {
    response?: { data?: Record<string, unknown> };
    message?: string;
  };
  const data = anyErr?.response?.data || {};
  const pickString = (v: unknown): string | undefined => {
    if (typeof v === 'string') return v;
    if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
    return undefined;
  };
  return (
    pickString(data.detail) ||
    pickString(data.title) ||
    pickString(data.meeting_type) ||
    pickString(data.objective) ||
    pickString(data.non_field_errors) ||
    anyErr?.message ||
    'Could not create meeting.'
  );
}

export const createMeeting = createAsyncThunk<
  Meeting,
  { projectId: ProjectId; payload: MeetingCreateRequest },
  { state: RootState; rejectValue: string }
>('meetings/createMeeting', async ({ projectId, payload }, { getState, rejectWithValue }) => {
  // A renamed built-in type is still saved with its built-in value.
  const choices = selectMeetingTypeChoices(getState(), projectId);
  const meeting_type = meetingTypeValue(choices, payload.meeting_type);
  try {
    return await MeetingsAPI.createMeeting(projectId, { ...payload, meeting_type });
  } catch (error) {
    return rejectWithValue(getCreateMeetingError(error));
  }
});

export const patchMeeting = createAsyncThunk<
  Meeting,
  { projectId: ProjectId; meetingId: ProjectId; payload: MeetingPartialUpdateRequest },
  { rejectValue: string }
>('meetings/patchMeeting', async ({ projectId, meetingId, payload }, { rejectWithValue }) => {
  try {
    return await MeetingsAPI.patchMeeting(projectId, meetingId, payload);
  } catch (error) {
    return rejectWithValue(formatMeetingsApiError(error, 'Failed to save meeting'));
  }
});
