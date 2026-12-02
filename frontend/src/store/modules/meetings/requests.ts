import { createAsyncThunk } from '@reduxjs/toolkit';
import { isAxiosError } from 'axios';
import { MeetingsAPI } from '@/lib/api/meetingsApi';

type RequestError = { message: string; response: { status: number; data: unknown } };

function meetingRequest<Args extends unknown[], Result>(
  name: string,
  request: (...args: Args) => Promise<Result>,
) {
  return createAsyncThunk<Result, Args, { rejectValue: RequestError }>(
    `meetings/${name}`,
    async (args, { rejectWithValue }) => {
      try {
        return await request(...args);
      } catch (error) {
        if (isAxiosError(error) && error.response) {
          return rejectWithValue({
            message: error.message,
            response: { status: error.response.status, data: error.response.data },
          });
        }
        throw error;
      }
    },
  );
}

export const createMeeting = meetingRequest('create', (...args: Parameters<typeof MeetingsAPI.createMeeting>) =>
  MeetingsAPI.createMeeting(...args));
export const patchMeeting = meetingRequest('patch', (...args: Parameters<typeof MeetingsAPI.patchMeeting>) =>
  MeetingsAPI.patchMeeting(...args));
