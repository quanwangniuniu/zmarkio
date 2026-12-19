import { createApi, fakeBaseQuery } from '@reduxjs/toolkit/query/react';
import { DecisionAPI } from '@/lib/api/decisionApi';
import { getApiErrorDetail } from '@/lib/api/errorMessage';
import type { DecisionHistoryItem } from '@/types/decision';

export interface DecisionHistoryArgs {
  decisionId: number;
  projectId: number;
  // Part of the cache key, so a status change fetches the history again.
  refreshKey?: unknown;
}

export const decisionHistoryApi = createApi({
  reducerPath: 'decisionHistoryApi',
  baseQuery: fakeBaseQuery<string>(),
  endpoints: (builder) => ({
    listDecisionHistory: builder.query<DecisionHistoryItem[], DecisionHistoryArgs>({
      queryFn: async ({ decisionId, projectId }) => {
        try {
          return { data: await DecisionAPI.listHistory(decisionId, projectId) };
        } catch (error) {
          return { error: getApiErrorDetail(error, 'Failed to load decision history') };
        }
      },
    }),
  }),
});

export const { useListDecisionHistoryQuery } = decisionHistoryApi;
