import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { bootWithChatFiles, createCharacter, deleteNamed, openCharacter } from '../../support/helpers/chat-copies.js';
import { toastWithText } from '../../support/helpers/toasts.js';
import { createGate } from '../../support/helpers/two-chats.js';

// A file of the Data Bank is in a list and on the server. These specs save both for real, and fail or hold one request at a time.

const UPLOAD = '**/api/files/upload';

let prefix = '';
/** The files that the test has put on the server. @type {string[]} */
let uploaded = [];

/** Sends a request of the page to the server. */
const post = (page, url, body) => page.evaluate(async ({ url, body }) => {
    const { getRequestHeaders } = await import('/script.js');
    const response = await fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    return response.headers.get('content-type')?.includes('json') ? response.json() : null;
}, { url, body });

const runCommand = (page, command) => page.evaluate(async text => (await SillyTavern.getContext().executeSlashCommandsWithOptions(text)).pipe, command);

/** The names and the texts of the files that the saved chat of a character lists. */
async function readSavedList(page, avatar) {
    const { chat, name } = await page.evaluate(avatar => SillyTavern.getContext().characters.find(character => character.avatar === avatar), avatar);
    const [header] = await post(page, '/api/chats/get', { avatar_url: avatar, ch_name: name, file_name: chat });
    return page.evaluate(async list => Promise.all(list.map(async ({ name, url }) => [name, await (await fetch(url, { cache: 'no-store' })).text()])), header.chat_metadata.attachments ?? []);
}

async function start(page) {
    page.on('response', async (response) => {
        if (response.url().endsWith('/api/files/upload') && response.ok()) uploaded.push((await response.json()).path);
    });
    await bootWithChatFiles(page, { user: 'QA Keeper', reply: 'The reply.' });
    const avatars = [await createCharacter(page, `${prefix} A`), await createCharacter(page, `${prefix} B`)];
    await openCharacter(page, avatars[1]);
    await openCharacter(page, avatars[0]);
    return avatars;
}

inEngines(() => {
    test.beforeEach(() => {
        prefix = `QA Files ${Date.now()}`;
        uploaded = [];
    });

    test.afterEach(async ({ page }) => {
        for (const path of uploaded) await post(page, '/api/files/delete', { path });
        await deleteNamed(page, prefix);
    });

    for (const [name, fail] of Object.entries({
        'the server refuses the new text': route => route.fulfill({ status: 500, body: 'Disk error' }),
        'the new text never reaches the server': route => route.abort(),
    })) {
        test(`a file keeps its text when ${name}`, async ({ page }) => {
            const [first] = await start(page);
            await runCommand(page, '/db-add source=chat name=plan.txt The old plan');
            await expect.poll(() => readSavedList(page, first)).toEqual([['plan.txt', 'The old plan']]);
            await page.route(UPLOAD, fail);

            await page.evaluate(() => document.getElementById('manageAttachments').click());
            const row = page.locator('.chatAttachmentsList .attachmentListItem');
            await expect(row).toContainText('plan.txt');
            await row.locator('.editAttachmentButton').evaluate(button => button.click());
            await page.locator('#notepadFileContent').fill('The new plan');
            await page.locator('dialog[open]:not([closing])').last().getByRole('button', { name: 'Save' }).click();

            await expect(toastWithText(page, 'Could not upload file')).toHaveCount(1);
            await expect(row).toContainText('plan.txt');
            expect(await readSavedList(page, first)).toEqual([['plan.txt', 'The old plan']]);
            await expect(page.locator('#notepadFileContent'), 'the notepad keeps what the user wrote').toHaveValue('The new plan');

            await page.unroute(UPLOAD);
            await page.locator('dialog[open]:not([closing])').last().getByRole('button', { name: 'Save' }).click();
            await expect(page.locator('#notepadFileContent')).toHaveCount(0);
            await expect.poll(() => readSavedList(page, first)).toEqual([['plan.txt', 'The new plan']]);
            await expect(row).toHaveCount(1);
        });
    }

    test('a file that is deleted from a character is deleted from the saved settings', async ({ page }) => {
        const [first] = await start(page);
        await runCommand(page, '/db-add source=character name=plan.txt The plan');
        const listed = [];
        page.on('request', (request) => {
            if (!request.url().endsWith('/api/settings/save')) return;
            const body = request.postDataBuffer();
            const settings = JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
            listed.push((settings.extension_settings.character_attachments[first] ?? []).map(({ name }) => name));
        });
        await page.evaluate(async () => { await (await import('/script.js')).saveSettings(); });
        await expect.poll(() => listed.at(-1)).toEqual(['plan.txt']);

        await runCommand(page, '/db-delete source=character plan.txt');

        await expect.poll(() => listed.at(-1)).toEqual([]);
    });

    test('an upload goes to the chat that it was meant for, and that chat can be saved afterwards', async ({ page }) => {
        const [first, second] = await start(page);
        const answer = createGate();
        await page.route(UPLOAD, async (route) => {
            await answer.wait;
            await route.fallback();
        });
        const waiting = page.waitForRequest(UPLOAD);
        const added = runCommand(page, '/db-add source=chat name=plan.txt The plan');
        await waiting;

        await openCharacter(page, second);
        answer.open();

        expect(await added).toMatch(/^\/user\/files\//);
        expect(await readSavedList(page, first)).toEqual([['plan.txt', 'The plan']]);
        expect(JSON.parse(await runCommand(page, '/db-list source=chat'))).toEqual([]);
        await openCharacter(page, first);
        expect(JSON.parse(await runCommand(page, '/db-list source=chat field=name'))).toEqual(['plan.txt']);
        expect(await page.evaluate(async () => (await import('/script.js')).saveChatConditional())).toBe(true);
        await expect(page.locator('dialog[open]')).toHaveCount(0);
    });
});
