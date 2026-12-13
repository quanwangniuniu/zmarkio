import { expect, test, type Browser, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Two real users reacting to the same message.
 *
 * Nothing is mocked: both windows are signed in as real accounts, clicks go
 * through Django (transaction + row lock), the snapshot is broadcast by Celery
 * through Redis and the real WebSocket, and the database is read back over the
 * API at the end.
 *
 * Needs the running Docker stack and a two-user fixture:
 *   docker exec backend-dev python manage.py prepare_chat_load_test \
 *     --organization-slug <org> --project-id <id> --users 2 \
 *     --email-prefix med277-reaction --output /load-test-output/reactions/users.json
 *
 * That command does not add the users to the organization, so the app would
 * cover the chat with the "Set up your first project" dialog. Add them once:
 *   docker exec backend-dev python manage.py shell -c "
 *   import json; from core.models import Organization, OrganizationMembership
 *   org = Organization.objects.get(slug='<org>')
 *   for u in json.load(open('/load-test-output/reactions/users.json'))['users']:
 *       OrganizationMembership.objects.get_or_create(user_id=u['user_id'], organization=org)"
 *
 * Run: E2E_USE_EXISTING_SERVER=1 npx playwright test --project=messages-real
 */

const FIXTURE_PATH = path.resolve(
  process.cwd(),
  '..',
  'test-results',
  'chat-load',
  'reactions',
  'users.json',
);

type Credential = { user_id: number; token: string; organization_token?: string };
type Fixture = { chat_id: number; chat_slug: string; users: Credential[] };
type ReactionGroup = { emoji: string; count: number; users: { id: number }[] };

function readFixture(): Fixture {
  return JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf-8')) as Fixture;
}

function apiHeaders(user: Credential): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${user.token}`,
    'Content-Type': 'application/json',
  };
  if (user.organization_token) headers['X-Organization-Token'] = user.organization_token;
  return headers;
}

/** Opens the chat in a new browser window, signed in as this user. */
async function openChatAs(browser: Browser, user: Credential, chatSlug: string, messageId: number): Promise<Page> {
  const context = await browser.newContext();
  await context.addInitScript((seed) => {
    window.localStorage.setItem(
      'auth-storage-v1',
      JSON.stringify({
        state: {
          token: seed.token,
          refreshToken: seed.token,
          organizationAccessToken: seed.organizationToken,
          user: { id: seed.userId, email: `user-${seed.userId}@example.test`, username: `user-${seed.userId}`, is_verified: true },
          isAuthenticated: true,
          loading: false,
          initialized: true,
          hasHydrated: true,
          userTeams: [],
          selectedTeamId: null,
        },
        version: 0,
      }),
    );
  }, { token: user.token, organizationToken: user.organization_token ?? null, userId: user.user_id });

  const page = await context.newPage();
  await page.goto(`/messages/${chatSlug}`);
  await expect(page.locator(`#message-${messageId}`)).toBeVisible({ timeout: 30_000 });
  return page;
}

/** The "👍 N" button under the message. */
const thumbsUpPill = (page: Page, messageId: number) =>
  page.locator(`#message-${messageId}`).getByRole('button').filter({ hasText: '👍' });

test.describe('Reactions between two real users', () => {
  test.skip(!fs.existsSync(FIXTURE_PATH), `Fixture missing: ${FIXTURE_PATH}. See the comment at the top of this file.`);
  test.describe.configure({ timeout: 120_000 });

  let fixture: Fixture;
  let messageId: number;
  let alice: Credential;
  let bob: Credential;

  test.beforeEach(async ({ request }) => {
    fixture = readFixture();
    [alice, bob] = fixture.users;

    // A fresh message from alice for each test, created through the real API.
    const response = await request.post('/api/chat/messages/', {
      headers: apiHeaders(alice),
      data: { chat: fixture.chat_id, content: `reaction e2e ${Date.now()}` },
    });
    expect(response.ok()).toBeTruthy();
    messageId = (await response.json()).id;

    // Alice's 👍 is already there, so both windows open with a pill to click.
    const seed = await request.post(`/api/chat/messages/${messageId}/react/`, {
      headers: apiHeaders(alice),
      data: { emoji: '👍' },
    });
    expect(seed.ok()).toBeTruthy();
  });

  test.afterEach(async ({ request }) => {
    // Best-effort cleanup; a leftover message does not affect the next run.
    await request.delete(`/api/chat/messages/${messageId}/`, { headers: apiHeaders(alice) }).catch(() => undefined);
  });

  test('a reaction from one user shows up in the other window without a refresh', async ({ browser, request }) => {
    const alicePage = await openChatAs(browser, alice, fixture.chat_slug, messageId);
    const bobPage = await openChatAs(browser, bob, fixture.chat_slug, messageId);
    await expect(thumbsUpPill(bobPage, messageId)).toContainText('1');

    // Bob adds his 👍 → alice sees 2 through the WebSocket
    await thumbsUpPill(bobPage, messageId).click();
    await expect(thumbsUpPill(alicePage, messageId)).toContainText('2', { timeout: 15_000 });
    await expect(thumbsUpPill(bobPage, messageId)).toContainText('2');

    // Bob removes it again → alice sees 1
    await thumbsUpPill(bobPage, messageId).click();
    await expect(thumbsUpPill(alicePage, messageId)).toContainText('1', { timeout: 15_000 });
    await expect(thumbsUpPill(bobPage, messageId)).toContainText('1');

    const saved = await request.get(`/api/chat/messages/${messageId}/`, { headers: apiHeaders(alice) });
    const body = await saved.json();
    // seed add, bob add, bob remove
    expect(body.reactions_version).toBe(3);
  });

  test('two users clicking at the same time both count, and both windows agree', async ({ browser, request }) => {
    const alicePage = await openChatAs(browser, alice, fixture.chat_slug, messageId);
    const bobPage = await openChatAs(browser, bob, fixture.chat_slug, messageId);

    // Bob adds 👍 while alice removes hers, at the same moment; wait until both requests have returned
    const isReactRequest = (response: { url(): string }) => response.url().includes(`/messages/${messageId}/react`);
    await Promise.all([
      alicePage.waitForResponse(isReactRequest),
      bobPage.waitForResponse(isReactRequest),
      thumbsUpPill(alicePage, messageId).click(),
      thumbsUpPill(bobPage, messageId).click(),
    ]);

    // Both requests commit in some order; only bob's 👍 is left.
    // The count was already 1 before, so also check whose it is: blue means "mine".
    for (const page of [alicePage, bobPage]) {
      await expect(thumbsUpPill(page, messageId)).toContainText('1', { timeout: 15_000 });
    }
    await expect(thumbsUpPill(alicePage, messageId)).toHaveClass(/bg-gray-100/, { timeout: 15_000 });
    await expect(thumbsUpPill(bobPage, messageId)).toHaveClass(/bg-blue-100/, { timeout: 15_000 });

    const saved = await request.get(`/api/chat/messages/${messageId}/`, { headers: apiHeaders(alice) });
    const body = await saved.json();
    const thumbsUp = (body.reactions as ReactionGroup[]).find((group) => group.emoji === '👍');
    expect(thumbsUp?.users.map((user) => user.id)).toEqual([bob.user_id]);
    // seed add, then one change each
    expect(body.reactions_version).toBe(3);
  });
});
