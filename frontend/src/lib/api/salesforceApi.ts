import api from '../api';

export type SalesforceObjectType = 'Account' | 'Contact' | 'Opportunity';

export interface SalesforceStatus {
  connected: boolean;
  needs_reconnect?: boolean;
  instance_url?: string;
  last_sync_at?: string | null;
  last_error?: string;
}

export interface SalesforceRecord {
  id: number;
  object_type: SalesforceObjectType;
  salesforce_id: string;
  name: string;
  data: Record<string, unknown>;
  system_modstamp: string | null;
  updated_at: string;
}

export interface SalesforceRecordPage {
  count: number;
  next: string | null;
  previous: string | null;
  results: SalesforceRecord[];
}

export interface OpportunityUpdate {
  Name?: string;
  StageName?: string;
  Amount?: number | null;
  CloseDate?: string;
}

export const salesforceApi = {
  getStatus: async (): Promise<SalesforceStatus> => {
    const response = await api.get('/api/v1/salesforce/status/');
    return response.data;
  },

  connect: async (): Promise<{ auth_url: string }> => {
    const response = await api.get('/api/v1/salesforce/connect/');
    return response.data;
  },

  disconnect: async (): Promise<{ revoked: boolean }> => {
    const response = await api.delete('/api/v1/salesforce/disconnect/');
    return response.data;
  },

  fetch: async (): Promise<{ counts: Record<SalesforceObjectType, number> }> => {
    const response = await api.post('/api/v1/salesforce/fetch/');
    return response.data;
  },

  getRecords: async (objectType: SalesforceObjectType, page = 1): Promise<SalesforceRecordPage> => {
    const response = await api.get('/api/v1/salesforce/records/', {
      params: { object_type: objectType, page },
    });
    return response.data;
  },

  updateOpportunity: async (id: number, changes: OpportunityUpdate): Promise<SalesforceRecord> => {
    const response = await api.patch(`/api/v1/salesforce/records/${id}/`, changes);
    return response.data;
  },
};
