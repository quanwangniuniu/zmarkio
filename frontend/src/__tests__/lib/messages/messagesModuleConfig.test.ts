import {
  defaultMessagesTab,
  messagesTabLabel,
  visibleMessagesTabs,
  messagesFilterLabel,
  visibleMessagesFilters,
  isMessagesPanelEnabled,
} from '@/lib/messages/messagesModuleConfig';

import type {
  ChatNavConfig,
  ChatSearchFilterConfig,
  ChatPanelConfig,
} from '@/types/orgCustomization';

const navItem = (
  key: string,
  overrides: Partial<ChatNavConfig> = {},
): ChatNavConfig => ({
  key, default_label: key, label: null, enabled: true, order: 0, ...overrides,
});

const searchFilter = (
  key: string,
  overrides: Partial<ChatSearchFilterConfig> = {},
): ChatSearchFilterConfig => ({
  key, default_label: key, label: null, enabled: true, order: 0, ...overrides,
});

const panel = (
  key: string,
  overrides: Partial<ChatPanelConfig> = {},
): ChatPanelConfig => ({
  key, default_label: key, enabled: true, ...overrides,
});

describe('messages module config', () => {
    it('shows all navigation tabs, search filters, panels and sections when enabled in the API configuration', () => {
        const navItems = [
            navItem('home', { default_label: 'Home', order: 0 }),
            navItem('dms', { default_label: 'DMs', order: 1 }),
            navItem('activity', { default_label: 'Activity', order: 2 }),
            navItem('files', { default_label: 'Files', order: 3 }),
        ];

        const searchFilters = [
            searchFilter('from_user', { default_label: 'From someone', order: 0 }),
            searchFilter('in_chat', { default_label: 'In channel', order: 1 }),
            searchFilter('in_conversation', { default_label: 'In conversation', order: 2 }),
            searchFilter('has', { default_label: 'Has file', order: 3 }),
            searchFilter('date_after', { default_label: 'After date', order: 4 }),
            searchFilter('date_before', { default_label: 'Before date', order: 5 }),
        ];

        const panels = [
            panel('chat_widget'),
            panel('chat_fab'),
            panel('project_selector'),
        ];

        expect(visibleMessagesTabs(navItems)).toEqual([
            'home',
            'dms',
            'activity',
            'files',
        ]);

        expect(defaultMessagesTab(navItems)).toBe('home');
        expect(messagesTabLabel(navItems, 'dms')).toBe('DMs');

        expect(visibleMessagesFilters(searchFilters)).toEqual([
            'fromUser',
            'inChat',
            'inConversation',
            'has',
            'dateAfter',
            'dateBefore',
        ]);

        expect(messagesFilterLabel(searchFilters, 'fromUser')).toBe('From someone');
        expect(isMessagesPanelEnabled(panels, 'chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled(panels, 'chat_fab')).toBe(true);
        expect(isMessagesPanelEnabled(panels, 'project_selector')).toBe(true);
    });

    it('renames, hides and reorders navigation tabs', () => {
        const navItems = [
            navItem('home', { order: 1 }),
            navItem('dms', {
                label: 'Direct Messages',
                order: 2,
            }),
            navItem('activity', {
                enabled: false,
                order: 3,
            }),
            navItem('files', { order: 0 }),
        ];

        expect(visibleMessagesTabs(navItems)).toEqual([
            'files',
            'home',
            'dms',
        ]);

        expect(messagesTabLabel(navItems, 'dms')).toBe('Direct Messages');
    });

    it('falls back to the first visible tab in configured order when Home is hidden', () => {
        const navItems = [
            navItem('home', { enabled: false, order: 3 }),
            navItem('files', { order: 0 }),
            navItem('dms', { order: 1 }),
            navItem('activity', { order: 2 }),
        ];

        expect(visibleMessagesTabs(navItems)).toEqual(['files', 'dms', 'activity']);
        expect(defaultMessagesTab(navItems)).toBe('files');
    });

    it('returns Home as the fallback when all navigation tabs are hidden', () => {
        const navItems = [
            navItem('home', { enabled: false }),
            navItem('dms', { enabled: false }),
            navItem('activity', { enabled: false }),
            navItem('files', { enabled: false }),
        ];

        expect(visibleMessagesTabs(navItems)).toEqual([]);
        expect(defaultMessagesTab(navItems)).toBe('home');
    });

    it('renames, hides and reorders search filters', () => {
        const searchFilters = [
            searchFilter('from_user', {
                label: 'Sender',
                order: 1,
            }),
            searchFilter('in_chat', { order: 2 }),
            searchFilter('in_conversation', { order: 3 }),
            searchFilter('has', { enabled: false, order: 4 }),
            searchFilter('date_before', { order: 5 }),
            searchFilter('date_after', { order: 0 }),
        ];

        expect(visibleMessagesFilters(searchFilters)).toEqual([
            'dateAfter',
            'fromUser',
            'inChat',
            'inConversation',
            'dateBefore',
        ]);

        expect(messagesFilterLabel(searchFilters, 'fromUser')).toBe('Sender');
    });

    it('returns no visible search filters when all are disabled', () => {
        const searchFilters = [
            searchFilter('from_user', { enabled: false }),
            searchFilter('in_chat', { enabled: false }),
            searchFilter('in_conversation', { enabled: false }),
            searchFilter('has', { enabled: false }),
            searchFilter('date_after', { enabled: false }),
            searchFilter('date_before', { enabled: false }),
        ];

        expect(visibleMessagesFilters(searchFilters)).toEqual([]);
    });

    it('configures chat panels and project selector independently', () => {
        const configurations = [
            { widget: false, fab: true, selector: true },
            { widget: true, fab: false, selector: true },
            { widget: false, fab: false, selector: true },
            { widget: true, fab: true, selector: false },
            { widget: true, fab: true, selector: true },
        ];

        configurations.forEach(({ widget, fab, selector }) => {
            const panels = [
                panel('chat_widget', { enabled: widget }),
                panel('chat_fab', { enabled: fab }),
                panel('project_selector', { enabled: selector }),
            ];

            expect(isMessagesPanelEnabled(panels, 'chat_widget')).toBe(widget);
            expect(isMessagesPanelEnabled(panels, 'chat_fab')).toBe(fab);
            expect(isMessagesPanelEnabled(panels, 'project_selector')).toBe(selector);
        });
    });

    it('returns no enabled options when configuration is unavailable', () => {
        expect(visibleMessagesTabs()).toEqual([]);
        expect(defaultMessagesTab()).toBe('home');
        expect(visibleMessagesFilters()).toEqual([]);
        expect(isMessagesPanelEnabled(undefined, 'chat_widget')).toBe(false);
        expect(isMessagesPanelEnabled(undefined, 'chat_fab')).toBe(false);
        expect(isMessagesPanelEnabled(undefined, 'project_selector')).toBe(false);
    });
});
