import { expect, test } from '@playwright/test';
import {
    getChatScrollSnapshot,
    installSyntheticLongChat,
    openReadyChat,
    selectSampleCharacter,
    waitForAnimationFrames,
} from '../../support/helpers/chat-scroll-regression-helpers.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * One source of truth for the part of the page that the on-screen keyboard leaves visible
 * (`getVisibleViewportRect()` in viewport-coordinator.js).
 *
 * The Android app's WebView keeps its size and never shrinks `visualViewport` for the keyboard: the native host reports the
 * keyboard height, which `setHostKeyboardInset()` receives. A browser reports it through `visualViewport`, which Chromium
 * emulation cannot shrink, so the browser tests replace it with an event target before the app loads, as the iOS specs do.
 */

test.use({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    contextOptions: { reducedMotion: 'reduce' },
});
test.describe.configure({ timeout: 90_000 });

const VIEWPORT_HEIGHT = 844;
const KEYBOARD = 300;
const KEYBOARD_TOP = VIEWPORT_HEIGHT - KEYBOARD;
const ANDROID_CHROME_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const SHELL_HEIGHT = '--sb-shell-viewport-height';
const KEYBOARD_INSET = '--sb-keyboard-inset';

const readRootProperty = (page, name) => page.evaluate(property => document.documentElement.style.getPropertyValue(property), name);

async function boot(page) {
    await bootApp(page, { writes: 'stubbed' });
}

/** What the Android shell bridge does for the page: a frozen host handle, and the inset in CSS pixels per frame. */
async function installAndroidHost(page) {
    await page.addInitScript(() => {
        Object.defineProperty(window, Symbol.for('sillybunny.androidHost'), { value: Object.freeze({}), configurable: false });
    });
}

async function setHostKeyboard(page, inset) {
    await page.evaluate(async px => {
        const { setHostKeyboardInset } = await import('/scripts/viewport-coordinator.js');
        setHostKeyboardInset(px);
    }, inset);
}

/** A `visualViewport` that a test can shrink, from before the first script of the app runs. */
async function installSimulatedVisualViewport(page) {
    await page.addInitScript(() => {
        const viewport = new EventTarget();
        let keyboard = 0;
        let zoom = 1;
        Object.defineProperties(viewport, {
            width: { get: () => innerWidth / zoom },
            height: { get: () => (innerHeight - keyboard) / zoom },
            scale: { get: () => zoom },
            offsetTop: { value: 0 },
            offsetLeft: { value: 0 },
        });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
        window.__setSimulatedKeyboard = height => {
            keyboard = height;
            viewport.dispatchEvent(new Event('resize'));
        };
        window.__setSimulatedZoom = scale => {
            zoom = scale;
            viewport.dispatchEvent(new Event('resize'));
        };
    });
}

const setSimulatedKeyboard = (page, height) => page.evaluate(value => window.__setSimulatedKeyboard(value), height);

const TEXT_FIELD = 'input:not([type]), input[type="text"], input[type="number"], input[type="search"], textarea';

/**
 * Opens Messages, a long settings page that is built lazily, and marks a text field that sits in the lower part of the phone
 * once the page is scrolled to put it there, where the keyboard will cover it.
 */
async function openLongSettingsPage(page) {
    await openPage(page, 'right:messages');
    await expect.poll(() => page.evaluate(([selector, keyboardTop]) => {
        for (const scroller of document.querySelectorAll('.sb-shell-panel-active .sb-shell-panel-scroller')) {
            if (!(scroller instanceof HTMLElement) || scroller.getClientRects().length === 0 || scroller.scrollHeight < scroller.clientHeight + 200) continue;
            const fields = Array.from(scroller.querySelectorAll(selector)).filter(field => field instanceof HTMLElement
                && !field.disabled && !field.readOnly && field.getClientRects().length > 0 && getComputedStyle(field).visibility !== 'hidden');
            for (const field of fields.reverse()) {
                scroller.scrollTop += field.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom + 12;
                if (field.getBoundingClientRect().bottom > keyboardTop + 20) {
                    field.dataset.qaLowField = 'true';
                    return true;
                }
            }
        }
        return false;
    }, [TEXT_FIELD, KEYBOARD_TOP]), { timeout: 20_000 }).toBe(true);
}

inEngines(() => {
    test('Android host: a field low in Settings is scrolled above the keyboard, and a tab switch keeps the reduced shell', async ({ page }) => {
        await installAndroidHost(page);
        await boot(page);
        await openLongSettingsPage(page);

        const field = page.locator('[data-qa-low-field="true"]');
        await field.focus();
        await waitForAnimationFrames(page, 3);
        const before = await field.evaluate(node => node.getBoundingClientRect().bottom);
        expect(before, 'the field starts low, where the keyboard will cover it').toBeGreaterThan(KEYBOARD_TOP);
        expect(await readRootProperty(page, SHELL_HEIGHT)).not.toBe(`${KEYBOARD_TOP}px`);

        await setHostKeyboard(page, KEYBOARD);

        await expect.poll(() => readRootProperty(page, SHELL_HEIGHT)).toBe(`${KEYBOARD_TOP}px`);
        await expect.poll(() => field.evaluate(node => node.getBoundingClientRect().bottom)).toBeLessThanOrEqual(KEYBOARD_TOP);
        expect(await readRootProperty(page, KEYBOARD_INSET)).toBe(`${KEYBOARD}px`);

        // A tab switch syncs the shell without a viewport frame. It must read the host's keyboard, not the full-height visual viewport.
        await openPage(page, 'right:appearance');
        await waitForAnimationFrames(page, 10);
        await expect.poll(() => readRootProperty(page, SHELL_HEIGHT)).toBe(`${KEYBOARD_TOP}px`);

        await setHostKeyboard(page, 0);
        await expect.poll(() => readRootProperty(page, SHELL_HEIGHT)).toBe(`${VIEWPORT_HEIGHT}px`);
    });

    test('Android host: the coordinator does not write a second keyboard inset from visualViewport', async ({ page }) => {
        await installAndroidHost(page);
        await installSimulatedVisualViewport(page);
        await boot(page);
        await selectSampleCharacter(page);
        await page.locator('#send_textarea').focus();
        await expect(page.locator('#send_textarea')).toBeFocused();

        await setSimulatedKeyboard(page, KEYBOARD);
        await waitForAnimationFrames(page, 4);
        expect(await readRootProperty(page, KEYBOARD_INSET)).toBe('');

        await setHostKeyboard(page, 120);
        expect(await readRootProperty(page, KEYBOARD_INSET)).toBe('120px');
        await setSimulatedKeyboard(page, 0);
        await waitForAnimationFrames(page, 4);
        expect(await readRootProperty(page, KEYBOARD_INSET)).toBe('120px');
    });

    test.describe('a mobile browser that reports the keyboard through visualViewport', () => {
        async function openPickerSheet(page) {
            await page.evaluate(async () => {
                const { openPicker } = await import('/scripts/sillybunny-editor/picker.js');
                const trigger = document.createElement('button');
                trigger.id = 'qa-picker-trigger';
                trigger.type = 'button';
                trigger.textContent = 'Open';
                document.body.append(trigger);
                openPicker({
                    trigger,
                    title: 'Keyboard',
                    items: Array.from({ length: 40 }, (_, index) => ({ value: index, label: `Choice ${index}` })),
                    onSelect: () => {},
                });
            });
            const sheet = page.locator('.sb-action-sheet.sb-picker-sheet');
            await expect(sheet).toBeVisible();
            await expect.poll(() => sheet.evaluate(node => node.getAnimations().length)).toBe(0);
            return sheet;
        }

        const bottomOf = locator => locator.evaluate(node => node.getBoundingClientRect().bottom);

        test('a picker sheet rises above the keyboard while its search field has focus, and rests at the bottom otherwise', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await boot(page);
            const sheet = await openPickerSheet(page);
            const search = sheet.locator('.sb-picker__search');

            await search.evaluate(node => node.blur());
            expect(await bottomOf(sheet)).toBeCloseTo(VIEWPORT_HEIGHT, 0);
            expect(['', '0px']).toContain(await readRootProperty(page, KEYBOARD_INSET));

            // The viewport shrinks while nothing takes text: a zoom or a browser bar, not a keyboard.
            await setSimulatedKeyboard(page, KEYBOARD);
            await waitForAnimationFrames(page, 4);
            expect(['', '0px']).toContain(await readRootProperty(page, KEYBOARD_INSET));
            expect(await bottomOf(sheet)).toBeCloseTo(VIEWPORT_HEIGHT, 0);

            await search.focus();
            await expect.poll(() => readRootProperty(page, KEYBOARD_INSET)).toBe(`${KEYBOARD}px`);
            await expect.poll(() => bottomOf(sheet)).toBeLessThanOrEqual(KEYBOARD_TOP);
            expect(await bottomOf(sheet)).toBeGreaterThan(KEYBOARD_TOP - 4);

            await search.evaluate(node => node.blur());
            await expect.poll(() => readRootProperty(page, KEYBOARD_INSET)).toBe('0px');
            await expect.poll(() => bottomOf(sheet)).toBeCloseTo(VIEWPORT_HEIGHT, 0);
        });

        test('the sheet follows the keyboard down when it goes away', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await boot(page);
            const sheet = await openPickerSheet(page);
            await sheet.locator('.sb-picker__search').focus();
            await setSimulatedKeyboard(page, KEYBOARD);
            await expect.poll(() => bottomOf(sheet)).toBeLessThanOrEqual(KEYBOARD_TOP);

            await setSimulatedKeyboard(page, 0);
            await expect.poll(() => readRootProperty(page, KEYBOARD_INSET)).toBe('0px');
            await expect.poll(() => bottomOf(sheet)).toBeCloseTo(VIEWPORT_HEIGHT, 0);
        });

        test('a pinch-zoom does not lift a sheet, even with the search field focused', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await boot(page);
            const sheet = await openPickerSheet(page);
            await sheet.locator('.sb-picker__search').focus();
            await page.evaluate(() => window.__setSimulatedZoom(2));
            await waitForAnimationFrames(page, 4);
            expect(['', '0px']).toContain(await readRootProperty(page, KEYBOARD_INSET));
            expect(await bottomOf(sheet)).toBeCloseTo(VIEWPORT_HEIGHT, 0);
        });

        test('a composer menu sheet rests exactly on the inset, which the shell height does not take off a second time', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await boot(page);
            await selectSampleCharacter(page);
            await page.locator('#options_button').click();
            const menu = page.locator('#options[data-sb-menu-sheet]');
            await expect(menu).toBeVisible();
            await expect.poll(() => menu.evaluate(node => node.getAnimations().length)).toBe(0);
            expect(await bottomOf(menu)).toBeCloseTo(VIEWPORT_HEIGHT, 0);

            // The coordinator writes this property while a text field has focus; the menu takes no focus of a text field, so write it as the coordinator does.
            await page.evaluate(inset => document.documentElement.style.setProperty('--sb-keyboard-inset', `${inset}px`), KEYBOARD);
            await expect.poll(() => bottomOf(menu)).toBeCloseTo(KEYBOARD_TOP, 0);
        });
    });

    // The shell shrinks the chat when the keyboard opens. At the bottom the newest message stays above the
    // keyboard; away from the bottom the view does not move. The re-pin comes from the chat block resize observer in
    // RossAscends-mods.js, which exists only where the browser supports `field-sizing`, with either rollout state.
    for (const rolloutEnabled of [true, false]) {
        test.describe(`chat view while the keyboard opens (lifecycle rollout ${rolloutEnabled ? 'on' : 'off'})`, () => {
            // isMobile() reads the user agent. The chat block resize observer compensates for a shrinking chat only on a desktop agent.
            test.use({ userAgent: ANDROID_CHROME_USER_AGENT });

            async function openChatWithKeyboardSupport(page) {
                await page.addInitScript((enabled) => {
                    localStorage.setItem('sillybunny.chatRenderLifecycle.enabled', String(enabled));
                }, rolloutEnabled);
                await installSimulatedVisualViewport(page);
                await openReadyChat(page, { writes: 'stubbed' });
                await installSyntheticLongChat(page, { messageCount: 48 });
                // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the chat load bottom lock (the last CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS entry plus CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS in chat-render-lifecycle/scroll-state.js), which no test can read.
                await page.waitForTimeout(2800);
                expect(await page.evaluate(() => CSS.supports('field-sizing', 'content')), 'the re-pin needs field-sizing support').toBe(true);
            }

            test('with the view at the bottom, the newest message stays above the keyboard', async ({ page }) => {
                await openChatWithKeyboardSupport(page);
                await page.evaluate(() => window.SillyTavern.getContext().scrollChatToBottom({ force: true }));
                await waitForAnimationFrames(page, 4);
                const before = await getChatScrollSnapshot(page);
                expect(before.bottomDelta).toBeLessThanOrEqual(2);

                await setSimulatedKeyboard(page, KEYBOARD);

                await expect.poll(async () => (await getChatScrollSnapshot(page)).clientHeight).toBeLessThan(before.clientHeight - 100);
                await expect.poll(async () => (await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);
            });

            test('with the view above the bottom, the keyboard does not move the view', async ({ page }) => {
                await openChatWithKeyboardSupport(page);
                await page.evaluate(() => {
                    const chat = document.querySelector('#chat');
                    chat.scrollTop = chat.scrollHeight - chat.clientHeight - 600;
                });
                await waitForAnimationFrames(page, 4);
                const before = await getChatScrollSnapshot(page);
                expect(before.bottomDelta).toBeGreaterThan(500);

                await setSimulatedKeyboard(page, KEYBOARD);

                await expect.poll(async () => (await getChatScrollSnapshot(page)).clientHeight).toBeLessThan(before.clientHeight - 100);
                await waitForAnimationFrames(page, 10);
                const after = await getChatScrollSnapshot(page);
                expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(2);
                expect(after.bottomDelta).toBeGreaterThan(before.bottomDelta + 100);
            });
        });
    }
});
