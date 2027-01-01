import { expect, test } from '@playwright/test';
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
