import { AxiosError, AxiosHeaders } from 'axios';
import { CalendarAPI } from '@/lib/api/calendarApi';
import { makeStore } from '@/store';
import { createEvent, updateEvent } from '@/store/modules/calendar/requests';

jest.mock('@/lib/api/calendarApi', () => ({
  CalendarAPI: { createEvent: jest.fn(), updateEvent: jest.fn() },
}));

const createMock = CalendarAPI.createEvent as jest.Mock;
const updateMock = CalendarAPI.updateEvent as jest.Mock;

describe('calendar store requests', () => {
  afterEach(() => jest.resetAllMocks());

  it('returns only the response body', async () => {
    createMock.mockResolvedValueOnce({ data: { id: 'evt-1' }, headers: {}, status: 201 });
    const payload = { calendar_id: 'cal-1', title: 'Sync' };

    const result = await makeStore().dispatch(createEvent([payload as never])).unwrap();

    expect(createMock).toHaveBeenCalledWith(payload);
    expect(result).toEqual({ id: 'evt-1' });
  });

  it('passes the API error status and body to the caller', async () => {
    const data = { error: 'Validation failed', details: [{ field: 'recurrence' }] };
    updateMock.mockRejectedValueOnce(
      new AxiosError('Request failed', '400', undefined, undefined, {
        data,
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config: { headers: new AxiosHeaders() },
      }),
    );

    await expect(
      makeStore().dispatch(updateEvent(['evt-1', { title: 'Sync' }])).unwrap(),
    ).rejects.toEqual({ message: 'Request failed', response: { status: 400, data } });
  });
});
