import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import NotificationBell from '@/components/dashboard/NotificationBell';
import { openNotificationInNewWindow, useNotificationsOptions } from '@/lib/notifications/notificationsModuleConfig';
import type { OptionConfig } from '@/types/orgCustomization';
import type { AlertData } from '@/lib/mock/dashboardMock';

const mockOpenDrawer = jest.fn();
const ALERTS: AlertData[] = [];

jest.mock('@/lib/notifications/notificationsModuleConfig', () => ({
  ...jest.requireActual('@/lib/notifications/notificationsModuleConfig'),
  useNotificationsOptions: jest.fn(),
  openNotificationInNewWindow: jest.fn(),
}));

jest.mock('@/components/notifications/NotificationDrawerProvider', () => ({
  useNotificationDrawer: () => ({ openDrawer: mockOpenDrawer }),
}));

jest.mock('@/lib/api/csmApi', () => ({
  __esModule: true,
  default: {
    getNotifications: jest.fn(() => Promise.resolve([])),
    getUnreadCount: jest.fn(() => Promise.resolve(0)),
  },
}));

jest.mock('@/lib/api/notificationsApi', () => ({
  notificationsApi: {
    list: jest.fn(() =>
      Promise.resolve({
        data: {
          results: [
            {
              id: '1',
              category: 'TASKS',
              event_type: 'task_assigned',
              title: 'Task assigned',
              body: '',
              is_read: false,
              metadata: {},
              created_at: '2026-12-24T00:00:00Z',
            },
          ],
          unread_count: 1,
        },
      })
    ),
  },
}));

const option = (field: string, value: string, enabled: boolean): OptionConfig => ({
  field,
  value,
  default_label: value,
  label: null,
  color: null,
  enabled,
  order: 0,
  is_default: false,
  editable: ['enabled'],
});

const setOptions = (options?: OptionConfig[]) => (useNotificationsOptions as jest.Mock).mockReturnValue(options);

describe('NotificationBell config', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('renders nothing when the header dropdown is disabled', () => {
    setOptions([option('panel', 'header_dropdown', false)]);

    const { container } = render(<NotificationBell alerts={ALERTS} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('hides disabled tabs', async () => {
    setOptions([option('tab', 'all', true), option('tab', 'csm', false), option('tab', 'unread', true)]);

    render(<NotificationBell alerts={ALERTS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));

    expect(await screen.findByRole('button', { name: 'Unread' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'CSM' })).not.toBeInTheDocument();
  });

  it('opens the drawer by default', async () => {
    setOptions(undefined);

    render(<NotificationBell alerts={ALERTS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    fireEvent.click(await screen.findByText('Task assigned'));

    expect(mockOpenDrawer).toHaveBeenCalled();
    expect(openNotificationInNewWindow).not.toHaveBeenCalled();
  });

  it('opens the notification in a new tab when the drawer is disabled', async () => {
    setOptions([option('panel', 'drawer', false)]);

    render(<NotificationBell alerts={ALERTS} />);
    fireEvent.click(screen.getByRole('button', { name: 'Notifications' }));
    fireEvent.click(await screen.findByText('Task assigned'));

    expect(openNotificationInNewWindow).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
    expect(mockOpenDrawer).not.toHaveBeenCalled();
  });
});
