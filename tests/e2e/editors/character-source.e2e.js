import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';

const SOURCE = 'javascript:<img src=x onerror=window.__xss=1>';
const SAFE_SOURCE = 'https://example.com/a?b=<i>';

async function addCharacter(page, source) {
    await page.evaluate(async sourceUrl => {
        const app = await import('/script.js');
        app.characters.push({
            name: 'QA source character',
            avatar: 'qa-source-character.png',
            data: { extensions: { source_url: sourceUrl } },
        });
        app.setCharacterId(app.characters.length - 1);
        window.__xss = 0;
        window.__openedUrls = [];
        Object.defineProperty(window, 'open', { configurable: true, value: (...args) => window.__openedUrls.push(args) });
    }, source);
}

async function openSource(page) {
    await page.evaluate(() => {
        $('#character_source').prop('selected', true);
        $('#char-management-dropdown').trigger('change');
    });
}

test('Open Source rejects unsafe schemes and escapes source text', async ({ page }) => {
    await bootApp(page, { writes: 'stubbed' });
    await showToasts(page);
    await addCharacter(page, SOURCE);
    await openSource(page);

    await expect(toastWithText(page, 'This character doesn\'t seem to have a source.')).toBeVisible();
    await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    expect(await page.evaluate(() => window.__xss)).toBe(0);
    expect(await page.evaluate(() => window.__openedUrls)).toEqual([]);

    await addCharacter(page, SAFE_SOURCE);
    await openSource(page);

    const popup = page.locator('dialog.popup[open]').last();
    await expect(popup.locator('var')).toHaveText(new URL(SAFE_SOURCE).href);
    await expect(popup.locator('var i')).toHaveCount(0);
    await popup.getByRole('button', { name: 'Open' }).click();
    await expect.poll(() => page.evaluate(() => window.__openedUrls)).toEqual([[new URL(SAFE_SOURCE).href, '_blank']]);
});
