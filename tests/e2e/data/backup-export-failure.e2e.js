import { expect, test } from '@playwright/test';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { TOAST_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

const FAILED = 'Backup export failed. Please try again.';

async function openBackupButton(page) {
    await bootApp(page, { writes: 'stubbed' });
    await showToasts(page);
    await openPage(page, 'right:data-security');
    return page.locator('[data-sb-panel="data-security"] [data-sb-category="export"]').getByRole('button', { name: 'Download Backup', exact: true });
}

test.describe('Download Backup that fails', () => {
    test('shows that the export failed when the server answers 500 without a message', async ({ page }) => {
        await page.route('**/api/users/backup', route => route.fulfill({ status: 500, contentType: 'text/plain', body: 'Internal Server Error' }));
        const button = await openBackupButton(page);

        await button.click();

        await expect(page.locator(TOAST_SELECTOR).filter({ hasText: FAILED })).toHaveCount(1);
        await expect(button).toBeEnabled();
    });

    test('shows that the export failed when the download breaks off', async ({ page }) => {
        await page.route('**/api/users/backup', route => route.fulfill({
            body: 'backup',
            contentType: 'application/zip',
            headers: { 'Content-Disposition': 'attachment; filename="qa-backup.zip"' },
        }));
        const button = await openBackupButton(page);
        // A route cannot cut a body in the middle, so the page's read of the body fails the way a dropped connection does.
        await page.evaluate(() => {
            Response.prototype.blob = () => Promise.reject(new TypeError('network error'));
        });

        await button.click();

        await expect(page.locator(TOAST_SELECTOR).filter({ hasText: FAILED })).toHaveCount(1);
        await expect(button).toBeEnabled();
    });

    test('shows that the export failed when the request does not reach the server', async ({ page }) => {
        await page.route('**/api/users/backup', route => route.abort('connectionreset'));
        const button = await openBackupButton(page);

        await button.click();

        await expect(page.locator(TOAST_SELECTOR).filter({ hasText: FAILED })).toHaveCount(1);
    });

    test('shows the message of the server, and only that, when the server gives one', async ({ page }) => {
        await page.route('**/api/users/backup', route => route.fulfill({ status: 403, json: { error: 'Full data backup is disabled' } }));
        const button = await openBackupButton(page);

        await button.click();

        const toasts = page.locator(TOAST_SELECTOR);
        await expect(toasts.filter({ hasText: 'Full data backup is disabled' })).toHaveCount(1);
        await expect(toasts.filter({ hasText: FAILED })).toHaveCount(0);
    });
});
