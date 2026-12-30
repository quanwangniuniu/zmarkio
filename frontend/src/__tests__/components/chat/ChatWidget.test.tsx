import React from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useSelector } from 'react-redux';
import ChatWidget from '@/components/chat/ChatWidget';
import { isMessagesPanelEnabled } from '@/lib/messages/messagesModuleConfig';
import { useChatData } from '@/hooks/useChatData';
import { useNotificationSSE } from '@/hooks/useNotificationSSE';

const mockFetchGlobalUnreadCount = jest.fn();
const mockFetchChats = jest.fn();
const mockSetWidgetProjectId = jest.fn();

const mockChatState = {
  isWidgetOpen: false,
  isMessagePageOpen: false,
  widgetProjectId: 1,
  setWidgetProjectId: mockSetWidgetProjectId,
  globalUnreadCount: 4,
  fetchGlobalUnreadCount: mockFetchGlobalUnreadCount,
  lastChatActivity: 0,
};

const mockUser = { id: 1, username: 'test-user' };

jest.mock('next/navigation', () => ({
  usePathname: () => '/admin/roles',
}));

jest.mock('@/lib/authStore', () => ({
  useAuthStore: (selector: any) =>
    selector({ user: mockUser }),
}));

const mockProjectState: { activeProject: { id: number } | null } = {
  activeProject: { id: 1 },
};

jest.mock('@/lib/projectStore', () => ({
  useProjectStore: (selector: any) =>
    selector(mockProjectState),
}));

jest.mock('react-redux', () => ({
  useSelector: jest.fn(),
}));

jest.mock('@/lib/chatStore', () => ({
  useChatStore: (selector: any) =>
    selector(mockChatState),
}));

jest.mock('@/lib/messages/messagesModuleConfig', () => ({
  isMessagesPanelEnabled: jest.fn(),
}));

jest.mock('@/hooks/useChatData', () => ({
  useChatData: jest.fn(),
}));

jest.mock('@/hooks/useNotificationSSE', () => ({
  useNotificationSSE: jest.fn(),
}));

jest.mock('@/components/chat/ChatWidgetButton', () => ({
  __esModule: true,
  default: ({ unreadCount }: { unreadCount: number }) => (
    <div data-testid="chat-widget-button">{unreadCount}</div>
  ),
}));

jest.mock('@/components/chat/ChatWidgetWindow', () => ({
  __esModule: true,
  default: () => <div data-testid="chat-widget-window" />,
}));

const mockUseSelector = jest.mocked(useSelector);

const mockNavigationConfig = (enabled: boolean) => {
  mockUseSelector.mockReturnValue({
    navigation: {
      options: [
        {
          field: 'collaborate',
          value: 'messages',
          enabled,
        },
      ],
    },
    messages: {
			nav_items: [],
			search_filters: [],
			panels: [],
		},
  });
};

const mockPanelEnabled = isMessagesPanelEnabled as jest.Mock;
const mockUseChatData = useChatData as jest.Mock;

describe('ChatWidget — Messages configuration', () => {
  beforeEach(() => {
    jest.clearAllMocks();
		mockProjectState.activeProject = { id: 1 };

    mockNavigationConfig(true);
    mockPanelEnabled.mockReturnValue(true);

    mockChatState.isWidgetOpen = false;
    mockChatState.isMessagePageOpen = false;
    mockChatState.lastChatActivity = 0;

    mockUseChatData.mockReturnValue({
      fetchChats: mockFetchChats,
    });
  });

  it.each([
    [true, true, true],
    [false, true, true],
    [true, false, true],
    [false, false, false],
  ])(
    'respects navigation=%s and widget=%s configuration',
    (navEnabled, widgetEnabled, unreadCountNeeded) => {
      mockNavigationConfig(navEnabled);
      mockPanelEnabled.mockReturnValue(widgetEnabled);

      render(<ChatWidget contextProjectId={1} />);

      if (unreadCountNeeded) {
        expect(mockFetchGlobalUnreadCount).toHaveBeenCalled();
      } else {
        expect(mockFetchGlobalUnreadCount).not.toHaveBeenCalled();
      }

      expect(mockUseChatData).toHaveBeenLastCalledWith({
        projectId: '1',
        autoFetch: widgetEnabled,
      });

      if (widgetEnabled) {
        expect(
          screen.getByTestId('chat-widget-button'),
        ).toBeInTheDocument();
      } else {
        expect(
          screen.queryByTestId('chat-widget-button'),
        ).not.toBeInTheDocument();
      }

      expect(useNotificationSSE).toHaveBeenCalled();
    },
  );

	it('waits for the configuration before fetching the unread count', () => {
    mockUseSelector.mockReturnValue(undefined);
    mockPanelEnabled.mockReturnValue(false);

    const { rerender } = render(
      <ChatWidget contextProjectId={1} />,
    );

    expect(mockFetchGlobalUnreadCount).not.toHaveBeenCalled();

    mockNavigationConfig(true);

    rerender(<ChatWidget contextProjectId={1} />);

    expect(mockFetchGlobalUnreadCount).toHaveBeenCalledTimes(1);
  });


  it('does not refresh the chat list on incoming activity when the widget is disabled', () => {
    mockPanelEnabled.mockReturnValue(false);

    const { rerender } = render(
      <ChatWidget contextProjectId={1} />,
    );

    mockChatState.lastChatActivity = 1;

    rerender(<ChatWidget contextProjectId={1} />);

    expect(mockFetchChats).not.toHaveBeenCalled();
  });

  it('refreshes the chat list on incoming activity when the widget is enabled', () => {
    const { rerender } = render(
      <ChatWidget contextProjectId={1} />,
    );

    mockChatState.lastChatActivity = 1;

    rerender(<ChatWidget contextProjectId={1} />);

    expect(mockFetchChats).toHaveBeenCalled();
  });

  it('fetches the unread count again when the widget is re-enabled', () => {
    mockNavigationConfig(false);
    mockPanelEnabled.mockReturnValue(false);

    const { rerender } = render(
      <ChatWidget contextProjectId={1} />,
    );

    expect(mockFetchGlobalUnreadCount).not.toHaveBeenCalled();

    mockPanelEnabled.mockReturnValue(true);

    rerender(<ChatWidget contextProjectId={1} />);

    expect(mockFetchGlobalUnreadCount).toHaveBeenCalled();

    expect(
      screen.getByTestId('chat-widget-button'),
    ).toBeInTheDocument();
  });

  it('does not treat a disabled widget as an active chat window', () => {
    mockNavigationConfig(true);
    mockPanelEnabled.mockReturnValue(false);
    mockChatState.isWidgetOpen = true;

    render(<ChatWidget contextProjectId={1} />);

    expect(mockFetchGlobalUnreadCount).toHaveBeenCalled();
  });
});