import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { fetchBodyOrSkip } from '../../support/helpers/route-fetch.js';
import { toastWithText } from '../../support/helpers/toasts.js';

/*
 * The message about a reply that a server restart lost. Its Regenerate runs the app's own generation against a model of the
 * test, and each case reads the chat file afterwards: the press must take nothing out of the chat or the message box.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

const STARTED = '2026-12-29T10:00:00.000Z';
const ANSWER = 'The new answer';
/** A generation makes about ten requests one after another, and a server that serves other specs too answers each in seconds. */
const GENERATED = { timeout: 60_000 };
/** The message comes with the server's list, which the page asks for once the chat is open. */
const LISTED = { timeout: 30_000 };
const user = mes => ({ name: 'Test User', is_user: true, mes, send_date: `sent ${mes}`, extra: {} });
const reply = (mes, fields = {}) => ({ name: 'Seraphina', is_user: false, mes, send_date: `sent ${mes}`, extra: {}, swipes: [mes], swipe_id: 0, swipe_info: [{ extra: {} }], ...fields });
const message = page => toastWithText(page, 'Reply lost');
const regenerate = page => message(page).getByText('Regenerate', { exact: true });

/** @type {http.Server} */
let model;
/** The prompt of each request that reached the model. @type {string[]} */
let prompts;
/** What the server says of a chat, by its file. @type {Map<string, object[]>} */
let pending;
/** @type {{ avatar?: string, group?: string, file: string }[]} */
let written;

test.beforeEach(async () => {
    prompts = [];
    pending = new Map();
    written = [];
    model = http.createServer((request, response) => {
        let body = '';
        request.on('data', (chunk) => { body += chunk; });
        request.on('end', () => {
            prompts.push(body);
            response.writeHead(200, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify({ model: 'fake-model', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: ANSWER } }] }));
        });
    });
    await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
});

test.afterEach(async ({ page }) => {
    // The next test of the worker has the same account. A save that is still on its way would write the file again.
    await page.route(/\/api\/chats\/(?:group\/)?save$/, route => route.abort());
    for (const { avatar, group, file } of written) {
        await post(page, group ? '/api/chats/group/delete' : '/api/chats/delete', group ? { id: file } : { chatfile: `${file}.jsonl`, avatar_url: avatar });
    }
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
});

/** Sends a request from the page and gives the parsed answer, or null when it has none. */
const post = (page, url, body) => page.evaluate(async ({ url, body }) => {
    const { getRequestHeaders } = await import('/script.js');
    const response = await fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    return response.json().catch(() => null);
}, { url, body });

/** Boots the app with chat files that are really written. Gives the avatar of the sample character. */
async function start(page) {
    await bootApp(page, { writes: 'stubbed' });
    await page.route(/\/api\/chats\/(?:group\/)?(?:get|save|delete)$/, async (route) => {
        const answered = await fetchBodyOrSkip(route, response => response.body());
        if (answered) await route.fulfill({ response: answered.response, body: answered.body });
    });
    await page.route('**/api/resumable-generations/events**', (route) => {
        const items = pending.get(new URL(route.request().url()).searchParams.get('file')) ?? [];
        return route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: `data: ${JSON.stringify({ pending: items })}\n\n` });
    });
    await showToasts(page);
    return page.evaluate(async (base) => {
        const [script, { oai_settings }] = await Promise.all([import('/script.js'), import('/scripts/openai.js')]);
        $('#main_api').val('openai').trigger('change');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_url: `${base}/v1`, custom_model: 'fake-model', stream_openai: false });
        script.setOnlineStatus('Valid');
        return script.characters.find(({ name }) => name === 'Seraphina').avatar;
    }, `http://127.0.0.1:${model.address().port}`);
}

/** Writes a chat file. `lost` describes the reply that a restart took from it. */
async function writeChat(page, { avatar, group }, messages, lost) {
    const file = `qa-lost-${randomUUID().slice(0, 8)}`;
    const chat = [{ chat_metadata: {}, user_name: 'unused', character_name: 'unused' }, ...messages];
    await post(page, group ? '/api/chats/group/save' : '/api/chats/save', group ? { id: file, chat, new_chat: true } : { ch_name: 'Seraphina', file_name: file, avatar_url: avatar, chat, new_chat: true });
    written.push({ avatar, group, file });
    if (lost) {
        const identities = await page.evaluate(async messages => messages.map((await import('/scripts/generation-commit-plan.js')).getMessageIdentity), messages);
        pending.set(file, [{ id: `lost-${file}`, state: 'lost', reason: 'server-restart', page: 'another page', started: STARTED, anchor: identities[lost.index - 1] ?? null, target: identities[lost.index] ?? null, member: null, round: [], ...lost }]);
    }
    return file;
}

/** The messages of a chat file on the server. */
const readChat = async (page, { avatar, group }, file) => (await post(page, group ? '/api/chats/group/get' : '/api/chats/get', group ? { id: file } : { ch_name: 'Seraphina', file_name: file, avatar_url: avatar }))
    .filter(entry => !entry.chat_metadata).map(({ mes }) => mes);

/** Opens a chat with one load: the server's list is read as a chat opens, and a second load of it would empty the chat meanwhile. */
const openChat = (page, avatar, file) => page.evaluate(async ({ avatar, file }) => {
    const script = await import('/script.js');
    const index = script.characters.findIndex(character => character.avatar === avatar);
    if (Number(script.this_chid) === index) return script.openCharacterChat(file);
    script.characters[index].chat = file;
    await script.selectCharacterById(index, { switchMenu: false });
}, { avatar, file });

test('a lost reply is written after the reply before it, and the message box keeps its draft', async ({ page }) => {
    const avatar = await start(page);
    const file = await writeChat(page, { avatar }, [user('Hi'), reply('An answer that has to stay')], { kind: 'append', index: 2 });
    await openChat(page, avatar, file);
    await page.locator('#send_textarea').fill('Half a thought');

    await regenerate(page).click();

    await expect.poll(() => readChat(page, { avatar }, file), GENERATED).toEqual(['Hi', 'An answer that has to stay', ANSWER]);
    await expect(page.locator('#send_textarea')).toHaveValue('Half a thought');
    await expect(message(page)).toHaveCount(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('Half a thought');
});

test('a lost Continue goes on with its message, and does not run the command in the message box', async ({ page }) => {
    const avatar = await start(page);
    const file = await writeChat(page, { avatar }, [user('Hi'), reply('Once upon a time')], { kind: 'continue', index: 1 });
    await openChat(page, avatar, file);
    await page.locator('#send_textarea').fill('/cut 0');

    await regenerate(page).click();

    await expect.poll(async () => (await readChat(page, { avatar }, file)).map(mes => mes.replace(/\s+/g, ' ')), GENERATED).toEqual(['Hi', expect.stringMatching(/^Once upon a time ?The new answer$/)]);
    await expect(page.locator('#send_textarea')).toHaveValue('/cut 0');
});

test('the message goes when another chat opens, which keeps its last reply', async ({ page }) => {
    const avatar = await start(page);
    const file = await writeChat(page, { avatar }, [user('Hi')], { kind: 'append', index: 1 });
    const other = await writeChat(page, { avatar }, [user('Hey'), reply('The other chat')]);
    await openChat(page, avatar, file);
    await expect(regenerate(page)).toBeVisible(LISTED);

    await openChat(page, avatar, other);

    await expect(message(page)).toHaveCount(0);
    expect(prompts).toEqual([]);
    expect(await readChat(page, { avatar }, other)).toEqual(['Hey', 'The other chat']);
});

test('no Regenerate is offered for an unfinished reply that is on disk, in a group round either', async ({ page }) => {
    const avatar = await start(page);
    const group = `qa-group-${randomUUID().slice(0, 8)}`;
    const file = await writeChat(page, { group }, [user('Hi all'), reply('Said before'), reply('The unfin', { gen_started: STARTED })], { kind: 'append', index: 2, member: avatar });
    await page.evaluate(async ({ group, file, avatar }) => {
        const { groups, openGroupById } = await import('/scripts/group-chats.js');
        groups.push({ id: group, name: 'The Crew', members: [avatar], disabled_members: [], chats: [file], chat_id: file, activation_strategy: 0, generation_mode: 0, allow_self_responses: false });
        await openGroupById(group, { switchMenu: false });
    }, { group, file, avatar });

    await expect(message(page)).toBeVisible(LISTED);
    await expect(regenerate(page)).toHaveCount(0);
    await expect(message(page)).not.toContainText('The chat has changed since');
});
