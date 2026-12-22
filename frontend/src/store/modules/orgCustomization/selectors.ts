import type { RootState } from '@/store';

export const selectSystemConfig = (state: RootState, projectId: number) =>
  state.orgCustomization.systemConfigs[projectId];

export const selectSystemConfigSaving = (state: RootState) => state.orgCustomization.saving;
