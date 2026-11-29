import { test, expect } from '@playwright/test';

const pageDiagnostics = new WeakMap();

test.describe('sample', () => {
    test.beforeEach(async ({ page }) => {
        const diagnostics = { consoleErrors: [], pageErrors: [] };
        pageDiagnostics.set(page, diagnostics);
        page.on('console', msg => {
            if (msg.type() === 'error') {
                diagnostics.consoleErrors.push(msg.text());
            }
        });
        page.on('pageerror', error => {
            diagnostics.pageErrors.push(error.message);
        });
        await page.goto('/');
        await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
    });

    test('should be titled "SillyBunny"', async ({ page }) => {
        const { consoleErrors, pageErrors } = pageDiagnostics.get(page);
        await expect(page).toHaveTitle('SillyBunny');
        expect(consoleErrors).toEqual([]);
        expect(pageErrors).toEqual([]);
    });
});
