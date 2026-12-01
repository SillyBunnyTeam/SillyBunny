import { test, expect } from '@playwright/test';

// SillyBunny: collect console.error and pageerror events during boot so smoke runs catch startup regressions.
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
        // SillyBunny: stub external provider catalogs fetched on boot so third-party outages do not produce console errors.
        await page.route('**/api/openrouter/providers', route => route.fulfill({ json: ['Stub'] }));
        await page.route('**/api/nanogpt/providers', route => route.fulfill({ json: [{ id: 'stub', label: 'Stub' }] }));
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
