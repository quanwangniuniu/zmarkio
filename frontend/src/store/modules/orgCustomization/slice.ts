import { createAsyncThunk, createSlice, type PayloadAction } from '@reduxjs/toolkit';
import { fetchSystemConfig, saveSystemConfig as putSystemConfig } from '@/lib/api/orgCustomizationApi';
import { getApiErrorDetail } from '@/lib/api/errorMessage';
import type { MeetingTypeConfig, SystemConfig, SystemConfigUpdate } from '@/types/orgCustomization';

type ProjectId = number | string;

export interface OrgCustomizationState {
  systemConfigs: Record<string, SystemConfig>;
  /** Unsaved System Config edits; other pages keep reading the saved config. */
  meetingTypeDrafts: Record<string, MeetingTypeConfig[]>;
  loading: boolean;
  saving: boolean;
}

const initialState: OrgCustomizationState = { systemConfigs: {}, meetingTypeDrafts: {}, loading: false, saving: false };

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
    updateMeetingTypeDraft(
      state,
      action: PayloadAction<{ projectId: ProjectId; key: string; patch: Partial<MeetingTypeConfig> }>,
    ) {
      const { projectId, key, patch } = action.payload;
      const id = String(projectId);
      const draft = state.meetingTypeDrafts[id] ?? state.systemConfigs[id]?.meeting.meeting_types ?? [];
      state.meetingTypeDrafts[id] = draft.map((item) => (item.key === key ? { ...item, ...patch } : item));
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
        delete state.meetingTypeDrafts[String(action.meta.arg)];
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
        delete state.meetingTypeDrafts[String(action.meta.arg.projectId)];
      })
      .addCase(saveSystemConfig.rejected, (state) => {
        state.saving = false;
      }),
});

export const { updateMeetingTypeDraft } = orgCustomizationSlice.actions;
export default orgCustomizationSlice.reducer;
