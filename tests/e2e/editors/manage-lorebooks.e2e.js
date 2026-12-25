import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * "Manage World Info": the last footer item of the book switcher opens the Worlds/Lorebooks window, where Ctrl+click and
 * Shift+click select books, one alert states the count, and each book is deleted with its own request.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const NAMES = ['Atlas', 'Bestiary', 'Codex', 'Dossier', 'Ephemera'];
const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];

const entry = (uid, comment) => ({
    uid, comment, key: [comment.toLowerCase()], keysecondary: [], content: `${comment} content`,
    constant: false, vectorized: false, selective: true, order: 100, position: 0, disable: false, displayIndex: uid,
});

/** The books the server holds, the names that `/api/worldinfo/delete` was asked for, and the books that it refuses to delete. */
let books;
let deleteRequests;
let refused;

test.beforeEach(async ({ page }) => {
    books = new Map(NAMES.map(name => [name, { entries: { 0: entry(0, `${name} entry`) } }]));
    deleteRequests = [];
    refused = new Set();
    await page.route('**/api/worldinfo/**', route => {
        const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
        const buffer = route.request().postDataBuffer();
        const payload = buffer ? JSON.parse((route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString()) : {};
        if (endpoint === 'get') return route.fulfill({ status: books.has(payload.name) ? 200 : 404, json: books.get(payload.name) ?? {} });
        if (endpoint === 'list') return route.fulfill({ json: [...books].map(([name, data]) => ({ name, ...data })) });
        if (endpoint === 'delete') {
            deleteRequests.push(payload.name);
            if (refused.has(payload.name)) return route.fulfill({ status: 500, body: 'refused' });
            books.delete(payload.name);
            return route.fulfill({ json: { ok: true } });
        }
        if (endpoint === 'edit') {
            books.set(payload.name, payload.data);
            return route.fulfill({ json: { ok: true, name: payload.name } });
        }
        return route.abort();
    });
    await page.route('**/api/settings/save', route => {
        const request = route.request();
        const body = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
        return route.fulfill({ json: { result: 'ok', version: JSON.parse(body.toString())._version + 1 } });
    });
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings: (_settings, answer) => { answer.world_names = [...books.keys()]; },
    });
});

const rows = page => page.locator('.sb-manage-row');
const row = (page, name) => page.locator('.sb-manage-row', { hasText: name }).first();
const alert = page => page.locator('dialog.popup.sb-popup-destructive-confirm:visible');
/** A press away from the controls at the ends of a row. */
const pressAt = { position: { x: 200, y: 10 } };

async function openManage(page, { preload = true } = {}) {
    await openPage(page, 'characters:world-info');
    // The window and its adapter load on first use, one module after another. Cold pages on one server take longer than an
    // expectation waits for that chain, and the loading is not what these tests check, so it is done first.
    if (preload) await page.evaluate(async () => {
        await import('./scripts/sillybunny-manage/manage-window.js');
        await import('./scripts/sillybunny-manage/adapters/lorebooks.js');
        await import('./scripts/sillybunny-manage/run-action.js');
        await import('./scripts/sillybunny-manage/adapters/index.js');
    });
    await page.locator('#WorldInfo .sb-wi-book-switcher').click();
    const items = page.locator('.sb-picker__footer-item:visible');
    await expect(items.last()).toHaveText('Manage World Info');
    await items.last().click();
    await expect(rows(page)).toHaveCount(NAMES.length);
}

inEngines(() => {
    for (const viewport of VIEWPORTS) {
        test.describe(`${viewport.width}px`, () => {
            test.beforeEach(async ({ page }) => {
                await page.setViewportSize(viewport);
            });

            test('the footer item opens the window, which lists every book under the title Worlds/Lorebooks', async ({ page }) => {
                await openManage(page);
                await expect(page.locator('.sb-dialog-host[open] .sb-dialog__title')).toHaveText('Worlds/Lorebooks');
                await expect(rows(page)).toHaveText(NAMES);
                await expect(page.locator('.sb-picker:visible, .sb-picker-sheet:visible')).toHaveCount(0);
            });

            test('the first Shift+click takes the range from the current book on a cold page', async ({ page }) => {
                await openManage(page, { preload: false });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('4 selected');
            });

            test('Ctrl+click and Shift+click take three of five, Cancel sends no request, and Delete sends one for each', async ({ page }) => {
                await openManage(page);
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('3 selected');

                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 3 lorebooks? This cannot be undone.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(deleteRequests).toEqual([]);
                await expect(rows(page)).toHaveCount(NAMES.length);

                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Atlas', 'Ephemera']);
                expect([...deleteRequests].sort()).toEqual(['Bestiary', 'Codex', 'Dossier']);
            });

            test('a book that the server refuses stays selected, and the others go', async ({ page }) => {
                refused.add('Codex');
                await openManage(page);
                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await page.locator('[data-action-id="delete"]').click();
                await alert(page).getByRole('button', { name: 'Delete', exact: true }).click();
                await expect(rows(page)).toHaveText(['Atlas', 'Codex', 'Ephemera']);
                await expect(page.locator('.sb-dialog__selection-title')).toHaveText('1 selected');
            });

            test('a cleared anchor clears its click and keyboard ranges without changing other items', async ({ page }) => {
                await openManage(page);
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await page.locator('.sb-dialog__selection-select-all').click();
                await row(page, 'Codex').click(pressAt);
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                const checked = () => rows(page).evaluateAll(nodes => nodes.flatMap((node, index) => node.querySelector('.sb-selection-check:checked') ? [index] : []));
                expect(await checked()).toEqual([0, 1, 4]);

                await row(page, 'Codex').click(pressAt);
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                expect(await checked()).toEqual([0, 1, 2, 3, 4]);

                await row(page, 'Codex').click(pressAt);
                await row(page, 'Codex').focus();
                await page.keyboard.press('Shift+ArrowDown');
                expect(await checked()).toEqual([0, 1, 4]);
            });

            test('the alert says how many of the books characters, personas or the open chat link to, and names none', async ({ page }) => {
                await page.evaluate(async () => {
                    const { power_user } = await import('./scripts/power-user.js');
                    power_user.personas = { ...power_user.personas, 'manage-e2e.png': 'Manage E2E' };
                    power_user.persona_descriptions = { ...power_user.persona_descriptions, 'manage-e2e.png': { lorebook: 'Codex' } };
                });
                await openManage(page);

                await row(page, 'Codex').locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this lorebook? This cannot be undone. It is linked to a character, persona or chat.');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();

                await row(page, 'Atlas').locator('.sb-manage-row__remove').click();
                await expect(alert(page)).toContainText('Delete this lorebook? This cannot be undone.');
                await expect(alert(page)).not.toContainText('linked');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();

                await row(page, 'Bestiary').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Dossier').click({ ...pressAt, modifiers: ['Shift'] });
                await page.locator('[data-action-id="delete"]').click();
                await expect(alert(page)).toContainText('Delete 3 lorebooks? This cannot be undone. 1 of them is linked to a character, persona or chat.');
                await expect(alert(page)).not.toContainText('Codex');
                await alert(page).getByRole('button', { name: 'Cancel', exact: true }).click();
                expect(deleteRequests).toEqual([]);
            });

            test('New in the header menu adds the new book to the list, and the window stays', async ({ page }) => {
                await openManage(page);
                await page.locator('.sb-dialog-host[open]').getByRole('button', { name: 'Worlds/Lorebooks', exact: true }).click();
                await page.getByRole('menuitem', { name: 'New', exact: true }).click();
                await page.locator('dialog.popup:visible .popup-input').fill('Fable');
                await page.locator('dialog.popup:visible .popup-button-ok').click();
                await expect(rows(page)).toHaveText([...NAMES, 'Fable']);
                await expect(page.locator('#WorldInfo .sb-wi-book-name')).toHaveText('Fable');
            });

            test('pressing a row opens that book in the editor and closes the window', async ({ page }) => {
                await openManage(page);
                await row(page, 'Codex').click(pressAt);
                await expect(page.locator('.sb-dialog-host[open]')).toHaveCount(0);
                await expect(page.locator('#WorldInfo .sb-wi-book-name')).toHaveText('Codex');
            });

            test('Export of one book downloads its file, and of several one ZIP', async ({ page }) => {
                await openManage(page);
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                const single = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                expect((await single).suggestedFilename()).toBe('Atlas.json');

                // A finished action ends the mode, so the next two books are taken again.
                await row(page, 'Atlas').click({ ...pressAt, modifiers: ['ControlOrMeta'] });
                await row(page, 'Codex').click(pressAt);
                const several = page.waitForEvent('download');
                await page.locator('[data-action-id="export"]').click();
                expect((await several).suggestedFilename()).toBe('Lorebooks.zip');
            });
        });
    }
});
