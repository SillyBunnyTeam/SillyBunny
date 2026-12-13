/* global globalThis */
import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { assetRouteRegex } from './helpers/frontend-asset-url.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { waitForAppReady } from './helpers/app-ready.js';

// The rules that only the settings page needs are in one deferred sheet (`css/sillybunny-settings.css`). It stays out of the
// start, and the page holds its body hidden while the sheet loads, so that no frame shows the rows without those rules. A
// service worker would answer a held request from its cache.
test.use({ serviceWorkers: 'block' });

const SETTINGS_SHEET = assetRouteRegex('/css/sillybunny-settings.css');
const STARTUP_TIMEOUT = 60_000;
const TEST_TIMEOUT = 90_000;
const HELD_FRAMES = 12;
const SETTLE_FRAMES = 40;
const PAGE = '#sb-settings-page';

async function installRoutes(page) {
    await protectMaintainerServer(page);
    await page.route('**/api/settings/get', async route => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        applyWelcomeSettings(settings);
        return route.fulfill({ json: { ...data, settings: JSON.stringify(settings) } });
    });
    // Browser QA must not change the running instance's saved preferences.
    await page.route('**/api/settings/save', route => {
        const request = route.request();
        const body = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
        return route.fulfill({ json: { result: 'ok', version: JSON.parse(body.toString())._version + 1 } });
    });
}

test.beforeEach(({ page }) => installRoutes(page));

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

async function boot(page, viewport = DESKTOP) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await waitForAppReady(page, { timeout: STARTUP_TIMEOUT });
    await page.waitForFunction(() => !document.getElementById('preloader'), null, { timeout: STARTUP_TIMEOUT });
}

function waitForFrames(page, count) {
    return page.evaluate(frames => new Promise(resolve => {
        let left = frames;
        const tick = () => (--left > 0 ? requestAnimationFrame(tick) : resolve());
        requestAnimationFrame(tick);
    }), count);
}

const openSettings = page => page.evaluate(() => window.SillyBunnyShell.openTab('right', 'appearance'));

async function expectOpenAndStyled(page) {
    await page.locator(`${PAGE}:not([hidden]):not([aria-busy])`).waitFor();
    await expect(page.locator('link#deferred-settings-css')).toHaveAttribute('rel', 'stylesheet');
    expect(await page.evaluate(() => Boolean(document.getElementById('deferred-settings-css')?.sheet))).toBe(true);
}

test('the sheet is not requested at start, and loads once when the settings page opens', async ({ page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const requested = [];
    page.on('request', request => { if (SETTINGS_SHEET.test(request.url())) requested.push(request.url()); });
    await boot(page);
    await waitForFrames(page, SETTLE_FRAMES);
    expect(requested, 'requests for the sheet before the page opens').toEqual([]);
    expect(await page.locator('link#deferred-settings-css, link[data-sb-href*="sillybunny-settings"]').evaluateAll(links => links.map(link => link.rel))).not.toContain('stylesheet');

    await openSettings(page);
    await expectOpenAndStyled(page);
    expect(requested).toHaveLength(1);

    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'sampling'));
    await page.locator(`${PAGE}:not([hidden]):not([aria-busy])`).waitFor();
    expect(requested).toHaveLength(1);
});

test('no frame shows the settings content before the sheet applies', async ({ page }) => {
    test.setTimeout(TEST_TIMEOUT);
    let release;
    const released = new Promise(resolve => { release = resolve; });
    await boot(page);
    await page.route(SETTINGS_SHEET, async route => {
        await released;
        await route.continue().catch(() => {});
    });
    await page.evaluate(() => {
        const frames = [];
        globalThis.__settingsFrames = { frames, stopped: false };
        const sample = () => {
            // The mounted shell root sets `visibility: visible`, so only a check that follows the opacity of the ancestors tells what shows.
            const content = document.querySelector('#sb-settings-shell-host > .sb-settings-active-root');
            const page = document.getElementById('sb-settings-page');
            frames.push({
                open: Boolean(page) && !page.hidden,
                busy: page?.getAttribute('aria-busy') === 'true',
                mounted: Boolean(content),
                shown: Boolean(content) && content.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
                sheet: Boolean(document.getElementById('deferred-settings-css')?.sheet),
            });
            if (!globalThis.__settingsFrames.stopped) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    });
    await openSettings(page);
    await page.locator(`${PAGE}:not([hidden])`).waitFor();
    await waitForFrames(page, HELD_FRAMES);
    const held = await page.evaluate(() => globalThis.__settingsFrames.frames.filter(frame => frame.open));
    expect(held.length, 'frames with the page open while the sheet is held').toBeGreaterThan(0);
    expect(held.filter(frame => frame.mounted).length, 'held frames with the page content mounted').toBeGreaterThan(0);
    expect(held.every(frame => frame.busy && !frame.shown && !frame.sheet)).toBe(true);
    expect(await page.locator('.sb-settings-body').evaluate(body => body.inert), 'the held body is inert').toBe(true);

    release();
    await expectOpenAndStyled(page);
    await waitForFrames(page, SETTLE_FRAMES);
    const frames = await page.evaluate(() => {
        globalThis.__settingsFrames.stopped = true;
        return globalThis.__settingsFrames.frames;
    });
    expect(frames.filter(frame => frame.shown).length, 'frames that show the page content').toBeGreaterThan(0);
    expect(frames.filter(frame => frame.shown && !frame.sheet), 'frames that show the page content without the sheet').toEqual([]);
    expect(await page.locator('.sb-settings-body').evaluate(body => body.inert), 'the released body is no longer inert').toBe(false);
});

// The hold covers only the body. The frame (the grid, the sidebar, the content pane and the sidebar Close) stays in the served sheet, so a frame that
// shows while the sheet is held must be the frame that shows once it has applied. On a phone that frame is the single-column stack.
for (const { label, viewport, columns, close } of [
    { label: 'desktop', viewport: DESKTOP, columns: 2, close: 'none' },
    { label: 'phone', viewport: PHONE, columns: 1, close: 'flex' },
]) {
    test(`the page frame of a held first open is the settled frame at ${viewport.width}x${viewport.height} (${label})`, async ({ page }) => {
        test.setTimeout(TEST_TIMEOUT);
        let release;
        const released = new Promise(resolve => { release = resolve; });
        await boot(page, viewport);
        await page.route(SETTINGS_SHEET, async route => {
            await released;
            await route.continue().catch(() => {});
        });
        await page.evaluate(() => {
            const frames = [];
            globalThis.__frameSamples = { frames, stopped: false };
            const rounded = rect => [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)];
            const sample = () => {
                const root = document.getElementById('sb-settings-page');
                if (root && !root.hidden) {
                    // In the layout units of the page, so that the page reveal (it moves and scales the whole page) does not count.
                    const origin = root.getBoundingClientRect();
                    const scale = origin.width / root.offsetWidth;
                    const relative = id => {
                        const rect = document.getElementById(id)?.getBoundingClientRect();
                        return rect ? rounded({ left: (rect.left - origin.left) / scale, top: (rect.top - origin.top) / scale, width: rect.width / scale, height: rect.height / scale }) : null;
                    };
                    frames.push({
                        busy: root.getAttribute('aria-busy') === 'true',
                        columns: getComputedStyle(document.getElementById('sb-settings-inner')).gridTemplateColumns,
                        page: [root.offsetWidth, root.offsetHeight],
                        sidebar: relative('sb-settings-sidebar'),
                        content: relative('sb-settings-content'),
                        close: getComputedStyle(document.getElementById('sb-settings-sidebar-close')).display,
                        back: getComputedStyle(document.getElementById('sb-settings-back')).display,
                    });
                }
                if (!globalThis.__frameSamples.stopped) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        });
        await openSettings(page);
        await page.locator(`${PAGE}:not([hidden])`).waitFor();
        await waitForFrames(page, HELD_FRAMES);
        await expect(page.locator(PAGE), 'the sheet is still held').toHaveAttribute('aria-busy', 'true');

        release();
        await expectOpenAndStyled(page);
        await page.locator(`${PAGE}:not(.sb-settings-page--opening)`).waitFor();
        await waitForFrames(page, SETTLE_FRAMES);
        const { frames, settled } = await page.evaluate(() => {
            globalThis.__frameSamples.stopped = true;
            const frames = globalThis.__frameSamples.frames;
            return { frames, settled: frames.at(-1) };
        });

        const held = frames.filter(frame => frame.busy);
        expect(held.length, 'frames with the page open while the sheet is held').toBeGreaterThan(0);
        expect(settled.busy, 'the last frame is the settled one').toBe(false);
        expect(settled.sidebar, 'the sidebar has a rectangle').not.toBeNull();
        expect(settled.columns.split(' ').length, 'the number of columns of the settled frame').toBe(columns);
        expect(settled.close, 'the sidebar Close of the settled frame').toBe(close);
        const distinct = [...new Set(frames.map(({ busy, ...frame }) => JSON.stringify(frame)))];
        expect(distinct, 'the distinct frames of the held and the settled page').toEqual([JSON.stringify((({ busy, ...frame }) => frame)(settled))]);
    });
}

async function measureJumpLanding(browser, baseURL, { prewarm, delay }) {
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', viewport: DESKTOP });
    let targetHandle = null;
    try {
        const page = await context.newPage();
        await installRoutes(page);
        await page.route(SETTINGS_SHEET, async route => {
            await new Promise(resolve => setTimeout(resolve, delay));
            await route.continue().catch(() => {});
        });
        await boot(page);
        if (prewarm) {
            await openSettings(page);
            await expectOpenAndStyled(page);
            await page.locator('#sb-settings-close').click();
            await expect(page.locator(PAGE)).toBeHidden();
        }
        await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
        await page.locator('#sb-universal-search input').fill('Character Expressions');
        await page.locator('.sb-search-result', { hasText: 'Character Expressions' }).first().click();
        const highlighted = page.locator('.highlighted-drawer');
        await highlighted.waitFor({ timeout: 15_000 });
        targetHandle = await highlighted.elementHandle();
        expect(targetHandle).not.toBeNull();
        await waitForFrames(page, 20);
        return await targetHandle.evaluate(target => {
            const scroller = [...document.querySelectorAll('.sb-shell-panel-scroller, #sb-settings-body, .sb-subpage-page')].reverse()
                .find(element => element.contains(target) && element.scrollHeight > element.clientHeight);
            const classes = [...target.classList].filter(name => name !== 'highlighted-drawer').sort().join('.');
            return {
                sheet: Boolean(document.getElementById('deferred-settings-css')?.sheet),
                target: `${target.tagName.toLowerCase()}#${target.id}.${classes}`,
                text: target.textContent.replace(/\s+/g, ' ').trim().slice(0, 80),
                scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
                top: scroller ? Math.round(target.getBoundingClientRect().top - scroller.getBoundingClientRect().top) : Math.round(target.getBoundingClientRect().top),
                height: Math.round(target.getBoundingClientRect().height),
                openRow: document.querySelector('[data-sb-panel="extensions"] .sb-subpage-row[aria-expanded="true"]')?.textContent.replace(/\s+/g, ' ').trim().slice(0, 40) ?? null,
            };
        });
    } finally {
        await targetHandle?.dispose().catch(() => {});
        await context.close();
    }
}

// A jump from the universal search scrolls to a row and measures it, so it waits for the sheet that sizes the rows. A jump that did
// not wait would centre the row of the unstyled page, and the scroll position would differ from a jump on a page that is already styled.
test('a search jump on the first open lands where a jump on a styled page lands', async ({ browser, baseURL }) => {
    test.setTimeout(TEST_TIMEOUT * 2);
    const styled = await measureJumpLanding(browser, baseURL, { prewarm: true, delay: 0 });
    const held = await measureJumpLanding(browser, baseURL, { prewarm: false, delay: 2000 });
    expect(held.sheet, 'the sheet has applied when the held jump lands').toBe(true);
    expect(held).toEqual(styled);
});

test('a sheet that fails to load opens the page without it, and the next open tries again', async ({ page }) => {
    test.setTimeout(TEST_TIMEOUT);
    const warnings = [];
    page.on('console', message => { if (message.type() === 'warning') warnings.push(message.text()); });
    let attempts = 0;
    await boot(page);
    await page.route(SETTINGS_SHEET, route => {
        attempts++;
        return attempts === 1 ? route.abort() : route.continue();
    });

    await openSettings(page);
    await page.locator(`${PAGE}:not([hidden]):not([aria-busy])`).waitFor();
    expect(attempts).toBe(1);
    expect(warnings.some(text => text.includes('Failed to load panel stylesheet'))).toBe(true);

    await page.locator('#sb-settings-close').click();
    await page.locator(`${PAGE}[hidden]`).waitFor({ state: 'attached' });
    await openSettings(page);
    await expectOpenAndStyled(page);
    expect(attempts).toBe(2);
});
