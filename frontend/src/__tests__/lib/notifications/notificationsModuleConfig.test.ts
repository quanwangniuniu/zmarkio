import { openNotificationInNewWindow } from '@/lib/notifications/notificationsModuleConfig';
import { notificationsApi } from '@/lib/api/notificationsApi';
import type { NotificationItem } from '@/types/notifications';

jest.mock('@/lib/api/notificationsApi', () => ({
  notificationsApi: { markRead: jest.fn(() => Promise.resolve({ data: {} })) },
}));

const notification = (overrides: Partial<NotificationItem> = {}) =>
  ({
    id: '1',
    event_type: 'task_assigned',
    related_object_type: 'task',
    related_object_id: '42',
    is_read: false,
    metadata: {},
    ...overrides,
  }) as NotificationItem;

describe('openNotificationInNewWindow', () => {
  const openSpy = jest.spyOn(window, 'open').mockImplementation(() => null);

  beforeEach(() => jest.clearAllMocks());

  it('opens the target page in a new tab and marks the notification read', () => {
    openNotificationInNewWindow(notification());

    expect(openSpy).toHaveBeenCalledWith('/tasks/42', '_blank', 'noopener,noreferrer');
    expect(notificationsApi.markRead).toHaveBeenCalledWith({ ids: ['1'] });
  });

  it('does not mark an already read notification again', () => {
    openNotificationInNewWindow(notification({ is_read: true }));

    expect(openSpy).toHaveBeenCalled();
    expect(notificationsApi.markRead).not.toHaveBeenCalled();
  });
});
