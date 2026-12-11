import { expect, test } from '@playwright/test';
import { FORMS, VIEWPORTS, focusTranscriptFromComposer } from './helpers/transcript.js';
import { inEngines } from './support/engines.js';

/*
 * F6 and Shift+F6 cycle the panes of the chat, as GtkPaned does in a GNOME window (DESIGN.md, Panes). Roleplay: the transcript, the
 * composer and the open side panels. Conversation: the conversation list, then the same.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });

async function openTestPanel(page) {
    await page.evaluate(async () => {
        const { registerSidePanel } = await import('/scripts/sillybunny-editor/side-panel.js');
        const element = document.createElement('div');
        element.id = 'k4-pane-content';
        element.innerHTML = '<input id="k4-pane-field" aria-label="Pane field">';
        document.body.append(element);
        window.__k4Panel = registerSidePanel({ id: 'k4-pane', element, title: 'Pane', defaultSide: 'right' });
        await window.__k4Panel.open();
    });
    await expect(page.locator('#k4-pane-field')).toBeFocused();
}

const current = form => `${form.item}[tabindex="0"]`;

inEngines(() => {
    test.describe('on a desktop', () => {
        test.use(VIEWPORTS.desktop);

        test('F6 goes from the transcript to the composer, then to an open side panel, and Shift+F6 goes back', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.roleplay;
            await form.open(page, baseURL);
            await openTestPanel(page);

            await page.locator('#top-bar-placeholder, #top-settings-holder').first().evaluate(() => document.activeElement?.blur());
            await page.keyboard.press('F6');
            // From a place in no pane, F6 goes to the first pane: the transcript, on its current message.
            await expect(page.locator(current(form))).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator('#k4-pane-field')).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(current(form))).toBeFocused();
            await page.keyboard.press('Shift+F6');
            await expect(page.locator('#k4-pane-field')).toBeFocused();
            await page.keyboard.press('Shift+F6');
            await expect(page.locator(form.composer)).toBeFocused();
        });

        test('F6 returns to the message that last had focus, and a dialog keeps the key', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.roleplay;
            await form.open(page, baseURL);
            await focusTranscriptFromComposer(page, form);
            await page.keyboard.press('ArrowUp');
            const place = await page.locator(current(form)).getAttribute('aria-posinset');
            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
            await page.keyboard.press('Shift+F6');
            await expect(page.locator(current(form))).toBeFocused();
            await expect(page.locator(current(form))).toHaveAttribute('aria-posinset', place);

            await page.evaluate(() => {
                const dialog = document.createElement('dialog');
                dialog.id = 'k4-dialog';
                dialog.innerHTML = '<button id="k4-dialog-button">OK</button>';
                document.body.append(dialog);
                dialog.showModal();
            });
            await expect(page.locator('#k4-dialog-button')).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator('#k4-dialog-button')).toBeFocused();
        });

        test('the conversation list comes first in Conversation mode', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.conversation;
            await form.open(page, baseURL);
            await expect(page.locator('#sb_conversation_list')).toBeVisible();

            await focusTranscriptFromComposer(page, form);
            await page.keyboard.press('Shift+F6');
            await expect(page.locator('#sb_conversation_list')).toContainText('Seraphina');
            expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#sb_conversation_list')))).toBe(true);
            await page.keyboard.press('F6');
            await expect(page.locator(current(form))).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
            await page.keyboard.press('F6');
            expect(await page.evaluate(() => Boolean(document.activeElement?.closest('#sb_conversation_list')))).toBe(true);
        });
    });

    test.describe('on a phone', () => {
        test.use(VIEWPORTS.phone);

        test('F6 cycles the panes that are on screen: the transcript and the composer', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.conversation;
            await form.open(page, baseURL);
            await expect(page.locator('#sb_conversation_list')).toBeHidden();

            await page.locator(form.composer).focus();
            await page.keyboard.press('F6');
            await expect(page.locator(current(form))).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
        });
    });
});
