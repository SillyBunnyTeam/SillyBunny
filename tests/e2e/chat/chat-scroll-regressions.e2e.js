import { expect, test } from '@playwright/test';
import { openPage } from '../../support/app/open.js';
import {
    getChatScrollSnapshot,
    getMessageOffsetTop,
    getRedisplayCompatibilitySnapshot,
    getRenderedMessageIds,
    getSkippedHistoryGeometry,
    getSkippedMessageCount,
    growMessageBlockAboveViewport,
    installSwipeCandidate,
    installSyntheticLongChat,
    isMessageContentSkipped,
    markFirstRenderedMessageEditing,
    markManualMobileScroll,
    openReadyChat,
    scrollChatUpUntilRendered,
    scrollMessageNearTop,
    scrollMessageNearTopBeforeQueuedChatLoadPin,
    waitForAnimationFrames,
} from '../../support/helpers/chat-scroll-regression-helpers.js';
import { inEngines } from '../../support/engines.js';

test.setTimeout(60_000);

// The engines differ in when `content-visibility: auto` renders a skipped message (WebKit and Firefox only once it is inside
// the viewport) and in how the viewport follows a message that grows, so an anchor that holds in Chromium can move the view
// in another engine.
inEngines(() => {
// The tests change chat settings to different values at the same time on one server. Saved for real, a page that
// loaded before another test's save would get the settings conflict prompt over the chat.
    test.beforeEach(async ({ page }) => {
        let settingsVersion = Date.now();
        await page.route('**/api/settings/save', route => route.fulfill({ json: { result: 'ok', version: ++settingsVersion } }));
    });

    /**
     * Grows a message in the task of the next pointerup. The tap grace of the app (CHAT_TAP_RESIZE_GRACE_MS in chat-render-lifecycle/scroll-state.js) counts from
     * that pointerup, and a growth that the test sends after the click can arrive after the grace on a busy machine.
     */
    async function growMessageOnNextPointerUp(page, messageId, height) {
        await page.evaluate(({ id, size }) => {
            window.addEventListener('pointerup', () => {
                const lateMedia = document.createElement('div');
                lateMedia.className = 'issue-167-late-media';
                lateMedia.style.cssText = `height: ${size}px; margin: 8px 0; width: 100%;`;
                document.querySelector(`#chat .mes[mesid="${id}"] .mes_text`).prepend(lateMedia);
            }, { once: true });
        }, { id: String(messageId), size: height });
    }

    test.describe('issue 167 chat scroll regressions', () => {
        test.beforeEach(async ({ page }) => {
            await openReadyChat(page, { writes: 'real' });
        });

        test('long chat initial render lands near the latest message', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });

            const snapshot = await getChatScrollSnapshot(page);

            expect(snapshot.lastMesId).toBe('95');
            expect(snapshot.lastVisibleMesId).toBe('95');
            expect(snapshot.bottomDelta).toBeLessThanOrEqual(16);
        });

        test('redisplay keeps render follow-up hooks applied after batched render', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 36, visibleCount: 12 });
            await markFirstRenderedMessageEditing(page);
            await page.evaluate(async () => window.SillyTavern.getContext().redisplayChat({ startIndex: 24, fade: false }));

            const snapshot = await getRedisplayCompatibilitySnapshot(page);

            expect(snapshot.renderedMessageIds).toEqual(Array.from({ length: 12 }, (_, index) => String(24 + index)));
            expect(snapshot.lastMessageId).toBe('35');
            expect(snapshot.lastMessageClassCount).toBe(1);
            expect(snapshot.fadeClassCount).toBe(0);
            expect(snapshot.stylePinsCount).toBe(0);
            // The edges are those of the chat, not of the rendered window: message 23 exists above the first rendered one.
            expect(snapshot.firstEditUpDisabled).toBe(false);
            expect(snapshot.firstEditDownDisabled).toBe(false);
        });

        test('a dry-run generation keeps redisplay follow-up hooks applied', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 36, visibleCount: 12 });

            // Prompt Manager token counts start dry runs on their own timers, so one can land right after a redisplay.
            await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();

                await context.redisplayChat({ startIndex: 24, fade: false });
                await context.generate('normal', {}, true);
            });

            const snapshot = await getRedisplayCompatibilitySnapshot(page);

            expect(snapshot.renderedMessageIds).toEqual(Array.from({ length: 12 }, (_, index) => String(24 + index)));
            expect(snapshot.fadeClassCount).toBe(0);
        });

        test('show more preserves the first visible message anchor', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });
            const renderedIds = await getRenderedMessageIds(page);
            const anchorId = renderedIds.at(Math.min(6, renderedIds.length - 1));

            await scrollMessageNearTop(page, anchorId, 32);

            const before = await getChatScrollSnapshot(page);
            await page.evaluate(async () => window.SillyTavern.getContext().showMoreMessages());
            await waitForAnimationFrames(page, 10);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(3);
        });

        test('swipe replacement keeps the current viewport anchored', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 48, visibleCount: 48 });
            const renderedIds = await getRenderedMessageIds(page);
            const swipeMessageId = Number(renderedIds.at(-1));

            await installSwipeCandidate(page, swipeMessageId);
            await expect.poll(async () => {
                await scrollMessageNearTop(page, 32, 20);
                return (await getChatScrollSnapshot(page)).bottomDelta;
            }, { timeout: 5000 }).toBeGreaterThan(200);

            const before = await getChatScrollSnapshot(page);
            await page.evaluate(async (messageId) => {
                const context = window.SillyTavern.getContext();
                await context.swipe.to(null, 'right', {
                    source: 'slash_command',
                    message: context.chat[messageId],
                    forceMesId: messageId,
                    forceSwipeId: 1,
                    forceDuration: 0,
                });
            }, swipeMessageId);
            await waitForAnimationFrames(page, 6);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(8);
            await expect(page.locator(`.mes[mesid="${swipeMessageId}"] .mes_text`)).toContainText(`issue 167 replacement swipe ${swipeMessageId}`);
        });

        test('late media resize above the viewport keeps the current message anchored', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 72, visibleCount: 72 });

            // The newest messages never skip rendering, so message 58 is laid out in every engine while it is above the viewport.
            await scrollMessageNearTop(page, 66, 24);

            const before = await getChatScrollSnapshot(page);
            await growMessageBlockAboveViewport(page, 58, { height: 460 });
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(8);
            expect(after.scrollTop).toBeGreaterThan(before.scrollTop + 300);
        });

        test('skipped off-screen history keeps its real height while scrolling', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 96 });

            await expect.poll(() => getSkippedMessageCount(page), { timeout: 5000 }).toBeGreaterThan(20);
            const geometry = await getSkippedHistoryGeometry(page);

            expect(geometry.skippedScrollHeight).toBe(geometry.renderedScrollHeight);
            expect(geometry.scrollHeightsWhileScrolling).toEqual([geometry.renderedScrollHeight]);
        });

        test('late media in skipped history stays anchored once it scrolls into view', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 72, visibleCount: 72 });

            await scrollMessageNearTop(page, 48, 24);
            await expect.poll(() => isMessageContentSkipped(page, 12), { timeout: 5000 }).toBe(true);

            const before = await getChatScrollSnapshot(page);
            await growMessageBlockAboveViewport(page, 12, { height: 460 });
            const deferred = await getChatScrollSnapshot(page);

            // A skipped message keeps its remembered height, so nothing moves until it comes near the viewport.
            expect(deferred.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(deferred.scrollTop).toBe(before.scrollTop);

            await scrollMessageNearTop(page, 14, 24);
            await waitForAnimationFrames(page, 12);
            const startOffset = await getMessageOffsetTop(page, 14);

            // Message 14 moves down by exactly the distance scrolled, also when message 12 renders with its late media on the way.
            const scrolled = await scrollChatUpUntilRendered(page, 12);
            await waitForAnimationFrames(page, 12);

            expect(await isMessageContentSkipped(page, 12)).toBe(false);
            expect(Math.abs(await getMessageOffsetTop(page, 14) - (startOffset + scrolled))).toBeLessThanOrEqual(8);
        });

        test('desktop wheel over chat shell scrolls the chat viewport', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 96 });
            await expect.poll(async () => {
                await page.evaluate(() => {
                    const chat = document.querySelector('#chat');
                    const maxScrollTop = Math.max(0, chat.scrollHeight - chat.clientHeight);

                    chat.scrollTop = Math.min(640, Math.max(0, maxScrollTop - 720));
                    chat.dispatchEvent(new Event('scroll', { bubbles: true }));
                });
                await waitForAnimationFrames(page, 2);

                return (await getChatScrollSnapshot(page)).bottomDelta;
            }, { timeout: 5000 }).toBeGreaterThan(360);

            const before = await getChatScrollSnapshot(page);
            await page.evaluate(() => {
                const shellTarget = document.querySelector('#form_sheld');
                shellTarget.dispatchEvent(new WheelEvent('wheel', {
                    bubbles: true,
                    cancelable: true,
                    deltaY: 360,
                }));
            });
            await waitForAnimationFrames(page, 2);
            const after = await getChatScrollSnapshot(page);

            expect(after.scrollTop).toBeGreaterThan(before.scrollTop + 100);
        });

        test('chat-load bottom lock yields when the view moves above the last pin', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });
            const renderedIds = await getRenderedMessageIds(page);
            const anchorId = renderedIds.at(6);

            await scrollMessageNearTop(page, anchorId, 32);
            const before = await getChatScrollSnapshot(page);
            await waitForAnimationFrames(page, 6);
            // eslint-disable-next-line playwright/no-wait-for-timeout -- The next chat load settle timer (CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS in chat-render-lifecycle/scroll-state.js) runs in this window and must not pull the view down.
            await page.waitForTimeout(500);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(3);
            expect(after.bottomDelta).toBeGreaterThan(200);
        });

        test('a queued chat-load bottom pin does not run after the view moves up', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });
            const renderedIds = await getRenderedMessageIds(page);

            const bottomDeltaAfterScroll = await scrollMessageNearTopBeforeQueuedChatLoadPin(page, renderedIds.at(6), { offsetTop: 32 });
            await waitForAnimationFrames(page, 6);
            const after = await getChatScrollSnapshot(page);

            expect(bottomDeltaAfterScroll).toBeGreaterThan(200);
            expect(after.bottomDelta).toBeGreaterThan(200);
        });

        test('a bottom pin that a chat-load settle timer queued does not run after the view moves up', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });
            const renderedIds = await getRenderedMessageIds(page);

            // 80 must equal the first entry of CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS in chat-render-lifecycle/scroll-state.js, which no test can read. Any other value lets the test pass without the race.
            const bottomDeltaAfterScroll = await scrollMessageNearTopBeforeQueuedChatLoadPin(page, renderedIds.at(6), { offsetTop: 32, afterSettleTimerMs: 80 });
            await waitForAnimationFrames(page, 6);
            const after = await getChatScrollSnapshot(page);

            expect(bottomDeltaAfterScroll).toBeGreaterThan(200);
            expect(after.bottomDelta).toBeGreaterThan(200);
        });

        test('message growth right after a tap keeps the bottom-pinned view still', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 48 });
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the chat load bottom lock (the last CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS entry plus CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS in chat-render-lifecycle/scroll-state.js), which no test can read.
            await page.waitForTimeout(2800);
            const renderedIds = await getRenderedMessageIds(page);
            const lastId = renderedIds.at(-1);

            const before = await getChatScrollSnapshot(page);
            await growMessageOnNextPointerUp(page, lastId, 300);
            await page.locator(`#chat .mes[mesid="${lastId}"] .mes_text`).click();
            await waitForAnimationFrames(page, 10);
            const after = await getChatScrollSnapshot(page);

            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(3);
            expect(after.bottomDelta).toBeGreaterThanOrEqual(250);

            await page.evaluate(() => window.SillyTavern.getContext().scrollChatToBottom({ force: true }));
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the tap resize grace of the click above (CHAT_TAP_RESIZE_GRACE_MS in chat-render-lifecycle/scroll-state.js), so the next growth counts as content growth.
            await page.waitForTimeout(450);
            await growMessageBlockAboveViewport(page, lastId, { height: 300 });
            await waitForAnimationFrames(page, 4);
            const settled = await getChatScrollSnapshot(page);

            expect(settled.bottomDelta).toBeLessThanOrEqual(16);
        });

        test('tail append prunes the top without shifting the view', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 96, visibleCount: 24 });
            const renderedIds = await getRenderedMessageIds(page);
            const anchorId = renderedIds.at(6);

            await scrollMessageNearTop(page, anchorId, 32);

            const before = await getChatScrollSnapshot(page);
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext();
                const messageId = context.chat.length;
                context.chat.push({
                    name: 'Seraphina',
                    is_user: false,
                    is_system: false,
                    send_date: new Date().toISOString(),
                    mes: `issue 167 tail append ${messageId}`,
                    extra: {},
                });
                context.addOneMessage(context.chat.at(-1), { scroll: false });
            });
            await waitForAnimationFrames(page, 6);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(3);
        });
    });

    test.describe('chat under the settings page', () => {
        test.beforeEach(async ({ page }) => {
            await openReadyChat(page, { writes: 'real' });
            await installSyntheticLongChat(page, { messageCount: 48 });
        });

        async function openSettingsPage(page) {
            await openPage(page, 'left:connections');
            await expect(page.locator('#sb-settings-page')).toBeVisible();
            await expect.poll(() => page.evaluate(() => document.getElementById('sb-settings-page').getAnimations().length)).toBe(0);
        }

        async function closeSettingsPage(page) {
            await page.locator('#sb-settings-close').click();
            await expect(page.locator('#sb-settings-page')).toBeHidden();
        }

        test('a message added while the page is open shows in the chat after the page closes', async ({ page }) => {
            await openSettingsPage(page);
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext();
                context.chat.push({
                    name: 'Seraphina',
                    is_user: false,
                    is_system: false,
                    send_date: new Date().toISOString(),
                    mes: `message added under the settings page ${context.chat.length}`,
                    extra: {},
                });
                context.addOneMessage(context.chat.at(-1), { scroll: false });
            });
            await waitForAnimationFrames(page, 6);
            await closeSettingsPage(page);
            await page.evaluate(() => window.SillyTavern.getContext().scrollChatToBottom({ force: true }));
            await waitForAnimationFrames(page, 6);

            // A column whose rendering stays skipped keeps the closed page's last frame on screen and takes no clicks.
            expect(await page.evaluate(() => getComputedStyle(document.getElementById('sheld')).contentVisibility)).toBe('visible');
            expect(await page.evaluate(() => {
                const last = [...document.querySelectorAll('#chat .mes[mesid]')].at(-1);
                const rect = last.getBoundingClientRect();
                return document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, 30))?.closest('.mes') === last;
            })).toBe(true);
        });

        test('the chat keeps its scroll position across opening and closing the page', async ({ page }) => {
            await page.evaluate(() => {
                const chat = document.querySelector('#chat');
                chat.scrollTop = Math.max(0, chat.scrollTop - 700);
                chat.dispatchEvent(new Event('scroll', { bubbles: true }));
            });
            await waitForAnimationFrames(page, 4);
            const before = await getChatScrollSnapshot(page);

            await openSettingsPage(page);
            await closeSettingsPage(page);
            await waitForAnimationFrames(page, 4);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(12);
        });
    });

    test.describe('issue 167 mobile chat scroll regressions', () => {
        test.use({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        });

        test.beforeEach(async ({ page }) => {
            await openReadyChat(page, { writes: 'real' });
        });

        test('streaming update does not yank a manually scrolled-up mobile chat', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 80, visibleCount: 80 });
            await scrollMessageNearTop(page, 48, 24);

            const before = await getChatScrollSnapshot(page);
            await markManualMobileScroll(page, before.scrollTop);
            await page.evaluate(() => {
                const context = window.SillyTavern.getContext();
                const lastIndex = context.chat.length - 1;
                const lastMessage = context.chat[lastIndex];

                lastMessage.mes += `\nissue 167 streamed token ${'stream '.repeat(40)}`;
                context.addOneMessage(lastMessage, { type: 'swipe', forceId: lastIndex, scroll: true });
            });
            await waitForAnimationFrames(page, 6);
            const after = await getChatScrollSnapshot(page);

            expect(after.firstVisibleMesId).toBe(before.firstVisibleMesId);
            expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(12);
            expect(after.bottomDelta).toBeGreaterThan(96);
        });

        test('message growth right after a tap keeps the bottom-pinned mobile view still', async ({ page }) => {
            await installSyntheticLongChat(page, { messageCount: 48 });
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the chat load bottom lock (the last CHAT_LOAD_SCROLL_SETTLE_DELAYS_MS entry plus CHAT_LOAD_BOTTOM_LOCK_EXTRA_MS in chat-render-lifecycle/scroll-state.js), which no test can read.
            await page.waitForTimeout(2800);
            const renderedIds = await getRenderedMessageIds(page);
            const lastId = renderedIds.at(-1);

            await page.locator(`#chat .mes[mesid="${lastId}"] .mes_text`).tap();

            const before = await getChatScrollSnapshot(page);
            await growMessageBlockAboveViewport(page, lastId, { height: 300 });
            const after = await getChatScrollSnapshot(page);

            expect(Math.abs(after.firstVisibleOffsetTop - before.firstVisibleOffsetTop)).toBeLessThanOrEqual(3);
            expect(after.bottomDelta).toBeGreaterThanOrEqual(250);

            await page.evaluate(() => window.SillyTavern.getContext().scrollChatToBottom({ force: true }));
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Outlasts the manual-scroll guard of the tap above (MOBILE_CHAT_MANUAL_SCROLL_SUPPRESS_MS in chat-render-lifecycle/scroll-state.js), so the next growth is pinned to the bottom.
            await page.waitForTimeout(1500);
            await growMessageBlockAboveViewport(page, lastId, { height: 300 });
            await waitForAnimationFrames(page, 4);
            const settled = await getChatScrollSnapshot(page);

            expect(settled.bottomDelta).toBeLessThanOrEqual(16);
        });
    });
});
