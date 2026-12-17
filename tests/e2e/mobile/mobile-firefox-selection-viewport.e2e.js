import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { parse } from 'acorn';
import { inEngines } from '../../support/engines.js';

const readPublic = rel => readFileSync(new URL(`../../../public/${rel}`, import.meta.url), 'utf8');
const firefoxAndroidUA = 'Mozilla/5.0 (Android 15; Mobile; rv:136.0) Gecko/136.0 Firefox/136.0';

const NOOP_PROXY_SNIPPET = `
const __noop = () => {
    const fn = function () { return proxy; };
    const proxy = new Proxy(fn, {
        get: (_t, prop) => {
            if (prop === Symbol.iterator) return function* () {};
            if (prop === Symbol.toPrimitive) return () => '';
            if (prop === 'then') return undefined;
            return proxy;
        },
        construct: () => proxy,
    });
    return proxy;
};
const __stub = __noop();
`;

const realModuleFiles = new Map([
    ['/lib/jquery-3.5.1.min.js', readPublic('lib/jquery-3.5.1.min.js')],
    ['/scripts/sillybunny-tabs.js', readPublic('scripts/sillybunny-tabs.js')],
    ['/scripts/sillybunny-settings-subpage-descriptors.js', readPublic('scripts/sillybunny-settings-subpage-descriptors.js')],
    ['/scripts/deferred-panel.js', readPublic('scripts/deferred-panel.js')],
    ['/scripts/mobile-shell-lifecycle/index.js', readPublic('scripts/mobile-shell-lifecycle/index.js')],
    ['/scripts/mobile-shell-lifecycle/viewport-bounds.js', readPublic('scripts/mobile-shell-lifecycle/viewport-bounds.js')],
    ['/scripts/mobile-send-button.js', readPublic('scripts/mobile-send-button.js')],
    ['/scripts/sillybunny-editor/breakpoints.js', readPublic('scripts/sillybunny-editor/breakpoints.js')],
    ['/scripts/sillybunny-editor/search-entry.js', readPublic('scripts/sillybunny-editor/search-entry.js')],
    ['/scripts/viewport-coordinator.js', readPublic('scripts/viewport-coordinator.js')],
    ['/scripts/browser-fixes.js', readPublic('scripts/browser-fixes.js')],
]);

// Every request of the fixture is aborted, and WebKit fires `error` on a `<style>` whose `@import` fails. The imports never
// load in Chromium either, so dropping them tests the same CSS.
function withoutImports(css) {
    return css.replace(/^@import .*$/gm, '');
}

const stylesheets = [
    ['style.css', 'all'],
    ['css/mobile-styles.css', '(max-width: 768px)'],
    ['css/sillybunny-theme.css', 'all'],
    ['css/sillybunny-paper-theme.css', '(max-width: 768px)'],
    ['css/sillybunny-tabs.css', 'all'],
    ['css/sillybunny-mobile-shell.css', '(max-width: 768px)'],
    ['css/sillybunny-mobile-navigation.css', '(max-width: 768px), (pointer: coarse) and (max-height: 450px)'],
].map(([file, media]) => ({ content: withoutImports(readPublic(file)), media }));

function buildAutoStubMap(realFiles, overrides) {
    const importsByPath = new Map();
    const realPaths = new Set(realFiles.keys());
    for (const [importerPath, source] of realFiles) {
        if (importerPath.startsWith('/lib/')) continue;
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        for (const node of ast.body) {
            if (node.type !== 'ImportDeclaration') continue;
            const target = new URL(node.source.value, `http://mobile-firefox.test${importerPath}`).pathname;
            if (realPaths.has(target)) continue;
            if (!importsByPath.has(target)) importsByPath.set(target, { hasDefault: false, named: new Set() });
            const entry = importsByPath.get(target);
            for (const spec of node.specifiers) {
                if (spec.type === 'ImportDefaultSpecifier') entry.hasDefault = true;
                else if (spec.type === 'ImportSpecifier') {
                    if (spec.imported.name === 'default') entry.hasDefault = true;
                    else entry.named.add(spec.imported.name);
                }
            }
        }
    }
    const stubs = new Map();
    for (const [pathname, { hasDefault, named }] of importsByPath) {
        const extra = overrides.get(pathname) ?? {};
        const lines = [NOOP_PROXY_SNIPPET];
        for (const name of named) {
            lines.push(`export const ${name} = ${extra[name] ?? '__stub'};`);
        }
        if (hasDefault) {
            lines.push(`export default ${extra.default ?? '__stub'};`);
        }
        stubs.set(pathname, lines.join('\n'));
    }
    return stubs;
}

const stubModules = buildAutoStubMap(realModuleFiles, new Map([
    ['/scripts/RossAscends-mods.js', {
        getParsedUA: '() => ({ browser: { name: "Firefox" }, os: { name: "Android" }, platform: { type: "mobile" } })',
        isMobile: '() => window.innerWidth <= 768 || (window.innerHeight <= 450 && navigator.maxTouchPoints > 0)',
    }],
    ['/scripts/events.js', {
        eventSource: `{
            _listeners: new Map(),
            on(event, fn) {
                if (!this._listeners.has(event)) this._listeners.set(event, []);
                this._listeners.get(event).push(fn);
            },
            once(event, fn) { this.on(event, fn); },
            off() {},
            removeListener() {},
            emit(event, ...args) {
                for (const fn of this._listeners.get(event) ?? []) fn(...args);
            },
        }`,
        event_types: 'new Proxy({}, { get: (_t, prop) => String(prop) })',
    }],
    ['/scripts/power-user.js', { power_user: '{}' }],
    ['/scripts/extensions.js', { extension_settings: '{}' }],
    ['/scripts/util/AccountStorage.js', { accountStorage: '{ getItem: () => null, setItem() {}, removeItem() {} }' }],
    ['/scripts/i18n.js', {
        t: '(strings, ...values) => Array.isArray(strings) ? strings.reduce((out, part, i) => out + part + (values[i] ?? \'\'), \'\') : String(strings ?? \'\')',
        translate: 'value => String(value ?? \'\')',
    }],
    ['/scripts/sillybunny-home-state.js', {
        HOME_STATE_CHANGED_EVENT: '\'sb:home-state-changed\'',
        initHomeState: '() => {}',
        isHomeActive: '() => false',
    }],
    ['/scripts/sillybunny-conversation/state.js', {
        conversationState: '{ active: false }',
    }],
    ['/scripts/sillybunny-editor/touch-focus.js', {
        avoidsAutoTextFocus: '() => false',
        blurActiveTextEntry: '() => {}',
        focusAutoTarget: '() => {}',
        focusForTyping: '() => {}',
        isCoarseTouchDevice: '() => true',
    }],
    ['/scripts/sillybunny-platform.js', {
        isApplePlatform: '() => false',
    }],
    ['/scripts/sillybunny-connections-panel.js', {
        createConnectionsPanel: '() => ({ column: document.createElement("div"), onActivate() {}, setActive() {} })',
    }],
    ['/scripts/sillybunny-settings-content.js', {
        splitUserSettingsContent: '() => null',
    }],
    ['/scripts/sillybunny-editor/rows.js', {
        createSwitchRow: '() => ({ row: document.createElement("div"), control: document.createElement("input") })',
        createEntryRow: '() => ({ row: document.createElement("div"), control: document.createElement("input") })',
    }],
    ['/scripts/sillybunny-editor/select-row.js', {
        createSelectRow: '() => ({ row: document.createElement("div"), select: document.createElement("select") })',
    }],
    ['/scripts/sillybunny-editor/status-page.js', {
        createStatusPage: '() => document.createElement("div")',
    }],
    ['/scripts/sillybunny-splash-setting.js', {
        createSplashCharacterRow: '() => document.createElement("div")',
    }],
]));

const servedModules = new Map([...stubModules, ...realModuleFiles]);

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

    await page.addInitScript((ua) => {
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

    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'mobile-firefox.test') {
            await route.abort();
            return;
        }
        if (url.pathname === '/') {
            const styleTags = stylesheets.map(({ content, media }) => `<style media="${media}">${content}</style>`).join('');
            await route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<!doctype html>
                    <html data-sb-mobile-ui="chat-bar" data-sb-mobile-ui-mode="${mobileUiMode}">
                    <head><meta name="viewport" content="width=device-width, viewport-fit=cover, initial-scale=1, maximum-scale=1.0, user-scalable=no, interactive-widget=resizes-visual">${styleTags}</head>
                    <body class="sb-topbar-compact">
                        <div id="bg1"></div>
                        <div id="left-nav-panel" hidden></div>
                        <div id="user-settings-block" hidden></div>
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
                        <script src="/lib/jquery-3.5.1.min.js"></script>
                    </body></html>`,
            });
            return;
        }
        const body = servedModules.get(url.pathname);
        if (body !== undefined) {
            await route.fulfill({ status: 200, contentType: 'text/javascript', body });
            return;
        }
        await route.abort();
    });

    await page.goto('http://mobile-firefox.test/');
    await page.evaluate(async (expectedMode) => {
        const [eventsMod, browserFixesMod] = await Promise.all([
            import('/scripts/events.js'),
            import('/scripts/browser-fixes.js'),
        ]);
        window.SillyTavern = { getContext: () => ({ eventSource: eventsMod.eventSource, event_types: eventsMod.event_types }) };
        browserFixesMod.applyBrowserFixes();
        await import('/scripts/sillybunny-tabs.js');
        eventsMod.eventSource.emit(eventsMod.event_types.APP_READY);
        document.documentElement.dataset.sbMobileUiMode = expectedMode;
    }, mobileUiMode);
    if (errors.length) throw new Error(errors.join('\n'));
    await expect.poll(() => page.evaluate(() => Boolean(window.SillyBunnyShell))).toBe(true);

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
