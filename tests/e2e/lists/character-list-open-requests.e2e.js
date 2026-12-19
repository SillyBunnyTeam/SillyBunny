import { expect, test } from '@playwright/test';
import { assetRouteRegex, matchesAssetPath } from '../../support/helpers/frontend-asset-url.js';
import { bootApp } from '../../support/app/boot.js';


test('the sheets of the Characters list are requested while its module is still loading', async ({ page }) => {
    await bootApp(page, { writes: 'stubbed' });

    let releaseModule;
    const moduleHeld = new Promise(resolve => { releaseModule = resolve; });
    const listSheetRequests = [];
    page.on('request', request => {
        if (matchesAssetPath(request.url(), '/css/sillybunny-character-list.css')) listSheetRequests.push(request.url());
    });
    await page.route(assetRouteRegex('/scripts/sillybunny-character-list.js'), async route => {
        await moduleHeld;
        await route.fallback();
    });

    await page.locator('#sb-character-toggle').click();
    // The sheet waits behind the module and everything the module imports when it is asked for only after they arrive,
    // which is one more round trip before the list can show.
    await expect.poll(() => listSheetRequests.length, { message: 'the list sheet is requested while the module is held' }).toBeGreaterThan(0);

    releaseModule();
    await expect(page.locator('.sb-character-list')).toBeVisible();
});
