import { expect, test } from '@playwright/test';
import { bootWithChatFiles, createCharacter, deleteNamed, expectChat, expectLastSwipes, openCharacter, openNewGroup, sendText, setMessages } from '../../support/helpers/chat-copies.js';

// The reply waits for a Quick Reply that runs automatically, and for every other listener of these events. Such a listener can reload the
// chat, and the reply must still come. The chat file is the real one, because the tests compare it with the screen.

const USER = 'QA Typist';
const GUEST = 'QA Guest';
const REPLY = 'The reply.';
const TRIGGERS = { 'the user message': 'executeOnUser', 'before generation': 'executeBeforeGeneration', 'the character message': 'executeOnAi' };

/** The start of the name of everything that the test made on the server. */
let prefix = '';

test.beforeEach(() => {
    prefix = `QA Reload ${Date.now()}`;
});

test.afterEach(async ({ page }) => {
    await deleteNamed(page, prefix);
});

for (const streaming of [true, false]) {
    const form = streaming ? 'streamed' : 'undivided';

    for (const [moment, trigger] of Object.entries(TRIGGERS)) {
        test(`an automatic Quick Reply on ${moment} reloads the chat, and the ${form} reply comes`, async ({ page }) => {
            await boot(page, { streaming });
            const name = await openNewCharacter(page);
            const before = [[name, 'S0'], [GUEST, 'G1'], [USER, 'U2'], [name, 'S3']];
            const commands = {
                '/chat-reload': before,
                [`/sendas name="${name}" at=1 Inserted`]: before.toSpliced(1, 0, [name, 'Inserted']),
                [`/delname ${GUEST}`]: before.toSpliced(1, 1),
            };

            for (const [command, after] of Object.entries(commands)) {
                await test.step(command, async () => {
                    await startOver(page, before, trigger, command);
                    await sendText(page, 'Hello');
                    await expectChat(page, [...after, [USER, 'Hello'], [name, REPLY]]);
                    await expectReplyEnded(page);
                });
            }
        });
    }

    test(`a Quick Reply before generation reloads the chat, the older swipes stay, and the ${form} swipe or new reply comes`, async ({ page }) => {
        await boot(page, { streaming });
        const name = await openNewCharacter(page);
        const before = [[name, 'S0'], [USER, 'U1'], [name, 'S2']];

        for (const [command, inserted] of Object.entries({ '/chat-reload': [], [`/sendas name="${name}" at=1 Inserted`]: [[name, 'Inserted']] })) {
            const after = [before[0], ...inserted, before[1], [name, REPLY]];
            await test.step(`swipe, ${command}`, async () => {
                await startOver(page, before, 'executeBeforeGeneration', command);
                await page.evaluate(async () => { await (await import('/script.js')).swipe_right(null, {}); });
                await expectChat(page, after);
                await expectLastSwipes(page, 1, ['S2', REPLY]);
                await expectReplyEnded(page);
            });
            await test.step(`regenerate, ${command}`, async () => {
                await startOver(page, before, 'executeBeforeGeneration', command);
                await page.evaluate(async () => { await (await import('/script.js')).Generate('regenerate'); });
                await expectChat(page, after);
                await expectLastSwipes(page, 0, [REPLY]);
                await expectReplyEnded(page);
            });
        }
    });

    test(`another listener reloads the chat, also without waiting for it, and the ${form} reply comes`, async ({ page }) => {
        await boot(page, { streaming });
        const name = await openNewCharacter(page);
        const before = [[name, 'S0'], [USER, 'U1'], [name, 'S2']];

        for (const event of ['MESSAGE_RECEIVED', 'USER_MESSAGE_RENDERED']) {
            await test.step(`${event}, not awaited`, async () => {
                await startOver(page, before);
                await reloadOnce(page, event, { waits: false });
                await sendText(page, 'Hello');
                await page.waitForFunction(() => window.qaReloaded);
                await expectChat(page, [...before, [USER, 'Hello'], [name, REPLY]]);
                await expectReplyEnded(page);
            });
        }
        await test.step('MESSAGE_RECEIVED, with a message inserted that the listener does not save', async () => {
            await startOver(page, before);
            await reloadOnce(page, 'MESSAGE_RECEIVED', { inserted: GUEST });
            await sendText(page, 'Hello');
            await expectChat(page, [before[0], [GUEST, 'Inserted'], ...before.slice(1), [USER, 'Hello'], [name, REPLY]]);
            await expectReplyEnded(page);
        });
        await test.step('GENERATE_AFTER_DATA of a swipe, not awaited', async () => {
            await startOver(page, before);
            await reloadOnce(page, 'GENERATE_AFTER_DATA', { waits: false });
            await page.evaluate(async () => { await (await import('/script.js')).swipe_right(null, {}); });
            await page.waitForFunction(() => window.qaReloaded);
            await expectChat(page, [before[0], before[1], [name, REPLY]]);
            await expectLastSwipes(page, 1, ['S2', REPLY]);
        });
    });

    test(`a listener of a swipe reloads the chat, the older swipes stay, and the ${form} reply gets its own`, async ({ page }) => {
        await boot(page, { streaming });
        const name = await openNewCharacter(page);
        const before = [[name, 'S0'], [USER, 'U1'], [name, 'S2']];

        for (const waits of [true, false]) {
            await test.step(waits ? 'awaited' : 'not awaited', async () => {
                await startOver(page, before);
                await reloadOnce(page, 'MESSAGE_SWIPED', { waits });
                await page.evaluate(async () => { await (await import('/script.js')).swipe_right(null, {}); });
                await page.waitForFunction(() => window.qaReloaded);
                await expectChat(page, [before[0], before[1], [name, REPLY]]);
                await expectLastSwipes(page, 1, ['S2', REPLY]);
                await expectReplyEnded(page);
            });
            await test.step('and back to the older swipe', async () => {
                await reloadOnce(page, 'MESSAGE_SWIPED', { waits });
                await page.evaluate(async () => { await (await import('/script.js')).swipe_left(null, {}); });
                await page.waitForFunction(() => window.qaReloaded);
                await expectChat(page, before);
                await expectLastSwipes(page, 0, ['S2', REPLY]);
            });
        }
    });
}

test('a swipe that a typed command adds stays when a listener of it reloads the chat', async ({ page }) => {
    await boot(page);
    const name = await openNewCharacter(page);
    await startOver(page, [[name, 'S0'], [USER, 'U1'], [name, 'S2']]);
    await reloadOnce(page, 'MESSAGE_SWIPED', {});

    await sendText(page, '/addswipe switch=true Added');

    await page.waitForFunction(() => window.qaReloaded);
    await expectChat(page, [[name, 'S0'], [USER, 'U1'], [name, 'Added']]);
    await expectLastSwipes(page, 1, ['S2', 'Added']);
});

test('a swipe that fails after a Quick Reply inserted a message shows the older swipe, also in the file', async ({ page }) => {
    await boot(page);
    const name = await openNewCharacter(page);
    await page.route('**/api/backends/chat-completions/generate', route => route.fulfill({ status: 500, json: { error: { message: 'QA failure' } } }));
    await startOver(page, [[name, 'S0'], [USER, 'U1'], [name, 'S2']], 'executeBeforeGeneration', `/sendas name="${name}" at=1 Inserted`);

    await page.evaluate(async () => { await (await import('/script.js')).swipe_right(null, {}); });

    await expectChat(page, [[name, 'S0'], [name, 'Inserted'], [USER, 'U1'], [name, 'S2']]);
    await expectLastSwipes(page, 0, ['S2']);
});

test('an automatic Quick Reply that reloads a group chat lets every member of the round reply', async ({ page }) => {
    await boot(page);
    const names = [`${prefix} A`, `${prefix} B`];
    const members = [await createCharacter(page, names[0]), await createCharacter(page, names[1])];
    await openNewGroup(page, `${prefix} group`, members);
    const before = [[names[0], 'S0'], [USER, 'U1']];

    for (const trigger of ['executeOnAi', 'executeOnGroupMemberDraft', 'executeBeforeGeneration']) {
        await test.step(trigger, async () => {
            await startOver(page, before, trigger, '/chat-reload');
            await sendText(page, 'Hello everyone');
            await expectChat(page, [...before, [USER, 'Hello everyone'], [names[0], REPLY], [names[1], REPLY]]);
            await expectReplyEnded(page, { reloads: 2 });
        });
    }

    await test.step('the last speaker has its own Quick Replies in a chat of its own', async () => {
        await openCharacter(page, members[1]);
        await expect.poll(() => page.evaluate(() => Boolean(window.quickReplyApi.settings.charConfig))).toBe(true);
    });
});

test('the agents of the reply still work when a Quick Reply reloads the chat', async ({ page }) => {
    await boot(page);
    const name = await openNewCharacter(page);
    const before = [[name, 'S0'], [USER, 'U1'], [name, 'S2']];
    await page.evaluate(async () => {
        const [store, { eventSource, event_types }] = await Promise.all([import('/scripts/extensions/in-chat-agents/agent-store.js'), import('/script.js')]);
        store.setGlobalSettings({ enabled: true });
        const agent = store.createDefaultAgent();
        const add = async (values) => {
            const added = { ...store.createDefaultAgent(), ...values, enabled: true };
            await store.saveAgent(added);
            store.setAgentEnabledForCurrentScope(added, true);
        };
        await add({ name: 'QA before', prompt: 'QA-AGENT-PROMPT' });
        await add({ name: 'QA after', phase: 'post', postProcess: { ...agent.postProcess, enabled: true, type: 'append', appendText: ' QA-APPENDED' } });
        window.qaPrompts = [];
        eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, ({ chat, dryRun }) => { if (!dryRun) window.qaPrompts.push(JSON.stringify(chat)); });
    });

    const prompts = [];
    for (const trigger of [undefined, ...Object.values(TRIGGERS)]) {
        await test.step(trigger ?? 'no Quick Reply', async () => {
            await startOver(page, before, trigger, '/chat-reload');
            await page.evaluate(() => { window.qaPrompts = []; });
            await sendText(page, 'Hello');
            await expectChat(page, [...before, [USER, 'Hello'], [name, `${REPLY} QA-APPENDED`]]);
            await expectReplyEnded(page, { reloads: trigger ? 1 : 0 });
            prompts.push(await page.evaluate(() => window.qaPrompts));
        });
    }
    expect(prompts[0]).toHaveLength(1);
    expect(prompts[0][0]).toContain('QA-AGENT-PROMPT');
    expect(prompts.slice(1), 'the prompt is the same with a reload').toEqual(Array(3).fill(prompts[0]));
});

async function boot(page, { streaming = true } = {}) {
    await page.route('**/api/quick-replies/**', route => route.fulfill({ body: 'OK' }));
    await bootWithChatFiles(page, { user: USER, reply: REPLY, streaming });
    await page.evaluate(async () => {
        const { eventSource, event_types, isReplyKeptByReload } = await import('/script.js');
        window.qaReloads = 0;
        eventSource.on(event_types.CHAT_CHANGED, () => { if (isReplyKeptByReload()) window.qaReloads++; });
    });
}

async function openNewCharacter(page) {
    await openCharacter(page, await createCharacter(page, prefix));
    return prefix;
}

/**
 * Gives the chat these messages, and makes one Quick Reply that runs automatically in place of the last one.
 * @param {import('@playwright/test').Page} page
 * @param {string[][]} messages
 * @param {string} [trigger] The option that says when the Quick Reply runs. Without it, there is no Quick Reply.
 * @param {string} [message] Its commands
 */
async function startOver(page, messages, trigger, message) {
    const setQuickReply = options => page.evaluate(async (options) => {
        const api = window.quickReplyApi;
        api.settings.isEnabled = true;
        if (!api.getSetByName('QA reload')) {
            await api.createSet('QA reload');
            api.addGlobalSet('QA reload', true);
        }
        for (const { label } of [...api.getSetByName('QA reload').qrList]) api.deleteQuickReply('QA reload', label);
        if (options) api.createQuickReply('QA reload', 'automatic', options);
    }, options);
    await setQuickReply(null);
    await setMessages(page, messages, USER);
    await page.evaluate(() => { window.qaReloads = 0; });
    if (trigger) await setQuickReply({ message, [trigger]: true });
}

/**
 * Adds a listener that reloads the chat the first time that a reply reaches the event, and then sets `window.qaReloaded`.
 * @param {import('@playwright/test').Page} page
 * @param {string} event
 * @param {{ waits?: boolean, inserted?: string }} options `waits`: whether the listener, and so the reply, waits for the reload.
 *   `inserted`: the name of a message that the listener puts after the first one.
 */
function reloadOnce(page, event, { waits = true, inserted = '' }) {
    return page.evaluate(async ({ event, waits, inserted }) => {
        const { chat, eventSource, event_types, reloadCurrentChat } = await import('/script.js');
        window.qaReloaded = false;
        const listener = async (...args) => {
            // The prompt is also built to count its tokens, which is no reply.
            if (args.at(-1) === true) return;
            eventSource.removeListener(event_types[event], listener);
            if (inserted) chat.splice(1, 0, { name: inserted, is_user: false, is_system: false, send_date: new Date().toISOString(), mes: 'Inserted', extra: {} });
            const reloading = reloadCurrentChat().then(() => { window.qaReloaded = true; });
            if (waits) await reloading;
        };
        eventSource.on(event_types[event], listener);
    }, { event, waits, inserted });
}

/** Checks how often the chat was reloaded while the reply went on, and that the reply has ended: Send shows, and it can be swiped. */
async function expectReplyEnded(page, { reloads = 1 } = {}) {
    expect(await page.evaluate(() => window.qaReloads)).toBe(reloads);
    await page.waitForFunction(() => {
        const context = SillyTavern.getContext();
        return !context.streamingProcessor && document.body.dataset.generating !== 'true' && document.body.dataset.swiping !== 'true';
    });
    await expect(page.locator('#send_but')).toBeVisible();
    await expect(page.locator('#chat .last_mes .swipe_right')).toBeVisible();
    await expect(page.locator('#toast-container .toast-warning')).toHaveCount(0);
}
