import { createAsyncThunk } from '@reduxjs/toolkit';
import { isAxiosError } from 'axios';
import { CalendarAPI } from '@/lib/api/calendarApi';

type RequestError = { message: string; response: { status: number; data: unknown } };

function calendarRequest<Args extends unknown[], Result>(
  name: string,
  request: (...args: Args) => Promise<Result>,
) {
  return createAsyncThunk<Result, Args, { rejectValue: RequestError }>(
    `calendar/${name}`,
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

// Return only the response body: Redux actions must hold plain, serializable data.
export const createEvent = calendarRequest('createEvent', (...args: Parameters<typeof CalendarAPI.createEvent>) =>
  CalendarAPI.createEvent(...args).then((res) => res.data));
export const updateEvent = calendarRequest('updateEvent', (...args: Parameters<typeof CalendarAPI.updateEvent>) =>
  CalendarAPI.updateEvent(...args).then((res) => res.data));
export const updateEventInstance = calendarRequest(
  'updateEventInstance',
  (...args: Parameters<typeof CalendarAPI.updateEventInstance>) =>
    CalendarAPI.updateEventInstance(...args).then((res) => res.data),
);
export const splitEventSeries = calendarRequest(
  'splitEventSeries',
  (...args: Parameters<typeof CalendarAPI.splitEventSeries>) =>
    CalendarAPI.splitEventSeries(...args).then((res) => res.data),
);
export const listEventAttendees = calendarRequest(
  'listEventAttendees',
  (...args: Parameters<typeof CalendarAPI.listEventAttendees>) => CalendarAPI.listEventAttendees(...args),
);
