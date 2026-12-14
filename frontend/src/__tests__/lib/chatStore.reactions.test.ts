import { useChatStore } from '@/lib/chatStore';
import type { Message } from '@/types/chat';

const makeMessage = (overrides: Partial<Message> = {}): Message => ({
  id: 10,
  chat_id: 2,
  sender: {
    id: 1,
    email: 'sender@example.com',
    username: 'sender',
  },
  content: 'hello',
  created_at: '2026-05-27T00:00:00.000Z',
  updated_at: '2026-05-27T00:00:00.000Z',
  ...overrides,
});

describe('chatStore reaction updates', () => {
  beforeEach(() => {
    useChatStore.setState({
      messages: {},
      threadReplies: {},
      chatsByProject: {},
      unreadCounts: {},
      capturedUnreadCounts: {},
      typingUsersByChat: {},
      presenceByUserId: {},
      presenceVersionByUserId: {},
      mentionedChatIds: {},
      currentChatId: null,
    });
  });

  it('tracks unread mention state when a new message mentions the current user', () => {
    useChatStore.setState({
      presenceByUserId: {},
      presenceVersionByUserId: {},
      chatsByProject: {
        9: [
          {
            id: 2,
            slug: 'general',
            project_id: 9,
            project: 9,
            type: 'group',
            name: 'general',
            participants: [],
            created_at: '2026-05-27T00:00:00.000Z',
            updated_at: '2026-05-27T00:00:00.000Z',
            unread_count: 0,
            mention_unread_count: 0,
          },
        ],
      },
      currentChatId: null,
    });

    useChatStore.getState().addMessage(
      2,
      makeMessage({
        id: 11,
        sender: { id: 3, email: 'teammate@example.com', username: 'teammate' },
        mentioned_user_ids: [2],
      }),
      2,
    );

    const chat = useChatStore.getState().chatsByProject[9][0];
    expect(chat.unread_count).toBe(1);
    expect(chat.mention_unread_count).toBe(1);
    expect(useChatStore.getState().mentionedChatIds[2]).toBe(true);
  });

  it('clears mention badges when opening a chat', () => {
    useChatStore.setState({
      presenceByUserId: {},
      presenceVersionByUserId: {},
      chatsByProject: {
        9: [
          {
            id: 2,
            slug: 'general',
            project_id: 9,
            project: 9,
            type: 'group',
            name: 'general',
            participants: [],
            created_at: '2026-05-27T00:00:00.000Z',
            updated_at: '2026-05-27T00:00:00.000Z',
            unread_count: 1,
            mention_unread_count: 1,
          },
        ],
      },
      mentionedChatIds: { 2: true },
    });

    useChatStore.getState().setCurrentChat(2);

    const chat = useChatStore.getState().chatsByProject[9][0];
    expect(chat.mention_unread_count).toBe(0);
    expect(useChatStore.getState().mentionedChatIds[2]).toBeUndefined();
  });

  describe('applyReactionSnapshot', () => {
    const me = { id: 1, username: 'jjxx' };
    const teammate = { id: 5, username: 'ticket' };

    it('ignores an older snapshot that arrives after a newer one', () => {
      useChatStore.getState().setMessages(2, [makeMessage()]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 2, users: [me, teammate] }],
        200,
        me.id,
        2,
      );
      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 1, users: [teammate] }],
        100,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([
        { emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true },
      ]);
      expect(message.reactions_version).toBe(200);
    });

    it('applies a newer snapshot over an older one', () => {
      useChatStore.getState().setMessages(2, [makeMessage()]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '👍', count: 1, users: [teammate] }],
        100,
        me.id,
        2,
      );
      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 2, users: [me, teammate] }],
        200,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([
        { emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true },
      ]);
      expect(message.reactions_version).toBe(200);
    });

    it('computes reacted_by_me from the users list for the current user', () => {
      useChatStore.getState().setMessages(2, [makeMessage()]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [
          { emoji: '😆', count: 2, users: [me, teammate] },
          { emoji: '❤️', count: 1, users: [teammate] },
        ],
        200,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([
        { emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true },
        { emoji: '❤️', count: 1, users: [teammate], reacted_by_me: false },
      ]);
    });

    it('clears all reactions when the snapshot is empty', () => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
          reactions: [{ emoji: '👍', count: 1, users: [me], reacted_by_me: true }],
        }),
      ]);

      useChatStore.getState().applyReactionSnapshot(10, [], 100, me.id, 2);

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([]);
    });

    it('leaves other messages in the chat unchanged', () => {
      useChatStore.getState().setMessages(2, [makeMessage(), makeMessage({ id: 11 })]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 1, users: [teammate] }],
        200,
        me.id,
        2,
      );

      const [target, other] = useChatStore.getState().messages[2];
      expect(target.reactions).toEqual([
        { emoji: '😆', count: 1, users: [teammate], reacted_by_me: false },
      ]);
      expect(other.reactions).toBeUndefined();
      expect(other.reactions_version).toBeUndefined();
    });

    it('updates the same message inside thread replies', () => {
      // ① Arrange: message 10 is a reply inside the thread of root message 99
      useChatStore.setState({ threadReplies: { 99: [makeMessage()] } });

      // ② Act
      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 1, users: [teammate] }],
        200,
        me.id,
        2,
      );

      const [reply] = useChatStore.getState().threadReplies[99];
      expect(reply.reactions).toEqual([
        { emoji: '😆', count: 1, users: [teammate], reacted_by_me: false },
      ]);
      expect(reply.reactions_version).toBe(200);
    });

    it('ignores a snapshot with the same version as the current one', () => {
      useChatStore.getState().setMessages(2, [makeMessage()]);
      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '😆', count: 2, users: [me, teammate] }],
        200,
        me.id,
        2,
      );
      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '👍', count: 1, users: [teammate] }],
        200,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([
        { emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true }
      ]);
      expect(message.reactions_version).toBe(200);
    });

    it('ignores a snapshot whose users are malformed', () => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
          reactions: [{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }],
          reactions_version: 100,
        }),
      ]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '👍', count: 1, users: [{ id: undefined} as any] }],
        200,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(100);
    });

    it.each([
      ['a negative count', [{ emoji: '👍', count: -1, users: [me] }], 200],
      ['a fractional count', [{ emoji: '👍', count: 1.5, users: [me] }], 200],
      ['a count that does not match users', [{ emoji: '👍', count: 1, users: [teammate,me] }], 200],
      ['duplicate users in one group', [{ emoji: '👍', count: 2, users: [me,me] }], 200],
      ['duplicate emoji groups', 
      [
        { emoji:'👍', count: 1, users: [me] },
        { emoji:'👍', count: 1, users: [me] }
      ], 
      200
      ],
      ['a fractional version', [{ emoji:'👍', count: 1, users: [me] }], 200.5],
    ])('ignores a snapshot with %s', (_label, reactions, version) => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
          reactions: [{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }],
          reactions_version: 100,
        }),
      ]);

      useChatStore.getState().applyReactionSnapshot(10, reactions, version, me.id, 2);

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(100);
    });

    it('ignores a snapshot for an unknown message', () => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
        reactions: [{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }],
        reactions_version: 100,
        }),
      ]);

      useChatStore.getState().applyReactionSnapshot(
        999,
        [{ emoji: '👍', count: 1, users: [{ id: undefined} as any] }],
        200,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(100);
      expect(useChatStore.getState().messages[2]).toHaveLength(1);
    });

    it('ignores a snapshot without a version', () => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
          reactions: [{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }],
          reactions_version: 100,
        }),
      ]);

      useChatStore.getState().applyReactionSnapshot(
        10,
        [{ emoji: '👍', count: 1, users: [teammate] }],
        undefined,
        me.id,
        2,
      );

      const [message] = useChatStore.getState().messages[2];
      expect(message.reactions).toEqual([{ emoji: '😆', count: 1, users: [me], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(100);
    });
  });

  describe('setMessages', () => {
    const me = { id: 1, username: 'test_me' };
    const teammate = { id: 2, username: 'test_teammate' };

    it('keeps newer reactions when a REST page brings an older version', () => {
      useChatStore.getState().setMessages(2, [
        makeMessage({
          seq: 1,
          id: 10,
          reactions: [{ emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true }],
          reactions_version: 200,
        }),
      ]);

      useChatStore.getState().setMessages(2, [
        makeMessage({
          seq: 1,
          id: 10,
          reactions: [{ emoji: '👍', count: 2, users: [me, teammate], reacted_by_me: true }],
          reactions_version: 199,
        }),
      ]);

      const [message] = useChatStore.getState().messages[2];
      expect(useChatStore.getState().messages[2]).toHaveLength(1);
      expect(message.reactions).toEqual([{ emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(200);
    });
  });

  describe('setThreadReplies', () => {
    const me = { id: 1, username: 'test_me' };
    const teammate = { id: 2, username: 'test_teammate' };

    it('keeps newer reply reactions when a REST thread load brings an older version', () => {
      useChatStore.getState().setThreadReplies(99, [
        makeMessage({
          seq: 1,
          id: 10,
          reactions: [{ emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true }],
          reactions_version: 200,
        }),
      ]);

      useChatStore.getState().setThreadReplies(99, [
        makeMessage({
          seq: 1,
          id: 10,
          reactions: [{ emoji: '👍', count: 2, users: [me, teammate], reacted_by_me: true }],
          reactions_version: 199,
        }),
      ]);

      const [message] = useChatStore.getState().threadReplies[99];
      expect(useChatStore.getState().threadReplies[99]).toHaveLength(1);
      expect(message.reactions).toEqual([{ emoji: '😆', count: 2, users: [me, teammate], reacted_by_me: true }]);
      expect(message.reactions_version).toBe(200);
    });

    it('drops replies that are no longer in the REST thread load', () => {
      useChatStore.getState().setThreadReplies(99, [
        makeMessage({ seq: 1, id: 10 }),
        makeMessage({ seq: 2, id: 11 }),
      ]);

      useChatStore.getState().setThreadReplies(99, [makeMessage({ seq: 1, id: 10 })]);

      const replies = useChatStore.getState().threadReplies[99];
      expect(replies).toHaveLength(1);
      expect(replies[0].id).toBe(10);
    });
  });
});

