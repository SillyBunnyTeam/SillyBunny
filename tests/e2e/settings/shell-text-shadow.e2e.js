import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

// Upstream gives every element the shadow of `--SmartThemeShadowColor` around its text (`* { text-shadow }` in
// `style.css`). A SillyBunny surface is drawn in libadwaita's text, which has none, so Home, the top bar and the toasts
// reset it. The chat and the rest of the page keep it, because a theme sets it for the messages.
const VIEWPORTS = [
    { name: '1440x900', options: { viewport: { width: 1440, height: 900 } } },
    { name: '390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];
const textShadowOf = (page, selector) => page.locator(selector).first().evaluate(node => getComputedStyle(node).textShadow);

inEngines(() => {
    for (const { name, options } of VIEWPORTS) {
        test.describe(`shell text shadow at ${name}`, () => {
            test.use(options);

            test('Home, the top bar and a toast draw their text with no shadow, and the composer keeps the theme shadow', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await expect(page.locator('.sbHomeTitle').first()).toBeVisible();
                await page.evaluate(() => window.toastr.info('A message for the shadow check'));
                await page.locator('#sb-toast-overlay .toast-message').first().waitFor({ state: 'attached' });

                // The page has a shadow width, so a surface without the reset would show the halo.
                expect(await textShadowOf(page, '#send_textarea')).not.toBe('none');
                expect({
                    home: await textShadowOf(page, '.sbHomeTitle'),
                    recent: await textShadowOf(page, '.welcomeRecent'),
                    topBarTitle: await textShadowOf(page, '#sb-topbar-title'),
                    toast: await textShadowOf(page, '#sb-toast-overlay .toast-message'),
                }).toEqual({ home: 'none', recent: 'none', topBarTitle: 'none', toast: 'none' });
            });
        });
    }
});
