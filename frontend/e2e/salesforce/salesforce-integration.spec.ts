import { test, expect, type Page } from '@playwright/test';

import {
  seedAuthenticatedUser,
  mockAuthenticatedUserApis,
  mockProjectShellApis,
  seedActiveProject,
  waitForLayoutMain,
  installApiMockSafetyNet,
} from '../messages/messages-helpers';

const PROJECT = {
  id: 2910,
  name: 'Salesforce E2E Project',
  slug: 'salesforce-e2e',
  member_count: 1,
  is_active: true,
  organization: { id: 291, name: 'Salesforce E2E Org', slug: 'salesforce-e2e-org' },
};

const E2E_USER = {
  id: 1,
  email: 'e2e@example.com',
  username: 'e2e-user',
  is_verified: true,
  is_staff: false,
  roles: ['Organization Admin'],
  current_organization: PROJECT.organization,
};

const INSTANCE_URL = 'https://acme.my.salesforce.com';

type MockState = {
  connected: boolean;
  fetched: boolean;
  stage: string;
  patchBodies: Record<string, unknown>[];
};

function opportunity(state: MockState) {
  return {
    id: 1,
    object_type: 'Opportunity',
    salesforce_id: '006000000000001',
    name: 'Acme Renewal',
    data: {
      Id: '006000000000001',
      Name: 'Acme Renewal',
      StageName: state.stage,
      Amount: 50000,
      CloseDate: '2026-12-31',
    },
    system_modstamp: '2026-12-01T10:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
  };
}

async function mockSalesforceApis(page: Page, state: MockState) {
  await page.route('**/api/core/organizations/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...PROJECT.organization, current_organization_id: PROJECT.organization.id }),
    })
  );
  await page.route(`**/api/core/projects/${PROJECT.slug}/**`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PROJECT) })
  );

  await page.route(/\/api\/v1\/salesforce\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method().toUpperCase();
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (path.endsWith('/status/')) {
      return json(
        state.connected
          ? { connected: true, needs_reconnect: false, instance_url: INSTANCE_URL, last_sync_at: null, last_error: '' }
          : { connected: false }
      );
    }
    if (path.endsWith('/connect/')) {
      state.connected = true;
      return json({ auth_url: '/integrations/salesforce?salesforce_connected=true' });
    }
    if (path.endsWith('/fetch/') && method === 'POST') {
      state.fetched = true;
      return json({ counts: { Account: 0, Contact: 0, Opportunity: 1 } });
    }
    if (path.endsWith('/records/')) {
      const isOpportunity = url.searchParams.get('object_type') === 'Opportunity';
      const results = state.fetched && isOpportunity ? [opportunity(state)] : [];
      return json({ count: results.length, next: null, previous: null, results });
    }
    if (/\/records\/\d+\/$/.test(path) && method === 'PATCH') {
      const body = request.postDataJSON() as Record<string, unknown>;
      state.patchBodies.push(body);
      state.stage = String(body.StageName ?? state.stage);
      return json(opportunity(state));
    }
    return json({ detail: 'unhandled salesforce mock' }, 404);
  });
}

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Salesforce integration happy path', () => {
  let state: MockState;

  test.beforeEach(async ({ page }) => {
    state = { connected: false, fetched: false, stage: 'Prospecting', patchBodies: [] };
    await installApiMockSafetyNet(page);
    await seedAuthenticatedUser(page, E2E_USER);
    await mockAuthenticatedUserApis(page, E2E_USER);
    await mockProjectShellApis(page);
    await seedActiveProject(page, PROJECT);
    await mockSalesforceApis(page, state);
  });

  test('integrations list links to the Salesforce page', async ({ page }) => {
    await page.goto('/integrations');
    await waitForLayoutMain(page);

    await page.getByRole('button', { name: /Salesforce/ }).click();
    await expect(page).toHaveURL(/\/integrations\/salesforce$/);
    await expect(page.getByRole('heading', { name: 'Salesforce' })).toBeVisible({ timeout: 20_000 });
  });

  test('connects, fetches and updates an opportunity', async ({ page }) => {
    await page.goto('/integrations/salesforce');
    await waitForLayoutMain(page);

    await expect(page.getByTestId('salesforce-status')).toHaveText('Not connected', { timeout: 20_000 });

    await page.getByRole('button', { name: 'Connect Salesforce' }).click();
    await expect(page.getByText('Salesforce connected.')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('salesforce-status')).toHaveText(`Connected · ${INSTANCE_URL}`);

    await expect(page.getByText('No records yet.', { exact: false })).toBeVisible();
    await page.getByRole('button', { name: 'Fetch now' }).click();
    await expect(page.getByText('Fetched 0 accounts, 0 contacts, 1 opportunities.')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Acme Renewal' })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Prospecting' })).toBeVisible();

    await page.getByRole('button', { name: 'Edit' }).click();
    await page.getByLabel('Stage').fill('Closed Won');
    await page.getByRole('button', { name: 'Save' }).click();

    await expect(page.getByText('Opportunity updated in Salesforce.')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'Closed Won' })).toBeVisible();
    expect(state.patchBodies).toHaveLength(1);
    expect(state.patchBodies[0]).toMatchObject({ StageName: 'Closed Won', Name: 'Acme Renewal' });
  });
});
