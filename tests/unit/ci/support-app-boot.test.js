import { describe, expect, test } from '@jest/globals';
import { bootApp, reloadApp, waitUntilReady, writesAreStubbed } from '../../support/app/boot.js';
import { SEEN_VERSION_KEY, SHOW_AT_STARTUP_KEY } from '../../support/helpers/welcome-dialog.js';
import { createFakeContext, createFakePage } from '../../support/util/fake-page.js';

/*
 * What a fake page can prove about `bootApp()`: the options that it refuses, the answer of /api/settings/get that it builds,
 * the requests that `writes: 'stubbed'` keeps from the server, and the order of its steps. What a page does (the predicate of
 * the wait, the Welcome walk, the animations) is proved in tests/e2e/ci/support-modules.e2e.js.
 */

const SETTINGS_URL = 'http://app.test/api/settings/get';

/** The answer of a server whose account has not finished its first run. */
const freshAnswer = () => ({
    settings: JSON.stringify({ firstRun: true, main_api: 'kobold', power_user: { reduced_motion: true }, accountStorage: { Other: 'kept' } }),
    themes: [{ name: 'Libadwaita Dark' }],
    world_names: [],
});

/** Boots a fake page and returns it with the settings that a read of /api/settings/get gave the app. */
async function bootAndRead(options, answer = freshAnswer()) {
    const page = createFakePage({ server: () => ({ json: answer }) });
    await bootApp(page, options);
    const sent = await page.send(SETTINGS_URL);
    expect(sent.type).toBe('fulfill');
    const served = sent.options.json;
    return { page, served, settings: JSON.parse(served.settings) };
}

describe('bootApp() options', () => {
    test.each([
        ['no options', undefined, /needs an options object with `writes`/],
        ['no writes', {}, /needs `writes`, and it has no default\. Choose 'stubbed'.*or 'real'/],
        ['an unknown writes value', { writes: 'maybe' }, /Got 'maybe'/],
        ['a typo in an option name', { writes: 'stubbed', setting: () => {} }, /no option `setting`/],
        ['a firstRun that is not show', { writes: 'stubbed', firstRun: 'hide' }, /firstRun: 'show'.*Got 'hide'/],
        ['a backend that is a registry id', { writes: 'stubbed', backend: 'chat-completion' }, /'openai', 'textgenerationwebui'.*Got 'chat-completion'/],
        ['settings that is a patch object', { writes: 'stubbed', settings: { main_api: 'openai' } }, /`settings` is a function/],
        ['settings with a list that holds a non-function', { writes: 'stubbed', settings: [() => {}, { main_api: 'openai' }] }, /`settings` is a function/],
        ['a timeout that is not a number', { writes: 'stubbed', timeout: 'soon' }, /`timeout` is a number of milliseconds/],
        ['a path of another origin', { writes: 'stubbed', path: 'http://other.test/' }, /`path` is an address on the origin of the app.*Got 'http:\/\/other\.test\/'/],
        ['a path of no origin that starts with two slashes', { writes: 'stubbed', path: '//other.test/' }, /`path` is an address on the origin of the app.*Got '\/\/other\.test\/'/],
        ['a path whose backslash makes it another host', { writes: 'stubbed', path: '/\\other.test/' }, /`path` is an address on the origin of the app/],
        ['a path that is only a query', { writes: 'stubbed', path: '?x=1' }, /`path` is an address on the origin of the app.*Got '\?x=1'/],
        ['a path that is not a string', { writes: 'stubbed', path: 1 }, /`path` is an address on the origin of the app.*Got 1/],
    ])('refuses %s before it touches the page', async (_label, options, message) => {
        const page = createFakePage();

        await expect(bootApp(page, options)).rejects.toThrow(message);
        expect(page.calls).toEqual([]);
        expect(await page.send(SETTINGS_URL)).toEqual({ type: 'unanswered' });
    });
});

describe('the start path', () => {
    test('loads the page at the path, and at / without one', async () => {
        const plain = createFakePage();
        const withQuery = createFakePage();

        await bootApp(plain, { writes: 'real' });
        await bootApp(withQuery, { writes: 'real', path: '/?x=1' });

        expect(plain.calls.find(([name]) => name === 'goto')).toEqual(['goto', '/', { waitUntil: 'domcontentloaded' }]);
        expect(withQuery.calls.find(([name]) => name === 'goto')).toEqual(['goto', '/?x=1', { waitUntil: 'domcontentloaded' }]);
    });
});

describe('the settings answer of the boot', () => {
    test('patches the real answer and keeps what it does not name', async () => {
        const { served, settings } = await bootAndRead({ writes: 'stubbed' });

        expect(served.themes).toEqual([{ name: 'Libadwaita Dark' }]);
        expect(settings.power_user).toEqual({ reduced_motion: true });
        expect(settings.accountStorage.Other).toBe('kept');
    });

    test('with stubbed writes it ends the first run and closes Welcome, because no save can store either', async () => {
        const { settings } = await bootAndRead({ writes: 'stubbed' });

        expect(settings.firstRun).toBe(false);
        expect(settings.accountStorage[SEEN_VERSION_KEY]).toBe('qa');
        expect(settings.accountStorage[SHOW_AT_STARTUP_KEY]).toBe('false');
    });

    test('with real writes the state of the account stands', async () => {
        const { settings } = await bootAndRead({ writes: 'real' });

        expect(settings.firstRun).toBe(true);
        expect(settings.accountStorage).toEqual({ Other: 'kept' });
    });

    test('firstRun: \'show\' leaves the first run and Welcome to the spec', async () => {
        const { settings } = await bootAndRead({ writes: 'stubbed', firstRun: 'show' });

        expect(settings.firstRun).toBe(true);
        expect(settings.accountStorage).toEqual({ Other: 'kept' });
    });

    test('backend sets main_api, and the settings function runs after it and after the first-run patch', async () => {
        const seen = [];
        const { settings } = await bootAndRead({
            writes: 'stubbed',
            backend: 'openai',
            settings: (value) => {
                seen.push({ mainApi: value.main_api, firstRun: value.firstRun });
                value.firstRun = true;
                value.power_user.reduced_motion = false;
            },
        });

        expect(seen).toEqual([{ mainApi: 'openai', firstRun: false }]);
        expect(settings.main_api).toBe('openai');
        expect(settings.firstRun).toBe(true);
        expect(settings.power_user.reduced_motion).toBe(false);
    });

    test('a list of settings functions runs in order on one answer, so that a helper and a spec compose', async () => {
        const { settings, served } = await bootAndRead({
            writes: 'stubbed',
            settings: [
                (value) => { value.power_user.reduced_motion = false; value.order = ['helper']; },
                (value, answer) => { value.order.push('spec'); answer.world_names = ['Book']; },
            ],
        });

        expect(settings.order).toEqual(['helper', 'spec']);
        expect(served.world_names).toEqual(['Book']);
    });

    test('the settings function can edit the rest of the answer, and it runs again on every read', async () => {
        let reads = 0;
        const page = createFakePage({ server: () => ({ json: freshAnswer() }) });
        await bootApp(page, { writes: 'stubbed', settings: (_settings, answer) => { answer.world_names = [`book-${++reads}`]; } });

        const first = (await page.send(SETTINGS_URL)).options.json;
        const second = (await page.send(SETTINGS_URL)).options.json;

        expect([first.world_names, second.world_names]).toEqual([['book-1'], ['book-2']]);
    });

    test('a settings function that throws fails the boot with its message and sends the page nothing', async () => {
        let outcome;
        const page = createFakePage({
            server: () => ({ json: freshAnswer() }),
            startupStates: ['hang'],
            onLoad: async (loading) => { outcome = await loading.send(SETTINGS_URL); },
        });

        await expect(bootApp(page, { writes: 'stubbed', settings: () => { throw new Error('no such preset'); } }))
            .rejects.toThrow('The settings answer of the boot could not be built: no such preset');
        expect(outcome.type).toBe('abort');
    });
});

describe('writes: \'stubbed\'', () => {
    /** [what the app sends, what the page answers]. */
    const ANSWERS = [
        ['settings save', 'http://app.test/api/settings/save', { _version: 7 }, { type: 'fulfill', json: { result: 'ok', version: 8 } }],
        ['chat save', 'http://app.test/api/chats/save', {}, { type: 'fulfill', json: {} }],
        ['group chat delete', 'http://app.test/api/chats/group/delete', {}, { type: 'fulfill', json: {} }],
        ['chat rename', 'http://app.test/api/chats/rename', {}, { type: 'fulfill', json: {} }],
        ['stats update', 'http://app.test/api/stats/update', {}, { type: 'fulfill', json: {} }],
        ['character edit', 'http://app.test/api/characters/edit-attribute', {}, { type: 'fulfill', body: 'ok' }],
        ['group save', 'http://app.test/api/groups/save', {}, { type: 'fulfill', body: 'ok' }],
        ['character create', 'http://app.test/api/characters/create', {}, { type: 'abort' }],
        ['group duplicate', 'http://app.test/api/groups/duplicate', {}, { type: 'abort' }],
        ['last chat', 'http://app.test/api/characters/last-chat', {}, { type: 'fulfill', body: 'OK' }],
        ['preset save', 'http://app.test/api/presets/save', { name: 'Mine' }, { type: 'fulfill', json: { name: 'Mine' } }],
        ['preset delete', 'http://app.test/api/presets/delete', {}, { type: 'fulfill', body: 'OK' }],
        ['preset restore of defaults', 'http://app.test/api/presets/restore-defaults', {}, { type: 'fulfill', json: { ok: true, restored: [], failed: [] } }],
        ['secret write', 'http://app.test/api/secrets/write', {}, { type: 'fulfill', json: { id: 'sb-qa-stub' } }],
        ['secret delete', 'http://app.test/api/secrets/delete', {}, { type: 'fulfill', status: 204 }],
        ['agent save', 'http://app.test/api/in-chat-agents/groups/save', {}, { type: 'fulfill', body: 'OK' }],
    ];

    test.each(ANSWERS.filter(([,,, expected]) => expected.type === 'fulfill'))('answers the %s without the server', async (_label, address, body, expected) => {
        const page = createFakePage({ server: () => { throw new Error('the request reached the server'); } });
        await bootApp(page, { writes: 'stubbed' });

        const sent = await page.send(address, { body });

        const { type, ...fulfilled } = expected;
        expect(sent).toMatchObject({ type, options: fulfilled });
    });

    test.each(ANSWERS.filter(([,,, expected]) => expected.type === 'abort'))('refuses the %s', async (_label, address, body) => {
        const page = createFakePage({ server: () => { throw new Error('the request reached the server'); } });
        await bootApp(page, { writes: 'stubbed' });

        expect((await page.send(address, { body })).type).toBe('abort');
    });

    test.each([
        ['before the boot', true],
        ['after the boot', false],
    ])('a route that a spec registers on its page %s answers before a stub, and falls back to it', async (_label, before) => {
        const page = createFakePage();
        const own = async (route) => {
            return route.request().postDataJSON().own ? route.fulfill({ json: { own: true } }) : route.fallback();
        };
        if (before) await page.route('**/api/chats/save', own);
        await bootApp(page, { writes: 'stubbed' });
        if (!before) await page.route('**/api/chats/save', own);

        expect((await page.send('http://app.test/api/chats/save', { body: { own: true } })).options).toEqual({ json: { own: true } });
        expect((await page.send('http://app.test/api/chats/save', { body: { own: false } })).options).toEqual({ json: {} });
    });

    describe('the conversations of a page', () => {
        const LIST_URL = 'http://app.test/api/sillybunny-conversation/list';

        /** Boots pages on the given contexts and returns the `personaId` that the server got from each one's request. */
        async function personaIdsSeenByServer(contexts) {
            const seen = [];
            for (const context of contexts) {
                const page = createFakePage({ context, server: (request) => { seen.push(JSON.parse(request.body).personaId); return { json: { conversations: [] } }; } });
                await bootApp(page, { writes: 'stubbed' });
                await page.send(LIST_URL, { body: { personaId: 'persona.png' }, headers: { 'content-type': 'application/json' } });
            }
            return seen;
        }

        test('pages of one context share the conversations, so that one page sees what another wrote', async () => {
            const context = createFakeContext();

            const [first, second] = await personaIdsSeenByServer([context, context]);

            expect(first).toMatch(/^qa-[0-9a-f]{8}-persona\.png$/);
            expect(second).toBe(first);
        });

        test('pages of other contexts get conversations of their own', async () => {
            const [first, second] = await personaIdsSeenByServer([createFakeContext(), createFakeContext()]);

            expect(second).not.toBe(first);
        });
    });

    test('reads reach the server', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });

        for (const path of ['/api/characters/all', '/api/chats/get-info', '/api/secrets/read', '/api/presets/list']) {
            expect((await page.send(`http://app.test${path}`)).type).toBe('unanswered');
        }
    });

    test('a read of a chat that may create it is asked again without the creation, and a missing chat reads as empty', async () => {
        const asked = [];
        const page = createFakePage({ server: (request) => { asked.push(request.body); return { status: 404, json: {} }; } });
        await bootApp(page, { writes: 'stubbed' });

        const sent = await page.send('http://app.test/api/chats/get', { body: { file_name: 'a', allow_create: true } });

        expect(asked).toEqual([{ file_name: 'a', allow_create: false }]);
        expect(sent.options).toMatchObject({ json: [] });
    });

    test('a read of a chat that does not create goes on to the server', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });

        expect((await page.send('http://app.test/api/chats/get', { body: { file_name: 'a' } })).type).toBe('unanswered');
    });

    test('the page hides toasts until a test asks for them', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed' });

        expect(page.initScripts).toHaveLength(1);
    });

    test('with writes: \'real\' no write is answered', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'real' });

        for (const path of ['/api/settings/save', '/api/chats/save', '/api/characters/create', '/api/presets/save']) {
            expect((await page.send(`http://app.test${path}`, { body: { _version: 1 } })).type).toBe('unanswered');
        }
        expect(page.initScripts).toEqual([]);
    });

    test('writesAreStubbed() tells the two modes apart', async () => {
        const stubbed = createFakePage();
        const real = createFakePage();
        await bootApp(stubbed, { writes: 'stubbed' });
        await bootApp(real, { writes: 'real' });

        expect([writesAreStubbed(stubbed), writesAreStubbed(real), writesAreStubbed(createFakePage())]).toEqual([true, false, false]);
    });
});

describe('the steps of a boot', () => {
    test('installs its answers before it loads the page, and loads the page once', async () => {
        let readDuringLoad;
        const page = createFakePage({
            server: () => ({ json: freshAnswer() }),
            onLoad: async (loading) => { readDuringLoad = await loading.send(SETTINGS_URL); },
        });
        await bootApp(page, { writes: 'stubbed' });

        expect(readDuringLoad.type).toBe('fulfill');
        expect(page.calls.filter(([name]) => name === 'goto')).toEqual([['goto', '/', { waitUntil: 'domcontentloaded' }]]);
        expect(page.calls.map(([name]) => name)).toEqual(['goto', 'waitForFunction']);
    });

    test('waits for the startup state with the options of the boot, within its timeout', async () => {
        const page = createFakePage({ startupStates: [false, false, 'ready'] });
        await bootApp(page, { writes: 'real', timeout: 5000, firstRun: 'show' });

        const waits = page.calls.filter(([name]) => name === 'waitForFunction');
        expect(waits).toHaveLength(1);
        expect(waits[0][2]).toEqual({ answerWelcome: false });
        expect(waits[0][3].timeout).toBeLessThanOrEqual(5000);
    });

    test('fails on the onboarding popup of upstream and says what it means', async () => {
        const page = createFakePage({ startupStates: ['popup'] });

        await expect(bootApp(page, { writes: 'stubbed' })).rejects.toThrow('onboarding popup of upstream, so the Welcome dialog did not load');
    });

    test('a login page is signed in to the last account that has no password, before the wait', async () => {
        const page = createFakePage({ accounts: [true, true, false] });
        page.setBodyClass('login');

        await bootApp(page, { writes: 'real' });

        expect(page.calls.map(([name, index]) => (name === 'click-account' ? `account ${index}` : name))).toEqual(['goto', 'account 2', 'account 1', 'waitForFunction']);
    });

    test('a login page with no account that is free to enter fails the boot', async () => {
        const page = createFakePage({ accounts: [false, false] });
        page.setBodyClass('login');

        await expect(bootApp(page, { writes: 'real' })).rejects.toThrow('Could not sign in to any account that has no password');
    });

    test('reloadApp() loads the page again and waits again, with the options of the boot', async () => {
        const page = createFakePage();
        await bootApp(page, { writes: 'stubbed', firstRun: 'show' });

        await reloadApp(page);

        expect(page.calls.map(([name]) => name)).toEqual(['goto', 'waitForFunction', 'reload', 'waitForFunction']);
        expect(page.calls.at(-1)[2]).toEqual({ answerWelcome: false });
        expect(page.listeners.get('dialog')).toEqual([]);
    });

    describe('waitUntilReady()', () => {
        test('waits once, within the timeout, for a page that bootApp() did not start, and leaves reloadApp() refusing it', async () => {
            const page = createFakePage({ startupStates: [false, 'ready'] });

            await waitUntilReady(page, { timeout: 5000 });

            const waits = page.calls.filter(([name]) => name === 'waitForFunction');
            expect(waits).toHaveLength(1);
            expect(waits[0][3].timeout).toBeLessThanOrEqual(5000);
            await expect(reloadApp(page)).rejects.toThrow('needs a page that bootApp() started');
        });

        test('takes 60 s without a timeout, as bootApp() does', async () => {
            const page = createFakePage();

            await waitUntilReady(page);

            const [[,,, options]] = page.calls;
            expect(options.timeout).toBeGreaterThan(55_000);
            expect(options.timeout).toBeLessThanOrEqual(60_000);
        });

        test('waits for the app also while Welcome is open, and does not answer it', async () => {
            const page = createFakePage();
            await bootApp(page, { writes: 'stubbed', firstRun: 'show' });

            await waitUntilReady(page);

            const [, last] = page.calls.filter(([name]) => name === 'waitForFunction');
            expect(last[2]).toEqual({ answerWelcome: false, appOnly: true });
            expect(page.calls.map(([name]) => name)).toEqual(['goto', 'waitForFunction', 'waitForFunction']);
        });

        test('fails with the message of a settings function that throws during a load of the spec', async () => {
            let failNow = false;
            const page = createFakePage({
                server: () => ({ json: freshAnswer() }),
                startupStates: ['ready', 'hang'],
                onLoad: async (loading) => { await loading.send(SETTINGS_URL); },
            });
            await bootApp(page, { writes: 'stubbed', settings: () => { if (failNow) throw new Error('no such preset'); } });

            failNow = true;
            await page.goto('/');

            await expect(waitUntilReady(page)).rejects.toThrow('The settings answer of the boot could not be built: no such preset');
        });
    });

    test('reloadApp() refuses a page that bootApp() did not start', async () => {
        await expect(reloadApp(createFakePage())).rejects.toThrow('needs a page that bootApp() started');
    });
});
