import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { parse } from 'acorn';
import { inEngines } from '../../support/engines.js';

const readPublic = rel => readFileSync(new URL(`../../../public/${rel}`, import.meta.url), 'utf8');
const safariUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
const ipadUA = safariUA.replace('iPhone; CPU iPhone OS 18_7 like Mac OS X', 'Macintosh; Intel Mac OS X 10_15_7');
const controlsClass = /\bsb-ios-composer-keyboard-controls-active\b/;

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
].map(([file, media]) => ({ content: withoutImports(readPublic(file)), media }));

function buildAutoStubMap(realFiles, overrides) {
    const importsByPath = new Map();
    const realPaths = new Set(realFiles.keys());
    for (const [importerPath, source] of realFiles) {
        if (importerPath.startsWith('/lib/')) continue;
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        for (const node of ast.body) {
            if (node.type !== 'ImportDeclaration') continue;
            const target = new URL(node.source.value, `http://mobile-ios26.test${importerPath}`).pathname;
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
        isApplePlatform: '() => /iPhone|iPad|iPod|Mac/i.test(navigator.platform || navigator.userAgent)',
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

test.use({ viewport: { width: 390, height: 844 }, userAgent: safariUA, contextOptions: { reducedMotion: 'reduce' } });

async function mountFixture(page, { platform = 'iPhone', userAgent = safariUA } = {}) {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.addInitScript(({ platformValue, uaValue }) => {
        Object.defineProperties(navigator, {
            platform: { configurable: true, value: platformValue },
            userAgent: { configurable: true, value: uaValue },
            maxTouchPoints: { configurable: true, value: 5 },
        });
        const viewport = new window.EventTarget();
        Object.assign(viewport, { width: window.innerWidth, height: 844, offsetTop: 0, offsetLeft: 0, scale: 1 });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    }, { platformValue: platform, uaValue: userAgent });

    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'mobile-ios26.test') {
            await route.abort();
            return;
        }
        if (url.pathname === '/') {
            const styleTags = stylesheets.map(({ content, media }) => `<style media="${media}">${content}</style>`).join('');
            await route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">${styleTags}</head><body>
                    <div id="top-bar" hidden></div>
                    <div id="left-nav-panel" hidden></div>
                    <div id="user-settings-block" hidden></div>
                    <div id="sb-bottom-chat-bar" hidden></div>
                    <div id="sheld"><div id="chat"></div><div id="form_sheld"><form id="send_form">
                        <div id="nonQRFormItems"><div id="leftSendForm"></div><textarea id="send_textarea"></textarea><div id="rightSendForm"></div></div>
                    </form></div></div>
                    <div id="sb-settings-page" hidden role="region" aria-label="Settings">
                        <div id="sb-settings-inner">
                            <aside id="sb-settings-sidebar"></aside>
                            <div id="sb-settings-content">
                                <div id="sb-settings-body" class="sb-settings-body">
                                    <div id="sb-settings-shell-host"></div>
                                </div>
                            </div>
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

    await page.goto('http://mobile-ios26.test/');
    await page.evaluate(async () => {
        const eventsMod = await import('/scripts/events.js');
        window.SillyTavern = { getContext: () => ({ eventSource: eventsMod.eventSource, event_types: eventsMod.event_types }) };
        await import('/scripts/sillybunny-tabs.js');
        eventsMod.eventSource.emit(eventsMod.event_types.APP_READY);
        const host = document.getElementById('sb-settings-shell-host');
        host.innerHTML = `<div class="sb-settings-mounted-shell sb-settings-active-root sb-shell-root">
            <div class="sb-shell-frame"><div class="sb-shell-main"><div class="sb-shell-body">
                <div class="sb-shell-panel sb-shell-panel-active"><div class="sb-shell-panel-scroller">
                    <input id="first-setting" aria-label="First setting">
                    ${Array.from({ length: 30 }, (_, index) => `<p>Setting row ${index}</p>`).join('')}
                    <textarea id="last-setting" aria-label="Last setting"></textarea>
                </div></div>
            </div></div></div>
        </div>`;
    });
    if (errors.length) throw new Error(errors.join('\n'));
    await expect.poll(() => page.evaluate(() => Boolean(window.SillyBunnyShell))).toBe(true);
    if (errors.length) throw new Error(errors.join('\n'));
    return errors;
}

async function setVisualViewport(page, height, offsetTop = 0, event = 'resize') {
    await page.evaluate(({ height, offsetTop, event }) => {
        Object.assign(window.visualViewport, { height, offsetTop });
        window.visualViewport.dispatchEvent(new window.Event(event));
    }, { height, offsetTop, event });
}

async function settingsPageGeometry(page) {
    return page.locator('#sb-settings-page').evaluate(panel => {
        const rect = panel.getBoundingClientRect();
        return { top: rect.top, bottom: rect.bottom, height: rect.height };
    });
}

inEngines(() => {
    // Firefox and WebKit have no Chrome DevTools Protocol session, and `Emulation.setSafeAreaInsetsOverride` is the only way to give the page a safe-area inset.
    test('modern iOS keeps the composer flush with the keyboard while focused', { tag: ['@no-firefox', '@no-webkit'] }, async ({ page }) => {
        const session = await page.context().newCDPSession(page);
        await session.send('Emulation.setSafeAreaInsetsOverride', {
            insets: { top: 0, right: 0, bottom: 34, left: 0 },
        });
        const errors = await mountFixture(page);
        const root = page.locator('html');
        const composer = page.locator('#form_sheld');
        const composerForm = page.locator('#send_form');
        await page.locator('#send_textarea').focus();
        await expect(composer).toHaveCSS('padding-bottom', '34px');
        await expect(root).not.toHaveClass(controlsClass);

        // Chromium does not implement the iOS-only CSS supports block; composer geometry uses offset zero.
        await setVisualViewport(page, 500);
        await expect(root).toHaveClass(controlsClass);
        await expect(composer).toHaveCSS('padding-bottom', '0px');
        const bounds = await composer.boundingBox();
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(500);
        expect(bounds.y + bounds.height).toBeGreaterThanOrEqual(498);
        const formBounds = await composerForm.boundingBox();
        expect(formBounds.y + formBounds.height).toBeLessThanOrEqual(500);
        expect(formBounds.y + formBounds.height).toBeGreaterThanOrEqual(498);

        // No resize or direct sync: both focusout and focusin must use the production queue.
        await page.locator('#send_textarea').evaluate(textarea => textarea.blur());
        await expect(root).not.toHaveClass(controlsClass);
        await expect(composer).toHaveCSS('padding-bottom', '34px');
        await page.locator('#send_textarea').focus();
        await expect(composer).toHaveCSS('padding-bottom', '0px');
        await page.locator('#sb-settings-page').evaluate(panel => panel.removeAttribute('hidden'));
        await page.locator('#first-setting').focus();
        await expect(composer).toHaveCSS('padding-bottom', '34px');
        await expect(root).not.toHaveClass(controlsClass);
        await expect(page.locator('.sb-shell-panel-scroller')).toHaveCSS('padding-bottom', '34px');
        await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--sb-ios-keyboard-bottom-inset'))).toBe('0px');
        expect(await page.evaluate(() => [window.innerWidth, window.innerHeight, window.visualViewport.height])).toEqual([390, 844, 500]);

        await page.locator('#sb-settings-page').evaluate(panel => panel.setAttribute('hidden', ''));
        await page.locator('#send_textarea').focus();
        await expect(composer).toHaveCSS('padding-bottom', '0px');
        await setVisualViewport(page, 844);
        await expect(root).not.toHaveClass(controlsClass);
        await expect(composer).toHaveCSS('padding-bottom', '34px');
        expect(errors).toEqual([]);
    });

    // Safari on iOS takes the pan off `innerHeight`, so at the end of the pan `innerHeight` equals the visible height. Firefox for iOS sends no `Version/` token, so it takes the legacy path.
    for (const { name, userAgent, width = 390, platform = 'iPhone' } of [
        { name: 'Safari 27', userAgent: safariUA.replace('Version/26.1', 'Version/27.3.1') },
        { name: 'Firefox for iOS', userAgent: safariUA.replace('Version/26.1', 'FxiOS/162.1') },
        { name: 'Safari on an iPad, above the phone layout', width: 1024, platform: 'MacIntel', userAgent: ipadUA },
    ]) {
        test(`${name}: the composer stays in the visible area while the browser pans the page above the keyboard`, async ({ page }) => {
            await page.setViewportSize({ width, height: 844 });
            const errors = await mountFixture(page, { platform, userAgent });
            await page.evaluate(() => {
                const fullHeight = window.innerHeight;
                Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => fullHeight - window.visualViewport.offsetTop });
            });
            const textarea = page.locator('#send_textarea');
            await textarea.focus();

            for (const offsetTop of [150, 344]) {
                await setVisualViewport(page, 500, offsetTop, 'scroll');
                await expect.poll(async () => {
                    const { y, height } = await page.locator('#form_sheld').boundingBox();
                    return Math.abs(offsetTop + 500 - (y + height));
                }, { message: `the composer rests on the keyboard at a pan of ${offsetTop}px` }).toBeLessThanOrEqual(2);
                expect((await textarea.boundingBox()).y).toBeGreaterThanOrEqual(offsetTop);
                expect((await page.locator('#sheld').boundingBox()).y, 'the top of the shell follows the pan').toBeGreaterThanOrEqual(offsetTop);
            }

            await textarea.evaluate(node => node.blur());
            await setVisualViewport(page, 844);
            await expect.poll(async () => {
                const { y, height } = await page.locator('#form_sheld').boundingBox();
                return Math.abs(844 - (y + height));
            }).toBeLessThanOrEqual(2);
            expect(errors).toEqual([]);
        });
    }

    test('settings follow the visual bottom and keep the final field reachable after viewport panning', async ({ page }) => {
        const errors = await mountFixture(page);
        await page.locator('#sb-settings-page').evaluate(panel => panel.removeAttribute('hidden'));
        await page.locator('#first-setting').focus();
        await setVisualViewport(page, 500);
        await expect.poll(async () => (await settingsPageGeometry(page)).bottom).toBeCloseTo(500, 0);
        const initial = await settingsPageGeometry(page);
        expect(initial.height).toBeGreaterThan(300);
        await setVisualViewport(page, 500, 40, 'scroll');
        await expect.poll(async () => (await settingsPageGeometry(page)).bottom).toBeCloseTo(540, 0);
        const shifted = await settingsPageGeometry(page);
        expect(shifted.top - initial.top).toBeCloseTo(40, 0);
        expect(shifted.height).toBeCloseTo(initial.height, 0);
        await expect(page.locator('.sb-shell-panel-scroller')).toHaveCSS('padding-bottom', '34px');

        // The settings page uses fixed position with inset based on the top-bar offset,
        // so it follows the visual viewport through CSS only; no inline bounds writes.
        const cssGeometry = await settingsPageGeometry(page);
        expect(cssGeometry.bottom).toBeCloseTo(540, 0);
        expect(cssGeometry.top).toBeCloseTo(shifted.top, 0);
        expect(cssGeometry.height).toBeCloseTo(shifted.height, 0);

        await page.locator('#last-setting').focus();
        await expect.poll(() => page.locator('#last-setting').evaluate(field => {
            const rect = field.getBoundingClientRect();
            const scroller = field.closest('.sb-shell-panel-scroller');
            const visible = scroller.getBoundingClientRect();
            return scroller.scrollTop > 0 && rect.top >= visible.top && rect.bottom <= Math.min(visible.bottom, 540);
        })).toBe(true);
        await expect(page.locator('#last-setting')).toBeFocused();
        await page.locator('#last-setting').fill('Still reachable');
        await expect(page.locator('#last-setting')).toHaveValue('Still reachable');
        expect(await page.evaluate(() => [window.innerWidth, window.innerHeight])).toEqual([390, 844]);

        await setVisualViewport(page, 844);
        await expect.poll(async () => (await settingsPageGeometry(page)).bottom).toBeCloseTo(844, 0);
        await expect(page.locator('#form_sheld')).toHaveCSS('padding-bottom', '0px');
        expect(errors).toEqual([]);
    });

    for (const scenario of [
        { name: 'legacy iOS phone', width: 390, platform: 'iPhone', userAgent: safariUA.replace('Version/26.1', 'Version/18.7'), inset: '304px' },
        { name: 'wide modern iPad', width: 900, platform: 'MacIntel', userAgent: ipadUA, inset: '304px' },
        { name: 'non-iOS phone', width: 390, platform: 'Linux armv8l', userAgent: 'Chrome/140.0', inset: '0px' },
    ]) {
        test(`${scenario.name} retains its keyboard inset policy without composer controls padding`, async ({ page }) => {
            await page.setViewportSize({ width: scenario.width, height: 844 });
            const errors = await mountFixture(page, scenario);
            await page.locator('#sb-settings-page').evaluate(panel => panel.removeAttribute('hidden'));
            await page.locator('#first-setting').focus();
            await setVisualViewport(page, 500, 40);
            await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--sb-ios-keyboard-bottom-inset'))).toBe(scenario.inset);
            await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--sb-shell-viewport-height'))).toBe(scenario.inset === '0px' ? '500px' : '844px');
            await expect(page.locator('html')).not.toHaveClass(controlsClass);
            await page.locator('#send_textarea').focus();
            await expect(page.locator('html')).not.toHaveClass(controlsClass);
            expect(await page.locator('#form_sheld').evaluate(form => getComputedStyle(form).paddingBottom)).not.toBe('48px');
            await setVisualViewport(page, 844);
            await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--sb-ios-keyboard-bottom-inset'))).toBe('0px');
            await expect(page.locator('html')).not.toHaveClass(/\bsb-ios-keyboard-inset-active\b/);
            expect(errors).toEqual([]);
        });
    }
});
