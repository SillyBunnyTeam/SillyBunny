import fs from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { inEngines } from './support/engines.js';

const publicRoot = new URL('../public/', import.meta.url);
const firefoxAndroidUA = 'Mozilla/5.0 (Android 15; Mobile; rv:136.0) Gecko/136.0 Firefox/136.0';

function extractFunction(source, name) {
    const match = source.match(new RegExp(`^(?:export )?(function ${name}\\([\\s\\S]*?^}$)`, 'm'));
    if (!match) throw new Error(`Missing production function: ${name}`);
    return match[1];
}

function extractDeclaration(source, name) {
    const match = source.match(new RegExp(`^(?:export )?((?:const|let) ${name} = [\\s\\S]*?;)`, 'm'));
    if (!match) throw new Error(`Missing production declaration: ${name}`);
    return match[1];
}

function stripModuleSyntax(source) {
    return source
        .replace(/^import[\s\S]*?from\s+['"][^'"]+['"];?.*$/gm, '')
        .replace(/^export\s+\{[\s\S]*?\};?.*$/gm, '')
        .replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|var\b|class\b)/gm, '');
}

// Every request of the fixture is aborted, and WebKit fires `error` on a `<style>` whose `@import` fails, which makes
// `addStyleTag()` reject. The imports never load in Chromium either, so dropping them tests the same CSS.
function withoutImports(css) {
    return css.replace(/^@import .*$/gm, '');
}

test.use({
    viewport: { width: 390, height: 844 },
    userAgent: firefoxAndroidUA,
    hasTouch: true,
    isMobile: true,
    contextOptions: { reducedMotion: 'reduce' },
});

async function mountComposerFixture(page, { mobileUiMode = 'mobile' } = {}) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.abort());
    await page.setContent(`<!doctype html>
        <html data-sb-mobile-ui="chat-bar" data-sb-mobile-ui-mode="${mobileUiMode}">
        <head><meta name="viewport" content="width=device-width, viewport-fit=cover, initial-scale=1, maximum-scale=1.0, user-scalable=no, interactive-widget=resizes-visual"></head>
        <body class="sb-topbar-compact">
            <div id="bg1"></div>
            <div id="top-bar"><div id="sb-topbar-stack"><div id="sb-topbar-primary"><button id="sb-left-shell-toggle" class="sb-proxy-button" type="button">B</button></div></div></div>
            <div id="sheld">
                <div id="chat">
                    ${Array.from({ length: 12 }, (_, i) => `<div class="mes"><div class="mes_block"><div class="mes_text"><p>Message ${i}</p></div></div></div>`).join('')}
                </div>
                <div id="form_sheld">
                    <div id="sb-bottom-chat-bar"></div>
                    <form id="send_form">
                        <div id="nonQRFormItems">
                            <div id="leftSendForm"><div id="options_button" class="interactable"></div></div>
                            <textarea id="send_textarea" rows="3"></textarea>
                            <div id="rightSendForm"><div id="send_but" class="interactable"></div></div>
                        </div>
                    </form>
                </div>
            </div>
        </body></html>`);

    for (const [file, media] of [
        ['style.css', 'all'],
        ['css/mobile-styles.css', '(max-width: 768px)'],
        ['css/sillybunny-theme.css', 'all'],
        ['css/sillybunny-paper-theme.css', '(max-width: 768px)'],
        ['css/sillybunny-tabs.css', 'all'],
        ['css/sillybunny-mobile-shell.css', '(max-width: 768px)'],
        ['css/sillybunny-mobile-navigation.css', '(max-width: 768px), (pointer: coarse) and (max-height: 450px)'],
    ]) {
        const style = await page.addStyleTag({ content: withoutImports(await fs.readFile(new URL(file, publicRoot), 'utf8')) });
        await style.evaluate((element, mediaValue) => { element.media = mediaValue; }, media);
    }

    await page.evaluate((ua) => {
        Object.defineProperties(navigator, {
            platform: { configurable: true, value: 'Linux armv8l' },
            userAgent: { configurable: true, value: ua },
            maxTouchPoints: { configurable: true, value: 5 },
        });
        const viewport = new window.EventTarget();
        Object.assign(viewport, {
            width: window.innerWidth,
            height: window.innerHeight,
            offsetTop: 0,
            offsetLeft: 0,
            pageTop: 0,
            pageLeft: 0,
            scale: 1,
        });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });

        window.__scrollToCalls = [];
        const originalScrollTo = window.scrollTo.bind(window);
        window.scrollTo = (...args) => {
            window.__scrollToCalls.push(args);
            const left = typeof args[0] === 'object' ? (args[0].left ?? 0) : (args[0] ?? 0);
            const top = typeof args[0] === 'object' ? (args[0].top ?? 0) : (args[1] ?? 0);
            if (left === 0 && top === 0 && (window.visualViewport.offsetTop !== 0 || window.visualViewport.offsetLeft !== 0)) {
                window.visualViewport.offsetTop = 0;
                window.visualViewport.offsetLeft = 0;
                window.visualViewport.pageTop = 0;
                window.visualViewport.pageLeft = 0;
                window.visualViewport.dispatchEvent(new window.Event('scroll'));
            }
            return originalScrollTo(...args);
        };
    }, firefoxAndroidUA);

    const [tabs, lifecycle, viewportBounds, sendButton, breakpoints, coordinator, browserFixes] = await Promise.all([
        'scripts/sillybunny-tabs.js',
        'scripts/mobile-shell-lifecycle/index.js',
        'scripts/mobile-shell-lifecycle/viewport-bounds.js',
        'scripts/mobile-send-button.js',
        'scripts/sillybunny-editor/breakpoints.js',
        'scripts/viewport-coordinator.js',
        'scripts/browser-fixes.js',
    ].map(file => fs.readFile(new URL(file, publicRoot), 'utf8')));

    const bindings = tabs.match(/ {4}sbMobileShellLifecycle\.viewportSync\.subscribeWithKeyboardPath\([\s\S]*?(?= {4}initializeMobileShellUi\(\);)/)?.[0];
    if (!bindings) throw new Error('Missing production viewport/focus bindings');

    await page.addScriptTag({
        content: [
            'function getParsedUA() { return { browser: { name: "Firefox" }, os: { name: "Android" }, platform: { type: "mobile" } }; }',
            'function isMobile() { return window.innerWidth <= 768 || (window.innerHeight <= 450 && navigator.maxTouchPoints > 0); }',
            stripModuleSyntax(coordinator),
            stripModuleSyntax(lifecycle),
            stripModuleSyntax(viewportBounds),
            'const resolveViewportBoundsFromSnapshot = resolveViewportBounds;',
            extractDeclaration(breakpoints, 'LAYOUT_MOBILE_QUERY'),
            extractDeclaration(sendButton, 'IOS_STABLE_COMPOSER_VIEWPORT_MAJOR'),
            extractFunction(sendButton, 'isIOSWebKitPlatform'),
            extractFunction(sendButton, 'isLegacyIOSWebKitPlatform'),
            stripModuleSyntax(browserFixes),
            ...[
                'SB_MOBILE_MEDIA_QUERY', 'MOBILE_COMPOSER_KEYBOARD_PAN_EPSILON_PX', 'MOBILE_COMPOSER_KEYBOARD_PRESHIFT_WINDOW_MS',
                'sbLastIOSKeyboardHeight', 'sbComposerKeyboardPreShiftDeadline', 'sbShellTopbarOffsetCache',
                'sbComposerKeyboardSettleTimer', 'sbMobileViewportStateFrameId', 'sbMobileFocusedInputScrollTimer',
            ].map(name => extractDeclaration(tabs, name)),
            ...[
                'isMobileViewport', 'isTouchOnlyDesktopViewport',
                'isEditableElement', 'isMobileShellPanelEditableElement', 'isChatComposerEditableElement',
                'shouldUseStableIOSPanelViewport', 'getComposerKeyboardInset',
                'handleComposerKeyboardFocusIn', 'handleMobileKeyboardFocusOut', 'syncIOSKeyboardBottomInset',
                'getShellViewportSize', 'getShellTopbarOffset', 'syncShellViewportBounds', 'getResolvedShellTopbarOffset',
                'runMobileViewportSyncPlan', 'syncMobileViewportState', 'syncMobileViewportKeyboardState', 'queueMobileViewportStateSync',
                'getMobileFocusedInputScroller', 'syncMobileFocusedInputScroll', 'scheduleMobileFocusedInputScroll',
            ].map(name => extractFunction(tabs, name)),
            ...['syncDesktopShellSizing', 'applyTopbarOffset',
                'syncChatbarVisibilityState', 'updateTopBarBrand', 'scheduleTopbarContextRefresh', 'syncMobileModalState', 'scheduleMobilePopupKeyboardSync',
            ].map(name => `function ${name}() {}`),
            'const sbMobileShellLifecycle = createMobileShellLifecycle();',
            'function hasOpenMobileShellDrawer() { return false; }',
            'applyBrowserFixes();',
            bindings,
            'syncMobileViewportState();',
        ].join('\n'),
    });

    if (errors.length) throw new Error(errors.join('\n'));
    return errors;
}

async function setVisualViewport(page, height, offsetTop = 0, event = 'resize') {
    await page.evaluate(({ height, offsetTop, event }) => {
        Object.assign(window.visualViewport, { height, offsetTop, pageTop: offsetTop });
        window.visualViewport.dispatchEvent(new window.Event(event));
    }, { height, offsetTop, event });
}

async function readShellGeometry(page) {
    return page.evaluate(() => {
        const vv = window.visualViewport;
        const topBar = document.getElementById('top-bar').getBoundingClientRect();
        const sheld = document.getElementById('sheld');
        const sheldRect = sheld.getBoundingClientRect();
        const formSheld = document.getElementById('form_sheld').getBoundingClientRect();
        const textarea = document.getElementById('send_textarea');
        return {
            vvHeight: vv.height,
            vvOffsetTop: vv.offsetTop,
            topBarTop: topBar.top,
            topBarHeight: topBar.height,
            topBarVisibleTop: Math.round(topBar.top - vv.offsetTop),
            sheldTop: sheldRect.top,
            sheldBottom: sheldRect.bottom,
            sheldVisibleTop: Math.round(sheldRect.top - vv.offsetTop),
            bottomGapPx: Math.round((vv.offsetTop + vv.height) - formSheld.bottom),
            measuredTopOffset: document.documentElement.style.getPropertyValue('--sb-shell-measured-top-offset'),
            sheldOverflowY: getComputedStyle(sheld).overflowY,
            sheldScrollOverflow: sheld.scrollHeight - sheld.clientHeight,
            textareaOverscrollY: getComputedStyle(textarea).overscrollBehaviorY,
        };
    });
}

inEngines(() => {
    test('Android Firefox keeps top bar and composer anchored during visual viewport pan on text selection', async ({ page }) => {
        const errors = await mountComposerFixture(page);
        const textarea = page.locator('#send_textarea');
        await textarea.fill(Array.from({ length: 10 }, (_, i) => `Line ${i + 1}: selecting text down to the bottom.`).join('\n'));
        await textarea.focus();
        await textarea.evaluate(el => el.setSelectionRange(0, el.value.length));

        await setVisualViewport(page, 500, 0, 'resize');
        await expect.poll(async () => (await readShellGeometry(page)).bottomGapPx).toBeLessThanOrEqual(2);
        const baseline = await readShellGeometry(page);
        expect(baseline.textareaOverscrollY).toBe('contain');

        // Two sequential visualViewport.scroll pans (mimicking dragging a selection handle downward).
        await setVisualViewport(page, 500, 120, 'scroll');
        await expect.poll(async () => (await readShellGeometry(page)).topBarVisibleTop).toBe(0);

        await setVisualViewport(page, 500, 200, 'scroll');
        await expect.poll(async () => (await readShellGeometry(page)).topBarTop).toBeCloseTo(200, 0);
        const panned = await readShellGeometry(page);
        expect(panned.topBarVisibleTop).toBe(0);
        expect(panned.sheldVisibleTop).toBeCloseTo(panned.topBarHeight, 0);
        expect(panned.bottomGapPx).toBeLessThanOrEqual(2);
        expect(panned.bottomGapPx).toBeGreaterThanOrEqual(0);
        // Top-bar shift must not feed back into --sb-shell-measured-top-offset.
        expect(panned.measuredTopOffset).toBe(`${Math.round(panned.topBarHeight)}px`);

        // Overshoot past layoutHeight - visualViewport.height clamps instead of pushing past 100dvh.
        await setVisualViewport(page, 500, 420, 'scroll');
        await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--sb-shell-viewport-top'))).toBe('344px');
        const clamped = await readShellGeometry(page);
        expect(clamped.sheldBottom).toBeLessThanOrEqual(844);

        // Blurring clears a stranded visualViewport offset via window.scrollTo(0, 0).
        await textarea.evaluate(el => el.blur());
        await expect.poll(() => page.evaluate(() => window.visualViewport.offsetTop)).toBe(0);
        await expect.poll(async () => (await readShellGeometry(page)).topBarTop).toBe(0);

        await setVisualViewport(page, 844, 0, 'resize');
        await expect.poll(async () => (await readShellGeometry(page)).bottomGapPx).toBeLessThanOrEqual(2);
        expect(errors).toEqual([]);
    });

    // Playwright's Firefox has no mobile mode: in a context with `isMobile`, `setViewportSize()` to a phone size never returns
    // while the page has no viewport meta, and these two tests call it before the fixture loads.
    test('small Android Firefox phone prevents #sheld vertical overflow with a tall multiline composer', { tag: '@no-firefox' }, async ({ page }) => {
        await page.setViewportSize({ width: 360, height: 740 });
        const errors = await mountComposerFixture(page);
        const textarea = page.locator('#send_textarea');
        await textarea.fill(Array.from({ length: 25 }, (_, i) => `Line ${i + 1}: multiline draft inside composer.`).join('\n'));
        await textarea.evaluate(el => { el.style.height = `${el.scrollHeight}px`; });
        await textarea.focus();

        await setVisualViewport(page, 380, 0, 'resize');
        await setVisualViewport(page, 380, 180, 'scroll');
        await expect.poll(async () => (await readShellGeometry(page)).topBarVisibleTop).toBe(0);

        const geometry = await readShellGeometry(page);
        expect(['hidden', 'clip']).toContain(geometry.sheldOverflowY);
        expect(geometry.sheldScrollOverflow).toBeLessThanOrEqual(0);
        expect(geometry.bottomGapPx).toBeLessThanOrEqual(2);
        expect(errors).toEqual([]);
    });

    test('landscape Android Firefox phone keeps top bar and composer anchored during visual viewport pan', { tag: '@no-firefox' }, async ({ page }) => {
        await page.setViewportSize({ width: 844, height: 390 });
        const errors = await mountComposerFixture(page, { mobileUiMode: 'mobile' });
        const textarea = page.locator('#send_textarea');
        await textarea.fill('Line 1\nLine 2\nLine 3\nLine 4');
        await textarea.focus();

        await setVisualViewport(page, 210, 90, 'scroll');
        await expect.poll(async () => (await readShellGeometry(page)).topBarVisibleTop).toBe(0);
        const geometry = await readShellGeometry(page);
        expect(geometry.topBarVisibleTop).toBe(0);
        expect(geometry.bottomGapPx).toBeLessThanOrEqual(2);
        expect(geometry.textareaOverscrollY).toBe('contain');
        expect(errors).toEqual([]);
    });

    test('desktop layout keeps #top-bar anchored at 0px even if --sb-shell-viewport-top is set', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        const errors = await mountComposerFixture(page, { mobileUiMode: 'desktop' });
        await page.evaluate(() => {
            document.documentElement.style.setProperty('--sb-shell-viewport-top', '120px');
        });
        const topBarTop = await page.locator('#top-bar').evaluate(el => el.getBoundingClientRect().top);
        expect(topBarTop).toBe(0);
        expect(errors).toEqual([]);
    });
});
