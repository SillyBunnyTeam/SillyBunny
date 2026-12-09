import { test } from '@playwright/test';
import { hasStubbedWrites, stubWrites } from '../support/app/writes.js';
import { keepWelcomeClosed } from './welcome-dialog.js';

/** Shows toasts again for a test that asserts on them (the safety defaults hide them). */
export async function showToasts(page) {
    await page.evaluate(() => document.documentElement.setAttribute('data-qa-show-toasts', ''));
}

/**
 * Stops a spec whose fixtures can change saved data before it reaches the maintainer's local server.
 * CI also serves on port 4444, but on a throwaway checkout, so it may run these specs.
 */
export function assertIsolatedServer(baseURL, area) {
    if (new URL(baseURL).port === '4444' && !process.env.CI) {
        throw new Error(`${area} QA must not run against port 4444 outside CI; start an isolated test server on another port.`);
    }
}

/*
 * Removed with the migration of the specs to `bootApp()` (tests/support/app/boot.js). Until then these two functions keep the
 * old call sites working on the code that moved there.
 */

/**
 * Whether `protectMaintainerServer()` or `bootApp(page, { writes: 'stubbed' })` guards this page.
 * @deprecated Use `writesAreStubbed()` of tests/support/app/boot.js.
 */
export const isMaintainerServerProtected = hasStubbedWrites;

/**
 * Installs the answers of `writes: 'stubbed'` and keeps Welcome closed for every page of the context.
 * @deprecated Use `bootApp(page, { writes: 'stubbed' })`.
 * @param {import('@playwright/test').Page} page
 * @param {{ conversationPrefix?: string }} [options]
 */
export async function protectMaintainerServer(page, { conversationPrefix } = {}) {
    await stubWrites(page, { conversationPrefix, titlePath: test.info().titlePath });
    // A spec that has no settings route of its own would otherwise meet Welcome on any data root that has not seen it.
    await keepWelcomeClosed(page.context());
}
