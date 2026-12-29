import { dueForReviewApi } from './dueForReviewApi';
import { configureStore } from '@reduxjs/toolkit';
import orgCustomizationReducer from './modules/orgCustomization/slice';
import { decisionHistoryApi } from './modules/decisionHistory/api';

export const makeStore = () =>
  configureStore({
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(dueForReviewApi.middleware),
    reducer: {
      [dueForReviewApi.reducerPath]: dueForReviewApi.reducer,
      orgCustomization: orgCustomizationReducer,
      [decisionHistoryApi.reducerPath]: decisionHistoryApi.reducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(decisionHistoryApi.middleware),
  });

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
