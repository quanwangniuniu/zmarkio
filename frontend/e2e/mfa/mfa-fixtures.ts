import { randomBytes, randomUUID } from 'crypto';
import { test as base, expect, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';
import { deleteTestData } from './cleanup.cjs';
import { enrollMfaAfterLogin } from './mfa-api';

// secret is set by the fixture (enrolledAdmin) or by the test after enrolling in the UI (newOrgAdmin).
export type OrgAdmin = { email: string; password: string; secret: string; recoveryCodes: string[] };

// Cleanup runs in the local backend container, so it needs no login or MFA.
const BACKEND_CONTAINER = process.env.MFA_E2E_BACKEND_CONTAINER;

// Each test gets its own real org admin, created through the public API,
// and everything it created is removed afterwards, even if the test fails.
async function withOrgAdmin(
  playwright: PlaywrightWorkerArgs['playwright'],
  baseURL: string,
  enroll: boolean,
  use: (admin: OrgAdmin) => Promise<void>,
  testInfo: TestInfo,
) {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseURL).hostname)) {
    throw new Error('MFA E2E provisioning requires a loopback BASE_URL. Do not run against production.');
  }
  testInfo.skip(!BACKEND_CONTAINER, 'Set MFA_E2E_BACKEND_CONTAINER to the local backend container to run MFA E2E.');
  const id = randomUUID();
  const organizationName = `MFA E2E ${id}`;
  const admin: OrgAdmin = {
    email: `mfa-${id}@example.test`,
    password: `E2e!${randomBytes(24).toString('base64url')}`,
    secret: '',
    recoveryCodes: [],
  };
  const credentials = { email: admin.email, password: admin.password };
  const guest = await playwright.request.newContext({ baseURL, timeout: 60_000 });
  let registered = false;
  let organizationId = '';

  try {
    const registration = await guest.post('/auth/register/', {
      data: { ...credentials, username: `mfa-${id.slice(0, 12)}` },
    });
    expect(registration.status(), 'Register the test user').toBe(201);
    registered = true;
    const member = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { Authorization: `Bearer ${(await registration.json()).token}` },
    });
    // Creating an organization makes the user its org admin.
    const createdOrg = await member.post('/api/core/organizations/create/', { data: { name: organizationName } });
    expect(createdOrg.status(), 'Create the test organization').toBe(201);
    organizationId = String((await createdOrg.json()).organization.id);
    await member.dispose();

    if (enroll) {
      const enrolled = await enrollMfaAfterLogin(guest, await (await guest.post('/auth/login/', { data: credentials })).json());
      admin.secret = enrolled.secret;
      admin.recoveryCodes = enrolled.recovery_codes;
    }

    await use(admin);
  } finally {
    await guest.dispose();
    deleteTestData(BACKEND_CONTAINER!, { email: admin.email, registered, organizationId, organizationName });
  }
}

export const test = base.extend<{ enrolledAdmin: OrgAdmin; newOrgAdmin: OrgAdmin }>({
  enrolledAdmin: async ({ playwright, baseURL }, use, testInfo) => withOrgAdmin(playwright, baseURL!, true, use, testInfo),
  newOrgAdmin: async ({ playwright, baseURL }, use, testInfo) => withOrgAdmin(playwright, baseURL!, false, use, testInfo),
});

export { expect };
