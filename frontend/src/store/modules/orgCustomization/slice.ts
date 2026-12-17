import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { fetchSystemConfig, saveSystemConfig as putSystemConfig } from '@/lib/api/orgCustomizationApi';
import { getApiErrorDetail } from '@/lib/api/errorMessage';
import type { OptionConfig, SystemConfig, SystemConfigUpdate } from '@/types/orgCustomization';
import type { MeetingTypeOption } from '@/types/meeting';

type ProjectId = number | string;

export interface OrgCustomizationState {
  systemConfigs: Record<string, SystemConfig>;
  meetingsConfigs: Record<string, OptionConfig[]>;
  meetingTypes: Record<string, MeetingTypeOption[]>;
  loading: boolean;
  saving: boolean;
}

const initialState: OrgCustomizationState = { systemConfigs: {}, meetingsConfigs: {}, meetingTypes: {}, loading: false, saving: false };

export const loadSystemConfig = createAsyncThunk<SystemConfig, ProjectId, { rejectValue: string }>(
  'orgCustomization/loadSystemConfig',
  async (projectId, { rejectWithValue }) => {
    try {
      return await fetchSystemConfig(projectId);
    } catch (error) {
      return rejectWithValue(getApiErrorDetail(error, 'Failed to load system configuration'));
    }
  },
);

export const saveSystemConfig = createAsyncThunk<
  SystemConfig,
  { projectId: ProjectId; config: SystemConfigUpdate },
  { rejectValue: string }
>('orgCustomization/saveSystemConfig', async ({ projectId, config }, { rejectWithValue }) => {
  try {
    return await putSystemConfig(projectId, config);
  } catch (error) {
    return rejectWithValue(getApiErrorDetail(error, 'Failed to save system configuration'));
  }
});

const orgCustomizationSlice = createSlice({
  name: 'orgCustomization',
  initialState,
  reducers: {
    setMeetingsConfig(state, action: PayloadAction<{ projectId: ProjectId; options: OptionConfig[] }>) {
      state.meetingsConfigs[String(action.payload.projectId)] = action.payload.options;
    },
    setMeetingTypes(state, action: PayloadAction<{ projectId: ProjectId; meetingTypes: MeetingTypeOption[] }>) {
      state.meetingTypes[String(action.payload.projectId)] = action.payload.meetingTypes;
    },
    clearMeetingTypes(state, action: PayloadAction<ProjectId>) {
      delete state.meetingTypes[String(action.payload)];
    },
  },
  extraReducers: (builder) =>
    builder
      .addCase(loadSystemConfig.pending, (state) => {
        state.loading = true;
      })
      .addCase(loadSystemConfig.fulfilled, (state, action) => {
        state.loading = false;
        state.systemConfigs[String(action.meta.arg)] = action.payload;
      })
      .addCase(loadSystemConfig.rejected, (state) => {
        state.loading = false;
      })
      .addCase(saveSystemConfig.pending, (state) => {
        state.saving = true;
      })
      .addCase(saveSystemConfig.fulfilled, (state, action) => {
        state.saving = false;
        state.systemConfigs[String(action.meta.arg.projectId)] = action.payload;
      })
      .addCase(saveSystemConfig.rejected, (state) => {
        state.saving = false;
      }),
});

export const { clearMeetingTypes, setMeetingsConfig, setMeetingTypes } = orgCustomizationSlice.actions;
export default orgCustomizationSlice.reducer;
