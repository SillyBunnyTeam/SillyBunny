import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { parse } from 'acorn';

const readPublic = rel => readFileSync(new URL(`../../../public/${rel}`, import.meta.url), 'utf8');
const iosSafariUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';

const composerStyles = [
    'style.css',
    'css/mobile-styles.css',
    'css/sillybunny-theme.css',
    'css/sillybunny-tabs.css',
    'css/sillybunny-mobile-shell.css',
    'css/sillybunny-mobile-navigation.css',
].map(readPublic);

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

const realJsFiles = new Map([
    ['/lib/jquery-3.5.1.min.js', readPublic('lib/jquery-3.5.1.min.js')],
    ['/script.js', readPublic('script.js')],
    ['/scripts/RossAscends-mods.js', readPublic('scripts/RossAscends-mods.js')],
    ['/scripts/keyboard.js', readPublic('scripts/keyboard.js')],
    ['/scripts/mobile-send-button.js', readPublic('scripts/mobile-send-button.js')],
    ['/scripts/sillybunny-editor/breakpoints.js', readPublic('scripts/sillybunny-editor/breakpoints.js')],
    ['/scripts/sillybunny-editor/touch-focus.js', readPublic('scripts/sillybunny-editor/touch-focus.js')],
    ['/scripts/viewport-coordinator.js', readPublic('scripts/viewport-coordinator.js')],
    ['/scripts/generation-lifecycle/index.js', readPublic('scripts/generation-lifecycle/index.js')],
]);

function buildAutoStubMap(realFiles, overrides) {
    const importsByPath = new Map();
    const realPaths = new Set(realFiles.keys());
    for (const [importerPath, source] of realFiles) {
        if (importerPath.startsWith('/lib/')) continue;
        const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
        for (const node of ast.body) {
            if (node.type !== 'ImportDeclaration') continue;
            const target = new URL(node.source.value, `http://roleplay-composer.test${importerPath}`).pathname;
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
        if (extra.__preamble) lines.push(extra.__preamble);
        for (const name of named) {
            if (extra.__raw?.has(name)) continue;
            lines.push(`export const ${name} = ${extra[name] ?? '__stub'};`);
        }
        if (hasDefault && !extra.__raw?.has('default')) {
            lines.push(`export default ${extra.default ?? '__stub'};`);
        }
        stubs.set(pathname, lines.join('\n'));
    }
    return stubs;
}

const stubModules = buildAutoStubMap(realJsFiles, new Map([
    ['/scripts/group-chats.js', {
        __preamble: `
            export let selected_group = null;
            export let is_group_generating = false;
            export function __setGroupState(group, generating) {
                selected_group = group;
                is_group_generating = generating;
            }
        `,
        __raw: new Set(['selected_group', 'is_group_generating']),
    }],
    ['/scripts/utils.js', {
        debounce: 'fn => fn',
    }],
    ['/scripts/sillybunny-connection-notices.js', {
        notifyNotConnected: '() => { window.notConnectedNotices = (window.notConnectedNotices || 0) + 1; }',
    }],
    ['/scripts/util/SimpleMutex.js', {
        SimpleMutex: `class {
            async update() {
                const textarea = document.getElementById('send_textarea');
                const message = document.createElement('div');
                message.className = 'mes';
                message.textContent = textarea.value;
                document.getElementById('chat').append(message);
                textarea.value = '';
            }
        }`,
    }],
    ['/scripts/events.js', {
        eventSource: `{
            on() {},
            once() {},
            off() {},
            removeListener() {},
            async emit() {},
            async emitAndWait() {},
            makeLast() {},
            makeFirst() {},
        }`,
        event_types: 'new Proxy({}, { get: (_t, prop) => String(prop) })',
    }],
    // upstream's setOnlineStatus() first asks whether a Custom connection is changing; a stub that answers truthy would block every status change.
    ['/scripts/openai.js', {
        isCustomConnectionTransition: '() => false',
    }],
    ['/scripts/power-user.js', {
        power_user: '{ auto_connect: false, auto_load_chat: false }',
    }],
]));

const servedModules = new Map([...stubModules, ...realJsFiles]);

async function renderComposer(page, width, { isIOS = false } = {}) {
    await page.setViewportSize({ width, height: 844 });
    await page.route('http://roleplay-composer.test/**', async route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/') {
            await route.fulfill({
                status: 200,
                contentType: 'text/html',
                body: `<!doctype html>
                    <html lang="en" ${width <= 768 ? 'data-sb-mobile-ui="true" data-sb-mobile-ui-mode="mobile"' : ''}>
                        <head>
                            ${composerStyles.map(css => `<style>${css}</style>`).join('')}
                        </head>
                        <body class="no-blur">
                            <main id="sheld">
                                <div id="chat"></div>
                                <div id="form_sheld">
                                    <div id="sb-bottom-chat-bar" class="displayNone"></div>
                                    <div id="send_form" class="no-connection">
                                        <div id="nonQRFormItems">
                                            <div id="leftSendForm">
                                                <div id="options_button" class="fa-solid fa-bars interactable"></div>
                                            </div>
                                            <textarea id="send_textarea" placeholder="Not connected to API!" no_connection_text="Not connected to API!" connected_text="Type a message, or /? for help"></textarea>
                                            <div id="rightSendForm">
                                                <div id="mes_stop" class="mes_stop" title="Abort request"><i class="fa-solid fa-circle-stop"></i></div>
                                                <div id="qig-input-btn" class="fa-solid fa-palette interactable" aria-label="Quick Image generation"></div>
                                                <div id="send_but" class="fa-solid fa-paper-plane interactable displayNone" title="Send a message"></div>
                                            </div>
                                        </div>
                                        <div id="gg-action-button-container" hidden>
                                            <button class="gg-action-button">Guided generation action</button>
                                        </div>
                                    </div>
                                </div>
                            </main>
                            <button id="api_button" hidden></button>
                            <script src="/lib/jquery-3.5.1.min.js"></script>
                        </body>
                    </html>`,
            });
            return;
        }
        const js = servedModules.get(pathname);
        if (js !== undefined) {
            await route.fulfill({ status: 200, contentType: 'text/javascript', body: js });
            return;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    });

    await page.addInitScript(({ ios, ua }) => {
        if (ios) {
            Object.defineProperties(navigator, {
                platform: { configurable: true, value: 'iPhone' },
                userAgent: { configurable: true, value: ua },
                maxTouchPoints: { configurable: true, value: 5 },
            });
        } else {
            Object.defineProperties(navigator, {
                platform: { configurable: true, value: 'Linux x86_64' },
                maxTouchPoints: { configurable: true, value: 0 },
            });
        }
        window.toastr = { info() {}, warning() {}, error() {}, success() {}, clear() {}, subscribe() {}, options: {} };
    }, { ios: isIOS, ua: iosSafariUA });

    await page.goto('http://roleplay-composer.test/');
    await page.evaluate(async () => {
        window.notConnectedNotices = 0;
        // Queue script.js ready handlers so UI bindings run without backend boot.
        const scriptReadyCallbacks = [];
        const realDollar = window.$;
        const origReady = realDollar.fn.ready;
        window.$ = new Proxy(realDollar, {
            apply(target, thisArg, args) {
                if (args.length === 1 && typeof args[0] === 'function') {
                    scriptReadyCallbacks.push(args[0]);
                    return target(document);
                }
                return Reflect.apply(target, thisArg, args);
            },
        });
        window.jQuery = window.$;
        window.$.fn = realDollar.fn;
        realDollar.fn.ready = origReady;

        const [scriptMod, rossMod, keyboardMod, groupMod] = await Promise.all([
            import('/script.js'),
            import('/scripts/RossAscends-mods.js'),
            import('/scripts/keyboard.js'),
            import('/scripts/group-chats.js'),
        ]);

        window.$ = realDollar;
        window.jQuery = realDollar;
        for (const cb of scriptReadyCallbacks) {
            try {
                const maybePromise = cb();
                if (maybePromise && typeof maybePromise.catch === 'function') {
                    maybePromise.catch(() => {});
                }
            } catch {
                // Ignore unrelated boot steps outside the minimal composer fixture.
            }
        }
        rossMod.initRossMods();
        keyboardMod.initKeyboard();

        window.setComposerState = ({ connected = false, generating = false, groupGenerating = false, showStop = generating, refreshStatus = true } = {}) => {
            scriptMod.setOnlineStatus(connected ? 'connected' : 'no_connection');
            scriptMod.setSendButtonState(generating);
            groupMod.__setGroupState(groupGenerating ? 'group' : null, groupGenerating);
            document.getElementById('send_form').classList.toggle('sb-generating-controls', showStop);
            if (refreshStatus) {
                // Triggering #api_button runs RA_checkOnlineStatus synchronously via the real RossAscends-mods listener.
                window.$('#api_button').trigger('click');
            }
        };
        window.endComposerGeneration = () => {
            groupMod.__setGroupState(null, false);
            scriptMod.activateSendButtons({ emitGenerationEnded: false });
        };
        window.setComposerState();
    });
}

async function setComposerState(page, state) {
    await page.evaluate(value => window.setComposerState(value), state);
}

for (const width of [390, 1440]) {
    const minimumSendSize = width === 390 ? 44 : 30;

    test(`disconnected roleplay send control remains visible at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);

        const send = page.locator('#send_but');
        const imageGeneration = page.locator('#qig-input-btn');

        await expect(send).toBeVisible();
        const sendBounds = await send.boundingBox();
        const imageGenerationBounds = await imageGeneration.boundingBox();
        expect(sendBounds).not.toBeNull();
        expect(imageGenerationBounds).not.toBeNull();
        expect(sendBounds.x - imageGenerationBounds.x - imageGenerationBounds.width).toBeGreaterThanOrEqual(0);
        expect(sendBounds.x - imageGenerationBounds.x - imageGenerationBounds.width).toBeLessThanOrEqual(4);
        expect(sendBounds.y).toBeCloseTo(imageGenerationBounds.y, 0);
        expect(sendBounds.x + sendBounds.width).toBeLessThanOrEqual(width);
        expect(sendBounds.width).toBeCloseTo(sendBounds.height, 0);
        expect(sendBounds.width).toBeGreaterThanOrEqual(minimumSendSize);
        await expect(page.locator('#mes_stop')).toBeHidden();
    });

    test(`offline roleplay send is disabled for mouse and keyboard at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);
        const send = page.locator('#send_but');
        const textarea = page.locator('#send_textarea');
        await textarea.fill('Keep this draft');

        await expect(send).toHaveClass(/\bdisabled\b/);
        await expect(send).toHaveAttribute('aria-disabled', 'true');
        await expect(send).not.toHaveAttribute('tabindex');
        await expect(send).toHaveCSS('pointer-events', 'auto');
        await expect(send).toHaveCSS('cursor', 'not-allowed');
        const bounds = await send.boundingBox();
        await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await expect.poll(() => page.evaluate(() => window.notConnectedNotices)).toBe(1);
        await send.dispatchEvent('keydown', { key: 'Enter', bubbles: true });
        await send.dispatchEvent('keydown', { key: ' ', bubbles: true });
        await expect(textarea).toHaveValue('Keep this draft');
        await expect(page.locator('#chat .mes')).toHaveCount(0);
    });

    test(`synthetic send activation cannot consume offline input at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);
        for (const draft of ['Keep this draft', '/echo untouched']) {
            await page.locator('#send_textarea').fill(draft);
            await page.locator('#send_but').evaluate(element => element.click());
            await expect(page.locator('#send_textarea')).toHaveValue(draft);
            await expect(page.locator('#chat .mes')).toHaveCount(0);
        }

        await setComposerState(page, { connected: true });
        await expect(page.locator('#send_but')).toHaveAttribute('tabindex', '0');
        await setComposerState(page, { connected: false, refreshStatus: false });
        await page.locator('#send_but').click();
        await expect(page.locator('#send_textarea')).toHaveValue('/echo untouched');
        await expect(page.locator('#chat .mes')).toHaveCount(0);
    });

    test(`reconnection restores normal roleplay sending at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);
        const send = page.locator('#send_but');
        const offlineFill = await send.evaluate(element => {
            const style = getComputedStyle(element);
            return { background: style.backgroundColor, opacity: style.opacity };
        });
        await setComposerState(page, { connected: true });

        await expect(send).toBeVisible();
        await expect(send).not.toHaveClass(/\bdisabled\b/);
        await expect(send).toHaveAttribute('aria-disabled', 'false');
        await expect(send).toHaveAttribute('tabindex', '0');
        await expect(send).toHaveCSS('pointer-events', 'auto');
        // A disabled suggested button stays the accent and fades to the disabled opacity.
        expect(offlineFill.opacity).toBe('0.5');
        expect(await send.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(offlineFill.background);
        expect(await send.evaluate(element => getComputedStyle(element).opacity)).toBe('1');
        await page.locator('#send_textarea').fill('Connected click');
        await send.click();
        await expect(page.locator('#chat .mes')).toHaveCount(1);
        await page.locator('#send_textarea').fill('Connected keyboard');
        await send.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#chat .mes')).toHaveCount(2);

        await page.locator('#send_textarea').fill('Disconnected while focused');
        await send.focus();
        await setComposerState(page, { connected: false });
        await expect(send).not.toHaveAttribute('tabindex');
        await page.keyboard.press('Enter');
        await expect(page.locator('#send_textarea')).toHaveValue('Disconnected while focused');
        await expect(page.locator('#chat .mes')).toHaveCount(2);
    });

    test(`iOS fast-tap cannot consume a draft after disconnection at ${width}px`, async ({ page }) => {
        await renderComposer(page, width, { isIOS: true });
        const send = page.locator('#send_but');
        await setComposerState(page, { connected: true });
        await page.locator('#send_textarea').fill('Keep the touch draft');
        await send.dispatchEvent('touchstart');
        await setComposerState(page, { connected: false, refreshStatus: false });
        await send.dispatchEvent('touchend');
        await send.evaluate(element => element.click());
        await expect(page.locator('#send_textarea')).toHaveValue('Keep the touch draft');
        await expect(page.locator('#chat .mes')).toHaveCount(0);

        await setComposerState(page, { connected: true });
        await send.dispatchEvent('touchstart');
        await send.dispatchEvent('touchend');
        await send.evaluate(element => element.click());
        await expect(page.locator('#chat .mes')).toHaveCount(1);
        await expect(page.locator('#send_textarea')).toHaveValue('');
    });

    test(`generation keeps roleplay Send hidden even offline at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);
        for (const connected of [false, true]) {
            await setComposerState(page, { connected, generating: true });
            await expect(page.locator('#send_but')).toBeHidden();
            await expect(page.locator('#mes_stop')).toBeVisible();

            await setComposerState(page, { connected, generating: true, showStop: false });
            await expect(page.locator('#send_but')).toBeHidden();
            await setComposerState(page, { connected, groupGenerating: true, showStop: false });
            await expect(page.locator('#send_but')).toBeHidden();
        }

        await setComposerState(page, { connected: false, generating: true });
        await page.evaluate(() => window.endComposerGeneration());
        await expect(page.locator('#send_but')).toBeVisible();
        await expect(page.locator('#send_but')).toHaveAttribute('aria-disabled', 'true');
        await expect(page.locator('#mes_stop')).toBeHidden();
    });

    test(`composer has no stray divider when both optional bars are hidden at ${width}px`, async ({ page }) => {
        await renderComposer(page, width);

        const dividerWidth = await page.locator('#nonQRFormItems').evaluate(element => getComputedStyle(element).borderTopWidth);
        expect(dividerWidth).toBe('0px');

        await page.locator('#gg-action-button-container').evaluate(element => {
            element.hidden = false;
        });
        const dividerWithGuidedBar = await page.locator('#nonQRFormItems').evaluate(element => getComputedStyle(element).borderTopWidth);
        expect(dividerWithGuidedBar).toBe('1px');
    });
}
