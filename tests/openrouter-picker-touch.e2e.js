import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fetchBodyOrSkip, fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { waitForAppReady } from './helpers/app-ready.js';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90000);

// Bowser reads an Android user agent without the Mobile token as a tablet, which makes the app's isMobile() true.
const GALAXY_TAB_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const READ_ONLY_POSTS = new Set([
    '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
    '/api/avatars/get', '/api/stats/get', '/api/users/me',
]);

/**
 * Starts the app with the network stubbed to the local server, and waits for it to be ready.
 * @param {(settings: object) => void} adjustSettings Changes the saved settings that the page loads.
 */
async function startApp(page, baseURL, adjustSettings) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    let version = 1000000000000000;
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/settings/get') {
            const fetched = await fetchBodyOrSkip(route, response => response.json());
            if (!fetched) return;
            const { response, body: data } = fetched;
            const settings = JSON.parse(data.settings);
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings._version = version;
            adjustSettings(settings);
            data.request_compression = { ...data.request_compression, enabled: false };
            data.settings = JSON.stringify(settings);
            return route.fulfill({ response, json: data });
        }
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/save') return route.fulfill({ json: { result: 'ok', version: ++version } });
        if (url.pathname === '/api/secrets/read') return route.fulfill({ json: {} });
        if (url.pathname.startsWith('/api/openrouter/') || url.pathname.startsWith('/api/nanogpt/')) return route.fulfill({ json: [] });
        if (url.pathname.startsWith('/api/backends/')) return route.fulfill({ json: { data: [] } });
        if (READ_ONLY_POSTS.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.continue();
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page, { timeout: 60000 });
}

async function openQuantizations(page, baseURL, kind = 'chat') {
    await startApp(page, baseURL, settings => {
        settings.main_api = kind === 'chat' ? 'openai' : 'textgenerationwebui';
        settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'openrouter', openrouter_quantizations: ['fp16'] };
        settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, type: 'openrouter', openrouter_quantizations: ['fp16'] };
        settings.extension_settings ??= {};
    });
    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'api'));
    const select = page.locator(`#openrouter_quantizations_${kind}`);
    const trigger = page.locator(`[data-sb-editor-field="openrouter_quantizations_${kind}"] .ds-select-row__trigger`);
    await expect(select).toHaveAttribute('aria-hidden', 'true');
    await expect(select).toHaveAttribute('tabindex', '-1');
    await expect(trigger).toBeVisible();
    await trigger.scrollIntoViewIfNeeded();
    return { select, trigger, menu: page.locator('.sb-picker-sheet, .sb-picker') };
}

async function settleScroll(select) {
    await select.evaluate(element => new Promise(resolve => {
        const scroller = element.closest('.sb-shell-panel-scroller');
        let last = scroller.scrollTop;
        let stableFrames = 0;
        const check = () => {
            stableFrames = scroller.scrollTop === last ? stableFrames + 1 : 0;
            last = scroller.scrollTop;
            if (stableFrames >= 6) resolve();
            else requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
    }));
}

async function recordPointerTypes(select) {
    await select.evaluate(element => {
        window.__sbPointerTypes = [];
        element.addEventListener('pointerdown', event => window.__sbPointerTypes.push(event.pointerType));
    });
}

async function attachScreenshot(page, testInfo, name) {
    const screenshotPath = testInfo.outputPath(`${name}.png`);
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach(name, { path: screenshotPath, contentType: 'image/png' });
}

for (const kind of ['chat', 'text']) {
    test(`${kind} quantizations ignore a touch scroll and still accept an intentional tap`, async ({ page, baseURL, browserName }, testInfo) => {
        // eslint-disable-next-line playwright/no-skipped-test -- CDP has no equivalent on the other browser engines.
        test.skip(browserName !== 'chromium', 'CDP touch gesture requires Chromium');
        const { select, trigger, menu } = await openQuantizations(page, baseURL, kind);
        await expect(select).toHaveValues(['fp16']);
        await trigger.tap();
        await expect(menu).toBeVisible();
        await expect(select).toHaveValues(['fp16']);
        await menu.getByRole('button', { name: 'Close', exact: true }).tap();
        await expect(menu).toBeHidden();
        await settleScroll(trigger);
        const geometry = await trigger.evaluate(element => {
            const scroller = element.closest('.sb-shell-panel-scroller');
            const box = element.getBoundingClientRect();
            const panel = scroller.getBoundingClientRect();
            return { box: box.toJSON(), panel: panel.toJSON(), panelScrollTop: scroller.scrollTop, panelScrollHeight: scroller.scrollHeight, panelClientHeight: scroller.clientHeight, selectScrollTop: element.scrollTop };
        });
        const x = geometry.box.x + geometry.box.width / 2;
        const y = geometry.box.y + geometry.box.height / 2;
        const distance = Math.min(100, geometry.panel.bottom - y - 20, geometry.panelScrollTop - 20);
        expect(distance).toBeGreaterThan(40);
        await testInfo.attach('swipe-geometry', { body: JSON.stringify(geometry), contentType: 'application/json' });
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
        const openedOnTouchStart = await menu.isVisible();
        for (let step = 1; step <= 10; step++) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + step * distance / 10, id: 1 }] });
            // eslint-disable-next-line playwright/no-wait-for-timeout -- Pace the actual touch gesture, not an application state wait.
            await page.waitForTimeout(20);
        }
        // Hold briefly at the final touch position before lifting so Chromium finishes the drag-scroll
        // cleanly instead of launching a long compositor fling that swallows the next tap as fling-cancel.
        // eslint-disable-next-line playwright/no-wait-for-timeout -- End-of-drag dwell to avoid fling velocity.
        await page.waitForTimeout(120);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await cdp.detach();
        // eslint-disable-next-line playwright/prefer-web-first-assertions -- Assert the captured contact-time state, including transient opening.
        expect(openedOnTouchStart, 'A scroll must not open the picker at finger contact').toBe(false);
        await expect(menu).toBeHidden();
        await expect.poll(() => select.evaluate(element => element.closest('.sb-shell-panel-scroller').scrollTop)).toBeLessThan(geometry.panelScrollTop - 20);
        await expect(select).toHaveValues(['fp16']);
        await attachScreenshot(page, testInfo, `quant-swipe-${kind}`);

        await settleScroll(trigger);
        await trigger.tap();
        await expect(menu).toBeVisible();
        await expect(select).toHaveValues(['fp16']);
        await menu.getByRole('option', { name: 'Integer (8 bit)', exact: true }).tap();
        await expect(select).toHaveValues(['int8', 'fp16']);
        const saved = await page.evaluate(async kind => kind === 'chat'
            ? (await import('/scripts/openai.js')).oai_settings.openrouter_quantizations
            : (await import('/scripts/textgen-settings.js')).textgenerationwebui_settings.openrouter_quantizations, kind);
        expect(saved).toEqual(['int8', 'fp16']);
    });
}

test('pen pan leaves the picker closed and a pen tap opens it', async ({ page, baseURL, browserName }, testInfo) => {
    // eslint-disable-next-line playwright/no-skipped-test -- Only the Chromium protocol can dispatch a pen pointer.
    test.skip(browserName !== 'chromium', 'CDP pen pointer requires Chromium');
    const { select, trigger, menu } = await openQuantizations(page, baseURL);
    await expect(select).toHaveValues(['fp16']);
    await recordPointerTypes(trigger);
    const box = await trigger.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const cdp = await page.context().newCDPSession(page);
    const pen = (type, position, buttons) => cdp.send('Input.dispatchMouseEvent', {
        type, x: position.x, y: position.y, pointerType: 'pen', button: 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1,
    });

    await pen('mousePressed', { x, y }, 1);
    const openedOnContact = await menu.isVisible();
    for (let step = 1; step <= 10; step++) {
        await pen('mouseMoved', { x, y: y + step * 6 }, 1);
        // eslint-disable-next-line playwright/no-wait-for-timeout -- Pace the actual pen gesture, not an application state wait.
        await page.waitForTimeout(20);
    }
    await pen('mouseReleased', { x, y: y + 60 }, 0);
    // eslint-disable-next-line playwright/prefer-web-first-assertions -- Assert the captured contact-time state, including transient opening.
    expect(openedOnContact, 'A pen pan must not open the picker at contact').toBe(false);
    await expect(menu).toBeHidden();
    await expect(select).toHaveValues(['fp16']);

    await pen('mousePressed', { x, y }, 1);
    await pen('mouseReleased', { x, y }, 0);
    await cdp.detach();
    await expect(menu).toBeVisible();
    await expect(select).toHaveValues(['fp16']);
    expect(await page.evaluate(() => window.__sbPointerTypes)).toEqual(['pen', 'pen']);
    await attachScreenshot(page, testInfo, 'pen-tap');
});

test('mobile touch tap opens once without changing native selection', async ({ page, baseURL }) => {
    const { select, trigger, menu } = await openQuantizations(page, baseURL);
    await trigger.tap();
    await expect(menu).toBeVisible();
    await expect(select).toHaveValues(['fp16']);
    // The shared picker is a modal sheet on phones; close it before returning to the row.
    await menu.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(menu).toBeHidden();
    await trigger.tap();
    await expect(menu).toBeVisible();
    await menu.getByRole('option', { name: 'Integer (8 bit)', exact: true }).tap();
    await expect(select).toHaveValues(['int8', 'fp16']);
});

test('the hidden select of a row opens no second list over the row', async ({ page, baseURL }) => {
    const { select, trigger, menu } = await openQuantizations(page, baseURL);
    // The select has a row, so its own list (a narrow popover with "No options available" when it is empty) is not the picker of the page.
    await select.evaluate(element => {
        element.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true, cancelable: true }));
        element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    await expect(page.locator('.sb-model-id-picker-menu')).toHaveCount(0);
    await trigger.tap();
    await expect(menu).toBeVisible();
});

test('mobile picker row keeps mouse and keyboard activation', async ({ page, baseURL }) => {
    const { select, trigger, menu } = await openQuantizations(page, baseURL);
    for (const key of ['Enter', 'Space', 'ArrowDown', 'ArrowUp']) {
        await trigger.press(key);
        await expect(menu).toBeVisible();
        // Coarse-pointer touch skips search-input auto-focus so opening a picker never pops the soft keyboard.
        await expect(menu.getByRole('combobox')).not.toBeFocused();
        await expect(menu.getByRole('heading')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
        await expect(select).toHaveValues(['fp16']);
    }
    await trigger.click();
    await expect(menu).toBeVisible();
    await menu.getByRole('option', { name: 'Integer (8 bit)', exact: true }).click();
    await expect(select).toHaveValues(['int8', 'fp16']);
});

test.describe('wide tablet', () => {
    test.use({ viewport: { width: 1024, height: 768 }, userAgent: GALAXY_TAB_USER_AGENT });

    test('a 1024px tablet exposes a picker row instead of a scrollable native multiple select', async ({ page, baseURL }, testInfo) => {
        const { select, trigger, menu } = await openQuantizations(page, baseURL);
        const state = await page.evaluate(async () => {
            const { isMobile } = await import('/scripts/RossAscends-mods.js');
            const element = document.getElementById('openrouter_quantizations_chat');
            const style = getComputedStyle(element);
            return {
                appIsMobile: isMobile(),
                mobileMedia: window.matchMedia('(max-width: 768px)').matches,
                hiddenFromAccessibility: element.getAttribute('aria-hidden'),
                tabIndex: element.tabIndex,
                pointerEvents: style.pointerEvents,
                pickerRow: Boolean(element.closest('.ds-select-row')),
                overflow: style.overflow,
                touchAction: style.touchAction,
                insideLeftNav: Boolean(element.closest('#left-nav-panel')),
            };
        });
        await testInfo.attach('tablet-state', { body: JSON.stringify(state), contentType: 'application/json' });
        expect(state).toMatchObject({
            appIsMobile: true,
            mobileMedia: false,
            hiddenFromAccessibility: 'true',
            tabIndex: -1,
            pointerEvents: 'none',
            pickerRow: true,
            overflow: 'hidden',
        });
        await trigger.tap();
        await expect(menu).toBeVisible();
        await expect(select).toHaveValues(['fp16']);
        await trigger.tap();
        await expect(menu).toBeHidden();
        await expect(select).toHaveValues(['fp16']);
        await attachScreenshot(page, testInfo, 'tablet-1024');
    });
});

// The inline model pickers (`.sb-model-id-picker-menu`, built by `public/scripts/openai.js`) are meant for selects that no row has
// adopted. Every one of these selects sits in a select row (its native select is hidden and its row opens the shared picker), and
// every picker button is hidden in the Connections panel, so an inline list must never open. These tables name each select of
// `INLINE_SELECT_PICKER_CONTROLS` and `MODEL_ID_SEARCH_CONTROLS`, with the backend and the page that shows it.
const INLINE_SELECTS = [
    { select: '#model_nanogpt_select', api: 'openai', source: 'nanogpt', tab: 'api' },
    { select: '#nanogpt_allowed_providers', api: 'openai', source: 'nanogpt', tab: 'api' },
    { select: '#nanogpt_ignored_providers', api: 'openai', source: 'nanogpt', tab: 'api' },
    { select: '#model_openrouter_select', api: 'openai', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_sort_models', api: 'openai', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_providers_chat', api: 'openai', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_quantizations_chat', api: 'openai', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_model', api: 'textgenerationwebui', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_middleout', api: 'openai', source: 'openrouter', tab: 'prompting' },
    { select: '#openrouter_providers_text', api: 'textgenerationwebui', source: 'openrouter', tab: 'api' },
    { select: '#openrouter_quantizations_text', api: 'textgenerationwebui', source: 'openrouter', tab: 'api' },
];
const MODEL_ID_CONTROLS = [
    { source: 'claude', input: '#claude_model_id', select: '#model_claude_select' },
    { source: 'ai21', input: '#ai21_model_id', select: '#model_ai21_select' },
    { source: 'cohere', input: '#cohere_model_id', select: '#model_cohere_select' },
    { source: 'perplexity', input: '#perplexity_model_id', select: '#model_perplexity_select' },
    { source: 'makersuite', input: '#makersuite_model_id', select: '#model_google_select' },
    { source: 'vertexai', input: '#vertexai_model_id', select: '#model_vertexai_select' },
    { source: 'custom', input: '#custom_model_id', select: '#model_custom_select' },
    { source: 'zai', input: '#zai_model_id', select: '#model_zai_select' },
    { source: 'linkapi', input: '#linkapi_model_id', select: '#model_linkapi_select' },
];
// OpenAI has its own picker button, which `MODEL_ID_SEARCH_CONTROLS` does not list.
const OPENAI_MODEL_CONTROL = { source: 'openai', input: '#openai_model_id', select: '#model_openai_select', toggle: '#model_openai_picker_toggle' };
// The NanoGPT provider lists have a button of their own for the picker.
const NANOGPT_PROVIDER_BUTTONS = { 'openai/nanogpt/api': ['#nanogpt_allowed_providers_picker', '#nanogpt_ignored_providers_picker'] };

const INLINE_PICKER_VARIANTS = [
    { name: 'a 390px phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'a 768px window', use: { viewport: { width: 768, height: 900 }, isMobile: false, hasTouch: false } },
    { name: 'a 1024px tablet', use: { viewport: { width: 1024, height: 800 }, isMobile: true, hasTouch: true, userAgent: GALAXY_TAB_USER_AGENT } },
    { name: 'a 1440px desktop', use: { viewport: { width: 1440, height: 1000 }, isMobile: false, hasTouch: false } },
];

function listedSelects(listName) {
    const source = readFileSync(new URL('../public/scripts/openai.js', import.meta.url), 'utf8');
    const start = source.indexOf(`const ${listName} = [`);
    const end = source.indexOf('\n];', start);
    return [...source.slice(start, end).matchAll(/select: '(#[^']+)'/g)].map(match => match[1]);
}

test('the tables below name every select that openai.js lists for an inline picker', () => {
    expect(listedSelects('INLINE_SELECT_PICKER_CONTROLS').sort()).toEqual(INLINE_SELECTS.map(control => control.select).sort());
    expect(listedSelects('MODEL_ID_SEARCH_CONTROLS').sort()).toEqual(MODEL_ID_CONTROLS.map(control => control.select).sort());
});

async function showBackend(page, { api, source, tab }) {
    await page.evaluate(({ api, source }) => {
        $('#main_api').val(api).trigger('change');
        $(api === 'openai' ? '#chat_completion_source' : '#textgen_type').val(source).trigger('change');
    }, { api, source });
    const panelId = tab === 'api' ? 'connections' : tab;
    await page.evaluate(tab => window.SillyBunnyShell.openTab('left', tab), tab);
    await page.locator(`button[data-sb-settings-tab="${panelId}"]`).evaluate(button => button.click());
    await expect(page.locator(`[data-sb-panel="${panelId}"]`)).toHaveAttribute('aria-hidden', 'false');
}

function rowOf(select) {
    return select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ds-select-row ")][1]');
}

async function expectNoInlineMenu(page, description) {
    await expect(page.locator('.sb-model-id-picker-menu'), description).toHaveCount(0);
}

// Escape would also close the settings panel when no picker is open, so the key is pressed only for a picker that shows.
async function closeSharedPicker(page) {
    const picker = page.locator('.sb-picker-sheet, .sb-picker');
    /* eslint-disable playwright/no-conditional-in-test, playwright/no-conditional-expect */
    if (await picker.isVisible()) {
        await page.keyboard.press('Escape');
        await expect(picker).toBeHidden();
    }
    /* eslint-enable playwright/no-conditional-in-test, playwright/no-conditional-expect */
}

async function openRowAndCheck(page, select, touch) {
    const trigger = rowOf(select).locator('.ds-select-row__trigger');
    await expect(trigger).toBeVisible();
    await trigger.scrollIntoViewIfNeeded();
    if (touch) await trigger.tap();
    else await trigger.click();
    await expect(page.locator('.sb-picker-sheet, .sb-picker')).toBeVisible();
    await expectNoInlineMenu(page, `${await select.getAttribute('id')}: a tap on its row opens the shared picker only`);
    await closeSharedPicker(page);
}

async function pokeNativeSelect(page, select) {
    await select.evaluate(element => {
        for (const pointerType of ['mouse', 'touch']) {
            for (const type of ['pointerdown', 'pointerup']) {
                element.dispatchEvent(new PointerEvent(type, { pointerType, isPrimary: true, pointerId: 11, bubbles: true, cancelable: true }));
            }
        }
        element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        for (const key of ['Enter', ' ', 'ArrowDown']) element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    await closeSharedPicker(page);
}

for (const { name, use } of INLINE_PICKER_VARIANTS) {
    test.describe(`inline model pickers on ${name}`, () => {
        test.use(use);

        test('every select sits in a picker row, no picker button shows, and no inline list opens', async ({ page, baseURL }) => {
            test.setTimeout(600000);
            await startApp(page, baseURL, settings => {
                settings.main_api = 'openai';
                settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'openai' };
                settings.extension_settings ??= {};
            });

            const backends = [
                ...new Map(INLINE_SELECTS.map(control => [`${control.api}/${control.source}/${control.tab}`, control])).values(),
                ...[...MODEL_ID_CONTROLS, OPENAI_MODEL_CONTROL].map(control => ({ api: 'openai', source: control.source, tab: 'api' })),
            ];

            for (const backend of backends) {
                await test.step(`${backend.api} ${backend.source} on ${backend.tab}`, async () => {
                    await showBackend(page, backend);
                    for (const control of INLINE_SELECTS.filter(each => each.api === backend.api && each.source === backend.source && each.tab === backend.tab)) {
                        const select = page.locator(control.select);
                        await expect.soft(select, `${control.select} is the native select of a picker row`).toHaveClass(/\bds-select-row__native\b/);
                        await expect.soft(select).toHaveAttribute('aria-hidden', 'true');
                        const row = rowOf(select);
                        // A select in a collapsed Connections drawer shows its row once the drawer is open.
                        await row.locator('xpath=ancestor::*[contains(@class, "sb-connections-expander")][1]/*[contains(@class, "inline-drawer-toggle")]')
                            .evaluateAll(headers => headers.forEach(header => header.getAttribute('aria-expanded') === 'false' && header.click()));
                        await expect.soft(row.locator('.ds-select-row__trigger'), `${control.select} shows its picker row`).toBeVisible();
                        await pokeNativeSelect(page, select);
                        await expectNoInlineMenu(page, `${control.select}: events on the native select open no inline list`);
                        await openRowAndCheck(page, select, use.hasTouch);
                    }
                    for (const control of [...MODEL_ID_CONTROLS, OPENAI_MODEL_CONTROL].filter(each => each.source === backend.source)) {
                        const toggle = page.locator(control.toggle ?? `[data-sb-model-id-picker-source="${control.source}"]`);
                        await expect.soft(page.locator(control.input), `${control.input} is the model field of the form that shows`).toBeVisible();
                        await expect.soft(toggle, `${control.source}: the picker button`).toHaveCount(1);
                        await expect.soft(toggle, `${control.source}: the picker button is hidden`).toBeHidden();
                        await expect.soft(toggle).toHaveCSS('display', 'none');
                        const select = page.locator(control.select);
                        await expect.soft(select, `${control.select} is the native select of a picker row`).toHaveClass(/\bds-select-row__native\b/);
                        await pokeNativeSelect(page, select);
                        await expectNoInlineMenu(page, `${control.select}: events on the native select open no inline list`);
                        await openRowAndCheck(page, select, use.hasTouch);
                        await page.locator(control.input).evaluate(input => { input.focus(); input.dispatchEvent(new Event('input', { bubbles: true })); });
                        await expectNoInlineMenu(page, `${control.input}: typing in the model field opens no inline list`);
                    }
                    // eslint-disable-next-line playwright/no-conditional-in-test -- Only the NanoGPT backend has these buttons.
                    for (const button of NANOGPT_PROVIDER_BUTTONS[`${backend.api}/${backend.source}/${backend.tab}`] ?? []) {
                        await expect.soft(page.locator(button), `${button} is hidden`).toBeHidden();
                        await expect.soft(page.locator(button)).toHaveCSS('display', 'none');
                    }
                });
            }
            await expectNoInlineMenu(page, 'no inline list was built in the whole run');
        });
    });
}
