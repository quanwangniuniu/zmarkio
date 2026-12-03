import { AxiosError, AxiosHeaders } from 'axios';
import { MeetingsAPI } from '@/lib/api/meetingsApi';
import { makeStore } from '@/store';
import { createMeeting, patchMeeting } from '@/store/modules/meetings/requests';

jest.mock('@/lib/api/meetingsApi', () => ({
  MeetingsAPI: { createMeeting: jest.fn(), patchMeeting: jest.fn() },
}));

const createMock = MeetingsAPI.createMeeting as jest.Mock;
const patchMock = MeetingsAPI.patchMeeting as jest.Mock;

describe('meeting store requests', () => {
  afterEach(() => jest.resetAllMocks());

  it('returns the created meeting', async () => {
    createMock.mockResolvedValueOnce({ id: 1, meeting_type: 'Stand-up' });
    const payload = { title: 'Sync', meeting_type: 'Stand-up', objective: 'Discuss' };

    const result = await makeStore().dispatch(createMeeting([1, payload])).unwrap();

    expect(createMock).toHaveBeenCalledWith(1, payload);
    expect(result).toEqual({ id: 1, meeting_type: 'Stand-up' });
  });

  it('passes a disabled type error to the caller', async () => {
    const data = { meeting_type: ['This meeting type is disabled for this project.'] };
    patchMock.mockRejectedValueOnce(
      new AxiosError('Request failed', '400', undefined, undefined, {
        data,
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    );

    await expect(
      makeStore().dispatch(patchMeeting([1, 'sync', { meeting_type: 'Deployment Sync' }])).unwrap(),
    ).rejects.toEqual({ message: 'Request failed', response: { status: 400, data } });
  });
});
