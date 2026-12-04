import { test, expect, type Browser, type Page } from '@playwright/test';
import {
  installApiMockSafetyNet,
  seedAuthenticatedUser,
  mockAuthenticatedUserApis,
  mockProjectShellApis,
  seedActiveProject,
  waitForLayoutMain,
  isChatListEndpoint,
} from './messages-helpers';

/**
 * Two users in two browser windows watch the same messages.
 * The backend is faked inside this test: it keeps the reactions per message and,
 * after every change, pushes a reaction_update snapshot (full list + version) to
 * both windows through a fake WebSocket — the shape the real backend sends.
 *
 * Covers every place a reaction can be changed: the main chat, a thread reply,
 * the thread root (from the thread panel) and the notification drawer.
 */

const PROJECT = { id: 933, name: 'Reaction Sync Project' };
const CHAT_ID = 633;
const MESSAGE_ID = 9301; // root message in the main chat
const REPLY_ID = 9302; // reply inside MESSAGE_ID's thread
const ALICE = { id: 1, email: 'alice@example.com', username: 'alice', is_verified: true, roles: [] };
const BOB = { id: 2, email: 'bob@example.com', username: 'bob', is_verified: true, roles: [] };

type User = typeof ALICE;
type ReactionUser = { id: number; username: string };
type Reaction = { emoji: string; count: number; users: ReactionUser[] };

/** Shared fake backend: who reacted with 👍 on each message, a version per message, and the open windows. */
function createFakeServer() {
  const bobOnly = () => [{ id: BOB.id, username: BOB.username }];
  return {
    thumbsUp: { [MESSAGE_ID]: bobOnly(), [REPLY_ID]: bobOnly() } as Record<number, ReactionUser[]>,
    version: { [MESSAGE_ID]: 100, [REPLY_ID]: 100 } as Record<number, number>,
    pages: [] as Page[],
  };
}
type FakeServer = ReturnType<typeof createFakeServer>;

const snapshotOf = (server: FakeServer, messageId: number): Reaction[] => {
  const users = server.thumbsUp[messageId];
  return users.length ? [{ emoji: '👍', count: users.length, users }] : [];
};

/** Deliver a reaction_update into one window, as if it came over the WebSocket. */
async function pushSnapshot(page: Page, messageId: number, reactions: Reaction[], version: number) {
  const event = {
    type: 'reaction_update',
    reaction: { message_id: messageId, chat_id: CHAT_ID, reactions, reactions_version: version },
  };
  await page.evaluate((e) => (window as any).__emitChatEvent(e), event);
}

/**
 * Replace the browser's WebSocket with a fake one the test can push messages into.
 * Extends EventTarget because Next.js dev hot-reload also opens a WebSocket and calls addEventListener on it.
 */
function installFakeWebSocket() {
  const sockets: any[] = [];
  class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    readyState = 1;
    onopen: ((e: Event) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: CloseEvent) => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public url: string) {
      super();
      sockets.push(this);
      queueMicrotask(() => this.onopen?.(new Event('open')));
    }
    send() {}
    close() {
      this.readyState = 3;
    }
  }
  (window as any).__emitChatEvent = (event: unknown) =>
    sockets.forEach((s) => s.onmessage?.({ data: JSON.stringify(event) }));
  (window as any).WebSocket = FakeWebSocket;
}

/** A chat notification for MESSAGE_ID; clicking it on /notifications opens the drawer chat. */
const CHAT_NOTIFICATION = {
  id: 'n-1',
  category: 'chat',
  event_type: 'chat_new_message',
  related_object_type: 'message',
  related_object_id: String(MESSAGE_ID),
  title: 'New message',
  body: 'React to this message',
  is_read: true,
  action_url: '',
  metadata: { chat_id: CHAT_ID, message_id: MESSAGE_ID, actor_name: 'alice' },
  created_at: '2026-11-27T10:00:00.000Z',
  responded: false,
  response: '',
  actor_name: 'alice',
};

async function openWindowAs(
  browser: Browser,
  user: User,
  server: FakeServer,
  startAt: 'messages' | 'notifications' = 'messages',
) {
  const context = await browser.newContext();
  const page = await context.newPage();

  await installApiMockSafetyNet(page); // any API not mocked below gets a 404 instead of hitting the real backend
  await seedAuthenticatedUser(page, user);
  await mockAuthenticatedUserApis(page, user);
  await mockProjectShellApis(page);
  await seedActiveProject(page, PROJECT);
  await page.addInitScript(installFakeWebSocket);

  const reactionsFor = (messageId: number) =>
    snapshotOf(server, messageId).map((r) => ({ ...r, reacted_by_me: r.users.some((u) => u.id === user.id) }));

  const baseMessage = {
    chat: CHAT_ID,
    chat_id: CHAT_ID,
    created_at: '2026-11-27T10:00:00.000Z',
    updated_at: '2026-11-27T10:00:00.000Z',
    sender: ALICE,
    statuses: [],
    attachments: [],
  };
  const rootMessage = () => ({
    ...baseMessage,
    id: MESSAGE_ID,
    content: 'React to this message',
    reactions: reactionsFor(MESSAGE_ID),
    reactions_version: server.version[MESSAGE_ID],
    thread_reply_count: 1,
    thread_last_reply_at: '2026-11-27T10:05:00.000Z',
    thread_participants: [BOB],
    has_unread_thread_replies: false,
  });
  const replyMessage = () => ({
    ...baseMessage,
    id: REPLY_ID,
    content: 'A reply in the thread',
    sender: BOB,
    parent_message_id: MESSAGE_ID,
    created_at: '2026-11-27T10:05:00.000Z',
    updated_at: '2026-11-27T10:05:00.000Z',
    reactions: reactionsFor(REPLY_ID),
    reactions_version: server.version[REPLY_ID],
  });
  const messageById = (id: number) => (id === REPLY_ID ? replyMessage() : rootMessage());

  const chat = {
    id: CHAT_ID,
    slug: 'reaction-sync',
    name: 'reaction-sync',
    type: 'group',
    project_id: PROJECT.id,
    participants: [ALICE, BOB].map((u) => ({ id: u.id, user: u, is_active: true })),
    unread_count: 0,
  };

  await page.route('**/api/core/projects**', (route) => route.fulfill({ json: [PROJECT] }));

  await page.route('**/api/chat/chats/**', async (route) => {
    const url = route.request().url();
    if (isChatListEndpoint(url)) return route.fulfill({ json: { results: [chat] } });
    // The drawer loads the chat by id.
    if (new URL(url).pathname.replace(/\/+$/, '') === `/api/chat/chats/${CHAT_ID}`) return route.fulfill({ json: chat });
    return route.fallback();
  });

  await page.route('**/api/chat/messages/**', async (route) => {
    const req = route.request();
    const pathname = new URL(req.url()).pathname.replace(/\/+$/, '');

    if (pathname === '/api/chat/messages' && req.method() === 'GET') {
      return route.fulfill({ json: { results: [rootMessage()], next_cursor: null, prev_cursor: null } });
    }
    if (pathname === `/api/chat/messages/${MESSAGE_ID}/thread_replies` && req.method() === 'GET') {
      return route.fulfill({ json: { results: [replyMessage()] } });
    }
    if (pathname.endsWith('/mark_thread_as_read')) {
      return route.fulfill({ json: {} });
    }

    // POST .../<id>/react/ adds my 👍, DELETE .../<id>/react/👍/ removes it — then broadcast, like the real backend.
    const reactMatch = pathname.match(/\/api\/chat\/messages\/(\d+)\/react(\/|$)/);
    if (reactMatch) {
      const messageId = Number(reactMatch[1]);
      const alreadyReacted = server.thumbsUp[messageId].some((u) => u.id === user.id);
      // POST toggles (the drawer only ever POSTs); DELETE always removes.
      const adding = req.method() === 'POST' && !alreadyReacted;
      server.thumbsUp[messageId] = server.thumbsUp[messageId].filter((u) => u.id !== user.id);
      if (adding) server.thumbsUp[messageId].push({ id: user.id, username: user.username });
      server.version[messageId] += 1;

      await route.fulfill({
        json: {
          status: adding ? 'added' : 'removed',
          message: messageById(messageId),
          reactions_version: server.version[messageId],
        },
      });
      for (const p of server.pages) await pushSnapshot(p, messageId, snapshotOf(server, messageId), server.version[messageId]);
      return;
    }

    await route.fallback();
  });

  if (startAt === 'notifications') {
    // Registered after the shell mocks, so this list wins over their empty one.
    await page.route('**/api/notifications/**', async (route) => {
      const pathname = new URL(route.request().url()).pathname.replace(/\/+$/, '');
      if (pathname === '/api/notifications' && route.request().method() === 'GET') {
        return route.fulfill({
          json: {
            count: 1,
            next: null,
            previous: null,
            results: [CHAT_NOTIFICATION],
            unread_count: 0,
            tab_counts: { all: 1, unread: 0, mentions: 0, deadlines: 0 },
          },
        });
      }
      return route.fulfill({ json: {} });
    });
    await page.goto('/notifications');
    await waitForLayoutMain(page);
  } else {
    await page.goto(`/messages?projectId=${PROJECT.id}&chatId=${CHAT_ID}`);
    await waitForLayoutMain(page);
    await expect(page.locator(`#message-${MESSAGE_ID}`)).toBeVisible({ timeout: 15_000 });
  }

  server.pages.push(page);
  return page;
}

/** The "👍 N" button under a message, optionally only inside one part of the page. */
const thumbsUpPill = (scope: Page | ReturnType<Page['locator']>, messageId = MESSAGE_ID) =>
  scope.locator(`#message-${messageId}`).getByRole('button').filter({ hasText: '👍' });

const threadPanel = (page: Page) => page.getByTestId('thread-panel');

async function openThread(page: Page) {
  // The chat window resets its state while the page is still loading, which would close the panel again.
  await page.waitForLoadState('networkidle');
  await page.locator(`#message-${MESSAGE_ID}`).getByRole('button', { name: /1 reply/ }).click();
  await expect(threadPanel(page).getByText('A reply in the thread')).toBeVisible({ timeout: 10_000 });
}

test.describe('Reaction sync between two users', () => {
  test('adding and removing a reaction shows up in the other window without a refresh', async ({ browser }) => {
    const server = createFakeServer(); // starts with 👍 from bob
    const alice = await openWindowAs(browser, ALICE, server);
    const bob = await openWindowAs(browser, BOB, server);
    await expect(thumbsUpPill(alice)).toContainText('1');

    // alice adds her 👍 → both windows show 2, blue (mine) for both
    await thumbsUpPill(alice).click();
    await expect(thumbsUpPill(bob)).toContainText('2');
    await expect(thumbsUpPill(alice)).toHaveClass(/bg-blue-100/);
    await expect(thumbsUpPill(bob)).toHaveClass(/bg-blue-100/);

    // bob removes his 👍 → both windows show 1, blue only for alice
    await thumbsUpPill(bob).click();
    await expect(thumbsUpPill(alice)).toContainText('1');
    await expect(thumbsUpPill(bob)).toContainText('1');
    await expect(thumbsUpPill(alice)).toHaveClass(/bg-blue-100/);
    await expect(thumbsUpPill(bob)).toHaveClass(/bg-gray-100/);
  });

  test('a late, older snapshot does not overwrite a newer one', async ({ browser }) => {
    const server = createFakeServer(); // the page loads with version 100
    const bob = await openWindowAs(browser, BOB, server);
    const both = [{ id: ALICE.id, username: ALICE.username }, { id: BOB.id, username: BOB.username }];

    await pushSnapshot(bob, MESSAGE_ID, [{ emoji: '👍', count: 2, users: both }], 200);
    await expect(thumbsUpPill(bob)).toContainText('2');

    await pushSnapshot(bob, MESSAGE_ID, [{ emoji: '👍', count: 1, users: [both[0]] }], 150); // older, arrives late
    await bob.waitForTimeout(500); // give the page time to (wrongly) apply it, so the check below means something
    await expect(thumbsUpPill(bob)).toContainText('2');
  });

  test('a reaction on a thread reply shows up in the other window’s thread', async ({ browser }) => {
    const server = createFakeServer(); // the reply starts with 👍 from bob
    const alice = await openWindowAs(browser, ALICE, server);
    const bob = await openWindowAs(browser, BOB, server);
    await openThread(alice);
    await openThread(bob);

    // alice adds her 👍 to the reply → both threads show 2
    await thumbsUpPill(threadPanel(alice), REPLY_ID).click();
    await expect(thumbsUpPill(threadPanel(bob), REPLY_ID)).toContainText('2');
    await expect(thumbsUpPill(threadPanel(alice), REPLY_ID)).toContainText('2');

    // bob removes his → both threads show 1
    await thumbsUpPill(threadPanel(bob), REPLY_ID).click();
    await expect(thumbsUpPill(threadPanel(alice), REPLY_ID)).toContainText('1');
    await expect(thumbsUpPill(threadPanel(bob), REPLY_ID)).toContainText('1');
  });

  test('a reaction on the thread root from the thread panel shows up in both main chats', async ({ browser }) => {
    const server = createFakeServer(); // the root starts with 👍 from bob
    const alice = await openWindowAs(browser, ALICE, server);
    const bob = await openWindowAs(browser, BOB, server);
    await openThread(alice);

    // alice reacts to the root from the thread panel header (hover → Add reaction → 👍)
    const rootSummary = threadPanel(alice).getByText('React to this message');
    await rootSummary.hover();
    await threadPanel(alice).getByRole('button', { name: 'Add reaction' }).first().click();
    // The picker names 👍 "+1"; search first so it is on screen.
    await alice.getByPlaceholder('Search emoji…').fill('thumbs');
    await alice.getByRole('button', { name: '+1', exact: true }).click();

    await expect(thumbsUpPill(bob)).toContainText('2');
    await expect(thumbsUpPill(alice)).toContainText('2');
  });

  test('a reaction from the notification drawer shows up in the other window', async ({ browser }) => {
    const server = createFakeServer(); // the message starts with 👍 from bob
    const bob = await openWindowAs(browser, BOB, server);
    const alice = await openWindowAs(browser, ALICE, server, 'notifications');

    // alice opens the chat notification → the drawer shows the message with bob's 👍
    await alice.getByText('React to this message').first().click();
    const drawer = alice.getByRole('dialog');
    await expect(drawer.getByText('React to this message')).toBeVisible({ timeout: 10_000 });

    // alice adds her 👍 from the drawer → bob's main chat shows 2
    await drawer.getByRole('button').filter({ hasText: '👍' }).first().click();
    await expect(thumbsUpPill(bob)).toContainText('2');
    await expect(drawer.getByRole('button').filter({ hasText: '👍' }).first()).toContainText('2');
  });
});
