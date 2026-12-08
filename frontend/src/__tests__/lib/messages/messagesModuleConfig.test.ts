import { fetchOptionConfig } from '@/lib/api/orgCustomizationApi';
import {
  defaultMessagesTab,
  loadMessagesModuleConfig,
  storeMessagesModuleConfig,
  messagesTabLabel,
  visibleMessagesTabs,
  messagesFilterLabel,
  visibleMessagesFilters,
  isMessagesPanelEnabled,
  isMessagesSectionEnabled,
} from '@/lib/messages/messagesModuleConfig';
import type { OptionConfig, OptionModuleConfig } from '@/types/orgCustomization';

jest.mock('@/lib/api/orgCustomizationApi', () => ({ fetchOptionConfig: jest.fn() }));

const option = (field: string, value: string, overrides: Partial<OptionConfig> = {}): OptionConfig => ({
  field, value, default_label: value, label: null, color: null, enabled: true, order: 0, is_default: false, editable: [], ...overrides,
});

const moduleConfig = (options: OptionConfig[]): OptionModuleConfig => ({ options, can_edit: true });

describe('messages module config', () => {
    beforeAll(async () => {
        (fetchOptionConfig as jest.Mock).mockResolvedValueOnce(moduleConfig([]));
        await loadMessagesModuleConfig(1);
    });

    afterEach(async () => {
        await loadMessagesModuleConfig(1);
        storeMessagesModuleConfig(1, moduleConfig([]));
    });

    it('shows all navigation tabs, search filters, panels and sections by default', () => {
        expect(visibleMessagesTabs()).toEqual([
            'home',
            'dms',
            'activity',
            'files',
        ]);

        expect(defaultMessagesTab()).toBe('home');
        expect(messagesTabLabel('dms')).toBe('DMs');
        expect(visibleMessagesFilters()).toEqual([
            'fromUser',
            'inChat',
            'inConversation',
            'has',
            'dateAfter',
            'dateBefore',
        ]);

        expect(messagesFilterLabel('fromUser')).toBe('From someone');
        expect(isMessagesPanelEnabled('chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(true);
        expect(isMessagesSectionEnabled('project_selector')).toBe(true);
    });

    it('renames, hides and reorders navigation tabs', async () => {
        (fetchOptionConfig as jest.Mock).mockResolvedValueOnce(moduleConfig([
            option('nav_rail', 'files', { order: 0 }),
            option('nav_rail', 'home', { order: 1 }),
            option('nav_rail', 'dms', {
            label: 'Direct Messages',
            order: 2,
            }),
            option('nav_rail', 'activity', {
            enabled: false,
            order: 3,
            }),
        ]));

        await loadMessagesModuleConfig(2);

        expect(fetchOptionConfig).toHaveBeenCalledWith('messages', 2);

        expect(visibleMessagesTabs()).toEqual([
            'files',
            'home',
            'dms',
        ]);

        expect(messagesTabLabel('dms')).toBe('Direct Messages');
    });

    it('falls back to the first visible tab when Home is hidden', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('nav_rail', 'home', {
                enabled: false,
                order: 0,
            }),
        ]));

        expect(visibleMessagesTabs()).not.toContain('home');
        expect(defaultMessagesTab()).toBe('dms');
    });


    it('uses the configured order when selecting a fallback tab', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('nav_rail', 'home', { enabled: false, order: 3 }),
            option('nav_rail', 'files', { order: 0 }),
            option('nav_rail', 'dms', { order: 1 }),
            option('nav_rail', 'activity', { order: 2 }),
        ]));

        expect(defaultMessagesTab()).toBe('files');
    });

    it('returns Home as the fallback when all navigation tabs are hidden', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('nav_rail', 'home', { enabled: false }),
            option('nav_rail', 'dms', { enabled: false }),
            option('nav_rail', 'activity', { enabled: false }),
            option('nav_rail', 'files', { enabled: false }),
        ]));

        expect(visibleMessagesTabs()).toEqual([]);
        expect(defaultMessagesTab()).toBe('home');
    });

    it('renames, hides and reorders search filters', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('filter', 'date_after', { order: 0 }),
            option('filter', 'from_user', {
            label: 'Sender',
            order: 1,
            }),
            option('filter', 'in_chat', { order: 2 }),
            option('filter', 'in_conversation', { order: 3 }),
            option('filter', 'has', { enabled: false, order: 4 }),
            option('filter', 'date_before', { order: 5 }),
        ]));

        expect(visibleMessagesFilters()).toEqual([
            'dateAfter',
            'fromUser',
            'inChat',
            'inConversation',
            'dateBefore',
        ]);

        expect(messagesFilterLabel('fromUser')).toBe('Sender');
    });

    it('returns no visible search filters when all are disabled', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('filter', 'from_user', { enabled: false }),
            option('filter', 'in_chat', { enabled: false }),
            option('filter', 'in_conversation', { enabled: false }),
            option('filter', 'has', { enabled: false }),
            option('filter', 'date_after', { enabled: false }),
            option('filter', 'date_before', { enabled: false }),
        ]));

        expect(visibleMessagesFilters()).toEqual([]);
    });

    it('enables and disables chat panels independently', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('panel', 'chat_widget', { enabled: false}),
            option('panel', 'chat_fab', { enabled: true }),
        ]));

        expect(isMessagesPanelEnabled('chat_widget')).toBe(false);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(true);

        storeMessagesModuleConfig(1, moduleConfig([
            option('panel', 'chat_widget', { enabled: true }),
            option('panel', 'chat_fab', { enabled: false }),
        ]));

        expect(isMessagesPanelEnabled('chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(false);

        storeMessagesModuleConfig(1, moduleConfig([
            option('panel', 'chat_widget', { enabled: false }),
            option('panel', 'chat_fab', { enabled: false }),
        ]));

        expect(isMessagesPanelEnabled('chat_widget')).toBe(false);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(false);

        storeMessagesModuleConfig(1, moduleConfig([
            option('panel', 'chat_widget', { enabled: true }),
            option('panel', 'chat_fab', { enabled: true }),
        ]));

        expect(isMessagesPanelEnabled('chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(true);
    })

    it('enables and disables the project selector independently of chat panels', () => {
        storeMessagesModuleConfig(1, moduleConfig([
            option('section', 'project_selector', { enabled: false }),
            option('panel', 'chat_widget', { enabled: true }),
            option('panel', 'chat_fab', { enabled: true }),
        ]));

        expect(isMessagesSectionEnabled('project_selector')).toBe(false);
        expect(isMessagesPanelEnabled('chat_widget')).toBe(true);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(true);

        storeMessagesModuleConfig(1, moduleConfig([
            option('section', 'project_selector', { enabled: true }),
            option('panel', 'chat_widget', { enabled: false }),
            option('panel', 'chat_fab', { enabled: false }),
        ]));

        expect(isMessagesSectionEnabled('project_selector')).toBe(true);
        expect(isMessagesPanelEnabled('chat_widget')).toBe(false);
        expect(isMessagesPanelEnabled('chat_fab')).toBe(false);
    });
});

