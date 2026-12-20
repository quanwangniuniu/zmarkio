import { configureStore } from '@reduxjs/toolkit';
import orgCustomizationReducer from './modules/orgCustomization/slice';
import { decisionHistoryApi } from './modules/decisionHistory/api';

export const makeStore = () =>
  configureStore({
    reducer: {
      orgCustomization: orgCustomizationReducer,
      [decisionHistoryApi.reducerPath]: decisionHistoryApi.reducer,
    },
    middleware: (getDefaultMiddleware) => getDefaultMiddleware().concat(decisionHistoryApi.middleware),
  });

export type AppStore = ReturnType<typeof makeStore>;
export type RootState = ReturnType<AppStore['getState']>;
export type AppDispatch = AppStore['dispatch'];
