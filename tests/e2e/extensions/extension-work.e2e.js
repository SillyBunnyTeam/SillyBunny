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
