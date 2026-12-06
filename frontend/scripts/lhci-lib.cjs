/**
 * Shared Lighthouse CI helpers — single module for HTTP (auth + projects).
 *
 * - Used by `lhci-ensure-project.cjs` (orchestration before `lhci autorun`).
 * - Used by `lhci-puppeteer-login.cjs` for env + base URL only (`getBaseUrl`, `getCredentials`).
 *
 * Stripe / DB: `/auth/register/` and `/auth/login/` return `UserProfileSerializer`, which nests
 * `OrganizationSerializer` and reads `plan_id` via `stripe_meta.models.Subscription` and `Plan`.
 * `POST /api/core/projects/` runs `ensure_project_calendar` → needs `calendars` tables.
 * New organizations expect a seeded `Plan` named "Free" (`stripe_meta.signals`); CI seeds via `init_plans`.
 *
 * Base URL: `LHCI_API_BASE` or `LHCI_BASE_URL` (default `http://localhost`) — keep in sync with `lighthouserc.js` `base`.
 */
const { totp } = require('../e2e/mfa/totp.cjs');

const DEFAULT_BASE = 'http://localhost';

/**
 * @param {string} email
 */
function maskEmail(email) {
  if (!email || !email.includes('@')) return '(invalid email)';
  const [local, domain] = email.split('@');
  const safeLocal = local.length <= 1 ? '*' : `${local[0]}***`;
  return `${safeLocal}@${domain}`;
}

/**
 * @param {string} msg
 */
function lhciInfo(msg) {
  process.stderr.write(`[lhci] ${msg}\n`);
}

/**
 * @param {string} msg
 */
function lhciVerbose(msg) {
  if (process.env.LHCI_VERBOSE === '1') {
    process.stderr.write(`[lhci] ${msg}\n`);
  }
}

function getBaseUrl() {
  const raw = process.env.LHCI_API_BASE || process.env.LHCI_BASE_URL || DEFAULT_BASE;
  return raw.replace(/\/$/, '');
}

/**
 * Align with RegisterView: local part of email, `.` → `_`, max 20 chars.
 * @param {string} email
 */
function buildUsernameFromEmail(email) {
  const local = email.split('@')[0] || '';
  const base = local.replace(/\./g, '_').slice(0, 20) || 'lhci';
  return base;
}

/**
 * POST /auth/register/ — idempotent for CI: succeeds if email is already registered.
 * @returns {Promise<boolean>} true when this call created the account
 * @param {string} baseUrl
 * @param {string} email
 * @param {string} password
 */
async function registerUserIfNotExists(baseUrl, email, password) {
  const registerUrl = `${baseUrl}/auth/register/`;
  const username = buildUsernameFromEmail(email);
  lhciInfo(`register: POST ${registerUrl} (user=${maskEmail(email)}, username=${username})`);
  const res = await fetch(registerUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ email, password, username }),
  });

  const contentType = res.headers.get('content-type') || '(none)';

  if (res.status === 201) {
    lhciInfo(`register: 201 Created (content-type: ${contentType})`);
    return true;
  }

  const text = await res.text();
  /** @type {{ error?: string } | null} */
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    /* ignore */
  }
  const errMsg = (data && data.error) || text || '';
  if (
    res.status === 400 &&
    (String(errMsg).includes('already registered') || String(errMsg).includes('Email already'))
  ) {
    lhciInfo('register: email already registered (400), continuing');
    return false;
  }

  lhciInfo(
    `register: failed status=${res.status} content-type=${contentType} (if 500 HTML: check backend container logs for Python traceback)`
  );
  lhciVerbose(`register: response body (first 800 chars): ${text.slice(0, 800)}`);
  throw new Error(`LHCI register failed ${res.status}: ${text.slice(0, 500)}`);
}

/** @returns {{ email: string, password: string } | null} */
function getCredentials() {
  const email = process.env.LHCI_AUTH_EMAIL;
  const password = process.env.LHCI_AUTH_PASSWORD;
  if (!email || !password) return null;
  return { email, password };
}

/**
 * POST /auth/login/ — same contract as frontend authAPI.login.
 * @param {string} baseUrl
 * @param {string} email
 * @param {string} password
 * @returns {Promise<string>} JWT access token
 */
async function loginWithApi(baseUrl, email, password) {
  const loginUrl = `${baseUrl}/auth/login/`;
  lhciInfo(`login: POST ${loginUrl} (user=${maskEmail(email)})`);
  const res = await fetch(loginUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ email, password }),
  });

  const contentType = res.headers.get('content-type') || '(none)';

  if (!res.ok) {
    const text = await res.text();
    lhciInfo(
      `login: failed status=${res.status} content-type=${contentType} (if 500 HTML: check backend container logs)`
    );
    lhciVerbose(`login: response body (first 800 chars): ${text.slice(0, 800)}`);
    throw new Error(`LHCI login failed ${res.status}: ${text.slice(0, 500)}`);
  }

  const data = await res.json();
  if (data.mfa_required) {
    return completeMfa(baseUrl, email, data);
  }
  if (!data.token) {
    lhciInfo('login: response OK but missing token field');
    throw new Error('LHCI login response missing token');
  }
  lhciInfo('login: ok (token received)');
  return data.token;
}

/**
 * The audited account becomes an org admin with its first project, so it signs in with MFA.
 * A secret set up in this run stays in process.env only; the lhci child process inherits it.
 */
async function completeMfa(baseUrl, email, { mfa_token, mfa_enrollment_required }) {
  if (mfa_enrollment_required) {
    const { secret } = await postMfa(`${baseUrl}/auth/mfa/enroll/start/`, { mfa_token });
    process.env.LHCI_MFA_SECRET = secret;
    return (await postMfa(`${baseUrl}/auth/mfa/enroll/confirm/`, { mfa_token, code: await totp(secret) })).token;
  }
  return (await postMfa(`${baseUrl}/auth/mfa/verify/`, { mfa_token, code: await totp(requireMfaSecret(email)) })).token;
}

/** @param {string} email */
function requireMfaSecret(email) {
  if (!process.env.LHCI_MFA_SECRET) {
    throw new Error(
      `LHCI account ${maskEmail(email)} already has MFA set up and this run has no code for it; ` +
        'use a test account created by this run (a new LHCI_AUTH_EMAIL).'
    );
  }
  return process.env.LHCI_MFA_SECRET;
}

async function postMfa(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`LHCI MFA step ${url} failed ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

/**
 * POST /api/core/projects/ body — aligned with backend/core/tests/test_projects.py (ProjectSerializer).
 * @param {string} name
 */
function buildProjectCreateBody(name) {
  return {
    name,
    description: 'Created by Lighthouse CI (lhci-ensure-project.cjs)',
    objectives: ['awareness'],
    kpis: { ctr: { target: 0.02 } },
  };
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} projectName
 * @returns {Promise<{ id: number } | null>}
 */
async function findProjectByName(baseUrl, token, projectName) {
  let nextUrl = `${baseUrl}/api/core/projects/`;
  const headers = {
    Accept: 'application/json',
    Authorization: `Bearer ${token}`,
  };

  while (nextUrl) {
    const res = await fetch(nextUrl, { headers });
    if (!res.ok) {
      const text = await res.text();
      lhciInfo(`list projects: failed status=${res.status} url=${nextUrl}`);
      lhciVerbose(`list projects: body (first 500 chars): ${text.slice(0, 500)}`);
      throw new Error(`LHCI list projects failed ${res.status}: ${text.slice(0, 500)}`);
    }
    /** @type {{ results?: Array<{ id: number; name: string }>; next?: string | null }} */
    const data = await res.json();
    const rows = Array.isArray(data) ? data : data.results || [];
    const found = rows.find((p) => p.name === projectName);
    if (found) {
      return found;
    }
    nextUrl = data.next || null;
  }
  return null;
}

/**
 * @param {string} baseUrl
 * @param {string} token
 * @param {string} projectName
 * @returns {Promise<{ id: number }>}
 */
async function createProject(baseUrl, token, projectName) {
  const createRes = await fetch(`${baseUrl}/api/core/projects/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(buildProjectCreateBody(projectName)),
  });

  if (!createRes.ok) {
    const text = await createRes.text();
    lhciInfo(`create project: failed status=${createRes.status}`);
    lhciVerbose(`create project: body (first 800 chars): ${text.slice(0, 800)}`);
    throw new Error(`LHCI create project failed ${createRes.status}: ${text.slice(0, 800)}`);
  }

  return createRes.json();
}

module.exports = {
  DEFAULT_BASE,
  getBaseUrl,
  getCredentials,
  buildUsernameFromEmail,
  registerUserIfNotExists,
  loginWithApi,
  requireMfaSecret,
  buildProjectCreateBody,
  findProjectByName,
  createProject,
};
