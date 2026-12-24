import { createApi, fakeBaseQuery } from '@reduxjs/toolkit/query/react';
import { DecisionAPI } from '@/lib/api/decisionApi';
import type { DecisionDueForReviewResponse } from '@/types/decision';

export const dueForReviewApi = createApi({
  reducerPath: 'dueForReviewApi',
  baseQuery: fakeBaseQuery<string>(),
  tagTypes: ['DueForReview'],
  keepUnusedDataFor: 0,
  endpoints: (build) => ({
    dueForReview: build.infiniteQuery<DecisionDueForReviewResponse, string, string | null>({
      infiniteQueryOptions: {
        initialPageParam: null,
        getNextPageParam: (page) => page.nextPageToken ?? undefined,
      },
      async queryFn({ queryArg, pageParam }) {
        try {
          return { data: await DecisionAPI.listDueForReview(queryArg, pageParam) };
        } catch {
          return { error: 'Could not load decisions due for review.' };
        }
      },
      providesTags: ['DueForReview'],
    }),
  }),
});
