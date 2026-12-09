import { testSetup } from './frontend/frontent-test-utils.js';
import { bootApp, writesAreStubbed } from './support/app/boot.js';

export const APP_URL = process.env.SILLYBUNNY_TEST_BASE_URL || '/';

/**
 * Loads the app and waits until startup has finished on any profile, including a fresh one.
 * With `bootOptions` (`writes` and the rest of the options of `bootApp()`) the app starts through `bootApp()`. A caller that
 * has no `writes` yet still loads the page itself, after its own `protectMaintainerServer()` and routes.
 * @param {import('@playwright/test').Page} page
 * @param {Partial<Parameters<typeof bootApp>[1]>} bootOptions
 */
async function loadReadyApp(page, bootOptions) {
    if (bootOptions.writes) {
        await bootApp(page, bootOptions);
        return;
    }
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
    await testSetup.waitForAppReady({ page });
}

/**
 * Closes every open dialog.
 *
 * A page that saves a settings change soon after its boot gets the settings conflict prompt when another page on
 * the same server saved a change after this page loaded its settings. So the first call after a boot waits for a
 * dialog, unless `protectMaintainerServer()` guards the page (see `bootDialogWaitMs()`). Later calls can pass
 * `waitMs: 0`.
 * @param {import('@playwright/test').Page} page
 * @param {{ waitMs?: number }} [options] How long to wait for a dialog to open
 */
export async function dismissOpenDialogIfPresent(page, { waitMs = 1000 } = {}) {
    const openDialog = page.locator('dialog[open]').first();

    if (waitMs > 0) {
        await openDialog.waitFor({ state: 'visible', timeout: waitMs }).catch(() => {});
    }
    await page.evaluate(async () => {
        // A popup settles its promise only when it completes, and the settings save queue waits for the promise of
        // the settings conflict prompt. So popups complete, and only other dialogs are removed.
        const { Popup } = await import('/scripts/popup.js');
        for (const popup of [...Popup.util.popups]) {
            popup.completeCancelled().catch(() => {});
        }
        document.querySelectorAll('dialog[open]:not([closing])').forEach(dialog => {
            dialog.close();
            dialog.remove();
        });
    });
    await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 0, { timeout: 5000 }).catch(() => {});
}

/**
 * How long the first dialog check after a boot waits. Neither the settings conflict prompt nor Welcome opens on a page
 * that `protectMaintainerServer()` guards.
 * @param {import('@playwright/test').Page} page
 */
const bootDialogWaitMs = page => (writesAreStubbed(page) ? 0 : 1000);

export async function selectSampleCharacter(page) {
    const didSelectCharacter = await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();

        if (!context.characters.length) {
            await context.getCharacters();
        }

        const characterId = context.characters.findIndex(character => /Seraphina/.test(character?.name ?? character?.data?.name ?? ''));

        if (characterId < 0) {
            return false;
        }

        return context.selectCharacterById(characterId, { switchMenu: false });
    });

    if (!didSelectCharacter) {
        throw new Error('Could not select a sample character for scroll regression setup.');
    }

    const optionalLorebookDecline = page.locator('.popup-button-cancel:visible').first();
    if (await optionalLorebookDecline.isVisible().catch(() => false)) {
        await optionalLorebookDecline.click();
        await page.locator('dialog[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
    }

    await page.locator('#send_textarea').waitFor({ state: 'visible', timeout: 10000 });
}

async function waitForChatRenderIdle(page, { idleMs = 750, timeoutMs = 30000, waitForImages = true } = {}) {
    await page.waitForFunction(() => {
        return typeof window.SillyTavern?.getContext === 'function'
            && document.querySelector('#chat') instanceof HTMLElement;
    }, { timeout: 10000 });

    await page.evaluate(async ({ idleMs: stableIdleMs, timeoutMs: stableTimeoutMs, waitForImages: shouldWaitForImages }) => {
        await new Promise((resolve, reject) => {
            let previousState = '';
            let stableSince = performance.now();
            let settled = false;
            const timeoutId = window.setTimeout(() => {
                settled = true;
                reject(new Error('Chat render did not settle before timeout.'));
            }, stableTimeoutMs);

            const readState = () => {
                const context = window.SillyTavern.getContext();
                const chat = document.querySelector('#chat');
                const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
                const lastMessage = messages.at(-1);
                const lastMessageRect = lastMessage?.getBoundingClientRect();
                const streamingProcessor = context.streamingProcessor;
                const isStreamActive = Boolean(streamingProcessor && streamingProcessor.isFinished !== true);
                const isGenerationActive = document.body.dataset.generating === 'true';
                const pendingImageCount = shouldWaitForImages
                    ? Array.from(chat.querySelectorAll('img'))
                        .filter(image => !image.complete)
                        .length
                    : 0;

                return JSON.stringify({
                    chatLength: context.chat.length,
                    messageCount: messages.length,
                    firstMesId: messages.at(0)?.getAttribute('mesid') ?? null,
                    lastMesId: messages.at(-1)?.getAttribute('mesid') ?? null,
                    lastMessageTextLength: lastMessage?.textContent?.length ?? 0,
                    lastMessageHeight: lastMessageRect ? Math.round(lastMessageRect.height) : null,
                    chatScrollHeight: chat.scrollHeight,
                    chatClientHeight: chat.clientHeight,
                    isStreamActive,
                    isGenerationActive,
                    pendingImageCount,
                    busyShowMore: chat.querySelector('#show_more_messages[aria-busy="true"]') !== null,
                });
            };

            const checkNextFrame = () => {
                if (settled) {
                    return;
                }

                const now = performance.now();
                const nextState = readState();
                const state = JSON.parse(nextState);

                if (nextState !== previousState
                    || state.isStreamActive
                    || state.isGenerationActive
                    || state.pendingImageCount > 0
                    || state.busyShowMore) {
                    stableSince = now;
                }

                previousState = nextState;

                if (now - stableSince >= stableIdleMs) {
                    settled = true;
                    window.clearTimeout(timeoutId);
                    resolve();
                    return;
                }

                requestAnimationFrame(checkNextFrame);
            };

            checkNextFrame();
        });
    }, { idleMs, timeoutMs, waitForImages });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ chatSaveDelayMs?: number, selectCharacter?: boolean } & Partial<Parameters<typeof bootApp>[1]>} [options] The
 *   options of `bootApp()` start the app through it; without `writes` the page is loaded as before.
 */
export async function openReadyChat(page, { chatSaveDelayMs = 0, selectCharacter = true, ...bootOptions } = {}) {
    await page.route('**/api/chats/save', async route => {
        if (chatSaveDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, chatSaveDelayMs));
        }

        await route.fulfill({ status: 200, json: {} });
    });

    await loadReadyApp(page, bootOptions);
    await dismissOpenDialogIfPresent(page, { waitMs: bootDialogWaitMs(page) });
    if (selectCharacter) {
        await selectSampleCharacter(page);
    }
    await dismissOpenDialogIfPresent(page, { waitMs: 0 });
    await waitForChatRenderIdle(page);
}

async function quietChatForSmoke(page) {
    await page.evaluate(async () => {
        const context = window.SillyTavern.getContext();

        context.stopGeneration?.();

        try {
            const agentRunner = await import('/scripts/extensions/in-chat-agents/agent-runner.js');
            const toastsBefore = new Set(document.querySelectorAll(':is(#toast-container, #sb-toast-overlay) > .toast'));

            agentRunner.cancelAgentGeneration?.();

            // With nothing to cancel it says so in a toast. A toast of the page that waits behind this one would not show for 5 seconds.
            for (const toast of document.querySelectorAll(':is(#toast-container, #sb-toast-overlay) > .toast')) {
                if (!toastsBefore.has(toast)) {
                    window.toastr.clear(window.jQuery(toast), { force: true });
                }
            }
        } catch {
            // In-chat agents are optional in smoke profiles.
        }

        const textarea = document.getElementById('send_textarea');
        if (textarea instanceof HTMLElement) {
            textarea.value = '';
            textarea.dispatchEvent(new Event('input', { bubbles: true }));
        }
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ chatSaveDelayMs?: number, selectCharacter?: boolean } & Partial<Parameters<typeof bootApp>[1]>} [options] The
 *   options of `bootApp()` start the app through it; without `writes` the page is loaded as before.
 */
export async function openQuietChatForSmoke(page, { chatSaveDelayMs = 0, selectCharacter = true, ...bootOptions } = {}) {

    await page.route('**/api/chats/save', async route => {
        if (chatSaveDelayMs > 0) {
            await new Promise(resolve => setTimeout(resolve, chatSaveDelayMs));
        }

        await route.fulfill({ status: 200, json: {} });
    });

    await loadReadyApp(page, bootOptions);
    await quietChatForSmoke(page);
    await dismissOpenDialogIfPresent(page, { waitMs: bootDialogWaitMs(page) });
    if (selectCharacter) {
        await selectSampleCharacter(page);
    }
    await dismissOpenDialogIfPresent(page, { waitMs: 0 });
    await quietChatForSmoke(page);
    await waitForChatRenderIdle(page, { idleMs: 500, timeoutMs: 10000, waitForImages: false });
}

export async function waitForAnimationFrames(page, frameCount = 2) {
    await page.evaluate(async (count) => {
        for (let index = 0; index < count; index++) {
            await new Promise(resolve => requestAnimationFrame(resolve));
        }
    }, frameCount);
}

async function renderSyntheticLongChat(page, { messageCount, visibleCount }) {
    await page.evaluate(async ({ messageCount: syntheticMessageCount, visibleCount: syntheticVisibleCount }) => {
        const context = window.SillyTavern.getContext();
        const chatElement = document.querySelector('#chat');

        context.powerUserSettings.auto_scroll_chat_to_bottom = true;
        context.powerUserSettings.chat_truncation = syntheticVisibleCount;
        context.chat.length = 0;
        chatElement.replaceChildren();

        for (let index = 0; index < syntheticMessageCount; index++) {
            const isUser = index % 2 === 0;
            const baseText = `issue 167 synthetic message ${index}`;
            context.chat.push({
                name: isUser ? 'Scroll Tester' : 'Seraphina',
                is_user: isUser,
                is_system: false,
                send_date: new Date(Date.UTC(2024, 0, 1, 0, index)).toISOString(),
                mes: `${baseText}\n${'long chat filler '.repeat(36)}`,
                extra: {},
            });
        }

        await context.printMessages();
    }, { messageCount, visibleCount });
}

function getExpectedSyntheticWindow({ messageCount, visibleCount }) {
    return {
        expectedCount: messageCount,
        expectedVisibleCount: visibleCount,
        expectedFirstMesId: String(Math.max(0, messageCount - visibleCount)),
        expectedLastMesId: String(messageCount - 1),
        expectedRenderedCount: Math.min(messageCount, visibleCount),
    };
}

async function hasSyntheticLongChat(page, expectedWindow) {
    return page.evaluate(({ expectedCount, expectedRenderedCount, expectedFirstMesId, expectedLastMesId }) => {
        const context = window.SillyTavern.getContext();
        const messages = Array.from(document.querySelectorAll('#chat .mes[mesid]'));

        return context.chat.length === expectedCount
            && messages.length === expectedRenderedCount
            && messages.at(0)?.getAttribute('mesid') === expectedFirstMesId
            && messages.at(-1)?.getAttribute('mesid') === expectedLastMesId;
    }, expectedWindow);
}

async function waitForSyntheticLongChat(page, expectedWindow, timeout = 3000) {
    return page.waitForFunction(({ expectedCount, expectedRenderedCount, expectedFirstMesId, expectedLastMesId }) => {
        const context = window.SillyTavern.getContext();
        const messages = Array.from(document.querySelectorAll('#chat .mes[mesid]'));

        return context.chat.length === expectedCount
            && messages.length === expectedRenderedCount
            && messages.at(0)?.getAttribute('mesid') === expectedFirstMesId
            && messages.at(-1)?.getAttribute('mesid') === expectedLastMesId;
    }, expectedWindow, { timeout }).then(() => true).catch(() => false);
}

export async function installSyntheticLongChat(page, { messageCount = 72, visibleCount = messageCount } = {}) {
    const expectedWindow = getExpectedSyntheticWindow({ messageCount, visibleCount });

    for (let attempt = 0; attempt < 3; attempt++) {
        await renderSyntheticLongChat(page, { messageCount, visibleCount });

        if (!(await waitForSyntheticLongChat(page, expectedWindow))) {
            continue;
        }

        await waitForAnimationFrames(page, 6);

        if (await hasSyntheticLongChat(page, expectedWindow)) {
            return;
        }
    }

    throw new Error(`Synthetic long chat did not stabilize at ${messageCount} messages.`);
}

export async function installSwipeCandidate(page, messageId) {
    await page.evaluate((targetMessageId) => {
        const context = window.SillyTavern.getContext();
        const message = context.chat[targetMessageId];

        message.is_user = false;
        message.name = 'Seraphina';
        message.swipe_id = 0;
        message.swipes = [
            `issue 167 original swipe ${targetMessageId} ${'anchor filler '.repeat(20)}`,
            `issue 167 replacement swipe ${targetMessageId} ${'replacement filler '.repeat(20)}`,
        ];
        message.swipe_info = message.swipes.map((text, index) => ({
            send_date: new Date(Date.UTC(2024, 0, 1, 1, index)).toISOString(),
            gen_started: null,
            gen_finished: null,
            extra: {},
        }));
        message.mes = message.swipes[0];
        context.addOneMessage(message, { type: 'swipe', forceId: targetMessageId, scroll: false });
    }, messageId);
    await waitForAnimationFrames(page, 2);
}

export async function getChatScrollSnapshot(page) {
    return page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const chatRect = chat.getBoundingClientRect();
        const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
        const firstVisible = messages.find(message => {
            const rect = message.getBoundingClientRect();
            return rect.bottom > chatRect.top + 1 && rect.top < chatRect.bottom - 1;
        });
        const lastVisible = [...messages].reverse().find(message => {
            const rect = message.getBoundingClientRect();
            return rect.bottom > chatRect.top + 1 && rect.top < chatRect.bottom - 1;
        });
        const lastMessage = messages.at(-1);
        const firstRect = firstVisible?.getBoundingClientRect();
        const lastRect = lastMessage?.getBoundingClientRect();

        return {
            scrollTop: chat.scrollTop,
            scrollHeight: chat.scrollHeight,
            clientHeight: chat.clientHeight,
            bottomDelta: chat.scrollHeight - chat.clientHeight - chat.scrollTop,
            firstVisibleMesId: firstVisible?.getAttribute('mesid') ?? null,
            firstVisibleOffsetTop: firstRect ? firstRect.top - chatRect.top : null,
            lastVisibleMesId: lastVisible?.getAttribute('mesid') ?? null,
            lastMesId: lastMessage?.getAttribute('mesid') ?? null,
            lastMessageBottomDelta: lastRect ? chatRect.bottom - lastRect.bottom : null,
            visibleText: firstVisible?.textContent ?? '',
        };
    });
}

export async function getRenderedMessageIds(page) {
    return page.evaluate(() => Array.from(document.querySelectorAll('#chat .mes[mesid]'))
        .map(message => message.getAttribute('mesid'))
        .filter(Boolean));
}

export async function markFirstRenderedMessageEditing(page) {
    const firstEditButton = page.locator('#chat .mes[mesid] .mes_edit').first();

    await firstEditButton.waitFor({ state: 'visible', timeout: 5000 });
    await firstEditButton.click();
    await page.locator('#chat .mes[mesid] .mes_edit_buttons:visible').first().waitFor({ state: 'visible', timeout: 5000 });
    await waitForAnimationFrames(page, 2);
}

export async function getRedisplayCompatibilitySnapshot(page) {
    return page.evaluate(() => {
        const chat = document.querySelector('#chat');
        const messages = Array.from(chat.querySelectorAll('.mes[mesid]'));
        const firstMessage = messages.at(0);
        const lastMessage = messages.at(-1);

        return {
            renderedMessageIds: messages.map(message => message.getAttribute('mesid')),
            lastMessageId: lastMessage?.getAttribute('mesid') ?? null,
            lastMessageClassCount: chat.querySelectorAll('.mes.last_mes').length,
            fadeClassCount: chat.querySelectorAll('.mes.fade').length,
            stylePinsCount: chat.querySelectorAll(':scope > .style-pins').length,
            firstEditUpDisabled: firstMessage?.querySelector('.mes_edit_up')?.classList.contains('disabled') ?? false,
            firstEditDownDisabled: firstMessage?.querySelector('.mes_edit_down')?.classList.contains('disabled') ?? false,
        };
    });
}

export async function scrollMessageNearTop(page, messageId, offsetTop = 24) {
    await page.waitForFunction((targetMessageId) => {
        return document.querySelector(`#chat .mes[mesid="${targetMessageId}"]`) !== null;
    }, String(messageId), { timeout: 5000 });

    await page.evaluate(({ targetMessageId, targetOffsetTop }) => {
        const chat = document.querySelector('#chat');
        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        const chatRect = chat.getBoundingClientRect();
        const messageRect = message.getBoundingClientRect();

        chat.scrollTop += messageRect.top - chatRect.top - targetOffsetTop;
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, { targetMessageId: String(messageId), targetOffsetTop: offsetTop });
    await waitForAnimationFrames(page, 2);
}

/** Scrolls the chat by `delta` pixels (negative moves up through history) and sends the scroll event that a wheel or a touch would. */
export async function scrollChatBy(page, delta) {
    await page.evaluate((distance) => {
        const chat = document.querySelector('#chat');

        chat.scrollTop += distance;
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, delta);
    await waitForAnimationFrames(page, 3);
}

/**
 * Scrolls the chat up in small steps until a skipped message renders. How near the viewport a skipped message must be
 * before it renders is the engine's choice, so a test cannot name a distance.
 * @returns {Promise<number>} The distance scrolled, in pixels
 */
export async function scrollChatUpUntilRendered(page, messageId, { step = 40, maxSteps = 40 } = {}) {
    let scrolled = 0;

    for (let count = 0; count < maxSteps && await isMessageContentSkipped(page, messageId); count++) {
        await scrollChatBy(page, -step);
        scrolled += step;
    }

    return scrolled;
}

/**
 * Renders the chat again, then scrolls a message near the top before the next frame. A chat load queues a bottom pin
 * for that frame, so the scroll comes while the pin is queued.
 *
 * With `afterSettleTimerMs`, the scroll comes after the chat load settle timer that has that delay, which queues a
 * bottom pin too. A page timer with the same delay starts right after the settle timers, so it runs right after that
 * settle timer. A frame can still run between the two timers, and the pin then runs before the scroll.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} messageId
 * @param {{ offsetTop?: number, afterSettleTimerMs?: number }} [options]
 * @returns {Promise<number>} The distance from the bottom right after the scroll
 */
export async function scrollMessageNearTopBeforeQueuedChatLoadPin(page, messageId, { offsetTop = 24, afterSettleTimerMs = 0 } = {}) {
    return page.evaluate(async ({ targetMessageId, targetOffsetTop, pageTimerMs }) => {
        const chat = document.querySelector('#chat');

        await window.SillyTavern.getContext().printMessages();
        if (pageTimerMs > 0) {
            await new Promise(resolve => setTimeout(resolve, pageTimerMs));
        }

        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        chat.scrollTop += message.getBoundingClientRect().top - chat.getBoundingClientRect().top - targetOffsetTop;
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));

        return chat.scrollHeight - chat.clientHeight - chat.scrollTop;
    }, { targetMessageId: String(messageId), targetOffsetTop: offsetTop, pageTimerMs: afterSettleTimerMs });
}

export async function markManualMobileScroll(page, scrollTop) {
    await page.evaluate((nextScrollTop) => {
        const chat = document.querySelector('#chat');

        chat.scrollTop = nextScrollTop;
        chat.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -320 }));
        chat.dispatchEvent(new Event('scroll', { bubbles: true }));
    }, scrollTop);
    await waitForAnimationFrames(page, 2);
}

export async function growMessageBlockAboveViewport(page, messageId, { height = 420 } = {}) {
    await page.evaluate(({ targetMessageId, nextHeight }) => {
        const chat = document.querySelector('#chat');
        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        const messageText = message?.querySelector('.mes_text');

        if (!(messageText instanceof HTMLElement)) {
            throw new Error(`Could not find message text for message ${targetMessageId}.`);
        }

        const lateMedia = document.createElement('div');
        lateMedia.className = 'issue-167-late-media';
        lateMedia.style.height = `${nextHeight}px`;
        lateMedia.style.margin = '8px 0';
        lateMedia.style.width = '100%';

        messageText.prepend(lateMedia);
    }, { targetMessageId: String(messageId), nextHeight: height });
    await waitForAnimationFrames(page, 10);
}

export async function isMessageContentSkipped(page, messageId) {
    return page.evaluate((targetMessageId) => {
        const content = document.querySelector(`#chat .mes[mesid="${targetMessageId}"]`)?.firstElementChild;
        return Boolean(content) && !content.checkVisibility({ contentVisibilityAuto: true });
    }, String(messageId));
}

export async function getSkippedMessageCount(page) {
    return page.evaluate(() => Array.from(document.querySelectorAll('#chat > .mes[mesid]'))
        .filter(message => message.firstElementChild && !message.firstElementChild.checkVisibility({ contentVisibilityAuto: true }))
        .length);
}

export async function getMessageOffsetTop(page, messageId) {
    return page.evaluate((targetMessageId) => {
        const chat = document.querySelector('#chat');
        const message = chat.querySelector(`.mes[mesid="${targetMessageId}"]`);
        return message.getBoundingClientRect().top - chat.getBoundingClientRect().top;
    }, String(messageId));
}

/**
 * Measures chat height with skipping on and forced off, then scrolls to the top recording every height seen.
 */
export async function getSkippedHistoryGeometry(page) {
    return page.evaluate(async () => {
        const chat = document.querySelector('#chat');
        const skippedScrollHeight = chat.scrollHeight;
        const renderAll = document.createElement('style');
        renderAll.textContent = '#chat > .mes { content-visibility: visible !important; }';
        document.head.append(renderAll);
        const renderedScrollHeight = chat.scrollHeight;
        renderAll.remove();

        const scrollHeightsWhileScrolling = new Set();
        for (let step = 0; chat.scrollTop > 0 && step < 500; step++) {
            chat.scrollTop = Math.max(0, chat.scrollTop - 300);
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            scrollHeightsWhileScrolling.add(chat.scrollHeight);
        }

        return {
            skippedScrollHeight,
            renderedScrollHeight,
            scrollHeightsWhileScrolling: [...scrollHeightsWhileScrolling],
        };
    });
}
