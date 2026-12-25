import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';


const USERS = [
    { handle: 'kb-user', name: 'Keyboard User', created: 1, avatar: '/img/ai4.png', password: true },
    { handle: 'kb-guest', name: 'Second User', created: 2, avatar: '/img/ai4.png', password: true },
];

async function openLogin(page) {
    await page.route('**/api/users/*', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/users/list') return route.fulfill({ json: USERS });
        if (pathname === '/api/users/login') return route.fulfill({ status: 403, json: { error: 'Incorrect credentials' } });
        if (pathname === '/api/users/recover-step1') return route.fulfill({ json: {} });
        if (pathname === '/api/users/recover-step2') return route.fulfill({ status: 403, json: { error: 'Incorrect code' } });
        return route.fallback();
    });
    await page.goto('/login.html', { waitUntil: 'domcontentloaded' });
    await page.locator('#userList .userSelect').first().waitFor({ state: 'visible' });
}

// The login page runs its own keyboard layer (login.js), and Tab stops and the focus ring follow each engine's rules for a `role=button` div.
inEngines(() => {
    test.describe('the login page, by keyboard', () => {
        test('Tab reaches a user card, which is a named button, and Enter and Space select it', async ({ page }) => {
            await openLogin(page);
            const card = page.locator('#userList .userSelect').first();
            await expect(card).toHaveAttribute('role', 'button');
            await expect(card).toHaveAccessibleName(/^Keyboard User/);

            await page.keyboard.press('Tab');
            await expect(card).toBeFocused();
            await expect(card).toHaveCSS('outline-style', 'solid');

            await page.keyboard.press('Enter');
            await expect(page.locator('#passwordEntryBlock')).toBeVisible();

            await page.locator('#passwordEntryBlock').evaluate(node => { node.style.display = 'none'; });
            await card.focus();
            const before = await page.evaluate(() => window.scrollY);
            await page.keyboard.press('Space');
            await expect(page.locator('#passwordEntryBlock')).toBeVisible();
            expect(await page.evaluate(() => window.scrollY)).toBe(before);
        });

        test('the error line is an alert that is present before a message is written', async ({ page }) => {
            await openLogin(page);
            const alert = page.locator('#errorMessage');
            await expect(alert).toHaveAttribute('role', 'alert');
            await expect(alert).toBeEmpty();

            await page.locator('#userList .userSelect').first().focus();
            await page.keyboard.press('Enter');
            await page.locator('#loginButton').click();
            await expect(page.getByRole('alert')).toHaveText('Incorrect credentials');
        });

        for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
            test(`the Login, Send and Cancel buttons are Tab stops that Enter and Space press at ${viewport.width}px`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await openLogin(page);
                await page.locator('#userList .userSelect').first().focus();
                await page.keyboard.press('Enter');
                const alert = page.locator('#errorMessage');

                const login = page.locator('#loginButton');
                await expect(login).toHaveAccessibleName('Login');
                await page.locator('#userPassword').focus();
                await page.keyboard.press('Tab');
                await expect(page.locator('#recoverPassword')).toBeFocused();
                await page.keyboard.press('Tab');
                await expect(login).toBeFocused();
                await expect(login).toHaveCSS('outline-style', 'solid');
                await page.keyboard.press('Enter');
                await expect(alert).toHaveText('Incorrect credentials');
                await page.evaluate(() => { document.getElementById('errorMessage').textContent = ''; });
                await page.keyboard.press('Space');
                await expect(alert).toHaveText('Incorrect credentials');

                await page.locator('#recoverPassword').click();
                await expect(page.locator('#passwordRecoveryBlock')).toBeVisible();
                await page.locator('#newPassword').focus();
                await page.keyboard.press('Tab');
                await expect(page.locator('#sendRecovery')).toBeFocused();
                await page.keyboard.press('Tab');
                await expect(page.locator('#cancelRecovery')).toBeFocused();
                await page.evaluate(() => { document.getElementById('errorMessage').textContent = ''; });
                await page.keyboard.press('Shift+Tab');
                await page.keyboard.press('Space');
                await expect(alert).toHaveText('Incorrect code');
                await page.keyboard.press('Tab');
                await page.keyboard.press('Enter');
                await expect(page.locator('#passwordRecoveryBlock')).toBeHidden();
                await expect(page.locator('#passwordEntryBlock')).toBeVisible();
            });
        }
    });
});
