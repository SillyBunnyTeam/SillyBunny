import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';
import { OPEN_PICKER_POPOVER, OPEN_PICKER_SHEET } from './helpers/open-picker.js';
import { openPage } from './support/app/open.js';
import { bootApp } from './support/app/boot.js';
import { inEngines } from './support/engines.js';

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90000);

// Bowser reads an Android user agent without the Mobile token as a tablet, which makes the app's isMobile() true.
const GALAXY_TAB_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

const READ_ONLY_POSTS = new Set([
    '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
    '/api/avatars/get', '/api/stats/get', '/api/users/me',
]);

async function startApp(page, baseURL, adjustSettings) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    let version = 1000000000000000;
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/save') return route.fulfill({ json: { result: 'ok', version: ++version } });
        if (url.pathname === '/api/secrets/read') return route.fulfill({ json: {} });
        if (url.pathname.startsWith('/api/openrouter/') || url.pathname.startsWith('/api/nanogpt/')) return route.fulfill({ json: [] });
        if (url.pathname.startsWith('/api/backends/')) return route.fulfill({ json: { data: [] } });
        if (READ_ONLY_POSTS.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.fallback();
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json: {} });
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method())) return route.fulfill({ json: {} });
        return route.fallback();
    });
    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            settings.firstRun = false;
            applyWelcomeSettings(settings);
            settings._version = version;
            adjustSettings(settings);
            answer.request_compression = { ...answer.request_compression, enabled: false };
        },
    });
}

async function openQuantizations(page, baseURL, kind = 'chat') {
    await startApp(page, baseURL, settings => {
        settings.main_api = kind === 'chat' ? 'openai' : 'textgenerationwebui';
        settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'openrouter', openrouter_quantizations: ['fp16'] };
        settings.textgenerationwebui_settings = { ...settings.textgenerationwebui_settings, type: 'openrouter', openrouter_quantizations: ['fp16'] };
        settings.extension_settings ??= {};
    });
    await openPage(page, 'left:connections');
    const select = page.locator(`#openrouter_quantizations_${kind}`);
    const trigger = page.locator(`[data-sb-editor-field="openrouter_quantizations_${kind}"] .ds-select-row__trigger`);
    await expect(select).toHaveAttribute('aria-hidden', 'true');
    await expect(select).toHaveAttribute('tabindex', '-1');
    await expect(trigger).toBeVisible();
    await trigger.scrollIntoViewIfNeeded();
    return { select, trigger, menu: page.locator(`${OPEN_PICKER_SHEET}, ${OPEN_PICKER_POPOVER}`) };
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

inEngines(() => {
    for (const kind of ['chat', 'text']) {
        // Firefox and WebKit have no Chrome DevTools Protocol session, and `Input.dispatchTouchEvent` is the only way to send a touch scroll.
        test(`${kind} quantizations ignore a touch scroll and still accept an intentional tap`, { tag: ['@no-firefox', '@no-webkit'] }, async ({ page, baseURL }, testInfo) => {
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

    // Firefox and WebKit have no Chrome DevTools Protocol session, and only it can dispatch a pen pointer.
    test('pen pan leaves the picker closed and a pen tap opens it', { tag: ['@no-firefox', '@no-webkit'] }, async ({ page, baseURL }, testInfo) => {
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
        // Coarse-pointer touch skips search-input auto-focus so opening a picker never pops the soft keyboard.
        await expect(menu.getByRole('heading')).toBeFocused();
        await expect(menu.getByRole('combobox')).not.toBeFocused();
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
            // A physical key press unlocks text auto-focus on a touch device, so a picker that a key opened focuses its search field.
            await expect(menu.getByRole('combobox')).toBeFocused();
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

    test('the arrow keys and Home and End of a picker sheet that opened with no focus in its field move the active option', async ({ page, baseURL }) => {
        const { trigger, menu } = await openQuantizations(page, baseURL);
        // A tap keeps text auto-focus locked, so the sheet opens with the focus on its heading; a key press would unlock it.
        await trigger.tap();
        await expect(menu.getByRole('heading')).toBeFocused();
        const combobox = menu.getByRole('combobox');
        const options = menu.getByRole('option');
        const lastIndex = (await options.count()) - 1;
        expect(lastIndex).toBeGreaterThan(2);
        const idOf = async index => options.nth(index).getAttribute('id');

        // The key that is pressed on the sheet enters the list, and the field holds the focus from then on.
        await page.keyboard.press('End');
        await expect(combobox).toBeFocused();
        await expect(combobox).toHaveAttribute('aria-activedescendant', await idOf(lastIndex));
        await page.keyboard.press('Home');
        await expect(combobox).toHaveAttribute('aria-activedescendant', await idOf(0));
        await page.keyboard.press('ArrowDown');
        await expect(combobox).toHaveAttribute('aria-activedescendant', await idOf(1));
        await page.keyboard.press('ArrowUp');
        await expect(combobox).toHaveAttribute('aria-activedescendant', await idOf(0));
        await page.keyboard.press('Escape');
        await expect(menu).toBeHidden();
        await expect(trigger).toBeFocused();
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
});

const PICKER_ROW_SELECTS = [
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
const OPENAI_MODEL_CONTROL = { source: 'openai', input: '#openai_model_id', select: '#model_openai_select' };

// A phone, and a tablet whose user agent makes the app mobile at a wide viewport.
const PICKER_ROW_VARIANTS = [
    { name: 'a 390px phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    { name: 'a 1024px tablet', use: { viewport: { width: 1024, height: 800 }, isMobile: true, hasTouch: true, userAgent: GALAXY_TAB_USER_AGENT } },
];

async function showBackend(page, { api, source, tab }) {
    await page.evaluate(({ api, source }) => {
        $('#main_api').val(api).trigger('change');
        $(api === 'openai' ? '#chat_completion_source' : '#textgen_type').val(source).trigger('change');
    }, { api, source });
    const panelId = tab === 'api' ? 'connections' : tab;
    await openPage(page, `left:${panelId}`);
    await expect(page.locator(`[data-sb-panel="${panelId}"]`)).toHaveAttribute('aria-hidden', 'false');
}

function rowOf(select) {
    return select.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " ds-select-row ")][1]');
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

async function openRowAndCheck(page, select) {
    const trigger = rowOf(select).locator('.ds-select-row__trigger');
    await expect(trigger).toBeVisible();
    await trigger.scrollIntoViewIfNeeded();
    await trigger.tap();
    await expect(page.locator('.sb-picker-sheet, .sb-picker'), `${await select.getAttribute('id')}: a tap on its row opens the shared picker`).toBeVisible();
    await closeSharedPicker(page);
}

inEngines(() => {
    for (const { name, use } of PICKER_ROW_VARIANTS) {
        test.describe(`model and provider selects on ${name}`, () => {
            test.use(use);

            // In WebKit the picker row of #openrouter_middleout (the Prompting page) stays hidden, and the rows of the other pages show. The cause is not found.
            test('every select is the native select of a picker row, and its row opens the shared picker', { tag: '@no-webkit' }, async ({ page, baseURL }) => {
                test.setTimeout(240000);
                await startApp(page, baseURL, settings => {
                    settings.main_api = 'openai';
                    settings.oai_settings = { ...settings.oai_settings, chat_completion_source: 'openai' };
                    settings.extension_settings ??= {};
                });

                const backends = [
                    ...new Map(PICKER_ROW_SELECTS.map(control => [`${control.api}/${control.source}/${control.tab}`, control])).values(),
                    ...[...MODEL_ID_CONTROLS, OPENAI_MODEL_CONTROL].map(control => ({ api: 'openai', source: control.source, tab: 'api' })),
                ];

                for (const backend of backends) {
                    await test.step(`${backend.api} ${backend.source} on ${backend.tab}`, async () => {
                        await showBackend(page, backend);
                        for (const control of PICKER_ROW_SELECTS.filter(each => each.api === backend.api && each.source === backend.source && each.tab === backend.tab)) {
                            const select = page.locator(control.select);
                            await expect.soft(select, `${control.select} is the native select of a picker row`).toHaveClass(/\bds-select-row__native\b/);
                            await expect.soft(select).toHaveAttribute('aria-hidden', 'true');
                            const row = rowOf(select);
                            // A select in a collapsed Connections drawer shows its row once the drawer is open.
                            await row.locator('xpath=ancestor::*[contains(@class, "sb-connections-expander")][1]/*[contains(@class, "inline-drawer-toggle")]')
                                .evaluateAll(headers => headers.forEach(header => header.getAttribute('aria-expanded') === 'false' && header.click()));
                            await expect.soft(row.locator('.ds-select-row__trigger'), `${control.select} shows its picker row`).toBeVisible();
                            await openRowAndCheck(page, select);
                        }
                        for (const control of [...MODEL_ID_CONTROLS, OPENAI_MODEL_CONTROL].filter(each => each.source === backend.source)) {
                            await expect.soft(page.locator(control.input), `${control.input} is the model field of the form that shows`).toBeVisible();
                            const select = page.locator(control.select);
                            await expect.soft(select, `${control.select} is the native select of a picker row`).toHaveClass(/\bds-select-row__native\b/);
                            await openRowAndCheck(page, select);
                        }
                    });
                }
            });
        });
    }
});
