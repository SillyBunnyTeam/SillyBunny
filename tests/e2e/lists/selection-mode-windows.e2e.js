import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';

/*
 * Selection Mode in a window, where its header takes the place of the search (DESIGN.md, Selection Mode: Scope, Running an action and
 * Items that cannot be selected). The Manage window of the lorebooks and Chat History stand for the windows: their search stays in
 * force while the mode is on, a running action locks the mode, and a modifier click on an item that cannot be selected opens nothing.
 * The Folders window keeps the rows that its search hides in the page, so a range must pass over them.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const bodyOf = (request) => {
    const buffer = request.postDataBuffer();
    if (!buffer) return {};
    return JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString());
};
const titleOf = frame => frame.locator('.sb-dialog__header.is-selection-mode .sb-dialog__selection-title');
const alertOf = page => page.locator('dialog.popup.sb-popup-destructive-confirm:visible');
/** A press away from the controls at the ends of a row. */
const PRESS_AT = { position: { x: 120, y: 10 } };

async function searchFor(frame, text) {
    await frame.getByRole('button', { name: 'Search', exact: true }).click();
    const field = frame.getByRole('searchbox', { name: 'Search', exact: true });
    await field.fill(text);
    return field;
}

/* ---------- Manage World Info ---------- */

const BOOKS = ['Atlas', 'Bestiary', 'Codex', 'Compendium', 'Ephemera'];

/** `onDelete` runs before the server answers a delete. */
async function openLorebooks(page, { onDelete = async () => {} } = {}) {
    const books = new Set(BOOKS);
    const deleted = [];
    await page.route('**/api/worldinfo/**', async (route) => {
        const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
        const { name } = bodyOf(route.request());
        if (endpoint === 'get') return route.fulfill({ json: { entries: {} } });
        if (endpoint === 'list') return route.fulfill({ json: [...books].map(book => ({ name: book, entries: {} })) });
        if (endpoint !== 'delete') return route.abort();
        deleted.push(name);
        await onDelete();
        books.delete(name);
        return route.fulfill({ json: { ok: true } });
    });
    await bootApp(page, { writes: 'stubbed', backend: 'openai', settings: (_settings, answer) => { answer.world_names = [...books]; } });
    await openPage(page, 'characters:world-info');
    await page.evaluate(async () => {
        const { openManageWindow } = await import('./scripts/sillybunny-manage/manage-window.js');
        void openManageWindow('lorebooks');
    });
    const frame = page.locator('.sb-dialog-host[open]:has(.sb-manage-window)');
    const rows = frame.locator('.sb-manage-row');
    await expect(rows).toHaveText(BOOKS);
    return { frame, rows, deleted, row: name => rows.filter({ hasText: name }) };
}

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`Manage World Info at ${viewport.width}px`, () => {
            test.use({ viewport });

            test('a search stays in force while books are selected, so Select All and Delete take only the books that it shows', async ({ page }) => {
                const { frame, rows, row, deleted } = await openLorebooks(page);
                const field = await searchFor(frame, 'co');
                await expect(rows).toHaveText(['Codex', 'Compendium']);

                await row('Codex').click({ ...PRESS_AT, modifiers: ['ControlOrMeta'] });
                await expect(titleOf(frame)).toHaveText('1 selected');
                await expect(field).toBeHidden();
                await expect(rows).toHaveText(['Codex', 'Compendium']);
                await frame.getByRole('button', { name: 'Select All', exact: true }).click();
                await expect(titleOf(frame)).toHaveText('2 selected');

                await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(field).toHaveValue('co');
                await expect(field).toBeVisible();
                await expect(rows).toHaveText(['Codex', 'Compendium']);

                await row('Compendium').click({ ...PRESS_AT, modifiers: ['ControlOrMeta'] });
                await frame.getByRole('button', { name: 'Select All', exact: true }).click();
                await frame.locator('[data-action-id="delete"]').click();
                await expect(alertOf(page)).toContainText('Delete 2 lorebooks? This cannot be undone.');
                await alertOf(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(titleOf(frame)).toHaveCount(0);
                expect([...deleted].sort()).toEqual(['Codex', 'Compendium']);
                await expect(field).toHaveValue('co');
                await field.fill('');
                await expect(rows).toHaveText(['Atlas', 'Bestiary', 'Ephemera']);
            });

            test('a Delete that runs keeps the mode and the window: Cancel is insensitive, and Escape and the rows do nothing', async ({ page }) => {
                let answer;
                const held = new Promise(resolve => { answer = resolve; });
                const { frame, rows, row, deleted } = await openLorebooks(page, { onDelete: () => held });
                await row('Atlas').click({ ...PRESS_AT, modifiers: ['ControlOrMeta'] });
                await row('Codex').click({ ...PRESS_AT, modifiers: ['Shift'] });
                await frame.locator('[data-action-id="delete"]').click();
                await alertOf(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect.poll(() => deleted.length).toBe(1);

                // A narrow bar has an icon in place of the label, and the spinner takes the place of that icon.
                await expect(frame.locator('[data-action-id="delete"] .sb-selection-action__spinner')).toBeVisible();
                await expect(frame.locator('[data-action-id="delete"] .sb-selection-action__icon')).toBeHidden();
                await expect(frame.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
                await row('Ephemera').click(PRESS_AT);
                await row('Ephemera').focus();
                for (const key of ['Space', 'Enter', 'Escape', 'Escape']) await page.keyboard.press(key);
                await frame.getByRole('button', { name: 'Close', exact: true }).click();
                await expect(titleOf(frame)).toHaveText('3 selected');
                await expect(row('Ephemera').locator('.sb-selection-check')).not.toBeChecked();

                answer();
                await expect(rows).toHaveText(['Compendium', 'Ephemera']);
                await expect(titleOf(frame)).toHaveCount(0);
                expect(deleted).toEqual(['Atlas', 'Bestiary', 'Codex']);
                await frame.getByRole('button', { name: 'Close', exact: true }).click();
                await expect(frame).toHaveCount(0);
            });
        });
    }
});

/* ---------- Folders ---------- */

inEngines(() => {
    test.describe('the Folders window', () => {
        test.use({ viewport: VIEWPORTS[0] });

        test('a range under a search takes no folder that the search hides, and Delete leaves that folder alone', async ({ page }) => {
            const folders = ['Forest', 'Castle', 'Forest Path'].map((name, index) => ({ id: `qa-folder-${index}`, name, color: '', color2: '', expanded: true }));
            await bootApp(page, { writes: 'stubbed', settings: (settings) => {
                settings.power_user.sb_folders = { version: 1, migratedFromTags: true, characters: { folders, members: {} }, groups: { folders: [], members: {} } };
            } });
            await openPage(page, 'characters:characters');
            await page.evaluate(async () => {
                const { openFolderManager } = await import('./scripts/sillybunny-folder-manager.js');
                void openFolderManager('characters');
            });
            const frame = page.locator('.sb-dialog-host[open]:has(> .sb-folder-manager)');
            const rows = frame.locator('.sb-folder-manager__folder-row:not([hidden])');
            await expect(rows).toHaveCount(3);
            await searchFor(frame, 'forest');
            await expect(rows).toHaveCount(2);

            await rows.first().locator('.sb-folder-manager__dot').click({ modifiers: ['ControlOrMeta'] });
            await rows.last().locator('.sb-folder-manager__dot').click({ modifiers: ['Shift'] });
            await expect(titleOf(frame)).toHaveText('2 selected');
            await frame.locator('[data-action-id="delete"]').click();
            await alertOf(page).getByRole('button', { name: 'Delete', exact: true }).click();

            await expect(titleOf(frame)).toHaveCount(0);
            expect(await page.evaluate(async () => (await import('./scripts/sillybunny-folders.js')).getFolders('characters').map(folder => folder.name))).toEqual(['Castle']);
        });
    });
});

/* ---------- Chat History ---------- */

const DAY = 24 * 60 * 60 * 1000;
const chatName = number => `QA Window Chat ${String(number).padStart(2, '0')}`;

/** Opens Chat History over the open chat and twelve more that are half a day short of 15, 30 … 180 days old; the server searches by name. */
async function openChatHistory(page) {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    const openChat = await page.evaluate(() => String(window.SillyTavern.getContext().getCurrentChatId()).replace(/\.jsonl$/i, ''));
    const chats = [openChat, ...Array.from({ length: 12 }, (_, index) => chatName(index + 1))].map((name, index) => ({
        file_name: name, last_mes: Date.now() - (index ? (index * 15 - 0.5) * DAY : 0), chat_items: 1, message_count: 1, file_size: '1 KB', preview_message: `Preview ${index}`,
    }));
    await page.route('**/api/characters/chats', route => route.fulfill({ json: chats }));
    await page.route('**/api/chats/search', (route) => {
        const query = String(bodyOf(route.request()).query ?? '').toLowerCase();
        return route.fulfill({ json: chats.filter(chat => chat.file_name.toLowerCase().includes(query)) });
    });
    await page.route(/\/api\/chats\/(?:delete|export|save)$/, route => route.fulfill({ json: {} }));
    await page.evaluate(() => document.getElementById('option_select_chat').click());
    const frame = page.locator('.sb-dialog-host[data-tier="window"]:has(.sb-chat-history-dialog)');
    const rows = frame.locator('#select_chat_div .select_chat_block');
    await expect(rows).toHaveCount(chats.length);
    const choose = async (name) => {
        await frame.getByRole('button', { name: 'Menu', exact: true }).click();
        await page.getByRole('menuitem', { name, exact: true }).click();
    };
    return { frame, rows, choose, openRow: frame.locator('#select_chat_div .select_chat_block[highlight="true"]') };
}

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`Chat History at ${viewport.width}px`, () => {
            test.use({ viewport });

            test('a search stays in force while chats are selected, and Select All takes only the chats that it shows', async ({ page }) => {
                const { frame, rows, choose } = await openChatHistory(page);
                const field = await searchFor(frame, 'Chat 0');
                await expect(rows).toHaveCount(9);

                await choose('Select');
                await expect(field).toBeHidden();
                await frame.getByRole('button', { name: 'Select All', exact: true }).click();
                await expect(titleOf(frame)).toHaveText('9 selected');
                await expect(rows).toHaveCount(9);

                await frame.getByRole('button', { name: 'Cancel', exact: true }).click();
                await expect(field).toBeVisible();
                await expect(field).toHaveValue('Chat 0');
                await expect(rows).toHaveCount(9);
            });

            test('Select Older Than… takes only the chats that an active search shows', async ({ page }) => {
                const { frame, rows, choose } = await openChatHistory(page);
                await searchFor(frame, 'Chat 0');
                await expect(rows).toHaveCount(9);

                await choose('Select Older Than…');
                const rule = page.locator('.sb-chat-history-rule');
                await rule.getByRole('button', { name: '90', exact: true }).click();
                await rule.getByRole('button', { name: 'Select', exact: true }).click();

                // Chats 07 to 12 are past 90 days, and the search shows 01 to 09.
                await expect(titleOf(frame)).toHaveText('3 selected');
                await expect(frame.locator('.sb-selection-check:checked')).toHaveCount(3);
                // The list draws again some time after its query changes, so a check of the rows alone could come too early.
                await expect(page.locator('#select_chat_search')).toHaveValue('Chat 0');
                await expect(rows).toHaveCount(9);
            });
        });
    }

    test.describe('Chat History, the open chat', () => {
        test.use({ viewport: VIEWPORTS[0] });

        test('a modifier click or Ctrl+Space on it outside the mode starts nothing and keeps the window open', async ({ page }) => {
            const { frame, rows, openRow } = await openChatHistory(page);

            await openRow.click({ ...PRESS_AT, modifiers: ['ControlOrMeta'] });
            await openRow.focus();
            await openRow.click({ ...PRESS_AT, modifiers: ['Shift'] });
            await openRow.press('Control+Space');

            await expect(titleOf(frame)).toHaveCount(0);
            await expect(rows).toHaveCount(13);
        });
    });
});
