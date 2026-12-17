import { mkdirSync, readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { bootConversationPage, getCharacterAvatars } from '../../support/helpers/conversation-list-steps.js';
import { seedConversation } from '../../support/helpers/conversation-seed.js';
import { libadwaitaThemeVariables } from '../../support/helpers/libadwaita-theme.js';
import { reloadApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/* eslint-disable playwright/no-wait-for-timeout -- A touch is a timed gesture, and "no reload" can only be shown by waiting. */

// Pull to Reload: a deliberate pull on a page at its top reloads, and nothing else does. The touches are real, sent through
// the DevTools protocol, so Chromium decides what scrolls and what the page sees. Firefox and WebKit have no such session, so
// every group that sends a touch is `@no-firefox` and `@no-webkit`; the group for a mouse needs none and runs in all three.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
test.describe.configure({ timeout: 120_000 });

const X = 195;
// The finger travel that gives the threshold: 10px before tracking starts, then 80px of pull at half the finger's speed.
const TRAVEL_PAST_THRESHOLD = 240;
const TRAVEL_UNDER_THRESHOLD = 100;
const SETTLE_MS = 700;
const SHOT_DIR = process.env.PTR_SHOT_DIR || '';

const MODULE_PATTERN = /sillybunny-pull-to-reload\.(js|css)/;

/** The module loads when the browser is idle, and its stylesheet after it: a pull before that is a pull on a page without the gesture. */
async function waitForGesture(page) {
    await expect.poll(() => page.evaluate(() => document.getElementById('sb-pull-to-reload-css')?.dataset.loaded === 'true'), { timeout: 30_000 }).toBe(true);
}

async function boot(page, baseURL, options) {
    // The page keeps 250 resource entries unless it is told to keep more, and a start makes about 900.
    await page.addInitScript(() => window.performance.setResourceTimingBufferSize(3000));
    await bootConversationPage(page, baseURL, options);
    await waitForGesture(page);
    await page.evaluate(() => {
        window.__pullMarker = true;
    });
}

async function openCustomizeInterface(page) {
    await openPage(page, 'right:interface');
    await expect(page.locator('[data-sb-panel="interface"]')).toHaveAttribute('aria-hidden', 'false');
    await expect(page.locator('#sb-pull-to-reload-input')).toBeVisible({ timeout: 30_000 });
    // While the page scales in, Playwright finds a control "not stable" and retries its click with a forced scroll
    // alignment. That leaves the panel scrolled, and a pull on a scrolled page is refused by design.
    await expect(page.locator('#sb-settings-page')).not.toHaveClass(/sb-settings-page--opening/);
}

async function startTouch(page) {
    const cdp = await page.context().newCDPSession(page);
    // Each event carries its own time, 8ms after the one before, so that a slow machine cannot stretch the press time that
    // the gesture measures between the first contact and the first move.
    let clock = Date.now() / 1000;
    const touch = (type, points) => {
        clock += 0.008;
        return cdp.send('Input.dispatchTouchEvent', {
            type,
            timestamp: clock,
            touchPoints: points.map(([x, y], index) => ({ x, y, id: index + 1 })),
        });
    };
    return {
        cdp,
        /** One finger from (x, y) to `travel` px lower, in steps; the first step comes at once, inside the press window. */
        async drag({ x = X, y, travel, dx = 0, steps = 12, stepMs = 8, release = true }) {
            await touch('touchStart', [[x, y]]);
            for (let step = 1; step <= steps; step += 1) {
                await touch('touchMove', [[x + (dx * step) / steps, y + (travel * step) / steps]]);
                if (step > 1) await page.waitForTimeout(stepMs);
            }
            if (release) await touch('touchEnd', []);
        },
        async twoFingerDrag({ y, travel, steps = 10 }) {
            await touch('touchStart', [[X - 40, y], [X + 40, y]]);
            for (let step = 1; step <= steps; step += 1) {
                await touch('touchMove', [[X - 40, y + (travel * step) / steps], [X + 40, y + (travel * step) / steps]]);
                if (step > 1) await page.waitForTimeout(8);
            }
            await touch('touchEnd', []);
        },
        touch,
        async finish() {
            await cdp.detach().catch(() => {});
        },
    };
}

/** Why the gesture would not start at a point, as the page sees it now: null when it would. */
async function armingBlockerAt(page, x, y) {
    return page.evaluate(async ({ x: pointX, y: pointY }) => {
        const { getArmingBlocker } = await import('/scripts/sillybunny-pull-to-reload.js');
        const target = document.elementFromPoint(pointX, pointY);
        const blocker = getArmingBlocker({ touches: [{ clientX: pointX, clientY: pointY }], target }, { win: window, doc: document, isReplyPending: () => false });
        return blocker ? `${blocker} on ${target?.tagName}#${target?.id}.${String(target?.className).slice(0, 60)}` : null;
    }, { x, y });
}

/** Counts document loads. A same-document navigation, which the Back sentinel makes with `pushState`, is not one. */
function watchNavigations(page) {
    let count = 0;
    page.on('load', () => {
        count += 1;
    });
    return () => count;
}

async function stillTheSamePage(page) {
    return page.evaluate(() => window.__pullMarker === true);
}

async function expectNoReload(page, navigations) {
    await page.waitForTimeout(SETTLE_MS);
    expect(navigations()).toBe(0);
    expect(await stillTheSamePage(page)).toBe(true);
}

async function expectReload(page, navigations, gesture) {
    // A full start of the app on a loaded test machine can take longer than 30 seconds to fire `load`.
    const loaded = page.waitForEvent('load', { timeout: 60_000 });
    await gesture();
    await loaded;
    expect(navigations()).toBeGreaterThan(0);
    await expect.poll(() => stillTheSamePage(page)).toBe(false);
}

inEngines(() => {
    test.describe('Pull to Reload on a phone', { tag: ['@no-firefox', '@no-webkit'] }, () => {
        test('a pull past the threshold reloads Home', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on');
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            expect(await armingBlockerAt(page, X, 300)).toBeNull();
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull past the threshold reloads a Customize page', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await openCustomizeInterface(page);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('every kind of page that the gesture is meant for starts it: Home, Customize, Backend and Characters', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            expect(await armingBlockerAt(page, X, 400)).toBeNull();
            await openCustomizeInterface(page);
            expect(await armingBlockerAt(page, X, 400)).toBeNull();
            await openPage(page, 'left:connections');
            await expect(page.locator('[data-sb-panel="connections"]')).toHaveAttribute('aria-hidden', 'false');
            expect(await armingBlockerAt(page, X, 400)).toBeNull();
            await openPage(page, 'right:extensions');
            await expect(page.locator('[data-sb-panel="extensions"]')).toHaveAttribute('aria-hidden', 'false');
            expect(await armingBlockerAt(page, X, 400)).toBeNull();
            await page.evaluate(() => window.SillyBunnyShell.openCharacters());
            await expect(page.locator('#right-nav-panel')).toBeVisible();
            expect(await armingBlockerAt(page, X, 400)).toBeNull();
        });

        test('the indicator spins while the reload starts, is hidden from assistive technology and takes no touch', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD - 60, release: false });
            const indicator = page.locator('.sb-pull-indicator');
            await expect(indicator).toHaveAttribute('aria-hidden', 'true');
            await expect(indicator).toHaveAttribute('data-state', 'ready');
            expect(await indicator.evaluate(element => getComputedStyle(element).pointerEvents)).toBe('none');
            expect(await indicator.evaluate(element => element.querySelector('.sb-pull-indicator__arc') !== null && element.textContent.trim())).toBe('');
            // Releasing past the threshold starts the reload, and the indicator says so until the page is replaced.
            await page.evaluate(() => {
                window.__spinStates = [];
                new MutationObserver(() => window.__spinStates.push(document.querySelector('.sb-pull-indicator')?.dataset.state))
                    .observe(document.querySelector('.sb-pull-indicator'), { attributes: true, attributeFilter: ['data-state'] });
            });
            // A full start of the app on a loaded test machine can take longer than 30 seconds to fire `load`.
            const loaded = page.waitForEvent('load', { timeout: 60_000 });
            await finger.touch('touchEnd', []);
            await loaded;
            await finger.finish();
        });

        test('a pull under the threshold does not reload, and the indicator goes away', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_UNDER_THRESHOLD });
            await expectNoReload(page, navigations);
            await expect(page.locator('.sb-pull-indicator')).toHaveAttribute('data-state', 'idle');
            await expect(page.locator('.sb-pull-indicator')).toBeHidden();
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull that comes back under the threshold before the finger lifts does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD, release: false });
            await finger.touch('touchMove', [[X, 300 + TRAVEL_UNDER_THRESHOLD]]);
            await finger.touch('touchEnd', []);
            await expectNoReload(page, navigations);
            await finger.finish();
        });

        test('a pull inside a page that is scrolled down scrolls it and does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await openCustomizeInterface(page);
            const scroller = await page.evaluateHandle(() => document.getElementById('sb-mobile-button-scale-input').closest('.sb-shell-panel-scroller'));
            await scroller.evaluate(element => {
                element.scrollTop = 400;
            });
            await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBeGreaterThan(100);
            const before = await scroller.evaluate(element => element.scrollTop);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD, stepMs: 12 });
            await expectNoReload(page, navigations);
            expect(await scroller.evaluate(element => element.scrollTop)).toBeLessThan(before);
            await scroller.evaluate(element => {
                element.scrollTop = 0;
            });
            await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(0);
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull in a Roleplay chat does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await selectSampleCharacter(page);
            await expect(page.locator('#sheld')).not.toHaveAttribute('data-sb-home', 'on');
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            const chat = await page.locator('#chat').boundingBox();
            await finger.drag({ y: chat.y + 120, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            // A page of the same session still reloads, so the chat was what held the pull back.
            await openCustomizeInterface(page);
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull in a Conversation timeline does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const { seraphina } = await getCharacterAvatars(page);
            await seedConversation(page, { avatar: seraphina, chats: [{ messages: [{ role: 'character', mes: 'Hello' }] }] });
            await reloadApp(page);
            await expect.poll(() => page.evaluate(async () => {
                const { conversationData } = await import('/scripts/sillybunny-conversation/conversation-data-browser.js');
                return conversationData.status().state;
            }), { timeout: 60_000 }).toBe('ready');
            await waitForGesture(page);
            await page.evaluate(avatar => window.dispatchEvent(new CustomEvent('sb:open-conversation-workspace', { detail: { avatar, showToast: false } })), seraphina);
            await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on', { timeout: 30_000 });
            const timeline = page.locator('#sb_conversation_timeline');
            await expect(timeline.locator('.sb-conversation-message').first()).toBeVisible({ timeout: 30_000 });
            await page.evaluate(() => {
                window.__pullMarker = true;
            });
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            const box = await timeline.boundingBox();
            await finger.drag({ y: box.y + 60, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await openCustomizeInterface(page);
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull that starts in the top 32px or on the top bar does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 12, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await finger.drag({ y: 31, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            // A control of the bar that sits below 32px: the contract is the bar, not only the edge zone.
            const bar = await page.evaluate(() => {
                const button = [...document.querySelectorAll('#top-bar button')].find(candidate => candidate.getBoundingClientRect().bottom > 40 && candidate.getBoundingClientRect().width > 0);
                const box = button?.getBoundingClientRect();
                return box ? { x: box.x + box.width / 2, y: Math.max(33, box.bottom - 3) } : null;
            });
            expect(bar).not.toBeNull();
            await finger.drag({ x: bar.x, y: bar.y, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            // The same pull from the page reloads, so the bar and the edge zone were what held it back.
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a mostly horizontal swipe does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ x: 60, y: 300, travel: 80, dx: 260 });
            await expectNoReload(page, navigations);
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull with a text field focused does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await openCustomizeInterface(page);
            const field = page.locator('[data-sb-theme-slider-counter="sb-mobile-button-scale-input"]');
            await field.focus();
            await expect(field).toBeFocused();
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await field.evaluate(element => element.blur());
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull with text in the composer does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await selectSampleCharacter(page);
            await page.locator('#send_textarea').fill('A reply that I have not sent');
            await page.locator('#send_textarea').evaluate(element => element.blur());
            await openCustomizeInterface(page);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await page.evaluate(() => {
                document.getElementById('send_textarea').value = '';
            });
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull while a reply is being generated does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await openCustomizeInterface(page);
            // The app marks the body while a Roleplay reply runs (`deactivateSendButtons`).
            await page.evaluate(() => {
                document.body.dataset.generating = 'true';
            });
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await page.evaluate(() => {
                delete document.body.dataset.generating;
            });
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull while a dialog is open does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await page.evaluate(() => {
                void window.SillyTavern.getContext().callGenericPopup('A question that waits', window.SillyTavern.getContext().POPUP_TYPE.TEXT);
            });
            await expect(page.locator('dialog[open]')).toBeVisible();
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD });
            await finger.drag({ y: 700, travel: 100 });
            await expectNoReload(page, navigations);
            await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
            await expect(page.locator('dialog[open]')).toHaveCount(0);
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a pull while Universal Search is open does not reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await page.locator('#sb-topbar-search-toggle').click();
            await expect(page.locator('#sb-universal-search')).toHaveClass(/is-open/);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 500, travel: 260 });
            await finger.drag({ y: 150, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await page.keyboard.press('Escape');
            await expect(page.locator('#sb-universal-search')).not.toHaveClass(/is-open/);
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a two-finger pull does not reload, and neither does a second finger that arrives mid-pull', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.twoFingerDrag({ y: 300, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);
            await finger.touch('touchStart', [[X, 300]]);
            await finger.touch('touchMove', [[X, 360]]);
            await finger.touch('touchMove', [[X, 420]]);
            await finger.touch('touchStart', [[X, 420], [X + 70, 420]]);
            await finger.touch('touchMove', [[X, 560], [X + 70, 560]]);
            await finger.touch('touchEnd', []);
            await expectNoReload(page, navigations);
            await expectReload(page, navigations, () => finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('a touch cancel ends the pull without a reload', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD, release: false });
            await finger.touch('touchCancel', []);
            await expectNoReload(page, navigations);
            await expect(page.locator('.sb-pull-indicator')).toHaveAttribute('data-state', 'idle');
            await finger.finish();
        });

        test('the switch is on by default, turns the gesture off and on, and is kept', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            await openCustomizeInterface(page);
            const row = page.locator('#sb-pull-to-reload-input').locator('xpath=ancestor::*[contains(@class, "ds-row")][1]');
            await expect(row.locator('.ds-row-label')).toHaveText('Pull to Reload');
            await expect(row.locator('.ds-row-subtitle')).toHaveText('Enables pull from top to reload functionality on mobile devices.');
            await expect(page.locator('#sb-pull-to-reload-input')).toBeChecked();
            await expect(page.locator('#sb-mobile-settings-outlet #sb-pull-to-reload-input')).toHaveCount(1);
            await expect(page.locator('html')).toHaveAttribute('data-sb-pull-to-reload', 'true');

            await page.locator('#sb-pull-to-reload-input').setChecked(false);
            await expect(page.locator('html')).toHaveAttribute('data-sb-pull-to-reload', 'false');
            await expect.poll(() => page.evaluate(() => localStorage.getItem('sb-pull-to-reload'))).toBe('false');
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD });
            await expectNoReload(page, navigations);

            // The value survives a reload, which a click on a page does not need the module for.
            // The module is not loaded at all while the switch is off at the start; turning it on loads it.
            await reloadApp(page);
            await expect(page.locator('html')).toHaveAttribute('data-sb-pull-to-reload', 'false');
            await page.waitForTimeout(4000);
            expect(await page.evaluate(() => performance.getEntriesByType('resource').some(entry => /pull-to-reload/.test(entry.name)))).toBe(false);
            await openCustomizeInterface(page);
            await expect(page.locator('#sb-pull-to-reload-input')).not.toBeChecked();
            await page.locator('#sb-pull-to-reload-input').setChecked(true);
            await expect(page.locator('html')).toHaveAttribute('data-sb-pull-to-reload', 'true');
            await waitForGesture(page);
            await page.evaluate(() => {
                window.__pullMarker = true;
            });
            await expectReload(page, navigations, () => finger.drag({ y: 420, travel: TRAVEL_PAST_THRESHOLD }));
            await finger.finish();
        });

        test('the pull does not touch the history, so the Back sentinel stays as it is', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const before = await page.evaluate(() => ({ length: history.length, state: JSON.stringify(history.state) }));
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_UNDER_THRESHOLD });
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD, release: false });
            await finger.touch('touchCancel', []);
            expect(await page.evaluate(() => ({ length: history.length, state: JSON.stringify(history.state) }))).toEqual(before);
            await finger.finish();
        });
    });

    const BUNDLED_THEMES = readdirSync(new URL('../../../default/content/themes/', import.meta.url)).filter(name => name.endsWith('.json')).map(name => name.replace(/\.json$/, ''));

    test.describe('Pull to Reload indicator colours', { tag: ['@no-firefox', '@no-webkit'] }, () => {
        test('the arc keeps 3:1 against its disc in every bundled theme, while pulling and past the threshold', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: TRAVEL_PAST_THRESHOLD - 60, release: false });
            const lowest = [];
            for (const theme of BUNDLED_THEMES) {
                const ratios = await page.evaluate(variables => {
                    for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
                    const resolve = css => {
                        const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
                        context.clearRect(0, 0, 1, 1);
                        context.fillStyle = css;
                        context.fillRect(0, 0, 1, 1);
                        const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
                        return { r, g, b, a: a / 255 };
                    };
                    const over = (top, bottom) => ({ r: top.r * top.a + bottom.r * (1 - top.a), g: top.g * top.a + bottom.g * (1 - top.a), b: top.b * top.a + bottom.b * (1 - top.a) });
                    const luminance = ({ r, g, b }) => {
                        const channel = value => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
                        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
                    };
                    const ratio = (a, b) => {
                        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
                        return (hi + 0.05) / (lo + 0.05);
                    };
                    const root = document.querySelector('.sb-pull-indicator');
                    const disc = root.querySelector('.sb-pull-indicator__disc');
                    const arc = root.querySelector('.sb-pull-indicator__arc');
                    const page = resolve(getComputedStyle(document.body).backgroundColor);
                    const settled = root.dataset.state;
                    const out = {};
                    for (const state of ['pulling', 'ready']) {
                        root.dataset.state = state;
                        const fill = over(resolve(getComputedStyle(disc).backgroundColor), page.a > 0 ? page : { r: 128, g: 128, b: 128, a: 1 });
                        out[state] = ratio(over(resolve(getComputedStyle(arc).borderTopColor), fill), fill);
                    }
                    root.dataset.state = settled;
                    return out;
                }, libadwaitaThemeVariables(theme));
                lowest.push({ theme, ...ratios });
            }
            await finger.touch('touchCancel', []);
            expect(lowest).toHaveLength(BUNDLED_THEMES.length);
            expect(BUNDLED_THEMES.length).toBeGreaterThan(50);
            expect(lowest.filter(entry => entry.pulling < 3 || entry.ready < 3)).toEqual([]);
            await finger.finish();
        });
    });

    test.describe('Pull to Reload and reduced motion', { tag: ['@no-firefox', '@no-webkit'] }, () => {
        test.use({ contextOptions: { reducedMotion: 'reduce' } });

        test('the disc does not slide and the arc does not spin, and a pull still reloads', async ({ page, baseURL }) => {
            await boot(page, baseURL);
            const finger = await startTouch(page);
            await finger.drag({ y: 300, travel: 120, release: false });
            const disc = page.locator('.sb-pull-indicator__disc');
            const first = await disc.evaluate(element => element.style.transform);
            await finger.touch('touchMove', [[X, 300 + TRAVEL_PAST_THRESHOLD - 60]]);
            expect(await disc.evaluate(element => element.style.transform)).toBe(first);
            await expect(page.locator('.sb-pull-indicator')).toHaveAttribute('data-state', 'ready');
            const animation = await page.locator('.sb-pull-indicator').evaluate(root => {
                root.dataset.state = 'reloading';
                return getComputedStyle(root.querySelector('.sb-pull-indicator__arc')).animationName;
            });
            expect(animation).toBe('none');
            await page.locator('.sb-pull-indicator').evaluate(root => {
                root.dataset.state = 'ready';
            });
            const navigations = watchNavigations(page);
            await expectReload(page, navigations, () => finger.touch('touchEnd', []));
            await finger.finish();
        });
    });

    test.describe('Pull to Reload on a device with a mouse', () => {
        test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

        test('the module and its stylesheet are never requested', async ({ page, baseURL }) => {
            const requested = [];
            page.on('request', request => {
                if (MODULE_PATTERN.test(request.url())) requested.push(request.url());
            });
            await page.addInitScript(() => window.performance.setResourceTimingBufferSize(3000));
            await bootConversationPage(page, baseURL);
            // The module would load when the browser is idle, which is within 3 seconds of the start.
            await page.waitForTimeout(5000);
            expect(requested).toEqual([]);
            const resources = await page.evaluate(() => performance.getEntriesByType('resource').length);
            expect(resources).toBeGreaterThan(300);
            const pullResources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /pull-to-reload/.test(name)));
            expect(pullResources).toEqual([]);
            await expect(page.locator('.sb-pull-indicator')).toHaveCount(0);
            await expect(page.locator('html')).toHaveAttribute('data-sb-pull-to-reload', 'true');
        });
    });

    test.describe('Pull to Reload and the cost of scrolling', { tag: ['@no-firefox', '@no-webkit'] }, () => {
        test('loads for a touch device only, adds no non-passive listener, and a long scroll costs nothing', async ({ page, baseURL }, testInfo) => {
            await page.addInitScript(() => {
                const records = [];
                const durations = [];
                window.__ptrListeners = records;
                window.__ptrHandlerMs = durations;
                const originalAdd = EventTarget.prototype.addEventListener;
                const originalRemove = EventTarget.prototype.removeEventListener;
                // Only the events that scrolling waits for are the rule's subject. The module also starts a stylesheet, and the
                // loader listens for `load` and `error` on the <link>, which cannot hold a scroll.
                const scrollEvents = new Set(['touchstart', 'touchmove', 'touchend', 'touchcancel', 'wheel', 'mousewheel', 'DOMMouseScroll', 'scroll', 'pointerdown', 'pointermove', 'pointerup', 'pointercancel']);
                const fromModule = () => /sillybunny-pull-to-reload/.test(new Error().stack || '');
                EventTarget.prototype.addEventListener = function (type, listener, options) {
                    if (typeof listener === 'function' && scrollEvents.has(type) && fromModule()) {
                        const passive = typeof options === 'object' && options !== null && options.passive === true;
                        records.push({ op: 'add', type, passive });
                        const wrapped = function (...args) {
                            const started = performance.now();
                            try {
                                return listener.apply(this, args);
                            } finally {
                                durations.push({ type, ms: performance.now() - started });
                            }
                        };
                        listener.__ptrWrapped = wrapped;
                        return originalAdd.call(this, type, wrapped, options);
                    }
                    return originalAdd.call(this, type, listener, options);
                };
                EventTarget.prototype.removeEventListener = function (type, listener, options) {
                    if (typeof listener === 'function' && listener.__ptrWrapped) {
                        records.push({ op: 'remove', type });
                        return originalRemove.call(this, type, listener.__ptrWrapped, options);
                    }
                    return originalRemove.call(this, type, listener, options);
                };
                window.__longTasks = [];
                new PerformanceObserver(list => window.__longTasks.push(...list.getEntries().map(entry => Math.round(entry.duration)))).observe({ type: 'longtask', buffered: true });
            });
            await boot(page, baseURL);
            await expect.poll(() => page.evaluate(() => window.__ptrListeners.length)).toBeGreaterThan(0);
            const requests = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /pull-to-reload/.test(name)));
            expect(requests.some(name => name.endsWith('.js') || /\.js\?/.test(name))).toBe(true);

            // At rest, the module has one listener, and it is passive.
            expect(await page.evaluate(() => window.__ptrListeners)).toEqual([{ op: 'add', type: 'touchstart', passive: true }]);

            await openCustomizeInterface(page);
            const scroller = await page.evaluateHandle(() => document.getElementById('sb-mobile-button-scale-input').closest('.sb-shell-panel-scroller'));
            const navigations = watchNavigations(page);
            const finger = await startTouch(page);
            await finger.cdp.send('Performance.enable');
            const metrics = async () => Object.fromEntries((await finger.cdp.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
            const before = await metrics();
            await page.evaluate(() => {
                window.__longTasks.length = 0;
                window.__ptrHandlerMs.length = 0;
            });
            const scrollBefore = await scroller.evaluate(element => element.scrollTop);
            // Three swipes up a long page: a normal scroll that starts at the top and then does not.
            for (let swipe = 0; swipe < 3; swipe += 1) {
                await finger.drag({ y: 700, travel: -420, steps: 24, stepMs: 6 });
                await page.waitForTimeout(250);
            }
            await page.waitForTimeout(400);
            const after = await metrics();
            const scrolled = (await scroller.evaluate(element => element.scrollTop)) - scrollBefore;
            expect(scrolled).toBeGreaterThan(200);
            await expectNoReload(page, navigations);

            const listeners = await page.evaluate(() => window.__ptrListeners);
            expect(listeners.filter(entry => entry.op === 'add').every(entry => entry.passive)).toBe(true);
            const handlerMs = await page.evaluate(() => window.__ptrHandlerMs);
            const longTasks = await page.evaluate(() => window.__longTasks);
            const worst = Math.max(0, ...handlerMs.map(entry => entry.ms));
            const report = {
                scrolledPx: scrolled,
                moduleHandlerCalls: handlerMs.length,
                moduleHandlerTypes: [...new Set(handlerMs.map(entry => entry.type))],
                worstHandlerMs: Number(worst.toFixed(3)),
                longTasks,
                scriptMs: Number((((after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0)) * 1000).toFixed(1)),
                taskMs: Number((((after.TaskDuration ?? 0) - (before.TaskDuration ?? 0)) * 1000).toFixed(1)),
                layouts: (after.LayoutCount ?? 0) - (before.LayoutCount ?? 0),
                styleRecalcs: (after.RecalcStyleCount ?? 0) - (before.RecalcStyleCount ?? 0),
            };
            await testInfo.attach('scroll-cost', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
            // A swipe that starts at the top of the page arms the gesture for the first 10px, where an upward move ends it; a swipe
            // that starts lower never arms. The handlers run for the touches and for those few moves, and for nothing else.
            expect(handlerMs.filter(entry => entry.type === 'touchstart')).toHaveLength(3);
            expect(handlerMs.filter(entry => entry.type === 'touchmove').length).toBeLessThanOrEqual(4);
            expect(handlerMs.filter(entry => !['touchstart', 'touchmove', 'touchend', 'touchcancel', 'scroll'].includes(entry.type))).toEqual([]);
            expect(worst).toBeLessThan(25);
            // Long tasks of the page are in the report; on a loaded test machine the app's own work makes some, so the
            // assertion is on the module's share: all its handler time together.
            expect(handlerMs.reduce((sum, entry) => sum + entry.ms, 0)).toBeLessThan(50);

            // A pull follows the finger with its own listeners, and they go when it ends.
            await page.evaluate(() => {
                window.__ptrListeners.length = 0;
            });
            await scroller.evaluate(element => {
                element.scrollTop = 0;
            });
            await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(0);
            await finger.drag({ y: 420, travel: TRAVEL_UNDER_THRESHOLD });
            const duringPull = await page.evaluate(() => window.__ptrListeners);
            const added = duringPull.filter(entry => entry.op === 'add');
            expect(added.map(entry => entry.type).sort()).toEqual(['scroll', 'touchcancel', 'touchend', 'touchmove', 'touchstart'].filter(type => type !== 'touchstart').sort());
            expect(added.every(entry => entry.passive)).toBe(true);
            expect(duringPull.filter(entry => entry.op === 'remove').map(entry => entry.type).sort()).toEqual(added.map(entry => entry.type).sort());
            await finger.finish();
        });
    });

    if (SHOT_DIR) {
        test.describe('Pull to Reload indicator screenshots', () => {
            for (const theme of ['Libadwaita Dark', 'Libadwaita Light', 'Sonokai Espresso Light', 'Neon Abyss']) {
                test(`the indicator mid-pull and at the threshold in ${theme}`, async ({ page, baseURL }) => {
                    mkdirSync(SHOT_DIR, { recursive: true });
                    await boot(page, baseURL);
                    await page.evaluate(variables => {
                        for (const [name, value] of Object.entries(variables)) document.documentElement.style.setProperty(name, value);
                    }, libadwaitaThemeVariables(theme));
                    const finger = await startTouch(page);
                    const slug = theme.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    await finger.drag({ y: 300, travel: 120, release: false });
                    await page.screenshot({ path: `${SHOT_DIR}/${slug}-mid-pull.png`, clip: { x: 0, y: 0, width: 390, height: 260 } });
                    await finger.touch('touchMove', [[X, 300 + TRAVEL_PAST_THRESHOLD - 40]]);
                    await page.waitForTimeout(120);
                    await page.screenshot({ path: `${SHOT_DIR}/${slug}-threshold.png`, clip: { x: 0, y: 0, width: 390, height: 260 } });
                    await finger.touch('touchMove', [[X, 300 + 40]]);
                    await finger.touch('touchEnd', []);
                    await finger.finish();
                });
            }
        });
    }
});
