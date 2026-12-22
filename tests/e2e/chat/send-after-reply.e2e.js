import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { makeCharacterCard } from '../../support/helpers/assistant-library.js';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';

// Send shows again when a streamed reply is complete, and the app still saves the chat then. Each test holds that save open, so
// that the press lands in the gap on a fast machine too.

const AVATAR = 'qa-send-card.png';
const NAME = 'QA Sender';
const GREETING = `Fixture greeting of ${NAME}.`;

test.describe('Send right after a reply', () => {
    for (const press of ['click', 'Enter']) {
        test(`a press (${press}) while a swiped reply is being saved goes out once, when the swipe has ended`, async ({ page }) => {
            const app = await openChat(page);
            await app.sendAndFinish('First message');
            const save = app.holdSave('Reply 2');
            await page.locator('.last_mes .swipe_right').click();
            await save.started;
            await expect(page.locator('.last_mes .mes_text')).toHaveText('Reply 2');

            await app.type('Next message');
            await app.press(press);
            await app.press(press);
            await app.letHeldPressCheck();
            expect(app.requests, 'nothing is sent while the swipe is open').toHaveLength(2);

            save.release();
            await expect(page.locator('#chat .mes_text')).toHaveText([GREETING, 'First message', 'Reply 2', 'Next message', 'Reply 3']);
            await expect(page.locator('#send_textarea')).toHaveValue('');
            await app.letHeldPressCheck();
            expect(app.requests).toHaveLength(3);
        });
    }

    test('a click while a normal reply is being saved goes out at once, as Enter does', async ({ page }) => {
        const app = await openChat(page);
        const save = app.holdSave('Reply 1');
        await app.type('First message');
        await app.press('click');
        await save.started;
        await expect(page.locator('.last_mes .mes_text')).toHaveText('Reply 1');

        await app.type('Next message');
        await app.press('click');
        await expect(page.locator('#chat .mes_text')).toHaveText([GREETING, 'First message', 'Reply 1', 'Next message']);
        await expect(page.locator('#send_textarea')).toHaveValue('');

        save.release();
        await expect(page.locator('#chat .mes_text')).toHaveText([GREETING, 'First message', 'Reply 1', 'Next message', 'Reply 2']);
        expect(app.requests).toHaveLength(2);
    });

    test('a send from code while an agent works on the reply is ignored, and the agent and the save finish', async ({ page }) => {
        const app = await openChat(page);
        // An agent that runs after a reply shows Stop again and holds this event until it is done.
        await page.evaluate(async () => {
            const { activateSendButtons, deactivateSendButtons, eventSource, event_types } = await import('/script.js');
            window.agent = Promise.withResolvers();
            eventSource.on(event_types.MESSAGE_RECEIVED, async () => {
                deactivateSendButtons({ markBodyGenerating: false });
                await window.agent.promise;
                activateSendButtons({ emitGenerationEnded: false });
            });
        });
        const save = app.holdSave('Reply 1');
        await app.type('First message');
        await app.press('click');
        await expect(page.locator('.last_mes .mes_text')).toHaveText('Reply 1');
        await expect(page.locator('#mes_stop')).toBeVisible();

        await page.evaluate(async () => { await (await import('/script.js')).sendChatInput('Sent from code'); });
        expect(app.requests).toHaveLength(1);

        await page.evaluate(() => window.agent.resolve());
        await save.started;
        save.release();
        await expect(page.locator('#chat .mes_text')).toHaveText([GREETING, 'First message', 'Reply 1']);
        expect(app.requests).toHaveLength(1);
    });

    for (const [change, makeChange] of [
        ['the text changes', page => page.locator('#send_textarea').fill('Next message, still being written')],
        ['another chat starts to load', page => page.evaluate(async () => { (await import('/script.js')).startChatLoad(); })],
        ['Stop is used', page => page.evaluate(() => { SillyTavern.getContext().stopGeneration(); })],
    ]) {
        test(`a waiting press is dropped when ${change}`, async ({ page }) => {
            const app = await openChat(page);
            await app.sendAndFinish('First message');
            const save = app.holdSave('Reply 2');
            await page.locator('.last_mes .swipe_right').click();
            await save.started;
            await app.type('Next message');
            await app.press('Enter');

            await makeChange(page);
            save.release();
            await expect.poll(() => page.evaluate(() => SillyTavern.getContext().swipe.state()), 'the swipe has ended').toBe('none');
            await app.letHeldPressCheck();
            expect(app.requests).toHaveLength(2);
            await expect(page.locator('#send_textarea'), 'the text stays in the chat box').toHaveValue(/^Next message/);
        });
    }

    for (const press of ['click', 'Enter']) {
        test(`in a group, a press (${press}) while the last reply is being saved goes out when the round has ended`, async ({ page }) => {
            const app = await openChat(page, { group: true });
            const save = app.holdSave('Reply 1');
            await app.type('First message');
            await app.press('click');
            await save.started;
            await expect(page.locator('.last_mes .mes_text')).toHaveText('Reply 1');

            await app.type('Next message');
            await app.press(press);
            await app.letHeldPressCheck();
            expect(app.requests, 'the last speaker is not asked for a second reply').toHaveLength(1);

            save.release();
            await expect(page.locator('#chat .mes_text')).toHaveText([GREETING, 'First message', 'Reply 1', 'Next message', 'Reply 2']);
            await expect(page.locator('#send_textarea')).toHaveValue('');
            expect(app.requests).toHaveLength(2);
        });
    }
});

/**
 * Opens a new chat with a made-up card, connected to an API that streams "Reply 1", "Reply 2" and so on.
 * @param {import('@playwright/test').Page} page
 * @param {{ group?: boolean }} [options] `group` opens a group that holds only this card.
 */
async function openChat(page, { group = false } = {}) {
    const requests = [];
    let heldSave = null;

    await page.route('**/api/characters/all', async (route) => {
        const cards = await fetchJsonOrSkip(route);
        if (cards) await route.fulfill({ json: [...cards, makeCharacterCard(AVATAR, NAME)] });
    });
    await page.route('**/api/chats/group/get', route => route.fulfill({ json: [] }));
    await page.route('**/api/backends/chat-completions/generate', async (route) => {
        const event = { choices: [{ index: 0, delta: { content: `Reply ${requests.push(route.request().postDataJSON())}` } }] };
        await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n` });
    });
    await page.route(/\/api\/chats\/(?:group\/)?save$/, async (route) => {
        const lastMessage = readChat(route.request()).at(-1);
        if (heldSave && lastMessage?.mes === heldSave.reply) {
            const { markStarted, released } = heldSave;
            heldSave = null;
            markStarted();
            await released;
        }
        await route.fallback();
    });

    await bootApp(page, { writes: 'stubbed', backend: 'openai' });
    await page.evaluate(async ({ avatar, group }) => {
        const [{ changeMainAPI, setOnlineStatus }, { oai_settings }, { groups, openGroupById }] = await Promise.all([
            import('/script.js'), import('/scripts/openai.js'), import('/scripts/group-chats.js'),
        ]);
        changeMainAPI('openai');
        Object.assign(oai_settings, { chat_completion_source: 'custom', custom_model: 'stub-model', stream_openai: true });
        setOnlineStatus('Valid');
        if (group) {
            groups.push({ id: 'qa-send-group', name: 'QA Group', members: [avatar], disabled_members: [], chat_id: 'qa-send-group-chat', chats: ['qa-send-group-chat'], activation_strategy: 1, generation_mode: 0, allow_self_responses: true, chat_metadata: {} });
            await openGroupById('qa-send-group', { switchMenu: false });
        } else {
            const { characters, selectCharacterById } = SillyTavern.getContext();
            await selectCharacterById(characters.findIndex(character => character.avatar === avatar), { switchMenu: false });
        }
    }, { avatar: AVATAR, group });
    await expect(page.locator('#chat .mes_text')).toHaveText([GREETING]);

    return {
        requests,
        /** Holds the save of the chat that ends in this reply. `started` settles when the page has sent it. */
        holdSave(reply) {
            const started = Promise.withResolvers();
            const released = Promise.withResolvers();
            heldSave = { reply, markStarted: started.resolve, released: released.promise };
            return { started: started.promise, release: released.resolve };
        },
        /** Sends and waits until the send is over, its save included. */
        sendAndFinish: text => page.evaluate(async (text) => { await (await import('/script.js')).sendChatInput(text); }, text),
        type: text => page.locator('#send_textarea').fill(text),
        press: how => how === 'click' ? page.locator('#send_but').click() : page.locator('#send_textarea').press('Enter'),
        /** Gives a press that waits the time for several checks. */
        letHeldPressCheck: () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200))),
    };
}

/** @param {import('@playwright/test').Request} request */
function readChat(request) {
    const body = request.postDataBuffer();
    const { chat } = JSON.parse((request.headers()['content-encoding'] === 'gzip' ? gunzipSync(body) : body).toString());
    return Array.isArray(chat) ? chat : [];
}
