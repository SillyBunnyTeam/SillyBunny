import { expect, test as base } from '@playwright/test';
import { openEditorAgents } from '../../support/helpers/in-chat-agents-editor.js';
import { seedMemoryShardPanel } from '../../support/helpers/in-chat-agents-companion-panel.js';
import { inEngines } from '../../support/engines.js';

// The mobile pan guard (`browser-fixes.js`) installs only for a phone user agent, so each engine gets one.
const PHONE_USER_AGENTS = {
    chromium: 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36',
    webkit: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
    firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:150.0) Gecko/150.0 Firefox/150.0',
};

const test = base.extend({
    userAgent: async ({ browserName }, use) => {
        await use(PHONE_USER_AGENTS[browserName]);
    },
    // Playwright's Firefox has no mobile mode.
    isMobile: async ({ browserName }, use) => {
        await use(browserName !== 'firefox');
    },
});

test.use({ hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });

const SHELL = '.sb-side-panel[data-sb-side-panel-id="ica-companion-panel"]';
const BODY = `${SHELL} .sb-side-panel__body`;
const MAX_SWIPES = 30;
const PHONES = [{ width: 390, height: 844 }, { width: 360, height: 640 }];
const LANDSCAPE_PHONE = { width: 844, height: 390 };
const SHEET = /\bsb-side-panel--sheet\b/;
const DOCKED = /\bsb-side-panel--(?:left|right)\b/;

async function openShardPanel(page, baseURL, viewport, { bottomBar, form = SHEET }) {
    await page.addInitScript(visible => localStorage.setItem('sb-bottom-chat-bar-visible', String(visible)), bottomBar);
    const driver = await openEditorAgents(page, baseURL, viewport.width, { writes: 'real' });
    await page.setViewportSize(viewport);
    await seedMemoryShardPanel(page);
    await page.locator('#sb-settings-close').click();
    await page.locator('#ica_tracker_panel_wand_item').evaluate(node => node.click());
    const body = page.locator(BODY);
    await expect(body).toBeVisible();
    await expect.poll(() => page.locator(SHELL).evaluate(node => node.getAnimations().length)).toBe(0);
    await expect(page.locator(SHELL)).toHaveClass(form);
    await expect(page.locator('#sb-bottom-chat-bar')).toBeVisible({ visible: bottomBar });
    expect(await body.evaluate(node => node.scrollHeight - node.clientHeight), 'the note overflows the panel').toBeGreaterThan(viewport.height / 2);
    return { driver, body };
}

/** Sends one touch gesture from the centre of the element, and reports whether its `touchmove` was cancelled. */
function moveIsCancelled(target, deltaY) {
    return target.evaluate((element, movementY) => {
        const bounds = element.getBoundingClientRect();
        const touch = { identifier: 1, target: element, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 };
        // Firefox has no Touch constructor, so the events carry plain touch lists and run through the document's real listeners.
        const send = (type, touches, changedTouches) => {
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, { touches: { value: touches }, changedTouches: { value: changedTouches } });
            element.dispatchEvent(event);
            return event.defaultPrevented;
        };
        const moved = { ...touch, clientY: touch.clientY + movementY };
        send('touchstart', [touch], [touch]);
        const cancelled = send('touchmove', [moved], [moved]);
        send('touchend', [], [moved]);
        return cancelled;
    }, deltaY);
}

/** Swipes up on the panel body with real touch input until the panel stops at its end, and returns where it stopped. */
async function swipeToEnd(page, body) {
    const cdp = await page.context().newCDPSession(page);
    const box = await body.boundingBox();
    const x = box.x + box.width / 2;
    const from = box.y + box.height - 24;
    const to = box.y + 24;
    let time = 1000;
    const touch = async (type, y) => {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }], timestamp: time / 1000 });
        time += 16;
    };
    const position = () => body.evaluate(node => ({ top: node.scrollTop, end: node.scrollHeight - node.clientHeight }));

    for (let swipe = 1; swipe <= MAX_SWIPES; swipe++) {
        const { top, end } = await position();
        if (top >= end - 1) break;
        await touch('touchStart', from);
        for (let step = 1; step <= 10; step++) await touch('touchMove', from + ((to - from) * step) / 10);
        await touch('touchEnd', to);
        await expect.poll(async () => (await position()).top, { message: `swipe ${swipe} moves the panel` }).toBeGreaterThan(top);
    }
    return position();
}

inEngines(() => {
    for (const viewport of PHONES) {
        for (const bottomBar of [true, false]) {
            test.describe(`${viewport.width}x${viewport.height} ${bottomBar ? 'with' : 'without'} the bottom bar`, () => {
                test('leaves a swipe on the panel to its scroller, and still holds one at either end', async ({ page, baseURL }) => {
                    const { driver, body } = await openShardPanel(page, baseURL, viewport, { bottomBar });
                    const targets = [
                        page.locator(`${SHELL} .ica--tpanel-agent-body`).first(),
                        page.locator(`${SHELL} .ica--tpanel-agent-head`).first(),
                        page.locator(`${SHELL} .ica--tpanel-agent .ica--cdash-action:not(.ica--tpanel-drag-handle)`).first(),
                    ];
                    for (const target of targets) {
                        await body.evaluate(node => { node.scrollTop = 0; });
                        expect(await moveIsCancelled(target, -40), 'a swipe up from the top').toBe(false);
                        expect(await moveIsCancelled(target, 40), 'a swipe down at the top').toBe(true);
                        await body.evaluate(node => { node.scrollTop = node.scrollHeight; });
                        expect(await moveIsCancelled(target, 40), 'a swipe down from the end').toBe(false);
                        expect(await moveIsCancelled(target, -40), 'a swipe up at the end').toBe(true);
                    }
                    expect(driver.errors).toEqual([]);
                });

                // A swipe that scrolls needs `Input.dispatchTouchEvent`, which only Chromium offers. WebKit and Firefox have no CDP session, and their `page.touchscreen` can only tap.
                test('scrolls the panel to its end with a touch swipe', { tag: ['@no-firefox', '@no-webkit'] }, async ({ page, baseURL }) => {
                    const { body } = await openShardPanel(page, baseURL, viewport, { bottomBar });
                    const end = await swipeToEnd(page, body);
                    expect(end.top).toBeGreaterThanOrEqual(end.end - 1);
                    const last = page.locator(`${SHELL} .ica--tpanel-agent`).last();
                    await expect(last).toBeInViewport();
                    await expect.poll(() => last.evaluate(node => node.getBoundingClientRect().bottom <= document.querySelector('.sb-side-panel--sheet').getBoundingClientRect().bottom + 1)).toBe(true);
                });
            });
        }
    }
});

test.describe(`${LANDSCAPE_PHONE.width}x${LANDSCAPE_PHONE.height} with the panel docked`, () => {
    test('scrolls the docked panel to its end with a touch swipe', async ({ page, baseURL }) => {
        const { body } = await openShardPanel(page, baseURL, LANDSCAPE_PHONE, { bottomBar: true, form: DOCKED });
        const end = await swipeToEnd(page, body);
        expect(end.top).toBeGreaterThanOrEqual(end.end - 1);
        const last = page.locator(`${SHELL} .ica--tpanel-agent`).last();
        await expect(last).toBeInViewport();
        await expect.poll(() => last.evaluate((node, shell) => node.getBoundingClientRect().bottom <= document.querySelector(shell).getBoundingClientRect().bottom + 1, SHELL)).toBe(true);
    });
});
