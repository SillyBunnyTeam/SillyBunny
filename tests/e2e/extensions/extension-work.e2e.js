import { expect, test } from '@playwright/test';
import { seedConversation, uniquePersona } from '../../support/helpers/conversation-seed.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP } from '../../support/helpers/matrix.js';
import { bootApp } from '../../support/app/boot.js';

// What an extension shows of its work ends with the work, whatever ended it (#1287).
test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
test.describe.configure({ timeout: 90_000 });

async function start(page, patch = () => {}) {
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings(settings, answer) {
            answer.request_compression = { ...answer.request_compression, enabled: false };
            applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true, hiddenBy: 'account' }) });
            settings.power_user.world_import_dialog = false;
            patch(settings);
        },
    });
    await showToasts(page);
}

const runCommand = (page, command) => page.evaluate((text) => {
    window.sbPipe = null;
    void window.SillyTavern.getContext().executeSlashCommandsWithOptions(text).then(({ pipe }) => { window.sbPipe = pipe ?? ''; });
}, command);

test.describe('the panel of /profile-genstream', () => {
    const panel = page => page.locator('.streaming-display');
    const stop = page => panel(page).getByRole('button', { name: 'Stop' });

    /** The model answers a request that streams with an error, and holds the one after it. */
    async function startWithProfile(page, { streams }) {
        const requests = [];
        await start(page, (settings) => {
            settings.extension_settings.connectionManager = {
                ...settings.extension_settings.connectionManager,
                selectedProfile: 'qa-profile',
                profiles: [{ id: 'qa-profile', name: 'QA', mode: 'cc', api: 'openai', model: 'gpt-4o', exclude: [] }],
            };
        });
        await page.route('**/api/backends/chat-completions/generate', async (route) => {
            const { stream } = route.request().postDataJSON();
            requests.push(stream);
            if (stream && !streams) await route.fulfill({ status: 500, json: { error: { message: 'No stream' } } });
        });
        return requests;
    }

    test('leaves after Stop as it does after success', async ({ page }) => {
        const requests = await startWithProfile(page, { streams: true });
        await runCommand(page, '/profile-genstream delay=300 Hello');
        await expect.poll(() => requests).toEqual([true]);
        await stop(page).click();
        await expect.poll(() => page.evaluate(() => window.sbPipe)).toBe('');
        await expect(panel(page)).toHaveCount(0);
    });

    test('stays after Stop when it is asked to stay', async ({ page }) => {
        const requests = await startWithProfile(page, { streams: true });
        await runCommand(page, '/profile-genstream delay=infinite Hello');
        await expect.poll(() => requests).toEqual([true]);
        await stop(page).click();
        await expect.poll(() => page.evaluate(() => window.sbPipe)).toBe('');
        await expect(panel(page)).toContainText('[Stopped]');
        await panel(page).getByRole('button', { name: 'Close' }).click();
        await expect(panel(page)).toHaveCount(0);
    });

    test('keeps a Stop while a failed stream is asked for again', async ({ page }) => {
        const requests = await startWithProfile(page, { streams: false });
        await runCommand(page, '/profile-genstream delay=300 Hello');
        await expect.poll(() => requests.length).toBe(2);
        await expect(panel(page)).toHaveCount(1);
        await stop(page).click();
        await expect.poll(() => page.evaluate(() => window.sbPipe)).toBe('');
        await expect(panel(page)).toHaveCount(0);
    });
});

test.describe('a narration', () => {
    const title = page => page.locator('#sb-topbar-title');
    const rows = page => page.getByRole('dialog', { name: 'Notifications' }).getByRole('list', { name: 'In Progress' }).getByRole('listitem');
    const signs = page => page.locator('#chat .mes_narrate.fa-stop');

    /** A chat with two messages, and a voice that the spec makes, or refuses. */
    async function startWithVoice(page, { voice = 'Voice', messages = ['Hello there.', 'And another one.'] } = {}) {
        await start(page, (settings) => {
            settings.extension_settings.tts = { ...settings.extension_settings.tts, enabled: true, auto_generation: false, currentProvider: 'OpenAI', narrate_by_paragraphs: false, multi_voice_enabled: false, narrate_quoted_only: false };
        });
        const name = await page.evaluate(async ({ voice, messages }) => {
            const { registerTtsProvider } = await import('/scripts/extensions/tts/index.js');
            window.sbVoices = [];
            const speaker = window.SillyTavern.getContext().characters[0].name;
            registerTtsProvider('SbTestVoice', class {
                settings = {};
                settingsHtml = '';
                async loadSettings(settings) { this.settings = settings ?? {}; }
                async checkReady() {}
                async onRefreshClick() {}
                async fetchTtsVoiceObjects() { return [{ name: 'Voice', voice_id: 'voice', lang: 'en-US' }]; }
                async getVoice() { return { name: 'Voice', voice_id: 'voice' }; }
                previewTtsVoice() {}
                generateTts(text) { return new Promise((resolve, reject) => window.sbVoices.push({ text, resolve: () => resolve('/sounds/silence.mp3'), reject })); }
            });
            const sillyTavern = window.SillyTavern.getContext();
            sillyTavern.extensionSettings.tts.SbTestVoice = { voiceMap: { [speaker]: voice } };
            $('#tts_provider').append(new Option('SbTestVoice', 'SbTestVoice')).val('SbTestVoice').trigger('change');
            await sillyTavern.selectCharacterById(0);
            for (const mes of messages) {
                const message = { name: speaker, is_user: false, mes, send_date: Date.now(), extra: {} };
                sillyTavern.chat.push(message);
                sillyTavern.addOneMessage(message);
            }
            return speaker;
        }, { voice, messages });
        return { name, narrate: index => page.locator('#chat .mes .mes_narrate').nth(index).evaluate(node => node.click()) };
    }

    test('has its row while the voice is made, and a voice that fails takes the row and the Stop sign with it', async ({ page }) => {
        const { name, narrate } = await startWithVoice(page);
        await narrate(-1);
        await expect.poll(() => page.evaluate(() => window.sbVoices.length)).toBe(1);
        await expect(signs(page)).toHaveCount(1);
        await title(page).click();
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText(name);
        await expect(rows(page).getByRole('button', { name: 'Stop' })).toBeVisible();
        await page.evaluate(() => window.sbVoices[0].reject(new Error('No voice')));
        await expect(rows(page)).toHaveCount(0);
        await expect(signs(page)).toHaveCount(0);
    });

    test('of a disabled voice leaves no Stop sign on the message', async ({ page }) => {
        const { narrate } = await startWithVoice(page, { voice: 'disabled' });
        await narrate(-1);
        await expect.poll(() => page.evaluate(() => document.querySelector('.toast')?.textContent ?? '')).toContain('disabled');
        await expect(signs(page)).toHaveCount(0);
        await title(page).click();
        await expect(rows(page)).toHaveCount(0);
    });

    test('ends when the browser refuses to play it', async ({ page }) => {
        const { narrate } = await startWithVoice(page);
        await page.evaluate(() => {
            const player = document.getElementById('tts_audio');
            player.autoplay = false;
            player.play = () => Promise.reject(new DOMException('The user did not interact with the page', 'NotAllowedError'));
        });
        await narrate(-1);
        await expect.poll(() => page.evaluate(() => window.sbVoices.length)).toBe(1);
        await title(page).click();
        await expect(rows(page)).toHaveCount(1);
        await page.evaluate(() => window.sbVoices[0].resolve());
        await expect(rows(page)).toHaveCount(0);
        await expect(signs(page)).toHaveCount(0);
    });
});

test('a companion writes its note on the swipe that it was asked for, while the user looks at another one', async ({ page }) => {
    const requests = [];
    await start(page);
    await page.route('**/api/backends/chat-completions/generate', (route) => { requests.push(route); });
    await page.evaluate(async () => {
        const sillyTavern = window.SillyTavern.getContext();
        await sillyTavern.selectCharacterById(0);
        const { saveAgent, getEnabledAgents } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
        await saveAgent({ id: 'sb-test-companion', name: 'Test Companion', enabled: true, execution: 'companion', prompt: 'Write a note.', companion: { displayMode: 'card', trigger: 'manual' } });
        window.sbCompanions = getEnabledAgents().map(({ id }) => id);
        const message = { name: sillyTavern.name2, is_user: false, mes: 'Second answer', send_date: Date.now(), extra: {}, swipe_id: 1, swipes: ['First answer', 'Second answer'], swipe_info: [{ extra: {} }, { extra: {} }] };
        sillyTavern.chat.push(message);
        sillyTavern.addOneMessage(message);
    });
    expect(await page.evaluate(() => window.sbCompanions)).toContain('sb-test-companion');
    const last = page.locator('#chat .mes').last();
    const swipeTo = index => page.evaluate(async (id) => {
        const { syncMesToSwipe, syncSwipeToMes, chat, updateMessageBlock, eventSource, event_types } = await import('/script.js');
        syncMesToSwipe();
        syncSwipeToMes(null, id);
        updateMessageBlock(chat.length - 1, chat.at(-1));
        await eventSource.emit(event_types.MESSAGE_SWIPED, chat.length - 1);
        await eventSource.emit(event_types.MESSAGE_UPDATED, chat.length - 1);
    }, index);
    await page.evaluate(async () => {
        const { runCompanionAgentOnMessage } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
        window.sbNote = null;
        void runCompanionAgentOnMessage('sb-test-companion', window.SillyTavern.getContext().chat.length - 1).then((result) => { window.sbNote = result; });
    });
    await expect.poll(() => requests.length).toBe(1);
    await expect(last).toContainText('Companion is writing a note');
    await swipeTo(0);
    await expect(last).toContainText('First answer');
    await expect(last).not.toContainText('Companion is writing a note');
    await requests[0].fulfill({ json: { choices: [{ message: { role: 'assistant', content: 'A note of the second answer.' }, finish_reason: 'stop' }] } });
    await expect.poll(() => page.evaluate(() => window.sbNote?.status)).toBe('done');
    await expect(last).not.toContainText('A note of the second answer.');
    await swipeTo(1);
    await expect(last).toContainText('A note of the second answer.');
    await expect(last).not.toContainText('Companion is writing a note');
});

test.describe('work that a message stands for', () => {
    const centre = page => page.getByRole('dialog', { name: 'Notifications' });
    const rows = page => centre(page).getByRole('list', { name: 'In Progress' }).getByRole('listitem');
    const openCentre = async (page) => {
        await page.locator('#sb-topbar-title').click();
        await expect(centre(page)).toBeVisible();
    };
    /** Holds the requests to an address, for the spec to answer. */
    async function hold(page, address) {
        const requests = [];
        await page.route(address, (route) => { requests.push(route); });
        return requests;
    }

    test('the translation of a chat says how far it is until it ends', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings.translate = { ...settings.extension_settings.translate, provider: 'google', auto_mode: 'none', target_language: 'de' };
        });
        const requests = await hold(page, '**/api/translate/google');
        await page.evaluate(async () => {
            const sillyTavern = window.SillyTavern.getContext();
            await sillyTavern.selectCharacterById(0);
            sillyTavern.chat.splice(0, sillyTavern.chat.length, ...['One', 'Two'].map(mes => ({ name: sillyTavern.name2, is_user: false, mes, send_date: Date.now(), extra: {} })));
            document.getElementById('translate_chat').click();
        });
        await openCentre(page);
        await expect(rows(page)).toContainText('Translating your chat');
        await expect(rows(page)).toContainText('1 of 2');
        await expect.poll(() => requests.length).toBe(1);
        await requests[0].fulfill({ body: 'Eins' });
        await expect(rows(page)).toContainText('2 of 2');
        await expect(rows(page).locator('[role="progressbar"][aria-valuenow="50"]')).toHaveCount(1);
        await expect.poll(() => requests.length).toBe(2);
        await requests[1].fulfill({ body: 'Zwei' });
        await expect(rows(page)).toHaveCount(0);
    });

    test('a page for the Data Bank has its row until it fails', async ({ page }) => {
        await start(page);
        const requests = await hold(page, '**/api/search/visit');
        await page.evaluate(async () => {
            const { ScraperManager } = await import('/scripts/scrapers.js');
            window.sbScrape = null;
            void ScraperManager.runDataBankScraper('web').then(() => { window.sbScrape = 'done'; }, () => { window.sbScrape = 'failed'; });
        });
        const dialog = page.locator('dialog[open]');
        await dialog.locator('textarea').first().fill('https://example.com/');
        await dialog.getByRole('button', { name: 'Scrape' }).click();
        await expect.poll(() => requests.length).toBe(1);
        await openCentre(page);
        await expect(rows(page)).toContainText('Data Bank');
        await expect(rows(page)).toContainText('Working, please wait…');
        await requests[0].abort();
        await expect.poll(() => page.evaluate(() => window.sbScrape)).toBe('failed');
        await expect(rows(page)).toHaveCount(0);
    });

    test('Image Generation has a row for the prompt until that fails, and says when it makes a video', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings.sd = { ...settings.extension_settings.sd, source: 'google', google_api: 'makersuite', model: 'veo-3.0-generate-001', refine_mode: false };
        });
        const prompts = await hold(page, '**/api/backends/chat-completions/generate');
        const videos = await hold(page, '**/api/google/generate-video');
        await page.evaluate(async () => {
            const { secret_state } = await import('/scripts/secrets.js');
            secret_state.api_key_makersuite = [{ id: 'test', value: '***', label: 'Test', active: true }];
            window.SillyTavern.getContext().extensionSettings.sd.model = 'veo-3.0-generate-001';
            await window.SillyTavern.getContext().selectCharacterById(0);
            (await import('/script.js')).setOnlineStatus('Test model');
        });
        await runCommand(page, '/imagine you');
        await openCentre(page);
        await expect.poll(() => prompts.length).toBe(1);
        await expect(rows(page)).toContainText('Generating image prompt with an LLM…');
        await prompts[0].fulfill({ status: 500, json: { error: { message: 'No model' } } });
        await expect(rows(page)).toHaveCount(0);

        await page.evaluate(() => { window.SillyTavern.getContext().extensionSettings.sd.model = 'veo-3.0-generate-001'; });
        await runCommand(page, '/imagine a lake');
        await expect.poll(() => videos.length).toBe(1);
        await expect(rows(page)).toContainText('Generating a video…');
        await rows(page).getByRole('button', { name: 'Stop' }).click();
        await expect(rows(page)).toHaveCount(0);
    });
});

test.describe('work and failures that had no row and no message', () => {
    const centre = page => page.getByRole('dialog', { name: 'Notifications' });
    const rows = page => centre(page).getByRole('list', { name: 'In Progress' }).getByRole('listitem');
    const entries = page => centre(page).locator('#sb-notification-list').getByRole('listitem');
    const openCentre = async (page) => {
        await page.locator('#sb-topbar-title').click();
        await expect(centre(page)).toBeVisible();
    };
    async function hold(page, address) {
        const requests = [];
        await page.route(address, (route) => { requests.push(route); });
        return requests;
    }
    const answerWith = content => ({ json: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] } });

    test('an image has a row while it gets its caption', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings.caption = { ...settings.extension_settings.caption, source: 'horde', refine_mode: false };
        });
        const requests = await hold(page, '**/api/horde/caption-image');
        await page.evaluate(async () => {
            const sillyTavern = window.SillyTavern.getContext();
            await sillyTavern.selectCharacterById(0);
            sillyTavern.chat.push({ name: 'User', is_user: true, mes: '', send_date: Date.now(), extra: { media: [{ type: 'image', url: '/img/ai4.png' }] } });
        });
        await runCommand(page, `/caption quiet=true mesId=${await page.evaluate(() => window.SillyTavern.getContext().chat.length - 1)}`);
        await expect.poll(() => requests.length).toBe(1);
        await openCentre(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Image caption');
        await expect(rows(page)).toContainText('Writing a caption…');
        await requests[0].fulfill({ json: { caption: 'A test image' } });
        await expect.poll(() => page.evaluate(() => window.sbPipe)).toBe('A test image');
        await expect(rows(page)).toHaveCount(0);
    });

    for (const end of ['success', 'error']) {
        test(`the memory of a conversation has a row while the user refreshes it, until ${end}`, async ({ page }) => {
            const persona = uniquePersona();
            await start(page, (settings) => { settings.user_avatar = persona; });
            const requests = await hold(page, '**/api/backends/chat-completions/generate');
            const { avatar, name } = await page.evaluate(() => {
                const [{ avatar, name }] = window.SillyTavern.getContext().characters;
                return { avatar, name };
            });
            await seedConversation(page, { avatar, chats: [{ messages: Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? 'user' : 'character', mes: `Message ${index}` })) }] });
            await page.evaluate(async (file) => {
                const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                const { ensureConversationChatLoaded } = await import('/scripts/sillybunny-conversation/conversation-store.js');
                await openConversationWorkspaceForAvatar(file, { showToast: false });
                await ensureConversationChatLoaded(file);
                const { handleConversationSlashAction } = await import('/scripts/sillybunny-conversation/timeline-slash-commands.js');
                window.sbMemory = false;
                void handleConversationSlashAction('/summarize').then(() => { window.sbMemory = true; });
            }, avatar);
            await expect.poll(() => requests.length).toBe(1);
            await openCentre(page);
            await expect(rows(page)).toHaveCount(1);
            await expect(rows(page)).toContainText(name);
            await expect(rows(page)).toContainText('Refreshing the current conversation’s memory…');
            await requests[0].fulfill(end === 'success' ? answerWith('- They met.') : { status: 500, json: { error: { message: 'No model' } } });
            await expect.poll(() => page.evaluate(() => window.sbMemory)).toBe(true);
            await expect(rows(page)).toHaveCount(0);
        });
    }

    test('a companion that cannot fix its note says so, and has a row while it tries', async ({ page }) => {
        await start(page);
        let fail = () => {};
        const failed = new Promise((resolve) => { fail = resolve; });
        let isAsked = false;
        // A request that failed can be asked again.
        await page.route('**/api/backends/chat-completions/generate', async (route) => {
            isAsked = true;
            await failed;
            await route.fulfill({ status: 500, json: { error: { message: 'No model' } } }).catch(() => {});
        });
        await page.evaluate(async () => {
            const sillyTavern = window.SillyTavern.getContext();
            await sillyTavern.selectCharacterById(0);
            const { saveAgent } = await import('/scripts/extensions/in-chat-agents/agent-store.js');
            await saveAgent({ id: 'sb-test-companion', name: 'Test Companion', enabled: true, execution: 'companion', prompt: 'Write a note.', companion: { displayMode: 'panel', trigger: 'manual' } });
            sillyTavern.chat.push({ name: sillyTavern.name2, is_user: false, mes: 'An answer', send_date: Date.now(), extra: { inChatAgentCompanionResults: { 'sb-test-companion': { agentName: 'Test Companion', status: 'done', content: 'The earlier note' } } } });
            const { runCompanionAgentOnMessage } = await import('/scripts/extensions/in-chat-agents/companion/companion-runner.js');
            window.sbNote = null;
            void runCompanionAgentOnMessage('sb-test-companion', sillyTavern.chat.length - 1, { repair: true }).then((result) => { window.sbNote = result; });
        });
        await expect.poll(() => isAsked).toBe(true);
        await openCentre(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Test Companion');
        await expect(rows(page)).toContainText('Writing a note…');
        fail();
        await expect.poll(() => page.evaluate(() => window.sbNote?.content), { timeout: 20_000 }).toBe('The earlier note');
        await expect(rows(page)).toHaveCount(0);
        await expect(entries(page).filter({ hasText: 'Test Companion could not fix its note' })).toContainText('The earlier note is still saved');
    });

    test('the files of Vector Storage have one row, with their number', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings.vectors = { ...settings.extension_settings.vectors, source: 'transformers', enabled_files: true, translate_files: false };
            settings.extension_settings.attachments = ['one', 'two', 'three'].map(name => ({ url: `/user/files/sb-${name}.txt`, size: 20, name: `${name}.txt`, created: Date.now() }));
        });
        await page.route('**/user/files/sb-*.txt', route => route.fulfill({ body: 'Some text of a file.' }));
        // The first one is ready, and the other two are not.
        await page.route('**/api/vector/list', route => route.fulfill({ json: [] }));
        const inserts = await hold(page, '**/api/vector/insert');
        await page.evaluate(() => { document.getElementById('vectors_files_vectorize_all').click(); });
        await expect.poll(() => inserts.length).toBe(1);
        await openCentre(page);
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page)).toContainText('Vectorizing your files');
        await expect(rows(page)).toContainText('1 of 3');
        await inserts[0].fulfill({ status: 200 });
        await expect(rows(page)).toContainText('2 of 3');
        await expect.poll(() => inserts.length).toBe(2);
        await inserts[1].fulfill({ status: 500 });
        await expect(rows(page)).toContainText('3 of 3');
        await expect.poll(() => inserts.length).toBe(3);
        await inserts[2].fulfill({ status: 200 });
        await expect(rows(page)).toHaveCount(0);
    });

    test('Guided Impersonate says that it could not start', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings['guided-generations'] = { ...settings.extension_settings['guided-generations'], profileImpersonate1st: 'a-profile-that-is-gone' };
        });
        await page.evaluate(async () => {
            const { guidedImpersonate } = await import('/scripts/extensions/guided-generations/scripts/guidedImpersonate.js');
            await guidedImpersonate();
        });
        await openCentre(page);
        await expect(entries(page).filter({ hasText: 'Guided Impersonate could not start' })).toContainText('Check the connection profile and its associated preset');
    });

    test('an asset that cannot be downloaded says so', async ({ page }) => {
        await start(page);
        await page.route('**/assets-list.json', route => route.fulfill({ json: [{ id: 'rain', type: 'ambient', name: 'Rain on Glass', url: 'https://example.com/rain.mp3', description: 'Rain' }], headers: { 'access-control-allow-origin': '*' } }));
        await page.route('**/api/assets/download', route => route.fulfill({ status: 500 }));
        await page.evaluate(async () => {
            $('#assets-json-url-field').val(`${location.origin}/assets-list.json`);
            $('#assets-connect-button').trigger('click');
        });
        const confirm = page.locator('dialog[open]').getByRole('button', { name: /Continue|Yes|OK|Connect|Load/ }).first();
        await expect(page.locator('#assets_menu .asset-download-button, dialog[open]').first()).toBeAttached();
        if (await confirm.isVisible()) await confirm.click();
        await expect(page.locator('#assets_menu .asset-download-button')).toHaveCount(1);
        await page.locator('#assets_menu .asset-download-button').evaluate(node => node.click());
        await openCentre(page);
        await expect(entries(page).filter({ hasText: '“Rain on Glass” could not be downloaded' })).toContainText('Check the server connection, then try again');
    });

    test('Speak in Conversation mode says that Text-to-Speech is off', async ({ page }) => {
        await start(page, (settings) => {
            settings.extension_settings.disabledExtensions = [...settings.extension_settings.disabledExtensions ?? [], 'tts'];
        });
        await page.evaluate(async () => {
            const { narrateConversationMessage } = await import('/scripts/sillybunny-conversation/tts.js');
            await narrateConversationMessage({ role: 'character', name: 'Nova', mes: 'Hello' }, { manual: true, force: true });
        });
        await openCentre(page);
        await expect(entries(page).filter({ hasText: 'Text-to-Speech is turned off' })).toContainText('Turn it on in Extensions first');
    });
});
