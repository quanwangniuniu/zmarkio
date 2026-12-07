import { MeetingsAPI } from '@/lib/api/meetingsApi';
import { fetchSystemConfig } from '@/lib/api/orgCustomizationApi';
import { makeStore } from '@/store';
import { createMeeting, patchMeeting } from '@/store/modules/meetings';
import { loadSystemConfig } from '@/store/modules/orgCustomization';

jest.mock('@/lib/api/meetingsApi', () => ({
  MeetingsAPI: { createMeeting: jest.fn(), patchMeeting: jest.fn() },
}));
jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchSystemConfig: jest.fn(), saveSystemConfig: jest.fn() }));

const createMock = MeetingsAPI.createMeeting as jest.Mock;
const patchMock = MeetingsAPI.patchMeeting as jest.Mock;
const fetchConfigMock = fetchSystemConfig as jest.Mock;

const payload = { title: 'Sync', meeting_type: 'Daily Sync', objective: 'Discuss' };

describe('meeting thunks', () => {
  afterEach(() => jest.resetAllMocks());

  it('creates a renamed built-in type with its built-in value', async () => {
    fetchConfigMock.mockResolvedValueOnce({
      meeting: {
        meeting_types: [{ key: 'stand-up', default_label: 'Stand-up', label: 'Daily Sync', enabled: true, order: 0 }],
      },
    });
    createMock.mockResolvedValueOnce({ id: 1 });
    const store = makeStore();
    await store.dispatch(loadSystemConfig(1));

    const result = await store.dispatch(createMeeting({ projectId: 1, payload })).unwrap();

    expect(createMock).toHaveBeenCalledWith(1, { ...payload, meeting_type: 'Stand-up' });
    expect(result).toEqual({ id: 1 });
  });

  it('rejects with the API field error when a type is disabled', async () => {
    createMock.mockRejectedValueOnce({
      response: { status: 400, data: { meeting_type: ['This meeting type is disabled for this project.'] } },
    });

    await expect(
      makeStore().dispatch(createMeeting({ projectId: 1, payload: { ...payload, meeting_type: 'Stand-up' } })).unwrap(),
    ).rejects.toBe('This meeting type is disabled for this project.');
  });

  it('rejects a failed update with a readable message', async () => {
    patchMock.mockRejectedValueOnce({ response: { status: 400, data: { detail: 'Meeting is archived.' } } });

    await expect(
      makeStore().dispatch(patchMeeting({ projectId: 1, meetingId: 'sync', payload: { title: 'New' } })).unwrap(),
    ).rejects.toBe('Meeting is archived.');
  });
});
