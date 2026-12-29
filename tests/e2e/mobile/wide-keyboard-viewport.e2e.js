import { expect, test } from '@playwright/test';
import {
    getChatScrollSnapshot,
    installSyntheticLongChat,
    openReadyChat,
    selectSampleCharacter,
    waitForAnimationFrames,
} from '../../support/helpers/chat-scroll-regression-helpers.js';
import { resetConversations, seedConversation, uniquePersona } from '../../support/helpers/conversation-seed.js';
import {
    installAndroidHost,
    installSimulatedVisualViewport,
    setHostKeyboard,
    setSimulatedKeyboard,
    setSimulatedZoom,
} from '../../support/helpers/on-screen-keyboard.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * An on-screen keyboard above the phone layout: a tablet, an unfolded phone or a window of the Android app (#1236). The
 * layout there is as tall as the window, so it has to give the keyboard its room, or the keyboard covers the field that the
 * user types in.
 */

const TABLET_APP_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; SM-P619 Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Safari/537.36';
// Browsers on a large tablet ask for the desktop site, so the page cannot tell them from a computer by their name.
const TABLET_BROWSER_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

test.use({ isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 90_000 });

const boxOf = locator => locator.evaluate(node => {
    const { top, bottom } = node.getBoundingClientRect();
    return { top, bottom };
});
const bottomOf = async locator => (await boxOf(locator)).bottom;

async function focusAtLowerEdge(field) {
    await field.evaluate(node => {
        node.scrollIntoView({ block: 'end' });
        node.focus({ preventScroll: true });
    });
    await expect(field).toBeFocused();
}

async function openLongChatAtBottom(page) {
    await openReadyChat(page, { writes: 'stubbed' });
    await installSyntheticLongChat(page, { messageCount: 24 });
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the chat load bottom lock (the last CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS entry plus CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS in chat-render-lifecycle/scroll-state.js), which no test can read.
    await page.waitForTimeout(2800);
    await page.evaluate(() => window.SillyTavern.getContext().scrollChatToBottom({ force: true }));
    await waitForAnimationFrames(page, 4);
    expect((await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);
}

inEngines(() => {
    test.describe('in the Android app', () => {
        test.use({ userAgent: TABLET_APP_USER_AGENT });

        for (const { name, width, height, keyboard } of [
            { name: 'the tablet window of #1236', width: 1333, height: 684, keyboard: 266 },
            { name: 'a tablet in portrait', width: 800, height: 1160, keyboard: 320 },
        ]) {
            test.describe(`${name}`, () => {
                test.use({ viewport: { width, height } });
                const keyboardTop = height - keyboard;

                test('the composer and the newest message stay above the keyboard, and the layout returns when it closes', async ({ page }) => {
                    await installAndroidHost(page);
                    await openLongChatAtBottom(page);
                    const composer = page.locator('#send_textarea');
                    const shell = page.locator('#sheld');
                    await composer.focus();
                    const closed = await boxOf(shell);
                    expect(await bottomOf(composer), 'the composer starts where the keyboard will cover it').toBeGreaterThan(keyboardTop);

                    await setHostKeyboard(page, keyboard);
                    await expect.poll(() => bottomOf(shell)).toBeLessThanOrEqual(keyboardTop);
                    expect(await bottomOf(shell)).toBeGreaterThan(keyboardTop - 3);
                    expect(await bottomOf(composer)).toBeLessThanOrEqual(keyboardTop);
                    expect((await boxOf(shell)).top).toBeCloseTo(closed.top, 0);
                    await expect.poll(async () => (await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);

                    await setHostKeyboard(page, 0);
                    await expect.poll(() => bottomOf(shell)).toBeCloseTo(closed.bottom, 0);
                    await expect.poll(async () => (await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);
                });
            });
        }

        test.describe('at 1333x684', () => {
            test.use({ viewport: { width: 1333, height: 684 } });
            const KEYBOARD = 266;
            const KEYBOARD_TOP = 684 - KEYBOARD;

            test('Visual Novel mode keeps its low chat and rests it on the keyboard', async ({ page }) => {
                await installAndroidHost(page);
                await openReadyChat(page, { writes: 'stubbed' });
                await page.evaluate(() => document.body.classList.add('waifuMode'));
                const shell = page.locator('#sheld');
                await page.locator('#send_textarea').focus();
                const closed = await boxOf(shell);
                expect(closed.top).toBeCloseTo(684 * 0.6, 0);

                await setHostKeyboard(page, KEYBOARD);
                await expect.poll(() => bottomOf(shell)).toBeCloseTo(KEYBOARD_TOP, 0);
                const open = await boxOf(shell);
                expect(open.bottom - open.top).toBeCloseTo(closed.bottom - closed.top, 0);
                expect(await bottomOf(page.locator('#send_textarea'))).toBeLessThanOrEqual(KEYBOARD_TOP);
            });

            test('the text of a message that is edited in place stays above the composer', async ({ page }) => {
                await installAndroidHost(page);
                await openLongChatAtBottom(page);
                await page.locator('#chat .last_mes .mes_edit').evaluate(button => button.click());
                const field = page.locator('#curEditTextarea');
                await focusAtLowerEdge(field);
                expect(await bottomOf(field)).toBeGreaterThan(KEYBOARD_TOP);

                await setHostKeyboard(page, KEYBOARD);
                const chat = page.locator('#chat');
                await expect.poll(() => bottomOf(chat)).toBeLessThan(KEYBOARD_TOP);
                await expect.poll(async () => await bottomOf(field) - await bottomOf(chat)).toBeLessThanOrEqual(1);
                expect(await bottomOf(field)).toBeGreaterThan((await boxOf(chat)).top);
            });

            test('a docked side panel ends at the keyboard and shows the field that has focus', async ({ page }) => {
                await installAndroidHost(page);
                await openReadyChat(page, { writes: 'stubbed' });
                await page.evaluate(() => window.SillyBunnySidePanels.openSidePanel('floatingPrompt', { opener: document.getElementById('send_textarea') }));
                const panel = page.locator('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"]');
                await expect(panel).toBeVisible();
                await expect(page.locator('body')).toHaveClass(/\bsb-has-docked-panel\b/);
                const field = page.locator('#extension_default_interval');
                await focusAtLowerEdge(field);
                expect(await bottomOf(field)).toBeGreaterThan(KEYBOARD_TOP);

                await setHostKeyboard(page, KEYBOARD);
                await expect.poll(() => bottomOf(panel)).toBeLessThanOrEqual(KEYBOARD_TOP);
                await expect.poll(() => bottomOf(field)).toBeLessThan(KEYBOARD_TOP + 1);
            });

            test('a docked side panel moves with Visual Novel mode when the keyboard opens and closes', async ({ page }) => {
                await installAndroidHost(page);
                await openReadyChat(page, { writes: 'stubbed' });
                await page.evaluate(() => {
                    document.body.classList.add('waifuMode');
                    window.SillyBunnySidePanels.openSidePanel('floatingPrompt', { opener: document.getElementById('send_textarea') });
                });
                const panel = page.locator('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"]');
                const shell = page.locator('#sheld');
                await expect(panel).toBeVisible();
                await expect(page.locator('body')).toHaveClass(/\bsb-has-docked-panel\b/);
                const closedPanel = await boxOf(panel);

                await setHostKeyboard(page, KEYBOARD);
                await expect.poll(() => bottomOf(shell)).toBeCloseTo(KEYBOARD_TOP, 0);
                await expect.poll(() => bottomOf(panel)).toBeCloseTo(KEYBOARD_TOP, 0);

                await setHostKeyboard(page, 0);
                await expect.poll(() => bottomOf(panel)).toBeCloseTo(closedPanel.bottom, 0);
            });

            test('the Conversation composer stays above the keyboard', async ({ page }) => {
                await installAndroidHost(page);
                const persona = uniquePersona();
                await bootApp(page, {
                    writes: 'stubbed',
                    settings: settings => {
                        settings.user_avatar = persona;
                        settings.power_user.auto_connect = false;
                    },
                });
                const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? '')).avatar);
                await resetConversations(page);
                await seedConversation(page, { avatar });
                await page.evaluate(async avatar => {
                    const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                    await openConversationWorkspaceForAvatar(avatar, { showToast: false });
                }, avatar);
                await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-layout', 'panes');
                const composer = page.locator('#sb_conversation_input');
                await expect(composer).toBeVisible();
                expect(await bottomOf(composer)).toBeGreaterThan(KEYBOARD_TOP);

                await setHostKeyboard(page, KEYBOARD);
                await expect.poll(() => bottomOf(page.locator('#sheld'))).toBeCloseTo(KEYBOARD_TOP, 0);
                await expect.poll(() => bottomOf(composer)).toBeLessThanOrEqual(KEYBOARD_TOP);
            });
        });

        for (const { name, width, height, keyboard } of [
            { name: 'a tablet', width: 1333, height: 684, keyboard: 266 },
            { name: 'a phone held sideways', width: 915, height: 412, keyboard: 180 },
        ]) {
            test.describe(`${name}`, () => {
                test.use({ viewport: { width, height } });

                test('Settings end at the keyboard, with the field that has focus in view', async ({ page }) => {
                    await installAndroidHost(page);
                    await bootApp(page, { writes: 'stubbed' });
                    await selectSampleCharacter(page);
                    await openPage(page, 'right:messages');
                    const settings = page.locator('#sb-settings-page');
                    const field = page.locator('#chat_truncation_counter');
                    await focusAtLowerEdge(field);
                    const keyboardTop = height - keyboard;
                    expect(await bottomOf(field)).toBeGreaterThan(keyboardTop);

                    await setHostKeyboard(page, keyboard);
                    await expect.poll(() => bottomOf(settings)).toBeCloseTo(keyboardTop, 0);
                    await expect.poll(() => bottomOf(field)).toBeLessThan(keyboardTop + 1);

                    await setHostKeyboard(page, 0);
                    await expect.poll(() => bottomOf(settings)).toBeCloseTo(height, 0);
                });
            });
        }
    });

    test.describe('in a browser on a tablet, which reports the keyboard through visualViewport', () => {
        test.use({ viewport: { width: 1280, height: 800 }, userAgent: TABLET_BROWSER_USER_AGENT });
        const KEYBOARD = 340;
        const KEYBOARD_TOP = 800 - KEYBOARD;

        test('the shell takes the visible part of the window, follows its pan, and leaves the chat at the newest message', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await openLongChatAtBottom(page);
            const composer = page.locator('#send_textarea');
            const shell = page.locator('#sheld');
            const topBar = page.locator('#top-bar');
            await composer.focus();
            const closed = await boxOf(shell);

            await setSimulatedKeyboard(page, KEYBOARD);
            await expect.poll(() => bottomOf(shell)).toBeLessThanOrEqual(KEYBOARD_TOP);
            expect(await bottomOf(composer)).toBeLessThanOrEqual(KEYBOARD_TOP);

            // The browser pans the window down to show a field, which would take the top bar out of view.
            await setSimulatedKeyboard(page, KEYBOARD, { pan: 120 });
            await expect.poll(async () => (await boxOf(topBar)).top).toBeCloseTo(120, 0);
            await expect.poll(() => bottomOf(shell)).toBeLessThanOrEqual(KEYBOARD_TOP + 120);
            expect(await bottomOf(shell)).toBeGreaterThan(KEYBOARD_TOP + 120 - 3);
            expect((await boxOf(shell)).top).toBeCloseTo(closed.top + 120, 0);

            await setSimulatedKeyboard(page, 0);
            await expect.poll(() => bottomOf(shell)).toBeCloseTo(closed.bottom, 0);
            await expect.poll(async () => (await boxOf(topBar)).top).toBe(0);
            await waitForAnimationFrames(page, 4);
            expect((await getChatScrollSnapshot(page)).bottomDelta).toBeLessThanOrEqual(2);
        });

        test('a viewport that shrinks without a keyboard does not resize the shell', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await bootApp(page, { writes: 'stubbed' });
            await selectSampleCharacter(page);
            const composer = page.locator('#send_textarea');
            const shell = page.locator('#sheld');
            await composer.focus();
            const closed = await boxOf(shell);

            await setSimulatedZoom(page, 2);
            await waitForAnimationFrames(page, 4);
            expect(await boxOf(shell)).toEqual(closed);

            await setSimulatedZoom(page, 1);
            await composer.evaluate(node => node.blur());
            await setSimulatedKeyboard(page, KEYBOARD);
            await waitForAnimationFrames(page, 4);
            expect(await boxOf(shell)).toEqual(closed);

            await composer.focus();
            await expect.poll(() => bottomOf(shell)).toBeLessThanOrEqual(KEYBOARD_TOP);
            await composer.evaluate(node => node.blur());
            await expect.poll(() => bottomOf(shell)).toBeCloseTo(closed.bottom, 0);
        });

        test('a docked side panel follows a panned tablet browser viewport', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            await openReadyChat(page, { writes: 'stubbed' });
            await page.evaluate(() => window.SillyBunnySidePanels.openSidePanel('floatingPrompt', { opener: document.getElementById('send_textarea') }));
            const panel = page.locator('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"]');
            const shell = page.locator('#sheld');
            await expect(panel).toBeVisible();
            await page.locator('#send_textarea').focus();

            await setSimulatedKeyboard(page, KEYBOARD);
            await expect.poll(() => bottomOf(panel)).toBeLessThanOrEqual(KEYBOARD_TOP);
            const unpanned = await boxOf(shell);

            await setSimulatedKeyboard(page, KEYBOARD, { pan: 120 });
            await expect.poll(async () => (await boxOf(shell)).top).toBeCloseTo(unpanned.top + 120, 0);
            await expect.poll(async () => (await boxOf(panel)).top - (await boxOf(shell)).top).toBeCloseTo(0, 0);
            await expect.poll(async () => (await bottomOf(panel)) - (await bottomOf(shell))).toBeCloseTo(0, 0);
        });

        test('narrow Conversation pages above 768px ignore pinch-zoom and shrink for a keyboard', async ({ page }) => {
            await installSimulatedVisualViewport(page);
            const persona = uniquePersona();
            await bootApp(page, {
                writes: 'stubbed',
                settings: settings => {
                    settings.user_avatar = persona;
                    settings.power_user.auto_connect = false;
                },
            });
            const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters.find(entry => /Seraphina/.test(entry?.name ?? '')).avatar);
            await resetConversations(page);
            await seedConversation(page, { avatar });
            await page.evaluate(async avatar => {
                document.documentElement.style.setProperty('--sheldWidth', '520px');
                const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                await openConversationWorkspaceForAvatar(avatar, { showToast: false });
            }, avatar);
            const shell = page.locator('#sheld');
            await expect(shell).toHaveAttribute('data-sb-conversation-layout', 'pages');
            const composer = page.locator('#sb_conversation_input');
            await expect(composer).toBeVisible();
            await expect(composer).toBeEnabled();
            await composer.focus();
            await expect(composer).toBeFocused();
            const closed = await boxOf(shell);

            await setSimulatedZoom(page, 2);
            await waitForAnimationFrames(page, 4);
            expect(await boxOf(shell)).toEqual(closed);

            await setSimulatedZoom(page, 1);
            await setSimulatedKeyboard(page, KEYBOARD);
            await expect.poll(() => bottomOf(shell)).toBeCloseTo(KEYBOARD_TOP, 0);
            await expect.poll(() => bottomOf(composer)).toBeLessThanOrEqual(KEYBOARD_TOP);
        });
    });
});
