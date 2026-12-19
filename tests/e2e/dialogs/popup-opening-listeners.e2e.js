import { expect, test } from '@playwright/test';
import { bootPresetLorebookDialogs, PL_VIEWPORTS } from '../../support/helpers/preset-lorebook-dialogs.js';
import { MOTION } from '../../support/helpers/dialog-opening.js';
import { inEngines } from '../../support/engines.js';

test.setTimeout(90000);

/**
 * Runs `act(dialog)` in the task that follows the one that opened the next Popup, which is inside its opening animation:
 * `onOpening` has run and `onOpen` has not. The result is stored on `window.__duringOpening`.
 * @param {import('@playwright/test').Page} page
 * @param {string} actSource A function expression `(dialog) => result`.
 */
async function actWhileNextPopupOpens(page, actSource) {
    await page.evaluate(source => {
        const act = (0, eval)(source);
        window.__duringOpening = undefined;
        const observer = new MutationObserver(records => {
            for (const record of records) {
                const dialog = record.target;
                if (record.attributeName !== 'opening' || !(dialog instanceof HTMLDialogElement) || !dialog.hasAttribute('opening')) continue;
                observer.disconnect();
                window.__duringOpening = act(dialog);
                return;
            }
        });
        observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ['opening'] });
    }, actSource);
}

async function waitForOpeningToEnd(page) {
    const popup = page.locator('dialog.popup[open]').last();
    await popup.waitFor();
    await page.waitForFunction(() => !document.querySelector('dialog.popup[open][opening]'));
    return popup;
}

async function selectCharacter(page) {
    await page.evaluate(async () => {
        const core = await import('/script.js');
        const id = Object.keys(core.characters).find(id => core.characters[id].avatar === 'pl-character-0.png');
        await core.selectCharacterById(id, { switchMenu: false });
    });
}

inEngines(() => {
    for (const viewport of PL_VIEWPORTS) {
        const size = `${viewport.width}×${viewport.height}`;
        test(`the Character Lorebook popup saves a lorebook that is picked during the opening animation at ${size}`, async ({ page }) => {
            const state = await bootPresetLorebookDialogs(page, viewport, MOTION);
            await selectCharacter(page);
            await actWhileNextPopupOpens(page, `(dialog) => {
            const select = dialog.querySelector('.character_world_info_selector');
            select.value = String([...select.options].find(option => option.textContent === 'Book 3').value);
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }`);
            await page.evaluate(async () => {
                const core = await import('/script.js');
                const id = Object.keys(core.characters).find(id => core.characters[id].avatar === 'pl-character-0.png');
                core.setCharacterId(id);
                core.select_selected_character(id, { switchMenu: false });
                $('#set_character_world').data('chid', id).prop('selected', true);
                $('#char-management-dropdown').trigger('change');
            });
            await waitForOpeningToEnd(page);
            expect(await page.evaluate(() => window.__duringOpening), 'the change was made while the popup was opening').toBe(true);
            await expect.poll(() => state.characterWrites.some(body => /name="world"\r\n\r\nBook 3\r\n/.test(body))).toBe(true);
        });

        test(`the new-chat confirm turns its OK button destructive when the checkbox is ticked during the opening animation at ${size}`, async ({ page }) => {
            await bootPresetLorebookDialogs(page, viewport, MOTION);
            await selectCharacter(page);
            await actWhileNextPopupOpens(page, `(dialog) => {
            const checkbox = dialog.querySelector('#del_chat_checkbox');
            checkbox.checked = true;
            checkbox.dispatchEvent(new Event('change', { bubbles: true }));
            return dialog.querySelector('.popup-button-ok').classList.contains('is-destructive');
        }`);
            await page.evaluate(() => document.getElementById('option_start_new_chat').click());
            const popup = await waitForOpeningToEnd(page);
            expect(await page.evaluate(() => window.__duringOpening), 'OK is destructive in the same task as the change').toBe(true);
            await expect(popup.locator('.popup-button-ok')).toHaveClass(/is-destructive/);
            await popup.locator('.popup-button-cancel').click();
            await expect(popup).toHaveCount(0);
        });
    }
});
