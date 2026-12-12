import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import { createConfigLoader } from '@/lib/orgCustomization/configLoader';
import { applyOptionConfig, createOptionTarget, preferredOption } from '@/lib/orgCustomization/optionConfig';
import type { MessagesNavView } from '@/components/messages/LeftSidebar/NavRail';

export const MESSAGES_NAV_RAIL = createOptionTarget({
  home: 'Home',
  dms: 'DMs',
  activity: 'Activity',
  files: 'Files',
});

export const MESSAGES_FILTER = createOptionTarget({
  from_user: 'From someone',
  in_chat: 'In channel',
  in_conversation: 'In conversation',
  has: 'Has file',
  date_after: 'After date',
  date_before: 'Before date',
});

export const MESSAGES_PANEL = createOptionTarget({
	chat_widget: 'Chat Widget',
	chat_fab: 'Chat FAB',
});

export const MESSAGES_SECTION = createOptionTarget({
  project_selector: 'Project Selector',
});

const messagesModuleConfigLoader = createConfigLoader(
  (projectId) => fetchOptionConfig('messages', projectId),
  (config) => applyOptionConfig(config.options, {
		panel: MESSAGES_PANEL,
		section: MESSAGES_SECTION,
  }),
);

export const loadMessagesModuleConfig = messagesModuleConfigLoader.load;
export const storeMessagesModuleConfig = messagesModuleConfigLoader.store;

// Configuration follows the selected Messages project.
const messagesPageConfigLoader = createConfigLoader(
  (projectId) => fetchOptionConfig('messages', projectId),
  (config) => applyOptionConfig(config.options, {
    nav_rail: MESSAGES_NAV_RAIL,
    filter: MESSAGES_FILTER,
  }),
);

export const loadMessagesPageConfig = messagesPageConfigLoader.load;
export const storeMessagesPageConfig = messagesPageConfigLoader.store;

export const visibleMessagesTabs = (): MessagesNavView[] => MESSAGES_NAV_RAIL.values as MessagesNavView[];

export const defaultMessagesTab = (): MessagesNavView => preferredOption(MESSAGES_NAV_RAIL, 'home') as MessagesNavView;

export const messagesTabLabel = (tab: MessagesNavView): string => MESSAGES_NAV_RAIL.labels[tab];

const FILTER_KEY_MAP = {
	from_user: 'fromUser',
	in_chat: 'inChat',
	in_conversation: 'inConversation',
	has: 'has',
	date_after: 'dateAfter',
	date_before: 'dateBefore',
} as const;

export type MessagesFilterKey = typeof FILTER_KEY_MAP[keyof typeof FILTER_KEY_MAP];

export const visibleMessagesFilters = (): MessagesFilterKey[] => MESSAGES_FILTER.values.map(
	(value) => FILTER_KEY_MAP[value as keyof typeof FILTER_KEY_MAP]
);

export const messagesFilterLabel = (key: MessagesFilterKey): string => {
	const value = Object.keys(FILTER_KEY_MAP).find(
			(value) => FILTER_KEY_MAP[value as keyof typeof FILTER_KEY_MAP] === key
	);

	return value ? MESSAGES_FILTER.labels[value] ?? key : key;
}

export const isMessagesPanelEnabled = (
	panel: 'chat_widget' | 'chat_fab'
): boolean => MESSAGES_PANEL.values.includes(panel);

export const isMessagesSectionEnabled = (
  section: 'project_selector'
): boolean => MESSAGES_SECTION.values.includes(section);