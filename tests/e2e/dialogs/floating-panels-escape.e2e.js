import { expect, test } from '@playwright/test';
import { bootMiscWithChat } from '../../support/helpers/dialog-accessibility-surfaces.js';
import { inEngines } from '../../support/engines.js';

/*
 * Escape on the floating surfaces that upstream builds: a Quick Reply context menu and the moving panels. Each closes on Escape
 * (the topmost one only), and a panel that held the focus gives it back to the control that opened it, or to the send box when
 * that control is gone, so the focus never falls to the page body.
 *
 * The panels are made here with the ids and classes of the real ones, because the Escape handler finds a moving panel by its
 * markup. The opener is pressed with a click, which is how the app records the control that opened a panel.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

const VIEWPORTS = { '1440x900': { width: 1440, height: 900 }, '390x844': { width: 390, height: 844 } };

/** Adds an opener button to the page body, and returns nothing: the test finds it by id. */
async function addOpener(page, id = 'floating-opener') {
    await page.evaluate((openerId) => {
        const opener = document.createElement('button');
        opener.id = openerId;
        opener.type = 'button';
        opener.textContent = 'Open the panel';
        opener.style.cssText = 'position:fixed;left:8px;top:80px;z-index:99999';
        document.body.append(opener);
    }, id);
}

/**
 * Adds a moving panel with a close control that is hidden or removed by its own click handler, as the real ones do.
 * @param {import('@playwright/test').Page} page
 * @param {{ id: string, closeId: string, closeClass?: string, host?: 'movingDivs' | 'body' }} panel
 */
async function addPanel(page, { id, closeId, closeClass = '', host = 'movingDivs' }) {
    await page.evaluate(({ panelId, closeControlId, closeControlClass, hostId }) => {
        const panel = document.createElement('div');
        panel.id = panelId;
        panel.className = 'draggable';
        panel.style.cssText = 'display:block;position:fixed;left:40px;top:140px;width:220px;height:80px;z-index:99998;background:#333';
        const close = document.createElement('div');
        close.id = closeControlId;
        close.className = closeControlClass;
        close.setAttribute('role', 'button');
        close.tabIndex = 0;
        close.textContent = 'Close';
        close.addEventListener('click', () => { panel.style.display = 'none'; });
        panel.append(close);
        (hostId === 'movingDivs' ? document.getElementById('movingDivs') : document.body).append(panel);
    }, { panelId: id, closeControlId: closeId, closeControlClass: closeClass, hostId: host });
}

function registerChecks(viewport) {
    test('a Quick Reply context menu closes on Escape, and the focus stays on its button', async ({ page, baseURL }) => {
        await bootMiscWithChat(page, baseURL, VIEWPORTS[viewport], { motion: false });
        await addOpener(page);
        await page.evaluate(async () => {
            const { ContextMenu } = await import('/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js');
            const qr = { icon: '', showLabel: true, label: 'Reply', title: '', message: '', contextList: [] };
            window.sbQrMenu = new ContextMenu(qr);
        });
        const opener = page.locator('#floating-opener');
        await opener.focus();
        await page.evaluate(() => window.sbQrMenu.show({ clientX: 200, clientY: 300 }));
        await expect(page.locator('.ctx-blocker')).toHaveCount(1);

        await page.keyboard.press('Escape');
        await expect(page.locator('.ctx-blocker')).toHaveCount(0);
        await expect(opener).toBeFocused();
    });

    test('the group members popout closes on Escape and gives the focus back to the control that opened it', async ({ page, baseURL }) => {
        await bootMiscWithChat(page, baseURL, VIEWPORTS[viewport], { motion: false });
        await addOpener(page);
        // Its close control carries neither `.dragClose` nor `.floating_panel_close`, only its own id.
        await addPanel(page, { id: 'groupMemberListPopout', closeId: 'groupMemberListPopoutClose' });
        await page.locator('#floating-opener').click();
        await page.locator('#groupMemberListPopoutClose').focus();

        await page.keyboard.press('Escape');
        await expect(page.locator('#groupMemberListPopout')).toBeHidden();
        await expect(page.locator('#floating-opener')).toBeFocused();
    });

    test('Escape closes the topmost moving panel only, and the focus goes back each time', async ({ page, baseURL }) => {
        await bootMiscWithChat(page, baseURL, VIEWPORTS[viewport], { motion: false });
        await addOpener(page, 'first-opener');
        await addPanel(page, { id: 'panel-one', closeId: 'panel-one-close', closeClass: 'dragClose' });
        await addPanel(page, { id: 'panel-two', closeId: 'panel-two-close', closeClass: 'dragClose' });
        await page.locator('#first-opener').click();
        await page.locator('#panel-two-close').focus();

        await page.keyboard.press('Escape');
        await expect(page.locator('#panel-two')).toBeHidden();
        await expect(page.locator('#panel-one')).toBeVisible();
        await expect(page.locator('#first-opener')).toBeFocused();
    });

    // A touch device never moves the focus to a text field, so the send box is a fallback of the fine pointer only.
    if (viewport === '1440x900') {
        test('a draggable panel outside the moving panels is dismissed by Escape, and the send box takes the focus when its opener is gone', async ({ page, baseURL }) => {
            await bootMiscWithChat(page, baseURL, VIEWPORTS[viewport], { motion: false });
            await addPanel(page, { id: 'loose-panel', closeId: 'loose-panel-close', host: 'body' });
            await page.locator('#loose-panel-close').focus();

            await page.keyboard.press('Escape');
            await expect(page.locator('#loose-panel')).toHaveCount(0);
            await expect(page.locator('#send_textarea')).toBeFocused();
        });
    }
}

inEngines(() => {
    test.describe('at 1440x900', () => {
        registerChecks('1440x900');
    });
    // Firefox has no `isMobile` contexts: Playwright refuses the option there, so the phone cannot be made.
    test.describe('at 390x844', { tag: '@no-firefox' }, () => {
        test.use({ viewport: VIEWPORTS['390x844'], isMobile: true, hasTouch: true });
        registerChecks('390x844');
    });
});
