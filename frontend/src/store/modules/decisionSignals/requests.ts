import { createAsyncThunk } from '@reduxjs/toolkit';
import { isAxiosError } from 'axios';
import { DecisionAPI } from '@/lib/api/decisionApi';

type RequestError = { message: string; response: { status: number; data: unknown } };

function signalRequest<Args extends unknown[], Result>(
  name: string,
  request: (...args: Args) => Promise<Result>,
) {
  return createAsyncThunk<Result, Args, { rejectValue: RequestError }>(
    `decisionSignals/${name}`,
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

export const listSignals = signalRequest('list', (...args: Parameters<typeof DecisionAPI.listSignals>) =>
  DecisionAPI.listSignals(...args));
export const createSignal = signalRequest('create', (...args: Parameters<typeof DecisionAPI.createSignal>) =>
  DecisionAPI.createSignal(...args));
export const updateSignal = signalRequest('update', (...args: Parameters<typeof DecisionAPI.updateSignal>) =>
  DecisionAPI.updateSignal(...args));
export const deleteSignal = signalRequest('delete', (...args: Parameters<typeof DecisionAPI.deleteSignal>) =>
  DecisionAPI.deleteSignal(...args));
