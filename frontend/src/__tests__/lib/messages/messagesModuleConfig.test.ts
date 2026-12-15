import {
  defaultMessagesTab,
  messagesTabLabel,
  visibleMessagesTabs,
  messagesFilterLabel,
  visibleMessagesFilters,
  isMessagesPanelEnabled,
  isMessagesSectionEnabled,
} from '@/lib/messages/messagesModuleConfig';
import type { OptionConfig } from '@/types/orgCustomization';

const option = (field: string, value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field, value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

describe('messages module config', () => {
    it('shows all navigation tabs, search filters, panels and sections when enabled in the API configuration', () => {
        const options = [
            option('nav_rail', 'home', { default_label: 'Home', order: 0 }),
            option('nav_rail', 'dms', { default_label: 'DMs', order: 1 }),
            option('nav_rail', 'activity', { default_label: 'Activity', order: 2 }),
            option('nav_rail', 'files', { default_label: 'Files', order: 3 }),

            option('filter', 'from_user', { default_label: 'From someone', order: 0 }),
            option('filter', 'in_chat', { default_label: 'In channel', order: 1 }),
            option('filter', 'in_conversation', { default_label: 'In conversation', order: 2 }),
            option('filter', 'has', { default_label: 'Has file', order: 3 }),
            option('filter', 'date_after', { default_label: 'After date', order: 4 }),
            option('filter', 'date_before', { default_label: 'Before date', order: 5 }),

            option('panel', 'chat_widget'),
            option('panel', 'chat_fab'),
            option('section', 'project_selector'),
        ];

        expect(visibleMessagesTabs(options)).toEqual([
            'home',
            'dms',
            'activity',
            'files',
        ]);

        expect(defaultMessagesTab(options)).toBe('home');
        expect(messagesTabLabel(options, 'dms')).toBe('DMs');

        expect(visibleMessagesFilters(options)).toEqual([
            'fromUser',
            'inChat',
            'inConversation',
            'has',
            'dateAfter',
            'dateBefore',
        ]);

        expect(messagesFilterLabel(options, 'fromUser')).toBe('From someone');
        expect(isMessagesPanelEnabled(options, 'chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled(options, 'chat_fab')).toBe(true);
        expect(isMessagesSectionEnabled(options, 'project_selector')).toBe(true);
    });

    it('renames, hides and reorders navigation tabs', () => {
        const options = [
            option('nav_rail', 'home', { order: 1 }),
            option('nav_rail', 'dms', {
                label: 'Direct Messages',
                order: 2,
            }),
            option('nav_rail', 'activity', {
                enabled: false,
                order: 3,
            }),
            option('nav_rail', 'files', { order: 0 }),
        ];

        expect(visibleMessagesTabs(options)).toEqual([
            'files',
            'home',
            'dms',
        ]);

        expect(messagesTabLabel(options, 'dms')).toBe('Direct Messages');
    });

    it('falls back to the first visible tab in configured order when Home is hidden', () => {
        const options = [
            option('nav_rail', 'home', { enabled: false, order: 3 }),
            option('nav_rail', 'files', { order: 0 }),
            option('nav_rail', 'dms', { order: 1 }),
            option('nav_rail', 'activity', { order: 2 }),
        ];

        expect(visibleMessagesTabs(options)).toEqual(['files', 'dms', 'activity']);
        expect(defaultMessagesTab(options)).toBe('files');
    });

    it('returns Home as the fallback when all navigation tabs are hidden', () => {
        const options = [
            option('nav_rail', 'home', { enabled: false }),
            option('nav_rail', 'dms', { enabled: false }),
            option('nav_rail', 'activity', { enabled: false }),
            option('nav_rail', 'files', { enabled: false }),
        ];

        expect(visibleMessagesTabs(options)).toEqual([]);
        expect(defaultMessagesTab(options)).toBe('home');
    });

    it('renames, hides and reorders search filters', () => {
        const options = [
            option('filter', 'from_user', {
                label: 'Sender',
                order: 1,
            }),
            option('filter', 'in_chat', { order: 2 }),
            option('filter', 'in_conversation', { order: 3 }),
            option('filter', 'has', { enabled: false, order: 4 }),
            option('filter', 'date_before', { order: 5 }),
            option('filter', 'date_after', { order: 0 }),
        ];

        expect(visibleMessagesFilters(options)).toEqual([
            'dateAfter',
            'fromUser',
            'inChat',
            'inConversation',
            'dateBefore',
        ]);

        expect(messagesFilterLabel(options, 'fromUser')).toBe('Sender');
    });

    it('returns no visible search filters when all are disabled', () => {
        const options = [
            option('filter', 'from_user', { enabled: false }),
            option('filter', 'in_chat', { enabled: false }),
            option('filter', 'in_conversation', { enabled: false }),
            option('filter', 'has', { enabled: false }),
            option('filter', 'date_after', { enabled: false }),
            option('filter', 'date_before', { enabled: false }),
        ];

        expect(visibleMessagesFilters(options)).toEqual([]);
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
            const options = [
                option('panel', 'chat_widget', { enabled: widget }),
                option('panel', 'chat_fab', { enabled: fab }),
                option('section', 'project_selector', { enabled: selector }),
            ];

            expect(isMessagesPanelEnabled(options, 'chat_widget')).toBe(widget);
            expect(isMessagesPanelEnabled(options, 'chat_fab')).toBe(fab);
            expect(isMessagesSectionEnabled(options, 'project_selector')).toBe(selector);
        });
    });

    it('returns no enabled options when configuration is unavailable', () => {
        expect(visibleMessagesTabs()).toEqual([]);
        expect(defaultMessagesTab()).toBe('home');
        expect(visibleMessagesFilters()).toEqual([]);
        expect(isMessagesPanelEnabled(undefined, 'chat_widget')).toBe(false);
        expect(isMessagesPanelEnabled(undefined, 'chat_fab')).toBe(false);
        expect(isMessagesSectionEnabled(undefined, 'project_selector')).toBe(false);
    });
});
