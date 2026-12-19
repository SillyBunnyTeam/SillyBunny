import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { inEngines } from '../../support/engines.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { dismissOpenDialogIfPresent, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';

/*
 * What the user has not sent or saved in Roleplay is kept in sessionStorage (sillybunny-roleplay-drafts.js), so a reload of the
 * tab gives it back: the text of the composer, and the text of an inline message edit. Each test starts a new chat, types, reloads
 * the page the way a discarded tab or a server restart ends, and opens the same chat again.
 *
 * The chat has to exist on the server for a reload to open it again, so the saves of the sample character's chats reach the
 * server, and the chats that a test made are deleted when it ends. The saves of any other character stay in the page.
 * The engines run it because the draft is written on `pagehide`, which each of them fires in its own order.
 */

const AVATAR = 'default_Seraphina.png';
const COMPOSER = '#send_textarea';
const EDIT = '#curEditTextarea';
const DRAFT = 'A sentence that is not sent yet';
const EDITED = 'An edit that is not saved yet';
const UPSTREAM_TEXT = 'The text that upstream kept';

const SIZES = [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
];

/** The chat files that the saves of this worker's test reached the server with. A worker runs one test at a time. */
const savedChats = new Set();

async function routeChatSaves(page) {
    await page.route(/\/api\/chats\/save$/, async (route) => {
        const request = route.request();
        const buffer = request.postDataBuffer();
        const body = JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString());
        if (body.avatar_url !== AVATAR) {
            return route.fulfill({ json: {} });
        }
        savedChats.add(String(body.file_name).replace(/\.jsonl$/, ''));
        // `fetch()` sends the save to the server, where `fallback()` would hand it to the stub of `bootApp()`.
        const saved = await fetchBodyOrSkip(route, response => response.body());
        if (!saved) return undefined;
        return route.fulfill({ response: saved.response, body: saved.body });
    });
}

async function deleteSavedChats(page) {
    const { request } = page.context();
    const { token } = await (await request.get('/csrf-token')).json();
    for (const chatfile of savedChats) {
        await request.post('/api/chats/delete', { headers: { 'X-CSRF-Token': token }, data: { chatfile: `${chatfile}.jsonl`, avatar_url: AVATAR } });
    }
    savedChats.clear();
}

/**
 * Opens a chat of a character of the sample set.
 * @param {import('@playwright/test').Page} page
 * @param {'first' | 'other'} [which] The character with Seraphina in the name, or the first other one.
 */
async function openCharacter(page, which = 'first') {
    await page.evaluate(async (wanted) => {
        const context = window.SillyTavern.getContext();
        if (!context.characters.length) {
            await context.getCharacters();
        }
        const id = context.characters.findIndex(character => /Seraphina/.test(character?.name ?? '') === (wanted === 'first'));
        await context.selectCharacterById(id, { switchMenu: false });
    }, which);
    await dismissOpenDialogIfPresent(page, { waitMs: 0 });
    await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
}

const currentChatId = page => page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());

/**
 * Boots the app, and opens a new chat of the sample character. Returns the id of that chat.
 *
 * Upstream's "Restore User Input" saves the box in `localStorage` a moment after the last key and fills it when the page starts,
 * and a browser may restore a textarea by itself on a reload. Both can bring back a text that the test emptied or sent, and both
 * hide whether the draft did its work. So the page never writes the key of upstream's text, and the box is not restored by the
 * browser (see `reopenChat()`). `upstream: true` leaves the key alone, for the test of the two together.
 */
async function startOnChat(page, { upstream = false, ...bootOptions } = {}) {
    await routeChatSaves(page);
    if (!upstream) {
        await page.addInitScript(() => {
            const setItem = Storage.prototype.setItem;
            Storage.prototype.setItem = function (key, value) {
                return String(key).endsWith('_userInput') ? undefined : setItem.call(this, key, value);
            };
        });
    }
    await bootApp(page, { writes: 'stubbed', ...bootOptions });
    await dismissOpenDialogIfPresent(page);
    await selectSampleCharacter(page);
    await dismissOpenDialogIfPresent(page, { waitMs: 0 });
    await page.evaluate(async () => (await import('/script.js')).doNewChat());
    await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
    return currentChatId(page);
}

/**
 * A reload, and the chat with that id opened again, through the same call that the chat list makes. `upstreamText` is what
 * upstream's own saved text holds at the reload.
 */
async function reopenChat(page, chatId, { upstreamText = null } = {}) {
    await page.evaluate(async (text) => {
        document.getElementById('send_textarea').setAttribute('autocomplete', 'off');
        if (text !== null) {
            const { getCurrentUserHandle } = await import('/scripts/user.js');
            localStorage.setItem(`${getCurrentUserHandle()}_userInput`, text);
        }
    }, upstreamText);
    await reloadApp(page);
    await dismissOpenDialogIfPresent(page, { waitMs: 0 });
    // Not selectSampleCharacter(): it waits for the composer, which a phone hides while a restored edit is open.
    await openCharacter(page);
    await page.evaluate(async name => (await import('/script.js')).openCharacterChat(name), chatId);
    await expect(page.locator('#chat .mes[mesid="0"]')).toBeVisible();
    expect(await currentChatId(page)).toBe(chatId);
}

const storedDrafts = page => page.evaluate(() => JSON.parse(sessionStorage.getItem('sb_roleplay_drafts'))?.entries ?? []);

/**
 * The text that upstream keeps, after the delay of its save: a timer with the same delay that starts now ends after a save that
 * is already waiting.
 */
const readUpstreamText = page => page.evaluate(async () => {
    const { debounce_timeout } = await import('/scripts/constants.js');
    const { getCurrentUserHandle } = await import('/scripts/user.js');
    await new Promise(resolve => setTimeout(resolve, debounce_timeout.standard));
    return localStorage.getItem(`${getCurrentUserHandle()}_userInput`);
});

/** Waits for the write that a typing pause makes, which is the only one that a killed renderer leaves behind. */
const waitForStoredDraft = page => expect.poll(async () => (await storedDrafts(page)).length, { timeout: 15_000 }).toBe(1);

async function startEdit(page) {
    await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
    await expect(page.locator(EDIT)).toBeVisible();
}

inEngines(() => {
    // A test boots the app, reloads it and opens the chat again, so it takes longer than the default of 30 seconds when the machine is busy.
    test.describe.configure({ timeout: 90_000 });

    for (const { name, use } of SIZES) {
        test.describe(`Roleplay drafts, ${name}`, () => {
            test.use(use);

            test.afterEach(({ page }) => deleteSavedChats(page));

            test.describe('the composer', () => {
                test('has its text back when the same chat opens after a reload', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await page.locator(COMPOSER).fill(DRAFT);
                    await waitForStoredDraft(page);

                    await reopenChat(page, chatId);

                    await expect(page.locator(COMPOSER)).toHaveValue(DRAFT);
                });

                test('is written when the page goes away before the typing pause ends', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await page.locator(COMPOSER).fill(DRAFT);
                    // The module loads on the first key; a reload before that would have nothing to write it.
                    await page.evaluate(() => import('/scripts/sillybunny-roleplay-drafts.js'));

                    await reopenChat(page, chatId);

                    await expect(page.locator(COMPOSER)).toHaveValue(DRAFT);
                });

                test('stays with its chat: another chat has an empty box, and the draft is back when its own chat opens again', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await page.locator(COMPOSER).fill(DRAFT);
                    await waitForStoredDraft(page);
                    // Code that empties the box without an input event, which is what makes the other chat's box empty.
                    await page.evaluate(() => { document.getElementById('send_textarea').value = ''; });

                    await openCharacter(page, 'other');
                    await expect(page.locator(COMPOSER)).toHaveValue('');

                    await openCharacter(page);
                    expect(await currentChatId(page)).toBe(chatId);
                    await expect(page.locator(COMPOSER)).toHaveValue(DRAFT);
                });

                test('is gone when the box is emptied: the chat opens with an empty box after a reload', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await page.locator(COMPOSER).fill(DRAFT);
                    await waitForStoredDraft(page);
                    await page.locator(COMPOSER).fill('');
                    await expect.poll(() => storedDrafts(page)).toEqual([]);

                    await reopenChat(page, chatId);

                    await expect(page.locator(COMPOSER)).toHaveValue('');
                });

                test('is gone when its message is sent', async ({ page }) => {
                    // The reply is not the subject: the stub fails the request, and the message stays in the chat.
                    await page.route('**/api/backends/**', route => route.fulfill({ status: 500, json: { error: true } }));
                    const chatId = await startOnChat(page);
                    await page.evaluate(async () => (await import('/script.js')).setOnlineStatus('Valid'));
                    await page.locator(COMPOSER).fill(DRAFT);
                    await waitForStoredDraft(page);

                    await page.locator(COMPOSER).press('Enter');
                    await expect.poll(() => page.evaluate(text => window.SillyTavern.getContext().chat.some(message => message.is_user && message.mes === text), DRAFT)).toBe(true);
                    await expect.poll(() => storedDrafts(page)).toEqual([]);

                    await reopenChat(page, chatId);

                    await expect(page.locator(COMPOSER)).toHaveValue('');
                });

                test('fills only an empty box: the text that upstream restored stays, and the chat has its own draft the next time', async ({ page }) => {
                    const chatId = await startOnChat(page, { upstream: true });
                    await page.locator(COMPOSER).fill(DRAFT);
                    await waitForStoredDraft(page);

                    await reopenChat(page, chatId, { upstreamText: UPSTREAM_TEXT });
                    await expect(page.locator(COMPOSER)).toHaveValue(UPSTREAM_TEXT);

                    // Another tab sent its message, which empties the text that upstream keeps for the account.
                    await reopenChat(page, chatId, { upstreamText: '' });
                    await expect(page.locator(COMPOSER)).toHaveValue(DRAFT);
                    expect(await readUpstreamText(page)).toBe('');
                });

                test('is left alone when Restore User Input is off: the page keeps nothing of the box', async ({ page }) => {
                    await startOnChat(page, { settings: (settings) => { settings.power_user = { ...settings.power_user, restore_user_input: false }; } });
                    await page.locator(COMPOSER).fill(DRAFT);

                    // The page goes away: it writes what it keeps. Starting the module here is the same as the first key waking it, and
                    // makes sure that it has read the box.
                    await page.evaluate(async () => {
                        (await import('/scripts/sillybunny-roleplay-drafts.js')).startRoleplayDrafts();
                        window.dispatchEvent(new Event('pagehide'));
                    });

                    expect(await storedDrafts(page)).toEqual([]);
                });
            });

            test.describe('an inline message edit', () => {
                test('is open again with its text when the same chat opens after a reload, and takes no focus', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await startEdit(page);
                    await page.locator(EDIT).fill(EDITED);
                    await waitForStoredDraft(page);

                    await reopenChat(page, chatId);

                    await expect(page.locator(`#chat .mes[mesid="0"] ${EDIT}`)).toHaveValue(EDITED);
                    await expect(page.locator(EDIT)).not.toBeFocused();
                    await expect(page.locator('#chat .mes[mesid="0"] .mes_edit_done')).toBeVisible();
                });

                test('goes with Cancel: the restored edit closes, and the chat opens with no edit after another reload', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await startEdit(page);
                    await page.locator(EDIT).fill(EDITED);
                    await waitForStoredDraft(page);
                    await reopenChat(page, chatId);
                    await expect(page.locator(EDIT)).toHaveValue(EDITED);

                    await page.locator('#chat .mes[mesid="0"] .mes_edit_cancel').click();
                    await expect(page.locator(EDIT)).toHaveCount(0);
                    await expect.poll(() => storedDrafts(page)).toEqual([]);

                    await reopenChat(page, chatId);

                    await expect(page.locator(EDIT)).toHaveCount(0);
                });

                test('goes with Save: the message keeps the saved text, and the chat opens with no edit after a reload', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await startEdit(page);
                    await page.locator(EDIT).fill(EDITED);
                    await waitForStoredDraft(page);

                    await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
                    await expect(page.locator(EDIT)).toHaveCount(0);
                    await expect.poll(() => storedDrafts(page)).toEqual([]);

                    await reopenChat(page, chatId);

                    await expect(page.locator(EDIT)).toHaveCount(0);
                    await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText(EDITED);
                });

                test('is dropped when the message changed underneath it', async ({ page }) => {
                    const chatId = await startOnChat(page);
                    await startEdit(page);
                    await page.locator(EDIT).fill(EDITED);
                    await waitForStoredDraft(page);
                    await page.evaluate(() => {
                        const stored = JSON.parse(sessionStorage.getItem('sb_roleplay_drafts'));
                        stored.entries.find(entry => entry.kind === 'edit').base = 'changed';
                        sessionStorage.setItem('sb_roleplay_drafts', JSON.stringify(stored));
                    });

                    await reopenChat(page, chatId);

                    await expect(page.locator(EDIT)).toHaveCount(0);
                    await expect.poll(() => storedDrafts(page)).toEqual([]);
                });
            });
        });
    }

    // A desktop chat load focuses the composer by itself, so only a phone shows whether a restore takes the focus.
    test.describe('Roleplay drafts, phone: the focus', () => {
        test.use(SIZES[1].use);

        test.afterEach(({ page }) => deleteSavedChats(page));

        test('a restored composer text takes no focus, so the keyboard stays closed', async ({ page }) => {
            const chatId = await startOnChat(page);
            await page.locator(COMPOSER).fill(DRAFT);
            await waitForStoredDraft(page);

            await reopenChat(page, chatId);

            await expect(page.locator(COMPOSER)).toHaveValue(DRAFT);
            await expect(page.locator(COMPOSER)).not.toBeFocused();
        });
    });
});
