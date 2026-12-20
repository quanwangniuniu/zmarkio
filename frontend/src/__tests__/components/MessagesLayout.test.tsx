import React from 'react';
import { render } from '@testing-library/react';
import MessagesLayout from '@/app/(project)/messages/layout';
import { useChatStore } from '@/lib/chatStore';

describe('MessagesLayout', () => {
    beforeEach(() => {
        useChatStore.setState({
        selectedProjectId: 2,
        currentChatId: 10,
        currentView: 'chat',
        });
    });

    afterEach(() => {
        useChatStore.setState({
            selectedProjectId: null,
            currentChatId: null,
            currentView: 'list',
        });
    });

    it('clears the selected project and conversation when leaving Messages', () => {
        const { unmount } = render(
            <MessagesLayout>
                <div>Messages</div>
            </MessagesLayout>
        );

        unmount();

        expect(useChatStore.getState().selectedProjectId).toBeNull();
        expect(useChatStore.getState().currentChatId).toBeNull();
        expect(useChatStore.getState().currentView).toBe('list');
    });

    it('preserves the selected project and conversation when children change', () => {
        const { rerender } = render(
            <MessagesLayout>
                <div>Conversation A</div>
            </MessagesLayout>
        );

        rerender(
            <MessagesLayout>
                <div>Conversation B</div>
            </MessagesLayout>
        );

        expect(useChatStore.getState().selectedProjectId).toBe(2);
        expect(useChatStore.getState().currentChatId).toBe(10);
        expect(useChatStore.getState().currentView).toBe('chat');
    });
});