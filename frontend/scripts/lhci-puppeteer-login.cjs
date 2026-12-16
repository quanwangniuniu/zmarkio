/**
 * Lighthouse CI `puppeteerScript` — logs in via /login so Zustand persist populates `auth-storage-v1`.
 * Runs before each audited URL; login runs once per `lhci` process (same browser as Lighthouse).
 *
 * This file is **browser-only** (Puppeteer). Shared env + base URL come from `lhci-lib.cjs`.
 * API registration/login/project setup runs in `lhci-ensure-project.cjs` before `lhci autorun`.
 *
 * Credentials: LHCI_AUTH_EMAIL + LHCI_AUTH_PASSWORD.
 * Base URL: LHCI_BASE_URL or LHCI_API_BASE (see lhci-lib.cjs).
 *
 * Project-scoped URLs use LHCI_TEST_PROJECT_ID from lhci-ensure-project (prerequisite script runs before autorun).
 *
 * LHCI requires this hook so Lighthouse attaches to the same Puppeteer browser (CDP port).
 */
const { getBaseUrl, getCredentials, requireMfaSecret } = require('./lhci-lib.cjs');
const { totp } = require('../e2e/mfa/totp.cjs');

let sessionReady = false;

function hasAuthToken() {
  try {
    return Boolean(JSON.parse(localStorage.getItem('auth-storage-v1') || '{}')?.state?.token);
  } catch {
    return false;
  }
}

/**
 * @param {import('puppeteer').Browser} browser
 * @param {{ url: string, options: unknown }} _context
 */
module.exports = async function lhciPuppeteerLogin(browser, _context) {
  const creds = getCredentials();
  if (!creds) {
    return;
  }

  if (sessionReady) {
    return;
  }

  const base = getBaseUrl();
  const page = await browser.newPage();
  try {
    const loginUrl = `${base}/login`;
    await page.goto(loginUrl, { waitUntil: 'load', timeout: 90_000 });

    await page.waitForSelector('input[name="email"]', { visible: true, timeout: 30_000 });
    await page.waitForSelector('input[name="password"]', { visible: true, timeout: 30_000 });

    await page.$eval('input[name="email"]', (el) => {
      el.value = '';
    });
    await page.$eval('input[name="password"]', (el) => {
      el.value = '';
    });

    await page.type('input[name="email"]', creds.email, { delay: 5 });
    await page.type('input[name="password"]', creds.password, { delay: 5 });

    await page.waitForFunction(
      () => {
        const button = document.querySelector('form button[type="submit"]');
        if (!(button instanceof HTMLButtonElement) || button.disabled) {
          return false;
        }

        let node = button;
        while (node) {
          const style = window.getComputedStyle(node);
          if (
            style.pointerEvents === 'none' ||
            style.visibility === 'hidden' ||
            style.display === 'none'
          ) {
            return false;
          }
          node = node.parentElement;
        }

        const rect = button.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) {
          return false;
        }

        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const topElement = document.elementFromPoint(centerX, centerY);

        return Boolean(topElement) && button.contains(topElement);
      },
      { timeout: 30_000 }
    );

    await page.click('form button[type="submit"]');

    // An org admin gets the MFA step before the session is stored: enter the current code.
    const codeInput = await Promise.race([
      page.waitForSelector('input[name="code"]', { visible: true, timeout: 90_000 }).catch(() => null),
      page.waitForFunction(hasAuthToken, { timeout: 90_000 }).then(() => null, () => null),
    ]);
    if (codeInput) {
      await page.type('input[name="code"]', await totp(requireMfaSecret(creds.email)), { delay: 5 });
      await page.click('form button[type="submit"]');
    }

    try {
      await page.waitForFunction(hasAuthToken, { timeout: 90_000 });
    } catch {
      throw new Error(
        'LHCI login did not produce auth-storage-v1 (check LHCI_AUTH_EMAIL / LHCI_AUTH_PASSWORD, API reachability, and email verification).'
      );
    }

    sessionReady = true;
  } finally {
    await page.close();
  }
};
