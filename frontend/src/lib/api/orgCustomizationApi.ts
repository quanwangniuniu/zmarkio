import api from '../api';
import type {
  OptionModuleConfig,
  SystemConfig,
  SystemConfigUpdate,
  TaskConfig,
  TaskConfigUpdate,
} from '@/types/orgCustomization';

const TASK_CONFIG_URL = '/api/org-customization/task-config/';

export async function fetchTaskConfig(projectId: number): Promise<TaskConfig> {
  const response = await api.get<TaskConfig>(TASK_CONFIG_URL, { params: { project_id: projectId } });
  return response.data;
}

export async function saveTaskConfig(projectId: number, config: TaskConfigUpdate): Promise<TaskConfig> {
  const response = await api.put<TaskConfig>(TASK_CONFIG_URL, config, { params: { project_id: projectId } });
  return response.data;
}

const optionConfigUrl = (module: string) => `/api/org-customization/${module}-config/`;

export async function fetchOptionConfig(module: string, projectId: number): Promise<OptionModuleConfig> {
  const response = await api.get<OptionModuleConfig>(optionConfigUrl(module), { params: { project_id: projectId } });
  return response.data;
}

const SYSTEM_CONFIG_URL = '/api/org-customization/system-config/';

export async function fetchSystemConfig(projectId: number): Promise<SystemConfig> {
  const response = await api.get<SystemConfig>(SYSTEM_CONFIG_URL, { params: { project_id: projectId } });
  return response.data;
}

export async function saveSystemConfig(projectId: number, config: SystemConfigUpdate): Promise<SystemConfig> {
  const response = await api.put<SystemConfig>(SYSTEM_CONFIG_URL, config, { params: { project_id: projectId } });
  return response.data;
}
