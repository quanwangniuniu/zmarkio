import { createApi, type BaseQueryFn } from '@reduxjs/toolkit/query/react';
import type { AxiosRequestConfig } from 'axios';
import api from '@/lib/api';
import { getApiErrorDetail } from '@/lib/api/errorMessage';
import type { DecisionHistoryArgs, DecisionHistoryItem } from '@/types/decision';

// Goes through the shared axios instance so auth headers and token refresh still apply.
const axiosBaseQuery: BaseQueryFn<AxiosRequestConfig, unknown, string> = async (config) => {
  try {
    const response = await api.request(config);
    return { data: response.data };
  } catch (error) {
    return { error: getApiErrorDetail(error, 'Request failed') };
  }
};

export const decisionHistoryApi = createApi({
  reducerPath: 'decisionHistoryApi',
  baseQuery: axiosBaseQuery,
  endpoints: (builder) => ({
    listDecisionHistory: builder.query<DecisionHistoryItem[], DecisionHistoryArgs>({
      query: ({ decisionId, projectId }) => ({
        url: `/api/decisions/${decisionId}/history/`,
        headers: { 'x-project-id': projectId },
        params: { project_id: projectId },
      }),
    }),
  }),
});

export const { useListDecisionHistoryQuery } = decisionHistoryApi;
