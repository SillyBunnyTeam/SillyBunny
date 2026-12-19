import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { inEngines } from '../../support/engines.js';

/* eslint-disable playwright/no-conditional-in-test -- Chromium and WebKit differ in which mechanism the page picks. */

// Back in a mobile browser tab: one Back closes the top layer, and Back at the root leaves the page. The browser
// has either a CloseWatcher (Chromium for Android) or only the history sentinel (Safari on iOS, Firefox for Android).

test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    contextOptions: { reducedMotion: 'reduce' },
});
test.describe.configure({ timeout: 90_000 });

const READ_ONLY_POSTS = new Set([
    '/api/avatars/get',
    '/api/backgrounds/all',
    '/api/backgrounds/folders',
    '/api/characters/all',
    '/api/characters/chats',
    '/api/characters/get',
    '/api/chats/get',
    '/api/chats/recent',
    '/api/groups/all',
    '/api/image-metadata/all',
    '/api/in-chat-agents/groups/list',
    '/api/presets/defaults',
    '/api/sd/comfy/workflows',
    '/api/secrets/read',
    '/api/server-admin/config/chat-completions/get',
    '/api/server-admin/install-type',
    '/api/stats/get',
    '/api/users/me',
]);

const TINY_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

async function interceptWrites(page, baseURL) {
    const origin = new URL(baseURL).origin;
    let settingsVersion = Date.now();

    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.origin !== origin) {
            return route.abort();
        }

        if (['GET', 'HEAD'].includes(request.method())
            || READ_ONLY_POSTS.has(url.pathname)
            || url.pathname.startsWith('/api/tokenizers/')) {
            return route.fallback();
        }

        if (url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { result: 'ok', version: ++settingsVersion } });
        }

        return route.fulfill({ json: url.pathname.endsWith('/providers') ? [] : {} });
    });
}

/**
 * Boots the app on top of a blank page, so that one Back at the root has somewhere to go.
 * @param {import('@playwright/test').Page} page
 * @param {string} baseURL
 * @param {{ closeWatcher: boolean }} options `false` removes `CloseWatcher` before the page loads, as in Safari and Firefox.
 */
async function boot(page, baseURL, { closeWatcher }) {
    await page.addInitScript(({ keepCloseWatcher }) => {
        if (!keepCloseWatcher) {
            delete window.CloseWatcher;
            return;
        }
        const Native = window.CloseWatcher;
        if (typeof Native !== 'function') return;
        window.__closeWatchers = [];
        window.CloseWatcher = class extends Native {
            constructor(...args) {
                super(...args);
                this.__destroyed = false;
                this.__closed = false;
                this.addEventListener('close', () => {
                    this.__closed = true;
                });
                window.__closeWatchers.push(this);
            }

            destroy() {
                this.__destroyed = true;
                super.destroy();
            }
        };
    }, { keepCloseWatcher: closeWatcher });
    await interceptWrites(page, baseURL);
    await page.goto('about:blank');
    await openQuietChatForSmoke(page, {
        writes: 'stubbed',
        settings: (settings) => {
            settings.power_user.auto_connect = false;
        },
    });
    await page.waitForFunction(() => Boolean(window.SillyBunnyShell?.hasBackTarget));
    await page.evaluate(() => {
        window.__backTestMarker = 'alive';
    });
}

const sentinelOnTop = page => page.evaluate(() => window.history.state?.sbBackSentinel === true);
const appUrl = page => page.url();

async function openSettingsByTap(page) {
    await page.locator('#sb-right-shell-toggle').tap();
    await expect(page.locator('#sb-settings-page')).not.toHaveAttribute('hidden');
}

async function openTestDialog(page) {
    await page.evaluate(() => {
        const dialog = document.createElement('dialog');
        dialog.id = 'sb-back-test-dialog';
        dialog.textContent = 'Back test dialog';
        document.body.appendChild(dialog);
        dialog.showModal();
    });
    await expect(page.locator('#sb-back-test-dialog')).toHaveAttribute('open', '');
}

async function openTestAvatar(page) {
    await page.evaluate(async (src) => {
        const { toggleZoomedAvatar } = await import('/scripts/sillybunny-avatar-viewer.js');
        toggleZoomedAvatar({ file: 'back-test.png', src });
    }, TINY_GIF);
    await expect(page.locator('.zoomed_avatar[forChar="back-test"]')).toBeVisible();
}

const markerSurvives = page => page.evaluate(() => window.__backTestMarker === 'alive');

inEngines(() => {
    test.describe('history sentinel (no CloseWatcher)', () => {
        test('Back closes the layers one by one, never reloads the page, and then leaves instead of being trapped', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: false });
            const root = appUrl(page);
            expect(await sentinelOnTop(page)).toBe(false);

            await openSettingsByTap(page);
            await expect.poll(() => sentinelOnTop(page)).toBe(true);
            const settingsPage = page.locator('#sb-settings-page');

            await openTestDialog(page);
            await page.goBack();
            await expect(page.locator('#sb-back-test-dialog')).not.toHaveAttribute('open', '');
            await expect(settingsPage).not.toHaveAttribute('hidden');
            expect(await markerSurvives(page)).toBe(true);
            expect(appUrl(page)).toBe(root);

            // The sentinel comes back for the layers that remain.
            await expect.poll(() => sentinelOnTop(page)).toBe(true);

            let guard = 0;
            while (await settingsPage.getAttribute('hidden') === null && guard < 6) {
                await page.goBack();
                expect(await markerSurvives(page)).toBe(true);
                guard += 1;
                await expect.poll(async () => (await settingsPage.getAttribute('hidden')) !== null || await sentinelOnTop(page)).toBe(true);
            }
            await expect(settingsPage).toHaveAttribute('hidden', '');
            expect(appUrl(page)).toBe(root);
            await expect.poll(() => sentinelOnTop(page)).toBe(false);

            // At the root the next Back is the browser's own.
            await page.goBack();
            await expect.poll(() => page.url()).toBe('about:blank');
        });

        test('a reload with a layer open starts the page once and leaves no sentinel', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: false });
            await openSettingsByTap(page);
            await expect.poll(() => sentinelOnTop(page)).toBe(true);

            // A reload keeps the sentinel entry. The new page pops it with history.back(), which must stay inside the
            // document: a second load here would mean the browser treats the entry below as another document.
            // A second load would come after the first one, and reloadApp() waits for app_ready, so it would take a second load that arrives before then for the first.
            await page.reload();
            await page.waitForFunction(() => Boolean(window.SillyBunnyShell?.hasBackTarget));
            await page.evaluate(() => {
                window.__backTestMarker = 'alive';
            });
            await expect.poll(() => sentinelOnTop(page)).toBe(false);
            await expect(page.locator('#sb-settings-page')).toHaveAttribute('hidden', '');
            // eslint-disable-next-line playwright/no-wait-for-timeout -- a second load would arrive after the first one settled
            await page.waitForTimeout(1500);
            expect(await markerSurvives(page)).toBe(true);

            await openSettingsByTap(page);
            await expect.poll(() => sentinelOnTop(page)).toBe(true);
            // Settings opens with a page on top of its list, so it takes more than one Back.
            const settingsPage = page.locator('#sb-settings-page');
            let guard = 0;
            while (await settingsPage.getAttribute('hidden') === null && guard < 6) {
                await page.goBack();
                expect(await markerSurvives(page)).toBe(true);
                guard += 1;
                await expect.poll(async () => (await settingsPage.getAttribute('hidden')) !== null || await sentinelOnTop(page)).toBe(true);
            }
            await expect(settingsPage).toHaveAttribute('hidden', '');
            await expect.poll(() => sentinelOnTop(page)).toBe(false);
        });

        test('closing a layer with its own button leaves no sentinel behind', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: false });
            await openSettingsByTap(page);
            await expect.poll(() => sentinelOnTop(page)).toBe(true);

            await page.evaluate(() => document.getElementById('sb-settings-close')?.click());
            await expect(page.locator('#sb-settings-page')).toHaveAttribute('hidden', '');
            await expect.poll(() => sentinelOnTop(page)).toBe(false);

            await page.goBack();
            await expect.poll(() => page.url()).toBe('about:blank');
        });

        test('Back closes a zoomed avatar and the page stays', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: false });
            const root = appUrl(page);
            await openTestAvatar(page);
            await expect.poll(() => sentinelOnTop(page)).toBe(true);

            await page.goBack();
            await expect(page.locator('.zoomed_avatar[forChar="back-test"]')).toHaveCount(0);
            expect(await markerSurvives(page)).toBe(true);
            expect(appUrl(page)).toBe(root);
            await expect.poll(() => sentinelOnTop(page)).toBe(false);
        });
    });

    // CloseWatcher is a Chromium feature: Firefox and WebKit have none, and they use the history sentinel of the groups above.
    test.describe('CloseWatcher', { tag: ['@no-firefox', '@no-webkit'] }, () => {
        const activeWatchers = page => page.evaluate(() => (window.__closeWatchers ?? [])
            .filter(watcher => !watcher.__destroyed && !watcher.__closed).length);
        const requestCloseOnNewest = page => page.evaluate(() => {
            const active = (window.__closeWatchers ?? []).filter(watcher => !watcher.__destroyed && !watcher.__closed);
            active.at(-1)?.requestClose();
        });

        test('one watcher is armed while a layer is open, requestClose() closes exactly one layer, and nothing stays armed at the root', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: true });
            expect(await page.evaluate(() => typeof window.CloseWatcher)).toBe('function');
            expect(await activeWatchers(page)).toBe(0);

            await openSettingsByTap(page);
            await expect.poll(() => activeWatchers(page)).toBe(1);
            expect(await sentinelOnTop(page)).toBe(false);

            // A dialog on top: the page keeps one watcher and it is the newest.
            const created = await page.evaluate(() => window.__closeWatchers.length);
            await openTestDialog(page);
            await expect.poll(() => page.evaluate(() => window.__closeWatchers.length)).toBeGreaterThan(created);
            expect(await activeWatchers(page)).toBe(1);

            const settingsPage = page.locator('#sb-settings-page');
            await requestCloseOnNewest(page);
            await expect(page.locator('#sb-back-test-dialog')).not.toHaveAttribute('open', '');
            await expect(settingsPage).not.toHaveAttribute('hidden');
            await expect.poll(() => activeWatchers(page)).toBe(1);

            let guard = 0;
            while (await settingsPage.getAttribute('hidden') === null && guard < 6) {
                await requestCloseOnNewest(page);
                guard += 1;
                await expect.poll(async () => (await settingsPage.getAttribute('hidden')) !== null || await activeWatchers(page) === 1).toBe(true);
            }
            await expect(settingsPage).toHaveAttribute('hidden', '');
            await expect.poll(() => activeWatchers(page)).toBe(0);
            expect(await markerSurvives(page)).toBe(true);
        });

        test('closing a layer with its own button disarms the watcher', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: true });
            await openSettingsByTap(page);
            await expect.poll(() => activeWatchers(page)).toBe(1);

            await page.evaluate(() => document.getElementById('sb-settings-close')?.click());
            await expect(page.locator('#sb-settings-page')).toHaveAttribute('hidden', '');
            await expect.poll(() => activeWatchers(page)).toBe(0);
        });

        test('requestClose() closes a zoomed avatar', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: true });
            await openTestAvatar(page);
            await expect.poll(() => activeWatchers(page)).toBe(1);

            await requestCloseOnNewest(page);
            await expect(page.locator('.zoomed_avatar[forChar="back-test"]')).toHaveCount(0);
            await expect.poll(() => activeWatchers(page)).toBe(0);
        });

        test('Escape on a touch device with a keyboard closes one layer, not two, and the watcher is armed again after it', async ({ page, baseURL }) => {
            await boot(page, baseURL, { closeWatcher: true });
            await openSettingsByTap(page);
            await openTestDialog(page);
            await expect.poll(() => activeWatchers(page)).toBe(1);

            await page.keyboard.press('Escape');
            await expect(page.locator('#sb-back-test-dialog')).not.toHaveAttribute('open', '');
            await expect(page.locator('#sb-settings-page')).not.toHaveAttribute('hidden');
            await expect.poll(() => activeWatchers(page)).toBe(1);
        });
    });
});
