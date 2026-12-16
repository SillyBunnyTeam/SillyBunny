import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';

for (const width of [1440, 768, 375]) {
    test(`favorites use the reachable list filter, not the retired hotswap strip at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await bootApp(page, { writes: 'stubbed' });
        for (const tab of ['characters', 'groups', 'editor', 'world-info', 'persona', 'import']) {
            await openPage(page, `characters:${tab}`);
            await expect(page.locator('#CharListButtonAndHotSwaps')).toBeHidden();
        }
        await openPage(page, 'characters:characters');
        const filter = page.locator('.sb-character-list .filterByFavorites');
        await expect(filter).toBeVisible();
        const initial = await filter.getAttribute('class');
        await filter.click();
        await expect(filter).not.toHaveAttribute('class', initial);
        await expect(page.locator('#CharListButtonAndHotSwaps')).toBeHidden();
    });
}
