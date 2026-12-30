import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SHELL_BRIDGE_SCRIPT = readFileSync(
    resolve(__dirname, '../../../android/app/src/main/assets/web/shell-bridge.js'),
    'utf8',
);

const ANDROID_WEBVIEW_USER_AGENT = 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/AP3A.241005.015; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36';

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

test.use({
    viewport: { width: 390, height: 844 },
    userAgent: ANDROID_WEBVIEW_USER_AGENT,
    hasTouch: true,
    isMobile: true,
    contextOptions: { reducedMotion: 'reduce' },
});
test.describe.configure({ timeout: 60_000 });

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

async function installAndroidHostHarness(page) {
    // Runs before shell-bridge.js to emulate WebViewCompat.addWebMessageListener("sillybunnyHost").
    await page.addInitScript(() => {
        const listeners = new Set();
        const messages = [];
        window.__androidHostMessages = messages;
        window.__androidHostDeliver = (payload) => {
            const event = { data: JSON.stringify(payload) };
            for (const listener of Array.from(listeners)) {
                listener(event);
            }
        };
        window.sillybunnyHost = {
            postMessage(raw) {
                messages.push(JSON.parse(raw));
            },
            addEventListener(type, listener) {
                if (type === 'message' && typeof listener === 'function') {
                    listeners.add(listener);
                }
            },
        };
    });
    // Runs the real packaged Android WebView document-start bridge script.
    await page.addInitScript({ content: SHELL_BRIDGE_SCRIPT });
}

async function bootAppWithAndroidHost(page, baseURL) {
    await installAndroidHostHarness(page);
    await interceptWrites(page, baseURL);
    await openQuietChatForSmoke(page, {
        writes: 'stubbed',
        settings: (settings) => {
            settings.power_user.auto_connect = false;
        },
    });
}

test.describe('Android APK WebView host bridge', () => {
    test('hides sillybunnyHost global, reports ready, and steps Back cleanly across stacked mobile surfaces', async ({ page, baseURL }) => {
        await bootAppWithAndroidHost(page, baseURL);

        // 1. Security + handshake: global sillybunnyHost was removed; ready posted with doc token.
        const initCheck = await page.evaluate(() => ({
            hasGlobal: Object.prototype.hasOwnProperty.call(window, 'sillybunnyHost'),
            readyMessage: window.__androidHostMessages.find(m => m.t === 'ready') ?? null,
            hasBackTarget: window.SillyBunnyShell.hasBackTarget(),
        }));
        expect(initCheck.hasGlobal).toBe(false);
        expect(initCheck.readyMessage?.t).toBe('ready');
        expect(typeof initCheck.readyMessage?.doc).toBe('string');
        expect(initCheck.readyMessage.doc.length).toBeGreaterThanOrEqual(16);
        expect(initCheck.hasBackTarget).toBe(false);

        const latestBackState = () => page.evaluate(() => {
            const states = window.__androidHostMessages.filter(m => m.t === 'backState');
            return states.length > 0 ? states[states.length - 1].canDismiss : null;
        });
        const sendNativeBack = () => page.evaluate(() => {
            const before = window.__androidHostMessages.filter(m => m.t === 'backResult').length;
            window.__androidHostDeliver({ t: 'back' });
            const results = window.__androidHostMessages.filter(m => m.t === 'backResult');
            return results.length > before ? results[results.length - 1] : null;
        });

        // 2. An unnamed Settings open starts on its list; Back closes the page.
        await page.locator('#sb-left-shell-toggle').click();
        const settingsPage = page.locator('#sb-settings-page');
        await expect(settingsPage).not.toHaveAttribute('hidden');
        await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
        await expect.poll(latestBackState).toBe(true);

        await page.locator('#sb-settings-search-toggle').click();
        await expect(page.locator('#sb-settings-search-row')).toHaveClass(/is-expanded/);
        await expect.poll(latestBackState).toBe(true);
        const settingsSearchBack = await sendNativeBack();
        expect(settingsSearchBack?.handled).toBe(true);
        await expect(page.locator('#sb-settings-search-row')).not.toHaveClass(/is-expanded/);
        await expect(settingsPage).not.toHaveAttribute('hidden');
        await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
        await expect.poll(latestBackState).toBe(true);

        // Open a native <dialog> on top of Settings -> Back must dismiss ONLY the dialog first.
        await page.evaluate(() => {
            const dialog = document.createElement('dialog');
            dialog.id = 'sb-test-android-back-dialog';
            dialog.textContent = 'Android Back dialog test';
            document.body.appendChild(dialog);
            dialog.showModal();
        });
        await expect(page.locator('#sb-test-android-back-dialog')).toHaveAttribute('open', '');

        const dialogBack = await sendNativeBack();
        expect(dialogBack?.handled).toBe(true);
        await expect(page.locator('#sb-test-android-back-dialog')).not.toHaveAttribute('open', '');
        await expect(settingsPage).not.toHaveAttribute('hidden');
        await expect.poll(latestBackState).toBe(true);

        // Next Back closes the Settings page completely.
        const closeSettingsBack = await sendNativeBack();
        expect(closeSettingsBack?.handled).toBe(true);
        await expect(settingsPage).toHaveAttribute('hidden', '');
        expect(await page.evaluate(() => window.SillyBunnyShell.hasBackTarget())).toBe(false);

        // 3. Universal search opens -> native Back dismisses it.
        await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
        const searchOverlay = page.locator('#sb-universal-search');
        await expect(searchOverlay).toHaveClass(/\bis-open\b/);
        await expect.poll(latestBackState).toBe(true);

        const searchBack = await sendNativeBack();
        expect(searchBack?.handled).toBe(true);
        await expect(searchOverlay).not.toHaveClass(/\bis-open\b/);
        await expect(page.getByText('Go back again to minimise SillyBunny')).toHaveCount(0);

        // 4. Clean up test dialog node.
        await page.evaluate(() => document.getElementById('sb-test-android-back-dialog')?.remove());
    });

    test('says that the next Back minimises, in a toast that leaves by itself, and arms again after it', async ({ page, baseURL }) => {
        await bootAppWithAndroidHost(page, baseURL);
        await showToasts(page);
        const latestBackState = () => page.evaluate(() => window.__androidHostMessages.findLast(m => m.t === 'backState')?.canDismiss ?? null);
        const sendNativeBack = () => page.evaluate(() => {
            window.__androidHostDeliver({ t: 'back' });
            return window.__androidHostMessages.findLast(m => m.t === 'backResult').handled;
        });
        const notice = page.locator('#sb-toast-overlay > .sb-form-toast', { hasText: 'Go back again to minimise SillyBunny' });
        await expect.poll(latestBackState).toBe(true);

        // Another message is on screen: the notice must not wait behind it.
        await page.evaluate(() => { window.toastr.info('Something else'); });
        expect(await sendNativeBack()).toBe(true);
        await expect(notice).toBeVisible();
        await expect(notice).toBeInViewport({ ratio: 1 });
        await expect.poll(latestBackState).toBe(false);
        const composer = await page.locator('#send_form').boundingBox();
        await expect.poll(async () => {
            const box = await notice.boundingBox();
            return box.y + box.height <= composer.y;
        }).toBe(true);

        // It leaves without a press, and then the next Back shows it again.
        await expect(notice).toHaveCount(0, { timeout: 15_000 });
        await expect.poll(latestBackState).toBe(true);
        expect(await sendNativeBack()).toBe(true);
        await expect(notice).toBeVisible();

        // Other code clears every toast, which toastr reports to nobody.
        await expect.poll(latestBackState).toBe(false);
        await page.evaluate(() => window.toastr.clear());
        await expect(notice).toHaveCount(0);
        await expect.poll(latestBackState).toBe(true);

        // A newer message with a button takes its place at once.
        expect(await sendNativeBack()).toBe(true);
        await expect.poll(latestBackState).toBe(false);
        await page.evaluate(() => { window.toastr.info('Deleted <button>Undo</button>', '', { escapeHtml: false }); });
        await expect(notice).toBeHidden();
        await expect.poll(latestBackState).toBe(true);
    });

    test('streams native IME insets to --sb-keyboard-inset without triggering root position:fixed flash', async ({ page, baseURL }) => {
        await bootAppWithAndroidHost(page, baseURL);

        // Spy on document.documentElement.style.position mutations during native IME animation frames.
        await page.evaluate(() => {
            window.__rootPositionWrites = [];
            const observer = new MutationObserver(() => {
                if (document.documentElement.style.position) {
                    window.__rootPositionWrites.push(document.documentElement.style.position);
                }
            });
            observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
            window.__rootPositionObserver = observer;
            window.__hostInsetEvents = [];
            window.addEventListener('sb:host-keyboard-inset', (event) => {
                window.__hostInsetEvents.push(event.detail?.insetPx);
            });
        });

        const hostEvents = [];
        for (const px of [80, 180, 310, 140, 0]) {
            await page.evaluate((value) => {
                window.__androidHostDeliver({ t: 'imeInset', px: value });
            }, px);
            await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            const cssValue = await page.evaluate(() =>
                document.documentElement.style.getPropertyValue('--sb-keyboard-inset').trim(),
            );
            expect(cssValue).toBe(`${px}px`);
            hostEvents.push(px);
        }

        const result = await page.evaluate(() => {
            window.__rootPositionObserver?.disconnect();
            return {
                positionWrites: window.__rootPositionWrites,
                receivedEvents: window.__hostInsetEvents,
                overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            };
        });

        expect(result.receivedEvents).toEqual(hostEvents);
        expect(result.positionWrites).toEqual([]);
        expect(result.overflowX).toBeLessThanOrEqual(1);
    });

    test('syncs light and dark theme surface colors to Android system bars and forwards haptics', async ({ page, baseURL }) => {
        await bootAppWithAndroidHost(page, baseURL);

        await page.evaluate(() => {
            document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgba(250, 250, 250, 1)');
        });
        await expect.poll(() => page.evaluate(() => {
            const bars = window.__androidHostMessages.filter(m => m.t === 'themeBar');
            const latest = bars[bars.length - 1];
            return latest ? `${latest.dark}:${latest.color}` : null;
        })).toBe('false:#fafafa');

        await page.evaluate(() => {
            document.documentElement.style.setProperty('--SmartThemeBlurTintColor', 'rgba(30, 30, 30, 1)');
            window.SillyBunnyShell.triggerHaptic('tap');
            window.SillyBunnyShell.triggerHaptic('invalid-kind');
        });
        await expect.poll(() => page.evaluate(() => {
            const bars = window.__androidHostMessages.filter(m => m.t === 'themeBar');
            const latest = bars[bars.length - 1];
            return latest ? `${latest.dark}:${latest.color}` : null;
        })).toBe('true:#1e1e1e');
        // The header bar colours come from the real #top-bar, whose background is a relative colour.
        const header = await page.evaluate(() => {
            const bars = window.__androidHostMessages.filter(m => m.t === 'themeBar');
            return bars[bars.length - 1]?.header ?? null;
        });
        expect(header?.color).toMatch(/^#[0-9a-f]{6}$/);
        expect(header?.foreground).toMatch(/^#[0-9a-f]{6}$/);
        expect(header?.color).not.toBe(header?.foreground);

        const haptics = await page.evaluate(() =>
            window.__androidHostMessages.filter(m => m.t === 'haptic').map(m => m.kind),
        );
        expect(haptics).toContain('tap');
        expect(haptics).not.toContain('invalid-kind');
    });
});
