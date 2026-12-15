import type { OptionConfig } from '@/types/orgCustomization';
import type { MessagesNavView } from '@/components/messages/LeftSidebar/NavRail';

export const visibleMessagesTabs = (
  options?: OptionConfig[]
): MessagesNavView[] =>
  (options ?? [])
    .filter((option) => option.field === 'nav_rail' && option.enabled)
    .sort((a, b) => a.order - b.order)
    .map((option) => option.value as MessagesNavView);

export const defaultMessagesTab = (
  options?: OptionConfig[]
): MessagesNavView => {
  const tabs = visibleMessagesTabs(options);
  return tabs.includes('home') ? 'home' : tabs[0] ?? 'home';
};

export const messagesTabLabel = (
  options: OptionConfig[] | undefined,
  tab: MessagesNavView
): string => {
  const option = options?.find(
    (item) => item.field === 'nav_rail' && item.value === tab
  );
  return option?.label || option?.default_label || tab;
};

const FILTER_KEY_MAP = {
  from_user: 'fromUser',
  in_chat: 'inChat',
  in_conversation: 'inConversation',
  has: 'has',
  date_after: 'dateAfter',
  date_before: 'dateBefore',
} as const;

export type MessagesFilterKey =
  typeof FILTER_KEY_MAP[keyof typeof FILTER_KEY_MAP];

export const visibleMessagesFilters = (
  options?: OptionConfig[]
): MessagesFilterKey[] =>
  (options ?? [])
    .filter((option) => option.field === 'filter' && option.enabled)
    .sort((a, b) => a.order - b.order)
    .map((option) => FILTER_KEY_MAP[option.value as keyof typeof FILTER_KEY_MAP])
    .filter((key) => key !== undefined);

export const messagesFilterLabel = (
  options: OptionConfig[] | undefined,
  key: MessagesFilterKey
): string => {
  const option = options?.find(
    (item) =>
      item.field === 'filter' &&
      FILTER_KEY_MAP[item.value as keyof typeof FILTER_KEY_MAP] === key
  );
  return option?.label || option?.default_label || key;
};

export const isMessagesPanelEnabled = (
  options: OptionConfig[] | undefined,
  panel: 'chat_widget' | 'chat_fab'
): boolean =>
  options?.find(
    (option) => option.field === 'panel' && option.value === panel
  )?.enabled === true;

export const isMessagesSectionEnabled = (
  options: OptionConfig[] | undefined,
  section: 'project_selector'
): boolean =>
  options?.find(
    (option) => option.field === 'section' && option.value === section
  )?.enabled === true;