import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';

async function revealActions(page, phone, action) {
    const tray = page.locator('.sb-bottom-chat-tray-toggle');
    if (phone) {
        await expect(action).toBeHidden();
        await expect(tray).toBeVisible();
        await tray.tap();
    }
    await expect(action).toBeVisible();
}

for (const phone of [false, true]) {
    test.describe(`Guided Generations on ${phone ? 'a phone' : 'desktop'}`, () => {
        test.use(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 650 } });

        for (const integrateQrBar of [true, false]) {
            test(`Quick Replies send with the bar hidden and integration ${integrateQrBar ? 'on' : 'off'}`, async ({ page }) => {
                await openQuietChatForSmoke(page, {
                    writes: 'stubbed',
                    settings(settings, answer) {
                        settings.extension_settings['guided-generations'] = { showActionButtonContainer: false, integrateQrBar };
                        settings.extension_settings.quickReplyV2 = {
                            isEnabled: true, isPopout: false, config: { setList: [{ set: 'Greetings', isVisible: true }] },
                        };
                        answer.quickReplyPresets = [{
                            version: 2, name: 'Greetings', idIndex: 2,
                            qrList: [{ id: 1, label: 'Greet', message: '/send Hello from Quick Replies', contextList: [] }],
                        }];
                    },
                });
                const button = page.locator('#qr--bar .qr--button').filter({ hasText: 'Greet' });
                await expect(button).toBeAttached();
                await revealActions(page, phone, button);
                await expect(page.locator(integrateQrBar ? '#gg-qr-container > #qr--bar' : '#send_form > #qr--bar')).toBeVisible();
                await expect(page.locator('.gg-action-button:visible, .stih--button:visible')).toHaveCount(0);
                await page.locator('#gg_integrateQrBar').evaluate(input => input.click());
                await expect(page.locator(integrateQrBar ? '#send_form > #qr--bar' : '#gg-qr-container > #qr--bar')).toBeVisible();
                await page.locator('#gg_integrateQrBar').evaluate(input => input.click());
                await button.click();
                await expect(page.locator('#chat .mes[is_user="true"]').last()).toContainText('Hello from Quick Replies');
                await page.evaluate(() => {
                    window.quickReplyApi.settings.isEnabled = false;
                    window.quickReplyApi.settings.save();
                });
                await expect(page.locator('#qr--bar')).toHaveCount(0);
                await expect(page.locator('#gg-action-button-container')).toBeHidden();
                await expect(page.locator('#nonQRFormItems')).toHaveCSS('border-top-width', '0px');
                await expect(page.locator('.sb-bottom-chat-tray-toggle')).toBeHidden();
            });
        }
    });
}
