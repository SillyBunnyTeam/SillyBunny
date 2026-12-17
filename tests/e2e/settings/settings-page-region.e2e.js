import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * The settings page is a page of the application, not a dialog: it is a named region, it takes no modal role, and what a
 * user does with the keyboard on it does not depend on a dialog role.
 */

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const PAGE = '#sb-settings-page';
const SIDEBAR_TITLE = '#sb-settings-sidebar-title';

const isFocusInPage = page => page.evaluate(selector => document.querySelector(selector).contains(document.activeElement), PAGE);

async function registerQaPanel(page, id, label) {
    await page.evaluate(async ({ panelId, panelLabel }) => {
        const sidePanels = await import('/scripts/sillybunny-editor/side-panel.js');
        const source = document.createElement('section');
        source.textContent = panelLabel;
        document.getElementById('movingDivs').append(source);
        sidePanels.registerSidePanel({ id: panelId, element: source, title: panelLabel, defaultSide: 'left' });
    }, { panelId: id, panelLabel: label });
}

inEngines(() => {
    test.describe('the settings page', () => {
        for (const [size, viewport] of [['1440×900', DESKTOP], ['390×844', PHONE]]) {
            test(`is a region named by its visible title and no dialog at ${size}`, async ({ page }) => {
                await page.setViewportSize(viewport);
                await bootApp(page, { writes: 'stubbed' });

                for (const id of ['right:appearance', 'left:connections']) {
                    await openPage(page, id);
                    const title = (await page.locator(SIDEBAR_TITLE).textContent()).trim();

                    expect(title).not.toBe('');
                    await expect(page.locator(PAGE)).toHaveAttribute('role', 'region');
                    await expect(page.locator(PAGE)).not.toHaveAttribute('aria-modal', /.*/);
                    await expect(page.getByRole('region', { name: title, exact: true })).toHaveAttribute('id', 'sb-settings-page');
                    await expect(page.getByRole('dialog')).toHaveCount(0);
                }
            });
        }

        test('takes focus when it opens, closes on Escape, and gives focus back to its opener', async ({ page }) => {
            await page.setViewportSize(DESKTOP);
            await bootApp(page, { writes: 'stubbed' });

            await page.locator('#sb-right-shell-toggle').click();
            await expect(page.locator(PAGE)).toBeVisible();
            await expect.poll(() => isFocusInPage(page)).toBe(true);

            await page.keyboard.press('Escape');
            await expect(page.locator(PAGE)).toBeHidden();
            await expect(page.locator('#sb-right-shell-toggle')).toBeFocused();
        });

        test('keeps the side panels behind it as they are while it is open', async ({ page }) => {
            await page.setViewportSize(DESKTOP);
            await bootApp(page, { writes: 'stubbed' });
            await registerQaPanel(page, 'qa-behind-settings', 'Behind the settings page');
            const panel = page.locator('.sb-side-panel[data-sb-side-panel-id="qa-behind-settings"]');
            await page.evaluate(() => window.SillyBunnySidePanels.openSidePanel('qa-behind-settings'));
            await expect(panel).toBeVisible();

            await openPage(page, 'right:appearance');
            await page.keyboard.press('F9');
            await expect(panel).toBeVisible();

            // Escape with the focus on the body is heard by no handler of the page, and the panel behind it must not take it.
            await page.evaluate(() => document.activeElement?.blur());
            await page.keyboard.press('Escape');
            await expect(panel).toBeVisible();
            await expect(page.locator(PAGE)).toBeVisible();
        });
    });
});
