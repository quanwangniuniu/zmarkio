import { test, expect, type Locator, type Page } from '@playwright/test';
import { waitForAppRendered, waitForLayoutMain } from './navigation-helpers';

/**
 * MED-307: keyboard-only traversal of the sidebar nav.
 *
 * Both sidebars render <nav aria-label="Main navigation"> wrapped in Radix
 * RovingFocusGroup: the nav is ONE Tab stop, arrow keys move inside it.
 *
 * Radix moves focus inside a setTimeout after an arrow key, so assertions on
 * the focused item poll (expect.poll) instead of reading once.
 */

const FOCUS_RING = /rgb\(60, 206, 215\)/; // #3CCED7 from components/ui/roving-focus.tsx

function mainNav(page: Page) {
	return page.getByRole('navigation', { name: 'Main navigation' });
}

/** Press Tab (from the top of a freshly loaded page) until focus enters `container`. */
async function tabUntilFocusWithin(page: Page, container: Locator, maxPresses = 30) {
	for (let i = 0; i < maxPresses; i++) {
		await page.keyboard.press('Tab');
		const inside = await container.evaluate((el) => el.contains(document.activeElement));
		if (inside) return;
	}
	throw new Error(`Focus did not enter the container after ${maxPresses} Tab presses`);
}

/** Identify the focused element: aria-label, then href, then visible text. */
async function focusedId(page: Page) {
	return page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el) return '';
		return el.getAttribute('aria-label') || el.getAttribute('href') || el.textContent?.trim() || '';
	});
}

/** Ids of the nav items the user can actually see, in DOM order. */
async function visibleNavItemIds(nav: Locator) {
	return nav.evaluate((root) =>
		Array.from(root.querySelectorAll<HTMLElement>('[data-radix-collection-item]'))
			.filter((el) => el.offsetParent !== null)
			.map((el) => el.getAttribute('aria-label') || el.getAttribute('href') || el.textContent?.trim() || ''),
	);
}

/** Wait until the focused element is `expected` (Radix focuses asynchronously). */
async function expectFocusedId(page: Page, expected: string) {
	await expect.poll(() => focusedId(page)).toBe(expected);
}

/**
 * Press a key that should land on the first/last visible nav item, then assert it did.
 * Groups can render late (e.g. ADMINISTRATION appears after roles load), so the
 * "edge" may change around the key press: accept the edge as it was just before
 * the press (what Radix saw) or as it is now.
 */
async function pressToEdge(page: Page, nav: Locator, key: string, edge: 'first' | 'last') {
	const pick = (ids: string[]) => (edge === 'first' ? ids[0] : ids[ids.length - 1]);
	const before = pick(await visibleNavItemIds(nav));

	await page.keyboard.press(key);

	await expect
		.poll(async () => {
			const now = pick(await visibleNavItemIds(nav));
			const focused = await focusedId(page);
			return focused === before || focused === now;
		})
		.toBe(true);
}

/** Press a key and wait until focus has actually moved; returns the new id. */
async function pressAndWaitForMove(page: Page, key: string) {
	const before = await focusedId(page);
	await page.keyboard.press(key);
	await expect.poll(() => focusedId(page)).not.toBe(before);
	return focusedId(page);
}

/** Press ArrowDown until the focused item matches `target`. */
async function arrowDownTo(page: Page, target: string, maxPresses = 40) {
	for (let i = 0; i < maxPresses; i++) {
		if ((await focusedId(page)) === target) return;
		await pressAndWaitForMove(page, 'ArrowDown');
	}
	throw new Error(`Could not reach "${target}" with ArrowDown`);
}

async function isFocusInside(container: Locator) {
	return container.evaluate((el) => el.contains(document.activeElement));
}

/**
 * Workaround: OnboardingTokenIntro stays mounted inside the closed (invisible)
 * Agent panel and traps Tab focus until dismissed. Pre-mark it as seen so the
 * sidebar is reachable. Remove once the intro is fixed upstream.
 */
async function skipTokenIntro(page: Page) {
	await page.addInitScript(() => {
		try {
			const auth = JSON.parse(localStorage.getItem('auth-storage-v1') ?? '{}');
			const userId = auth?.state?.user?.id;
			if (userId) localStorage.setItem(`ms-token-billing-intro-seen-${userId}`, '1');
		} catch {
			// ignore: no auth state yet
		}
	});
}

test.describe('Sidebar keyboard navigation — DashboardSidebar (/tasks)', () => {
	test.describe.configure({ timeout: 90_000 });
	test.skip(({ browserName }) => browserName === 'webkit', 'WebKit skips buttons on Tab by default (Safari behaviour)');

	test.beforeEach(async ({ page }) => {
		await skipTokenIntro(page);
		await page.goto('/tasks', { waitUntil: 'domcontentloaded' });
		await waitForLayoutMain(page);
		await expect(mainNav(page)).toBeVisible({ timeout: 30_000 });
	});

	test('Tab enters the nav on a single tab stop with a visible focus ring', async ({ page }) => {
		const nav = mainNav(page);
		await tabUntilFocusWithin(page, nav);

		// Roving tabindex: exactly one item is in the Tab order
		await expect(nav.locator('[data-radix-collection-item][tabindex="0"]')).toHaveCount(1);

		const focused = page.locator(':focus');
		await expect(focused).toHaveAttribute('tabindex', '0');
		await expect(focused).toHaveCSS('box-shadow', FOCUS_RING);
	});

	test('ArrowDown/ArrowUp move focus, ArrowRight is ignored, Home/End jump, End + ArrowDown loops', async ({ page }) => {
		const nav = mainNav(page);
		await tabUntilFocusWithin(page, nav);
		const start = await focusedId(page);

		const next = await pressAndWaitForMove(page, 'ArrowDown');
		expect(next).not.toBe(start);
		expect(await isFocusInside(nav)).toBe(true);

		// ArrowRight must be ignored in a vertical nav: if it had moved focus,
		// the following ArrowUp would not land back on `start`.
		await page.keyboard.press('ArrowRight');
		await page.keyboard.press('ArrowUp');
		await expectFocusedId(page, start);

		await pressToEdge(page, nav, 'Home', 'first');
		await pressToEdge(page, nav, 'End', 'last');
		await pressToEdge(page, nav, 'ArrowDown', 'first'); // loop back to the top
	});

	test('one Tab leaves the nav; Shift+Tab returns to the same item', async ({ page }) => {
		const nav = mainNav(page);
		await tabUntilFocusWithin(page, nav);
		await pressAndWaitForMove(page, 'ArrowDown');
		const remembered = await pressAndWaitForMove(page, 'ArrowDown');

		await page.keyboard.press('Tab');
		expect(await isFocusInside(nav)).toBe(false);

		await page.keyboard.press('Shift+Tab');
		expect(await isFocusInside(nav)).toBe(true);
		await expectFocusedId(page, remembered);
	});

	test('Enter on a focused item navigates (Decisions)', async ({ page }) => {
		await tabUntilFocusWithin(page, mainNav(page));
		await arrowDownTo(page, 'Decisions');

		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/decisions(\/|\?|$)/, { timeout: 20_000 });
	});

	test('Enter expands a parent and ArrowDown walks into its children (Ads Draft)', async ({ page }) => {
		const nav = mainNav(page);
		await tabUntilFocusWithin(page, nav);
		await arrowDownTo(page, 'Ads Draft');

		const parent = nav.getByRole('button', { name: 'Ads Draft' });
		if ((await parent.getAttribute('aria-expanded')) === 'true') {
			await page.keyboard.press('Enter'); // start from collapsed
			await expect(parent).toHaveAttribute('aria-expanded', 'false');
		}
		await page.keyboard.press('Enter');
		await expect(parent).toHaveAttribute('aria-expanded', 'true');

		await page.keyboard.press('ArrowDown');
		await expectFocusedId(page, 'Facebook Meta');
	});
});

test.describe('Sidebar keyboard navigation — DashboardSidebar mobile width', () => {
	test.describe.configure({ timeout: 90_000 });
	test.skip(({ browserName }) => browserName === 'webkit', 'WebKit skips buttons on Tab by default (Safari behaviour)');

	test('arrows reach icon-only parents and Enter opens their menu', async ({ page }) => {
		await page.setViewportSize({ width: 375, height: 800 });
		await skipTokenIntro(page);
		await page.goto('/tasks', { waitUntil: 'domcontentloaded' });
		await waitForAppRendered(page);

		const nav = mainNav(page);
		await expect(nav).toBeVisible({ timeout: 30_000 });
		await tabUntilFocusWithin(page, nav);
		await arrowDownTo(page, 'Ads Draft'); // mobile trigger uses aria-label

		await page.keyboard.press('Enter');
		await expect(page.getByRole('menu')).toBeVisible();

		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
		await expectFocusedId(page, 'Ads Draft');
	});
});

test.describe('Sidebar keyboard navigation — legacy layout Sidebar (/teams)', () => {
	test.describe.configure({ timeout: 90_000 });
	test.skip(({ browserName }) => browserName === 'webkit', 'WebKit skips buttons on Tab by default (Safari behaviour)');

	test.beforeEach(async ({ page }) => {
		await skipTokenIntro(page);
		await page.goto('/teams', { waitUntil: 'domcontentloaded' });
		await waitForLayoutMain(page);
		await expect(mainNav(page)).toBeVisible({ timeout: 30_000 });
	});

	test('single tab stop, arrows move, one Tab leaves', async ({ page }) => {
		const nav = mainNav(page);
		await tabUntilFocusWithin(page, nav);
		await expect(nav.locator('[data-radix-collection-item][tabindex="0"]')).toHaveCount(1);
		await expect(page.locator(':focus')).toHaveCSS('box-shadow', FOCUS_RING);

		await pressAndWaitForMove(page, 'ArrowDown');

		await page.keyboard.press('Tab');
		expect(await isFocusInside(nav)).toBe(false);
	});

	test('Enter on a link follows it (Projects → /select-project)', async ({ page }) => {
		await tabUntilFocusWithin(page, mainNav(page));
		await arrowDownTo(page, '/select-project'); // links are identified by href

		await page.keyboard.press('Enter');
		await expect(page).toHaveURL(/\/select-project/, { timeout: 20_000 });
	});
});