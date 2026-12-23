import type { ChatNavConfig, ChatSearchFilterConfig, ChatPanelConfig } from '@/types/orgCustomization';
import type { MessagesNavView } from '@/components/messages/LeftSidebar/NavRail';

export const visibleMessagesTabs = (
  navItems: ChatNavConfig[] = []
): MessagesNavView[] =>
  navItems
    .filter((item) => item.enabled)
    .sort((a, b) => a.order - b.order)
    .map((item) => item.key as MessagesNavView);

export const defaultMessagesTab = (
  navItems: ChatNavConfig[] = []
): MessagesNavView => {
  const tabs = visibleMessagesTabs(navItems);
  return tabs.includes('home') ? 'home' : tabs[0] ?? 'home';
};

export const messagesTabLabel = (
  navItems: ChatNavConfig[] = [],
  tab: MessagesNavView
): string => {
  const item = navItems.find((item) => item.key === tab);
  return item?.label || item?.default_label || tab;
};

export type MessagesFilterKey =
  'fromUser' | 'inChat' | 'inConversation' | 'has' | 'dateAfter' | 'dateBefore';

const toFilterKey = (value: string): MessagesFilterKey =>
  value.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase()) as MessagesFilterKey;

export const visibleMessagesFilters = (
  searchFilters: ChatSearchFilterConfig[] = []
): MessagesFilterKey[] =>
  searchFilters
    .filter((item) => item.enabled)
    .sort((a, b) => a.order - b.order)
    .map((item) => toFilterKey(item.key));

export const messagesFilterLabel = (
  searchFilters: ChatSearchFilterConfig[] = [],
  key: MessagesFilterKey
): string => {
  const item = searchFilters.find(
    (item) => toFilterKey(item.key) === key
  );
  return item?.label || item?.default_label || key;
};

export const isMessagesPanelEnabled = (
  panels: ChatPanelConfig[] = [],
  key: 'chat_widget' | 'chat_fab' | 'project_selector'
): boolean =>
  panels.some((item) => item.key === key && item.enabled);