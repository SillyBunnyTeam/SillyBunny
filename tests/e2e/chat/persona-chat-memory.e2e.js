import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { getCharacterAvatars } from '../../support/helpers/conversation-list-steps.js';
import { seedConversation, uniquePersona } from '../../support/helpers/conversation-seed.js';
import { fetchBodyOrSkip, fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { keepSavesInPage } from '../../support/helpers/saves-in-page.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';

test.describe.configure({ timeout: 120000 });

const GROUP = 'qa-persona-memory-group';
const MODE_BUTTON = '#sb-mode-toggle';
const savedChats = new Map();

test.afterEach(async ({ page }) => {
    if (!savedChats.size) return;
    try {
        const { request } = page.context();
        const { token } = await (await request.get('/csrf-token')).json();
        for (const { avatar_url, chatfile } of savedChats.values()) {
            await request.post('/api/chats/delete', { headers: { 'X-CSRF-Token': token }, data: { chatfile, avatar_url } });
        }
    } finally {
        savedChats.clear();
    }
});

/** Chats are saved for real and settings are kept in the test, so that chats can be reopened and the page reloaded. */
async function start(page) {
    const personas = { ann: uniquePersona(), ben: uniquePersona(), cat: uniquePersona() };
    let groupReads = 0;
    const kept = await keepSavesInPage(page);
    await page.route('**/api/avatars/get', async (route) => {
        const avatars = await fetchJsonOrSkip(route);
        if (avatars) await route.fulfill({ json: [...avatars, ...Object.values(personas)] });
    });
    // fetch() sends the save to the server, where fallback() would hand it to the stub of bootApp(). The app opens only a chat that the server lists.
    await page.route('**/api/chats/save', async (route) => {
        const request = route.request();
        const buffer = request.postDataBuffer();
        if (buffer) {
            const body = JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString());
            if (body?.avatar_url && body?.file_name) {
                const file = String(body.file_name).replace(/\.jsonl$/, '');
                savedChats.set(`${body.avatar_url}\0${file}`, { avatar_url: body.avatar_url, chatfile: `${file}.jsonl` });
            }
        }
        const saved = await fetchBodyOrSkip(route, response => response.body());
        if (saved) await route.fulfill({ response: saved.response, body: saved.body });
    });
    await page.route('**/api/groups/all', async (route) => {
        const groups = await fetchJsonOrSkip(route);
        if (!groups) return;
        await route.fulfill({ json: [...groups, { id: GROUP, name: 'Memory group', members: ['default_Seraphina.png', 'default_AssistantTewi.png'], disabled_members: [], chat_id: GROUP, chats: [GROUP], fav: false }] });
    });
    await page.route('**/api/chats/group/get', (route) => {
        groupReads++;
        const wroteAs = (name, file, mes) => ({ name, is_user: true, is_system: false, send_date: '2026-12-01T12:00:00.000Z', mes, extra: {}, force_avatar: `/thumbnail?type=persona&file=${file}` });
        return route.fulfill({ json: [{ chat_metadata: {}, user_name: 'Ann', character_name: 'unused' }, wroteAs('Ann', personas.ann, 'Ann was here.'), wroteAs('Ben', personas.ben, 'So was Ben.')] });
    });
    await bootApp(page, {
        writes: 'stubbed',
        settings: [kept.replay, (settings) => {
            const { power_user } = settings;
            if (power_user.personas[personas.ann]) return;
            Object.assign(power_user.personas, { [personas.ann]: 'Ann', [personas.ben]: 'Ben', [personas.cat]: 'Cat' });
            power_user.default_persona = null;
            power_user.auto_connect = false;
            settings.user_avatar = personas.ann;
            settings.username = 'Ann';
        }],
    });
    return { personas, groupReads: () => groupReads };
}

const activePersona = page => page.evaluate(async () => (await import('/scripts/personas.js')).user_avatar);
const select = (page, personaId) => page.evaluate(async id => (await import('/scripts/personas.js')).setUserAvatar(id), personaId);
const say = (page, text) => page.evaluate(async message => window.SillyTavern.getContext().executeSlashCommandsWithOptions(`/send ${message}`), text);
const chatId = page => page.evaluate(() => window.SillyTavern.getContext().chatId);
const openChat = (page, id) => page.evaluate(async file => (await import('/script.js')).openCharacterChat(file), id);
const newChat = async (page) => {
    await page.evaluate(async () => (await import('/script.js')).doNewChat());
    return chatId(page);
};

async function chooseMode(page, name) {
    await page.locator(MODE_BUTTON).click();
    await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
    await expect(page.locator('#sheld[data-sb-conversation-mode="on"]')).toHaveCount(name === 'Conversation' ? 1 : 0);
}

test('a chat opens as the persona that last wrote in it, also after a reload and in a branch', async ({ page }) => {
    const { personas } = await start(page);
    await selectSampleCharacter(page);
    const first = await newChat(page);
    await say(page, 'This is Ann.');
    await select(page, personas.ben);
    const second = await newChat(page);
    await say(page, 'This is Ben.');

    await openChat(page, first);
    expect(await activePersona(page)).toBe(personas.ann);

    await select(page, personas.cat);
    await openChat(page, second);
    expect(await activePersona(page)).toBe(personas.ben);
    await openChat(page, first);
    expect(await activePersona(page)).toBe(personas.ann);

    await say(page, 'Still Ann.');
    await select(page, personas.cat);
    await page.evaluate(async () => (await import('/scripts/bookmarks.js')).branchChat(1));
    expect(await chatId(page)).not.toBe(first);
    expect(await activePersona(page)).toBe(personas.ann);

    await select(page, personas.cat);
    await page.evaluate(async () => (await import('/script.js')).saveSettings());
    await reloadApp(page);
    expect(await activePersona(page)).toBe(personas.cat);
    await selectSampleCharacter(page);
    await openChat(page, second);
    expect(await activePersona(page)).toBe(personas.ben);
});

test('a group chat opens as its last writer and is read once', async ({ page }) => {
    const { personas, groupReads } = await start(page);

    await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id, { switchMenu: false }), GROUP);

    await expect(page.locator('#chat .mes')).toHaveCount(2);
    expect(await activePersona(page)).toBe(personas.ben);
    expect(groupReads()).toBe(1);
});

test('Roleplay and Conversation mode each come back with their own persona', async ({ page }) => {
    const { personas } = await start(page);
    const { seraphina, tewi } = await getCharacterAvatars(page);
    await seedConversation(page, { avatar: tewi, personaId: personas.ben, chats: [{ messages: [{ role: 'character', mes: 'Ben, is that you?' }] }] });
    await seedConversation(page, { avatar: seraphina, personaId: personas.cat, chats: [{ messages: [{ role: 'character', mes: 'Cat, is that you?' }] }] });
    await selectSampleCharacter(page);
    await newChat(page);
    await say(page, 'This is Ann.');

    await chooseMode(page, 'Conversation');
    expect(await activePersona(page)).toBe(personas.ann);
    await page.evaluate(async id => (await import('/scripts/sillybunny-conversation/persona-switch.js')).switchConversationPersona(id), personas.ben);
    await chooseMode(page, 'Roleplay');
    expect(await activePersona(page)).toBe(personas.ann);
    await expect(page.locator('#chat .mes').last()).toContainText('This is Ann.');

    await page.evaluate(async () => (await import('/script.js')).closeCurrentChat());
    await chooseMode(page, 'Conversation');
    expect(await activePersona(page)).toBe(personas.ben);
    await expect(page.locator('#sb_conversation_timeline')).toContainText('Ben, is that you?');
    await chooseMode(page, 'Roleplay');

    await selectSampleCharacter(page);
    await expect.poll(() => activePersona(page)).toBe(personas.ann);
    await page.evaluate(async ({ avatar, personaId }) => (await import('/scripts/sillybunny-conversation/notifications.js')).openConversationFromNotification(avatar, { personaId }), { avatar: seraphina, personaId: personas.cat });
    await expect(page.locator('#sb_conversation_timeline')).toContainText('Cat, is that you?');
    expect(await activePersona(page)).toBe(personas.cat);
    await chooseMode(page, 'Roleplay');
    expect(await activePersona(page)).toBe(personas.ann);
});
