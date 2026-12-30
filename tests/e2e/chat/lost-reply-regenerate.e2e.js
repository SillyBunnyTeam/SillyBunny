import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { GatedModel } from '../../support/helpers/gated-model.js';
import { openChat, readChat, readTexts, removeChats, reply, startWithRealChats, user, writeChat } from '../../support/helpers/real-chats.js';
import { openPage } from '../../support/app/open.js';

/*
 * Regenerate on the message of a reply that a server restart lost. The press runs the app's own generation against a fake model,
 * and every case reads the chat file afterwards, because what the press must not do is take something out of it.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

const COMPOSER = '#send_textarea';
const STARTED = '2026-12-29T10:00:00.000Z';
/** A reply that a save during its stream has put on disk. */
const unfinished = (mes, options) => reply(mes, { ...options, server_generation_placeholder: STARTED });
const notice = page => page.locator('.toast', { hasText: /Reply in “.+” was lost/ });
const button = page => notice(page).locator('button', { hasText: 'Regenerate' });
const regenerate = page => button(page).click();
/** The press on a message that waits behind another one, or that is in the closed list. */
const regenerateLater = page => button(page).dispatchEvent('click');

/** @type {GatedModel} */
let model;
/** What the server says of the chats, by their file. @type {Map<string, object[]>} */
let pending;

test.beforeEach(async () => {
    pending = new Map();
    model = new GatedModel();
    await model.start();
});

test.afterEach(async ({ page }) => {
    await removeChats(page);
    await model.stop();
});

async function start(page) {
    const characters = await startWithRealChats(page, model);
    await page.route('**/api/resumable-generations/events**', (route) => {
        const items = pending.get(new URL(route.request().url()).searchParams.get('file')) ?? [];
        return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: `data: ${JSON.stringify({ pending: items })}\n\n` });
    });
    return characters;
}

/** Writes a chat file. `lost` describes the reply that a restart took from it. */
async function seedChat(page, owner, messages, lost) {
    const { file, identities } = await writeChat(page, owner, messages);
    if (lost) {
        const { index } = lost;
        pending.set(file, [{ id: `lost-${file}`, state: 'lost', reason: 'server-restart', page: 'another page', started: STARTED, anchor: identities[index - 1] ?? null, target: identities[index] ?? null, member: null, round: [], ...lost }]);
    }
    return file;
}

test('a lost reply after another reply is written after it, and the message box keeps its draft', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('An answer that has to stay')], { kind: 'append', index: 2 });
    await openChat(page, seraphina, file);
    await page.locator(COMPOSER).fill('Half a thought');

    await regenerate(page);
    await model.waitForRequests(1);
    model.answer(0, 'The new answer');

    await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'An answer that has to stay', 'The new answer']);
    await expect(page.locator(COMPOSER)).toHaveValue('Half a thought');
    await expect(notice(page)).toHaveCount(0);
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0].text).not.toContain('Half a thought');
});

test('an unfinished reply on disk makes room for the new one, and nothing else does', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept'), user('Go on'), unfinished('The unfin')], { kind: 'append', index: 3 });
    await openChat(page, seraphina, file);

    await regenerate(page);
    await model.waitForRequests(1);
    model.answer(0, 'The new answer');

    await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'Kept', 'Go on', 'The new answer']);
});

test('a lost Continue goes on with its message, and neither sends nor runs what is in the message box', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Once upon')], { kind: 'continue', index: 1 });
    await openChat(page, seraphina, file);
    await page.locator(COMPOSER).fill('/cut 0');

    await regenerate(page);
    await model.waitForRequests(1);
    model.answer(0, 'a time');

    await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'Once upon a time']);
    await expect(page.locator(COMPOSER)).toHaveValue('/cut 0');
});

test('a lost swipe is added to the swipes of its message', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('First')], { kind: 'swipe', index: 1 });
    await openChat(page, seraphina, file);

    await regenerate(page);
    await model.waitForRequests(1);
    model.answer(0, 'Second');

    await expect.poll(async () => (await readChat(page, seraphina, file)).at(-1).swipes).toEqual(['First', 'Second']);
    expect(await readTexts(page, seraphina, file)).toEqual(['Hi', 'Second']);
});

test('a lost reply of a group goes on with its round, and the replies before it stay', async ({ page }) => {
    const [first, second, third] = await start(page);
    const group = `qa-group-${randomUUID().slice(0, 8)}`;
    const said = { name: first.name, gen_id: 7, original_avatar: first.avatar };
    const file = await seedChat(page, { group }, [user('Hi all'), reply('The first said this', said), unfinished('The sec', { ...said, name: second.name })], { kind: 'append', index: 2, member: second.avatar, round: [third.avatar] });
    await page.evaluate(async ({ group, file, members }) => {
        const { groups, openGroupById } = await import('/scripts/group-chats.js');
        groups.push({ id: group, name: 'The Crew', members, disabled_members: [], chats: [file], chat_id: file, activation_strategy: 0, generation_mode: 0, allow_self_responses: false });
        await openGroupById(group, { switchMenu: false });
    }, { group, file, members: [first.avatar, second.avatar, third.avatar] });
    await page.locator(COMPOSER).fill('Half a thought');

    await regenerate(page);
    await model.waitForRequests(1);
    model.answer(0, 'The second, again');
    await model.waitForRequests(2);
    model.answer(1, 'The third');

    await expect.poll(() => readChat(page, { group }, file).then(messages => messages.map(({ name, mes }) => [name, mes]))).toEqual([
        ['Test User', 'Hi all'], [first.name, 'The first said this'], [second.name, 'The second, again'], [third.name, 'The third'],
    ]);
    await expect(page.locator(COMPOSER)).toHaveValue('Half a thought');
});

test('pressed in another chat, it opens its own chat and leaves the other one and its draft as they were', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept')], { kind: 'append', index: 2 });
    const other = await seedChat(page, seraphina, [user('Hey'), reply('The other chat')]);
    await openChat(page, seraphina, file);
    await expect(notice(page)).toHaveCount(1);
    await openChat(page, seraphina, other);
    await page.locator(COMPOSER).fill('For the other chat only');

    await regenerateLater(page);
    await model.waitForRequests(1);
    model.answer(0, 'The new answer');

    await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'Kept', 'The new answer']);
    expect(await readTexts(page, seraphina, other)).toEqual(['Hey', 'The other chat']);
    expect(model.requests[0].text).not.toContain('For the other chat only');
    await openChat(page, seraphina, other);
    await expect(page.locator(COMPOSER)).toHaveValue('For the other chat only');
});

test('it asks before it leaves an editor with changes, and a user who stays loses nothing', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept')], { kind: 'append', index: 2 });
    const other = await seedChat(page, seraphina, [user('Hey')]);
    await openChat(page, seraphina, file);
    await expect(notice(page)).toHaveCount(1);
    await openChat(page, seraphina, other);
    await openPage(page, 'characters:editor');
    const description = page.locator('#description_textarea');
    await description.fill('Words that are not saved yet');

    await regenerateLater(page);
    const question = page.locator('dialog[open]').last();
    await question.getByRole('button', { name: 'Cancel' }).click();

    await expect(description).toBeVisible();
    await expect(description).toHaveValue('Words that are not saved yet');
    await expect(notice(page)).toHaveCount(1);
    expect(await page.evaluate(async () => (await import('/script.js')).getCurrentChatId())).toBe(other);
    expect(model.requests).toHaveLength(0);
});

test('it asks before it leaves a temporary chat, and a user who stays keeps it', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept')], { kind: 'append', index: 2 });
    await openChat(page, seraphina, file);
    await expect(notice(page)).toHaveCount(1);
    await page.evaluate(async () => {
        const script = await import('/script.js');
        await script.selectCharacterById(script.this_chid, { switchMenu: false, temporary: true });
        await window.SillyTavern.getContext().executeSlashCommandsWithOptions('/send Only in this chat');
    });

    await regenerateLater(page);
    await page.locator('dialog[open]').last().getByRole('button', { name: 'Cancel' }).click();

    await expect(page.locator('#chat .mes_text').last()).toHaveText('Only in this chat');
    await expect(notice(page)).toHaveCount(1);
    expect(model.requests).toHaveLength(0);
});

test.describe('after a reload, when only the notification centre knows of it', () => {
    /** The server tells of a lost reply once, and forgets it as soon as a page has shown it. */
    async function reload(page) {
        await expect(notice(page)).toHaveCount(1);
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        pending.clear();
        await start(page);
        await expect(notice(page)).toHaveCount(0);
        await page.locator('#sb-topbar-title').click();
        await expect(notice(page)).toBeVisible();
    }

    test('it opens its chat, and writes the reply there', async ({ page }) => {
        const [seraphina] = await start(page);
        const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept'), user('Go on'), unfinished('The unfin')], { kind: 'append', index: 3 });
        const other = await seedChat(page, seraphina, [user('Hey'), reply('The other chat')]);
        await openChat(page, seraphina, file);
        await expect(notice(page)).toHaveCount(1);
        await openChat(page, seraphina, other);
        await reload(page);

        await regenerate(page);
        await model.waitForRequests(1);
        model.answer(0, 'The new answer');
        await expect.poll(() => readTexts(page, seraphina, file)).toEqual(['Hi', 'Kept', 'Go on', 'The new answer']);
        expect(await readTexts(page, seraphina, other)).toEqual(['Hey', 'The other chat']);
        await expect(notice(page)).toHaveCount(0);
        expect(model.requests).toHaveLength(1);
    });

    test('it goes as soon as its chat has moved on, and asks for nothing', async ({ page }) => {
        const [seraphina] = await start(page);
        const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept')], { kind: 'append', index: 2 });
        await openChat(page, seraphina, file);
        await reload(page);
        await page.locator('#sb-topbar-title').click();
        await openChat(page, seraphina, file);
        await expect(notice(page)).toHaveCount(1);
        await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/send Something else'));
        await expect(notice(page)).toHaveCount(0);
        expect(model.requests).toHaveLength(0);
    });
});

test('it goes once the user has edited the message that it would go on with', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Once upon')], { kind: 'continue', index: 1 });
    await openChat(page, seraphina, file);
    await expect(notice(page)).toHaveCount(1);

    const last = page.locator('#chat .mes').last();
    await last.hover();
    await last.locator('.mes_edit').click();
    await page.locator('#curEditTextarea').fill('My own words');
    await last.locator('.mes_edit_done').click();

    await expect(notice(page)).toHaveCount(0);
});

test('it goes with its chat, and not with a chat of the same name', async ({ page }) => {
    const [seraphina] = await start(page);
    const file = await seedChat(page, seraphina, [user('Hi'), reply('Kept')], { kind: 'append', index: 2 });
    const other = await seedChat(page, seraphina, [user('Hey')]);
    await openChat(page, seraphina, file);
    await expect(notice(page)).toHaveCount(1);
    await openChat(page, seraphina, other);

    // The event names the file only, and a chat of another character has the same name.
    await page.evaluate(async name => (await import('/scripts/events.js')).eventSource.emit('chat_deleted', name), file);
    await expect(notice(page)).toHaveCount(1);

    await page.evaluate(async ({ avatar, file }) => {
        const { getRequestHeaders } = await import('/script.js');
        await fetch('/api/chats/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ chatfile: `${file}.jsonl`, avatar_url: avatar }) });
        await (await import('/scripts/events.js')).eventSource.emit('chat_deleted', file);
    }, { avatar: seraphina.avatar, file });
    await expect(notice(page)).toHaveCount(0);
});
