import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { inEngines } from '../../support/engines.js';

// Selection Mode of Chat History: the Select Chats button of the bottom bar, the Select item of the menus, Select Older Than…
// and Keep Newest…, the open chat that no action touches, and what Delete and Export do to the files. The server is stubbed, so
// what a spec reads back is the requests that the page sent.
test.use({ reducedMotion: 'reduce' });
test.describe.configure({ timeout: 90_000 });

const DAY = 24 * 60 * 60 * 1000;
const CHAT_COUNT = 16;
const nameOf = number => `QA History Chat ${String(number).padStart(2, '0')}`;

/** The open chat, and sixteen more that are half a day short of 15, 30, 45 … 240 days old, so that no chat sits on a day boundary of a rule. */
function chatFixtures(currentChatId) {
    return [
        { file_name: currentChatId, last_mes: Date.now(), chat_items: 2, message_count: 2, file_size: '2 KB', preview_message: 'Current chat' },
        ...Array.from({ length: CHAT_COUNT }, (_, index) => ({
            file_name: nameOf(index + 1),
            last_mes: Date.now() - ((index + 1) * 15 - 0.5) * DAY,
            chat_items: index + 1,
            message_count: index + 1,
            preview_message: `History preview ${index + 1}`,
            file_size: `${index + 1} KB`,
        })),
    ];
}

async function prepareChat(page, { failDelete = [] } = {}) {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    await page.evaluate(() => window.toastr?.remove());
    const context = await page.evaluate(() => {
        const app = window.SillyTavern.getContext();
        return {
            currentChatId: String(app.getCurrentChatId?.() ?? app.chatId ?? '').replace(/\.jsonl$/i, ''),
            characterName: app.characters[app.characterId]?.name,
        };
    });
    if (!context.currentChatId || !context.characterName) throw new Error('Chat History selection needs an active character chat.');

    const fixtures = chatFixtures(context.currentChatId);
    const deleteRequests = [];
    const exportRequests = [];
    await page.route('**/api/characters/chats', route => route.fulfill({ json: fixtures }));
    await page.route('**/api/chats/search', route => route.fulfill({ json: fixtures }));
    await page.route('**/api/chats/get', route => route.fulfill({ json: [
        { chat_metadata: {}, name: 'Seraphina', is_user: false, is_system: false, send_date: '2026-10-23', mes: 'Loaded history fixture' },
    ] }));
    await page.route('**/api/chats/save', route => route.fulfill({ json: {} }));
    await page.route('**/api/chats/export', route => {
        const payload = route.request().postDataJSON();
        exportRequests.push(payload);
        return route.fulfill({ json: { message: 'QA export complete', result: `JSONL of ${payload.file}` } });
    });
    await page.route('**/api/chats/delete', route => {
        const payload = route.request().postDataJSON();
        const name = payload.chatfile.replace(/\.jsonl$/i, '');
        deleteRequests.push(payload);
        if (failDelete.includes(name)) return route.fulfill({ status: 500, json: {} });
        const index = fixtures.findIndex(chat => chat.file_name === name);
        if (index >= 0) fixtures.splice(index, 1);
        return route.fulfill({ json: {} });
    });
    return { context, fixtures, deleteRequests, exportRequests };
}

async function openChatActions(page, width) {
    if (width <= 768) {
        await page.locator('.sb-bottom-chat-chip').click();
        return page.locator('#sb-bottom-chat-sheet .sb-bottom-chat-sheet-actions');
    }
    return page.locator('#sb-bottom-chat-bar .sb-bottom-chat-management-actions');
}

/** What gets the focus back when Chat History closes: the chat chip opens the actions on a phone, and the button itself opens Chat History on a desktop. */
const openerOf = (page, actions, width) => (width <= 768 ? page.locator('.sb-bottom-chat-chip') : actions.getByRole('button', { name: 'Select Chats', exact: true }));
const historyFrame = page => page.locator('.sb-dialog-host[data-tier="window"]:has(.sb-chat-history-dialog)');
const rowsOf = frame => frame.locator('#select_chat_div .select_chat_block');
const rowOf = (frame, name) => rowsOf(frame).filter({ hasText: name });
const selectionTitle = frame => frame.locator('.sb-dialog__header.is-selection-mode .sb-dialog__selection-title');
const actionBar = frame => frame.getByRole('toolbar', { name: 'Selection Actions' });
const alertOf = page => page.locator('dialog[role="alertdialog"]');

async function openSelecting(page, width) {
    const actions = await openChatActions(page, width);
    await actions.getByRole('button', { name: 'Select Chats', exact: true }).click();
    const frame = historyFrame(page);
    await expect(frame).toBeVisible();
    await expect(selectionTitle(frame)).toHaveText('0 selected');
    return frame;
}

async function openHistory(page, width) {
    const actions = await openChatActions(page, width);
    await actions.getByRole('button', { name: 'View chat files', exact: true }).click();
    const frame = historyFrame(page);
    await expect(frame).toBeVisible();
    await expect(rowsOf(frame)).toHaveCount(CHAT_COUNT + 1);
    return frame;
}

async function chooseFromMenu(page, frame, name) {
    await frame.getByRole('button', { name: 'Menu', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
}

inEngines(() => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test(`Chat History at ${viewport.width}px: first Shift+click skips the open chat`, async ({ page }) => {
            await page.setViewportSize(viewport);
            await prepareChat(page);
            const frame = await openHistory(page, viewport.width);
            await rowsOf(frame).nth(3).click({ modifiers: ['Shift'] });
            await expect(selectionTitle(frame)).toHaveText('3 selected');
        });
    }
});

/** The files of a downloaded ZIP, each with its text, read by the library that the page ships. */
async function readZip(page, download) {
    const bytes = [...readFileSync(await download.path())];
    return page.evaluate(async (data) => {
        if (!window.JSZip) await import('/lib/jszip.min.js');
        const zip = await window.JSZip.loadAsync(Uint8Array.from(data));
        const files = {};
        for (const [name, file] of Object.entries(zip.files)) files[name] = await file.async('string');
        return files;
    }, bytes);
}

inEngines(() => {
    for (const width of [1440, 390]) {
        test.describe(`${width}px Chat History selection`, () => {
            test.use({ viewport: { width, height: 844 }, hasTouch: width === 390, isMobile: width === 390 });

            test('the Select Chats button opens Chat History in Selection Mode with the open chat insensitive', async ({ page }) => {
                const { context } = await prepareChat(page);
                const actions = await openChatActions(page, width);
                await expect(actions.getByRole('button', { name: 'Mass Delete Chats' })).toHaveCount(0);
                const button = actions.getByRole('button', { name: 'Select Chats', exact: true });
                await expect(button).toHaveAttribute('title', 'Select Chats');
                await button.click();

                const frame = historyFrame(page);
                await expect(frame).toBeVisible();
                await expect(selectionTitle(frame)).toHaveText('0 selected');
                await expect(frame.getByRole('button', { name: 'Select All', exact: true })).toBeVisible();
                await expect(rowsOf(frame)).toHaveCount(CHAT_COUNT + 1);
                const openRow = frame.locator('#select_chat_div .select_chat_block[highlight="true"]');
                const check = openRow.locator('.sb-selection-check');
                await expect(check).toBeDisabled();
                await expect(check).toHaveAttribute('title', 'Open Chat');
                await openRow.click();
                await expect(selectionTitle(frame)).toHaveText('0 selected');

                await rowOf(frame, nameOf(1)).click();
                await expect(selectionTitle(frame)).toHaveText('1 selected');
                await rowOf(frame, nameOf(1)).click();
                await expect(selectionTitle(frame)).toHaveText('0 selected');
                await frame.getByRole('button', { name: 'Select All', exact: true }).click();
                await expect(selectionTitle(frame)).toHaveText(`${CHAT_COUNT} selected`);
                await expect(openRow.locator('.sb-selection-check')).not.toBeChecked();
                expect(context.currentChatId).toBeTruthy();
            });

            test('Escape leaves Selection Mode first and then closes Chat History, with the focus back on the opener', async ({ page }) => {
                await prepareChat(page);
                const actions = await openChatActions(page, width);
                const opener = openerOf(page, actions, width);
                await actions.getByRole('button', { name: 'Select Chats', exact: true }).focus();
                await page.keyboard.press('Enter');

                const frame = historyFrame(page);
                await expect(selectionTitle(frame)).toHaveText('0 selected');
                await page.keyboard.press('Escape');
                await expect(selectionTitle(frame)).toHaveCount(0);
                await expect(frame).toBeVisible();
                await page.keyboard.press('Escape');
                await expect(frame).toHaveCount(0);
                await expect(opener).toBeFocused();
            });

            test('the Select items of the header menu and of a row menu enter the mode', async ({ page }) => {
                await prepareChat(page);
                const frame = await openHistory(page, width);

                await frame.getByRole('button', { name: 'Menu', exact: true }).click();
                await expect(page.getByRole('menuitem')).toHaveText(['Select', 'Select Older Than…', 'Keep Newest…', 'Import Chat', 'Backups', 'Label Current', 'Label Dated', 'Help']);
                await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
                await expect(selectionTitle(frame)).toHaveText('0 selected');
                await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(selectionTitle(frame)).toHaveCount(0);

                await rowOf(frame, nameOf(2)).getByRole('button', { name: /^Actions for / }).click();
                await expect(page.getByRole('menuitem').first()).toHaveText('Select');
                await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
                await expect(selectionTitle(frame)).toHaveText('1 selected');
                await expect(rowOf(frame, nameOf(2)).locator('.sb-selection-check')).toBeChecked();
                await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
            });

            if (width > 768) {
                // A pointer with a secondary button and modifier keys.
                test('a secondary click opens the menu of the row, and Ctrl+click and Shift+click start the mode and extend it', async ({ page }) => {
                    await prepareChat(page);
                    const frame = await openHistory(page, width);
                    await rowOf(frame, nameOf(3)).click({ button: 'right' });
                    await expect(page.getByRole('menu', { name: 'Chat Action', exact: true })).toBeVisible();
                    await expect(selectionTitle(frame)).toHaveCount(0);
                    await page.keyboard.press('Escape');
                    await rowOf(frame, nameOf(3)).click({ modifiers: ['Control'] });
                    await expect(selectionTitle(frame)).toHaveText('1 selected');
                    await rowOf(frame, nameOf(6)).click({ modifiers: ['Shift'] });
                    await expect(selectionTitle(frame)).toHaveText('4 selected');
                });
            }

            test('Select Older Than… selects the chats past the days and never the open chat, and a rule that matches none says so', async ({ page }) => {
                await prepareChat(page);
                const frame = await openHistory(page, width);

                await chooseFromMenu(page, frame, 'Select Older Than…');
                const rule = page.locator('.sb-chat-history-rule');
                await expect(rule.getByRole('spinbutton', { name: 'Older Than' })).toHaveValue('30');
                await expect(rule.locator('.sb-chat-history-rule__shortcuts button')).toHaveText(['7', '30', '90', '180']);
                await rule.getByRole('button', { name: '180', exact: true }).click();
                await expect(rule.getByRole('spinbutton', { name: 'Older Than' })).toHaveValue('180');
                await rule.getByRole('button', { name: '90', exact: true }).click();
                await rule.getByRole('button', { name: 'Select', exact: true }).click();
                // The chats are 14.5, 29.5, … 239.5 days old: those past 90 are the 10 chats of 104.5 days and more.
                await expect(selectionTitle(frame)).toHaveText('10 selected');
                await expect(rule).toBeHidden();
                await expect(rowOf(frame, nameOf(6)).locator('.sb-selection-check')).not.toBeChecked();
                await expect(rowOf(frame, nameOf(7)).locator('.sb-selection-check')).toBeChecked();
                await expect(frame.locator('#select_chat_div .select_chat_block[highlight="true"] .sb-selection-check')).not.toBeChecked();
                await frame.getByRole('button', { name: 'Cancel', exact: true }).click();

                await chooseFromMenu(page, frame, 'Select Older Than…');
                const again = page.locator('.sb-chat-history-rule');
                await again.getByRole('spinbutton', { name: 'Older Than' }).fill('9999');
                await again.getByRole('button', { name: 'Select', exact: true }).click();
                await expect(again.getByRole('status')).toHaveText('No Results Found');
                await expect(selectionTitle(frame)).toHaveCount(0);
            });

            test('Keep Newest… keeps the open chat among the N it keeps and selects the others', async ({ page }) => {
                await prepareChat(page);
                const frame = await openHistory(page, width);

                await chooseFromMenu(page, frame, 'Keep Newest…');
                const rule = page.locator('.sb-chat-history-rule');
                await expect(rule.getByRole('spinbutton', { name: 'Keep Newest' })).toHaveValue('25');
                await rule.getByRole('spinbutton', { name: 'Keep Newest' }).fill('5');
                await rule.getByRole('button', { name: 'Select', exact: true }).click();
                // The open chat and the 4 newest of the others stay: 17 chats less 5.
                await expect(selectionTitle(frame)).toHaveText('12 selected');
                await expect(rowOf(frame, nameOf(4)).locator('.sb-selection-check')).not.toBeChecked();
                await expect(rowOf(frame, nameOf(5)).locator('.sb-selection-check')).toBeChecked();
            });

            test('Delete asks once with the count, Cancel sends nothing, and the chats go one request each', async ({ page }) => {
                const { deleteRequests, context } = await prepareChat(page);
                const frame = await openSelecting(page, width);
                await rowOf(frame, nameOf(1)).click();
                await actionBar(frame).getByRole('button', { name: 'Delete', exact: true }).click();

                const confirm = alertOf(page);
                await expect(confirm).toBeVisible();
                await expect(confirm).toContainText('Delete this chat? This cannot be undone.');
                await expect(confirm).not.toContainText(nameOf(1));
                await expect(confirm.locator('[data-response="cancel"], .popup-button-cancel').first()).toBeFocused();
                await page.keyboard.press('Enter');
                await expect(confirm).toHaveCount(0);
                expect(deleteRequests).toHaveLength(0);
                await expect(selectionTitle(frame)).toHaveText('1 selected');

                await rowOf(frame, nameOf(2)).click();
                await rowOf(frame, nameOf(3)).click();
                await actionBar(frame).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(alertOf(page)).toContainText('Delete 3 chats? This cannot be undone.');
                await alertOf(page).getByRole('button', { name: 'Delete', exact: true }).click();

                await expect.poll(() => deleteRequests.length).toBe(3);
                expect(deleteRequests.map(request => request.chatfile).sort()).toEqual([1, 2, 3].map(number => `${nameOf(number)}.jsonl`));
                expect(deleteRequests.every(request => request.chatfile !== `${context.currentChatId}.jsonl`)).toBe(true);
                await expect(selectionTitle(frame)).toHaveCount(0);
                await expect(rowsOf(frame)).toHaveCount(CHAT_COUNT + 1 - 3);
                await expect(rowOf(frame, nameOf(1))).toHaveCount(0);
            });

            test('a chat that cannot be deleted stays selected with the mode, and one toast says how many failed', async ({ page }) => {
                const { deleteRequests } = await prepareChat(page, { failDelete: [nameOf(2)] });
                const frame = await openSelecting(page, width);
                for (const number of [1, 2, 3]) await rowOf(frame, nameOf(number)).click();
                await actionBar(frame).getByRole('button', { name: 'Delete', exact: true }).click();
                await alertOf(page).getByRole('button', { name: 'Delete', exact: true }).click();

                await expect.poll(() => deleteRequests.length).toBe(3);
                await expect(page.locator('.toast', { hasText: '1 of 3 chats could not be deleted' })).toHaveCount(1);
                await expect(selectionTitle(frame)).toHaveText('1 selected');
                await expect(rowOf(frame, nameOf(2)).locator('.sb-selection-check')).toBeChecked();
                await expect(rowOf(frame, nameOf(1))).toHaveCount(0);
            });

            test('Export downloads one ZIP of the JSONL file of each chat and ends the mode', async ({ page }) => {
                const { context, exportRequests } = await prepareChat(page);
                const frame = await openSelecting(page, width);
                await rowOf(frame, nameOf(1)).click();
                await rowOf(frame, nameOf(4)).click();
                const [download] = await Promise.all([page.waitForEvent('download'), actionBar(frame).getByRole('button', { name: 'Export', exact: true }).click()]);

                // WebKit writes a space of a download's file name as an underscore.
                expect(download.suggestedFilename().replaceAll('_', ' ')).toBe(`${context.characterName} Chats.zip`);
                const files = await readZip(page, download);
                expect(Object.keys(files).sort()).toEqual([`${nameOf(1)}.jsonl`, `${nameOf(4)}.jsonl`]);
                expect(files[`${nameOf(1)}.jsonl`]).toBe(`JSONL of ${nameOf(1)}.jsonl`);
                expect(exportRequests.map(request => request.format)).toEqual(['jsonl', 'jsonl']);
                await expect(selectionTitle(frame)).toHaveCount(0);
            });
        });
    }
});
