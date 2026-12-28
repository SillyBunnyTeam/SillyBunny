import { expect, test } from '@playwright/test';
import { openPage } from '../../support/app/open.js';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { waitForFocusInside } from '../../support/helpers/overlay-focus.js';

async function revealActions(page, phone, action) {
    const tray = page.locator('.sb-bottom-chat-tray-toggle');
    if (phone) {
        await expect(action).toBeHidden();
        await expect(tray).toBeVisible();
        await tray.tap();
    }
    await expect(action).toBeVisible();
}

async function toggleBar(page, phone, label) {
    const trigger = page.locator('#options_button');
    if (phone) await trigger.tap();
    else await trigger.press('Enter');
    await waitForFocusInside(page, '#options');
    const toggle = page.locator('#option_toggle_bottom_bar + #option_toggle_guided_generations');
    await expect(toggle).toHaveText(label);
    await expect(toggle.locator('span')).toHaveAttribute('data-i18n', label);
    if (phone) await toggle.tap();
    else await toggle.press('Enter');
    await expect(page.locator('#options')).toBeHidden();
}

for (const phone of [false, true]) {
    test.describe(`Guided Generations on ${phone ? 'a phone' : 'desktop'}`, () => {
        test.use(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 650 } });

        test('Chat Actions and Interface toggle Guided Generations and the Input History buttons together', async ({ page }) => {
            await openQuietChatForSmoke(page, {
                writes: 'stubbed',
                settings(settings) {
                    delete settings.extension_settings['guided-generations'];
                    settings.extension_settings.inputHistory = {};
                    settings.extension_settings.quickReplyV2 = { isEnabled: false };
                },
            });
            const container = page.locator('#gg-action-button-container');
            const tray = page.locator('.sb-bottom-chat-tray-toggle');
            const history = container.locator('.stih--button:visible');
            const input = page.locator('#send_textarea');
            const barSwitch = page.locator('#sb-desktop-gg-bar-visible-input');
            await expect(container).toBeAttached();
            await expect(container).toBeHidden();
            await expect(tray).toBeHidden();
            await expect(page.locator('#nonQRFormItems')).toHaveCSS('border-top-width', '0px');
            await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/inputhistory-add A previous input'));
            await input.press('Alt+ArrowUp');
            await expect(input).toHaveValue('A previous input');
            await input.press('Alt+ArrowDown');
            await expect(input).toHaveValue('');

            await toggleBar(page, phone, 'Show Guided Generations');
            await revealActions(page, phone, container);
            await expect(history).toHaveCount(3);
            await expect(container.locator('.gg-action-button:visible').first()).toBeVisible();
            await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/inputhistory-config key=showHistoryButton false'));
            await expect(history).toHaveCount(2);
            await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/inputhistory-config key=showArrowButtons false'));
            await expect(history).toHaveCount(0);
            await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/inputhistory-config key=showHistoryButton true'));
            await expect(history).toHaveCount(1);
            await openPage(page, 'right:interface');
            await expect(barSwitch).toBeChecked();
            await barSwitch.uncheck();
            await page.locator('#sb-settings-close').click();
            await expect(container).toBeHidden();
            await expect(tray).toBeHidden();
            await toggleBar(page, phone, 'Show Guided Generations');
            await revealActions(page, phone, container);
            await expect(history).toHaveCount(1);
            await toggleBar(page, phone, 'Hide Guided Generations');
            await expect(container).toBeHidden();
            await expect(tray).toBeHidden();
            await expect(barSwitch).not.toBeChecked();
        });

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
                await expect(page.locator('#nonQRFormItems')).toHaveCSS('border-top-width', '1px');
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
