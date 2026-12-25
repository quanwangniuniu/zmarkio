import { createApi, fakeBaseQuery } from '@reduxjs/toolkit/query/react';
import { DecisionAPI } from '@/lib/api/decisionApi';
import { getApiErrorDetail } from '@/lib/api/errorMessage';
import type { DecisionHistoryArgs, DecisionHistoryItem } from '@/types/decision';

export const decisionHistoryApi = createApi({
  reducerPath: 'decisionHistoryApi',
  baseQuery: fakeBaseQuery<string>(),
  endpoints: (builder) => ({
    listDecisionHistory: builder.query<DecisionHistoryItem[], DecisionHistoryArgs>({
      queryFn: async ({ decisionId, projectId }) => {
        try {
          return { data: await DecisionAPI.listDecisionHistory(decisionId, projectId) };
        } catch (error) {
          return { error: getApiErrorDetail(error, 'Failed to load decision history') };
        }
      },
    }),
  }),
});

export const { useListDecisionHistoryQuery } = decisionHistoryApi;
