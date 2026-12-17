import { expect, test } from '@playwright/test';
import { FORMS, VIEWPORTS, focusTranscriptFromComposer } from '../../support/helpers/transcript.js';
import { inEngines } from '../../support/engines.js';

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

        test('F6 reaches a floating window that is shown, and leaves it again', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.roleplay;
            await form.open(page, baseURL);
            await focusTranscriptFromComposer(page, form);
            // The window opens after the focus is on the message: while a window is shown, Escape closes it before it moves focus up.
            await page.evaluate(() => {
                const panel = document.createElement('div');
                panel.id = 'k8-floating';
                panel.className = 'draggable';
                panel.style.cssText = 'display:block;position:fixed;left:40px;top:140px;width:220px;height:80px;z-index:99998;background:#333';
                panel.innerHTML = '<div class="panelControlBar"><div class="dragClose" role="button" tabindex="0" aria-label="Close"></div></div><button id="k8-floating-button" type="button">Pick</button>';
                document.getElementById('movingDivs').append(panel);
            });
            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator('#k8-floating-button')).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(current(form))).toBeFocused();
            await page.keyboard.press('Shift+F6');
            await expect(page.locator('#k8-floating-button')).toBeFocused();
            await page.keyboard.press('Shift+F6');
            await expect(page.locator(form.composer)).toBeFocused();

            await page.locator('#k8-floating').evaluate(panel => { panel.style.display = 'none'; });
            await page.keyboard.press('F6');
            await expect(page.locator(current(form))).toBeFocused();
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

            // F6 is the browser's key for its address bar: the page takes it in every case, and moves nothing while a modal surface is shown.
            await page.evaluate(() => {
                window.__f6Prevented = [];
                window.addEventListener('keydown', (event) => {
                    if (event.key === 'F6') window.__f6Prevented.push(event.defaultPrevented);
                });
            });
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
            await page.evaluate(() => document.getElementById('k4-dialog').close());

            // A sheet that is modal without being a dialog element, as the pickers draw theirs, leaves the page behind it reachable by focus.
            await page.evaluate(() => {
                const sheet = document.createElement('div');
                sheet.id = 'k4-sheet';
                sheet.setAttribute('role', 'dialog');
                sheet.setAttribute('aria-modal', 'true');
                sheet.style.cssText = 'position:fixed;inset:20% 20%;z-index:99999;background:#222';
                sheet.innerHTML = '<button id="k4-sheet-button">OK</button>';
                document.body.append(sheet);
                document.getElementById('k4-sheet-button').focus();
            });
            await expect(page.locator('#k4-sheet-button')).toBeFocused();
            await page.keyboard.press('F6');
            await page.keyboard.press('Shift+F6');
            await expect(page.locator('#k4-sheet-button')).toBeFocused();
            await page.evaluate(() => document.getElementById('k4-sheet').remove());

            // The settings page covers the window and has no aria-modal.
            await page.keyboard.press('Control+u');
            await expect(page.locator('#sb-settings-page')).toBeVisible();
            await page.evaluate(() => document.querySelector('#sb-settings-page [tabindex], #sb-settings-page button')?.focus());
            const inside = () => page.evaluate(() => Boolean(document.activeElement?.closest('#sb-settings-page')));
            expect(await inside()).toBe(true);
            await page.keyboard.press('F6');
            expect(await inside(), 'F6 keeps focus in the settings page').toBe(true);

            expect(await page.evaluate(() => window.__f6Prevented), 'every F6 was taken from the browser').toEqual([true, true, true, true]);
        });

        test('F6 returns to the message that is being edited, which holds no Tab stop of its own', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.roleplay;
            await form.open(page, baseURL);
            await focusTranscriptFromComposer(page, form);
            await page.keyboard.press('ArrowUp');
            const place = await page.locator(current(form)).getAttribute('aria-posinset');
            await page.keyboard.press('Enter');
            await expect(page.locator('#curEditTextarea')).toBeVisible();

            await page.keyboard.press('F6');
            await expect(page.locator(form.composer)).toBeFocused();
            await page.keyboard.press('F6');
            await expect(page.locator(`${form.item}:has(#curEditTextarea)`)).toBeFocused();
            await expect(page.locator(`${form.item}:has(#curEditTextarea)`)).toHaveAttribute('aria-posinset', place);
        });

        test('the conversation list comes first in Conversation mode', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            const form = FORMS.conversation;
            await form.open(page, baseURL);
            await expect(page.locator('#sb_conversation_list')).toBeVisible();

            await focusTranscriptFromComposer(page, form);
            await page.keyboard.press('Shift+F6');
            await expect(page.locator('#sb_conversation_list')).toContainText('Seraphina');
            // The first key press loads the pane module, so the focus arrives after the press has returned.
            await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('#sb_conversation_list')))).toBe(true);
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
