import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { makeCharacterCard } from '../../support/helpers/assistant-library.js';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';

const LAST = { avatar: 'qa-last-open.png', name: 'QA Lastopen' };
const TARGET = { avatar: 'qa-command-target.png', name: 'QA Target' };
const TARGET_TAG = { id: 'qa-command-tag', name: 'QA Command Tag' };
const TARGET_CHAT = 'qa-target-chat';
const TARGET_MESSAGE = 'A message that the target saved before.';

/** @param {{ name: string }} character */
const greetingOf = ({ name }) => `Fixture greeting of ${name}.`;

const COMMANDS = {
    '/go': `/go ${TARGET.name}`,
    // The tag leaves one character to choose from.
    '/random': `/random ${TARGET_TAG.name}`,
};

const CASES = [
    { title: 'typed, for a character with a chat', targetHasChat: true, opening: TARGET_MESSAGE, run: send },
    { title: 'typed, for a character without a chat', targetHasChat: false, opening: greetingOf(TARGET), run: send },
    { title: 'run by a script, for a character with a chat', targetHasChat: true, opening: TARGET_MESSAGE, run: runScript },
];

test.describe('A command that opens a character makes that character reply', () => {
    for (const [name, command] of Object.entries(COMMANDS)) {
        for (const { title, targetHasChat, opening, run } of CASES) {
            test(`${name} ${title}`, async ({ page }) => {
                const app = await openLastCharacter(page, { targetHasChat });

                await run(page, command);
                await expect(page.locator('#chat .mes_text')).toHaveText([opening]);
                // The chat box ignores a send while a typed command still runs.
                await expect(page.locator('#form_sheld')).not.toHaveClass(/isExecutingCommandsFromChatInput/);

                await send(page, 'Who are you, {{char}}?');
                await expect(page.locator('#chat .mes_text')).toHaveText([opening, `Who are you, ${TARGET.name}?`, 'The reply.']);
                await expect(page.locator('.last_mes .name_text')).toHaveText(TARGET.name);
                await expect(page.locator('#character_name_pole'), 'the editor holds the opened character').toHaveValue(TARGET.name);

                expect(app.requests).toHaveLength(1);
                const prompt = JSON.stringify(app.requests[0].messages);
                expect(prompt).toContain(`Who are you, ${TARGET.name}?`);
                expect(prompt).not.toContain(LAST.name);

                await expect.poll(() => app.saves.at(-1)?.messages.at(-1), 'the reply is saved').toEqual({ name: TARGET.name, mes: 'The reply.' });
                expect(app.saves.at(-1).avatar).toBe(TARGET.avatar);
                const savesOfTarget = app.saves.filter(save => save.avatar === TARGET.avatar);
                expect(JSON.stringify(savesOfTarget), 'nothing of the last chat reaches the file of the opened character').not.toContain(LAST.name);
            });
        }
    }
});

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
async function send(page, text) {
    await page.locator('#send_textarea').fill(text);
    await page.locator('#send_textarea').press('Enter');
}

/**
 * Runs a command as a Quick Reply does, outside a send.
 * @param {import('@playwright/test').Page} page
 * @param {string} command
 */
async function runScript(page, command) {
    await page.evaluate(command => SillyTavern.getContext().executeSlashCommandsWithOptions(command), command);
}

/**
 * Opens the chat of a character on an API that answers every request, with a second character that the commands can open.
 * @param {import('@playwright/test').Page} page
 * @param {{ targetHasChat: boolean }} options
 */
async function openLastCharacter(page, { targetHasChat }) {
    const requests = [];
    const saves = [];

    await page.route('**/api/characters/all', async (route) => {
        const cards = await fetchJsonOrSkip(route);
        if (!cards) return;
        const made = [LAST, TARGET].map(({ avatar, name }) => makeCharacterCard(avatar, name));
        made[1].chat = TARGET_CHAT;
        await route.fulfill({ json: [...cards, ...made] });
    });
    if (targetHasChat) {
        await page.route('**/api/characters/chats', route => (readBody(route.request()).avatar_url === TARGET.avatar
            ? route.fulfill({ json: [{ file_name: `${TARGET_CHAT}.jsonl`, last_mes: Date.UTC(2026, 0, 1) }] })
            : route.fallback()));
        await page.route('**/api/chats/get', route => (readBody(route.request()).avatar_url === TARGET.avatar
            ? route.fulfill({ json: [{ chat_metadata: {} }, { name: TARGET.name, is_user: false, is_system: false, mes: TARGET_MESSAGE, extra: {} }] })
            : route.fallback()));
    }
    await page.route('**/api/chats/save', (route) => {
        const { avatar_url: avatar, chat } = readBody(route.request());
        saves.push({ avatar, messages: chat.filter(entry => 'mes' in entry).map(({ name, mes }) => ({ name, mes })) });
        return route.fallback();
    });
    await page.route('**/api/backends/chat-completions/generate', async (route) => {
        requests.push(route.request().postDataJSON());
        const event = { choices: [{ index: 0, delta: { content: 'The reply.' } }] };
        await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
    });

    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings: (settings) => {
            settings.tags = [...(settings.tags ?? []), TARGET_TAG];
            settings.tag_map = { ...settings.tag_map, [TARGET.avatar]: [TARGET_TAG.id] };
        },
    });
    await page.evaluate(async (avatar) => {
        const [{ changeMainAPI, setOnlineStatus }, { oai_settings }] = await Promise.all([import('/script.js'), import('/scripts/openai.js')]);
        changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'stub-model', stream_openai: true });
        setOnlineStatus('Valid');
        const { characters, selectCharacterById } = SillyTavern.getContext();
        await selectCharacterById(characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
    }, LAST.avatar);
    await expect(page.locator('#chat .mes_text')).toHaveText([greetingOf(LAST)]);

    return { requests, saves };
}

/** @param {import('@playwright/test').Request} request */
function readBody(request) {
    const body = request.postDataBuffer();
    return JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
}
