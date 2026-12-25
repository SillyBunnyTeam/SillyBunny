import { expect, test } from '@playwright/test';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { applyWelcomeSettings } from '../../support/helpers/welcome-dialog.js';
import { selectBackend } from '../../support/helpers/surfaces/steps.js';
import { settle } from '../../support/helpers/surfaces/settle.js';
import { openPage } from '../../support/app/open.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });

/**
 * Boots the app with every write intercepted, and keeps the last settings save for the spec to read. With `keepSaves` the
 * settings save still reaches the server of the worker, so that a reload shows what was saved.
 */
async function loadSettings(page, baseURL, { keepSaves = false, patch = null } = {}) {
    const origin = new URL(baseURL).origin;
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    const store = { saved: null, saves: 0 };
    let version = 1_000_000_000_000_000;
    const readOnlyEndpoints = new Set([
        '/api/characters/all', '/api/characters/chats', '/api/groups/all', '/api/backgrounds/all',
        '/api/avatars/get', '/api/stats/get', '/api/secrets/read', '/api/users/me',
    ]);
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname === '/api/extensions/discover') {
            const extensions = await fetchJsonOrSkip(route);
            if (!extensions) return;
            return route.fulfill({ json: extensions.filter(extension => !extension.name.startsWith('third-party/')) });
        }
        if (url.pathname === '/api/settings/save') {
            store.saved = route.request().postDataJSON();
            store.saves++;
            return keepSaves ? route.fallback() : route.fulfill({ json: { version: ++version } });
        }
        if (readOnlyEndpoints.has(url.pathname) || url.pathname.startsWith('/api/tokenizers/')) return route.fallback();
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method()) && url.pathname.startsWith('/api/')) {
            return route.fulfill({ json: {} });
        }
        if (url.pathname.startsWith('/api/backends/')) return route.fulfill({ json: { data: [] } });
        return route.fallback();
    });
    await bootApp(page, {
        writes: 'real',
        settings: (settings, answer) => {
            answer.request_compression = { ...answer.request_compression, enabled: false };
            settings.firstRun = false;
            settings.power_user.sb_preset_autosave = false;
            applyWelcomeSettings(settings);
            patch?.(settings);
        },
    });
    return store;
}

/** Opens the Sampling page and the drawer that holds `list`. */
async function showList(page, list) {
    await openPage(page, 'left:sampling');
    await page.locator(list).first().evaluate(node => {
        const drawer = node.closest('.inline-drawer');
        const content = drawer?.querySelector(':scope > .inline-drawer-content');
        if (content && getComputedStyle(content).display === 'none') {
            drawer.querySelector(':scope > .inline-drawer-toggle')?.click();
        }
    });
    await page.locator(list).first().scrollIntoViewIfNeeded();
    await expect(page.locator(list).first()).toBeVisible();
    await settle(page);
}

/**
 * Adds one logit bias entry per text, then shows the preset again. The list's sortable saves into the array that it was
 * built with, and adding an entry makes the app build the preset state again, so only a list that was shown after the last
 * edit saves into the live preset.
 */
async function fillLogitBiasList(page, texts) {
    const list = page.locator('.openai_logit_bias_list');
    for (const text of texts) {
        await page.locator('#openai_logit_bias_new_entry').click();
        await list.locator(':scope > *').first().locator('.openai_logit_bias_text').fill(text);
    }
    await page.evaluate(() => window.$('#openai_logit_bias_preset').trigger('change'));
    await expect(list.locator(':scope > *')).toHaveCount(texts.length);
    await expect(list).toHaveClass(/ui-sortable/);
    return list;
}

test('a sampler order list moves by keyboard once unlocked, and saves through its own handler', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    const store = await loadSettings(page, baseURL);
    await selectBackend(page, 'koboldcpp');
    await showList(page, '#koboldcpp_order');

    const list = page.locator('#koboldcpp_order');
    const rows = list.locator(':scope > div');
    const ids = () => rows.evaluateAll(nodes => nodes.map(node => Number(node.dataset.id)));

    // Locked at start: the sortable is disabled, so no row is a tab stop and the key does nothing.
    await expect(list).toHaveClass(/ui-sortable-disabled/);
    await expect(rows.first()).not.toHaveAttribute('tabindex', /.*/);
    const before = await ids();
    await rows.first().evaluate(node => node.focus());
    await page.keyboard.press('Alt+ArrowDown');
    expect(await ids()).toEqual(before);

    await page.locator('[data-sampler-order-lock="koboldcpp_order"]').click();
    await expect(list).not.toHaveClass(/ui-sortable-disabled/);
    await expect(rows.first()).toHaveAttribute('tabindex', '0');
    const named = list.getByRole('group', { name: /^Drag to Reorder / });
    await expect(named).toHaveCount(before.length);

    await rows.first().focus();
    await page.keyboard.press('Alt+ArrowDown');
    const moved = [before[1], before[0], ...before.slice(2)];
    expect(await ids()).toEqual(moved);
    await expect(rows.nth(1)).toBeFocused();
    await expect(page.locator('.sb-reorder-status')).toHaveText(/^Moved .+ to position 2 of \d+$/);
    await expect.poll(() => store.saved?.textgenerationwebui_settings?.sampler_order, { timeout: 15000 }).toEqual(moved);

    await page.keyboard.press('Alt+End');
    const toEnd = [moved[0], ...moved.slice(2), moved[1]];
    expect(await ids()).toEqual(toEnd);
    await expect(rows.last()).toBeFocused();
    await expect.poll(() => store.saved?.textgenerationwebui_settings?.sampler_order, { timeout: 15000 }).toEqual(toEnd);

    // Locking again ends it.
    await page.locator('[data-sampler-order-lock="koboldcpp_order"]').click();
    await expect(rows.first()).not.toHaveAttribute('tabindex', /.*/);
});

/**
 * The sampler order lists of the other backends. Each starts locked, like the KoboldCpp list above, and the lock is the drag's lock
 * too, so a locked list has no keyboard route on purpose. Unlocked, each moves by Alt+Arrow like a drag and saves where its own handler saves.
 */
const SAMPLER_LISTS = [
    {
        name: 'Kobold and Horde',
        backend: 'horde',
        list: '#kobold_order',
        key: 'id',
        saved: saved => saved?.kai_settings?.sampler_order,
        // The list stays disabled under the built-in GUI preset, because a drag cannot move it there either.
        prepare: page => page.locator('#settings_preset').evaluate((select) => { select.append(new Option('Test preset', 'test-preset')); select.value = 'test-preset'; }),
        asSaved: order => order.map(Number),
    },
    { name: 'llama.cpp', backend: 'llamacpp', list: '#llamacpp_samplers_sortable', key: 'name', saved: saved => saved?.textgenerationwebui_settings?.samplers },
    { name: 'Aphrodite', backend: 'aphrodite', list: '#sampler_priority_container_aphrodite', key: 'name', saved: saved => saved?.textgenerationwebui_settings?.samplers_priorities },
];

for (const { name, backend, list: selector, key, saved, prepare = async () => {}, asSaved = order => order } of SAMPLER_LISTS) {
    test(`the ${name} sampler order moves by keyboard once unlocked, keeps the focus on the moved row, and saves as a drag does`, async ({ page, baseURL }) => {
        test.setTimeout(120000);
        const store = await loadSettings(page, baseURL);
        await selectBackend(page, backend);
        await showList(page, selector);
        await prepare(page);

        const list = page.locator(selector);
        const rows = list.locator(':scope > div');
        const ids = () => rows.evaluateAll((nodes, dataKey) => nodes.map(node => node.dataset[dataKey]), key);
        const before = await ids();
        expect(before.length).toBeGreaterThan(2);

        await expect(list).toHaveClass(/ui-sortable-disabled/);
        await expect(rows.first()).not.toHaveAttribute('tabindex', /.*/);

        await page.locator(`[data-sampler-order-lock="${selector.slice(1)}"]`).click();
        await expect(list).not.toHaveClass(/ui-sortable-disabled/);
        await expect(rows.first()).toHaveAttribute('tabindex', '0');

        await rows.first().focus();
        await page.keyboard.press('Alt+ArrowDown');
        const moved = [before[1], before[0], ...before.slice(2)];
        expect(await ids()).toEqual(moved);
        await expect(rows.nth(1), 'the focus stays on the moved row').toBeFocused();
        await expect.poll(() => saved(store.saved), { timeout: 15000 }).toEqual(asSaved(moved));
    });
}

test('the logit bias list moves by its handle, and a keyboard move is saved in the list\'s own inverted order', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    const store = await loadSettings(page, baseURL);
    await selectBackend(page, 'chat-completion');
    await showList(page, '.openai_logit_bias_list');

    const list = await fillLogitBiasList(page, ['one', 'two', 'three']);
    const texts = () => list.locator('.openai_logit_bias_text').evaluateAll(nodes => nodes.map(node => node.value));
    // The list prepends each entry, so the last one added is on top.
    expect(await texts()).toEqual(['three', 'two', 'one']);

    const bottom = list.locator(':scope > *').last().locator('.drag-handle');
    await expect(bottom).toHaveAttribute('role', 'button');
    // The list is one tab stop, on its first handle; the others are reached by the arrow keys.
    await expect(bottom).toHaveAttribute('tabindex', '-1');
    await expect(list.locator(':scope > *').first().locator('.drag-handle')).toHaveAttribute('tabindex', '0');
    await expect(bottom).toHaveAttribute('aria-label', 'Drag to Reorder one');
    await expect(list.locator(':scope > *').last()).not.toHaveAttribute('tabindex', /.*/);

    await bottom.focus();
    const handle = await bottom.elementHandle();
    await page.keyboard.press('Alt+ArrowUp');
    expect(await texts()).toEqual(['three', 'one', 'two']);
    await expect.poll(() => page.evaluate(node => document.activeElement === node, handle)).toBe(true);
    await expect(page.locator('.sb-reorder-status')).toHaveText('Moved one to position 2 of 3');
    await expect.poll(async () => {
        const saved = store.saved?.oai_settings;
        return saved?.bias_presets?.[saved.bias_preset_selected]?.map(entry => entry.text);
    }, { timeout: 15000 }).toEqual(['two', 'one', 'three']);
});

/**
 * The list is built when the settings load, before anyone has opened the Sampling page, so its rows are in a page that is not
 * shown. Its keys must still be there once the page is shown, with no row added or removed first.
 */
for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`a logit bias list built before its page was shown takes the keys when the page is shown, at ${width}x${height}`, async ({ page, baseURL }) => {
        test.setTimeout(120000);
        await page.setViewportSize({ width, height });
        const store = await loadSettings(page, baseURL, {
            patch: (settings) => {
                const entries = ['one', 'two', 'three'].map((text, index) => ({ id: `bias-${index}`, text, value: 0 }));
                settings.oai_settings = { ...settings.oai_settings, bias_presets: { 'Keys preset': entries }, bias_preset_selected: 'Keys preset' };
            },
        });
        await selectBackend(page, 'chat-completion');
        await showList(page, '.openai_logit_bias_list');

        const list = page.locator('.openai_logit_bias_list');
        const texts = () => list.locator('.openai_logit_bias_text').evaluateAll(nodes => nodes.map(node => node.value));
        // The list prepends each entry of the preset, so the last one is on top.
        expect(await texts()).toEqual(['three', 'two', 'one']);
        const first = list.locator(':scope > *').first().locator('.drag-handle');
        await expect(first).toHaveAttribute('aria-keyshortcuts', /Alt\+ArrowDown/);
        await expect(first).toHaveAttribute('tabindex', '0');

        await first.focus();
        await page.keyboard.press('Alt+ArrowDown');
        expect(await texts()).toEqual(['two', 'three', 'one']);
        await expect(list.locator(':scope > *').nth(1).locator('.drag-handle'), 'the focus stays on the moved row').toBeFocused();
        await expect(page.locator('.sb-reorder-status')).toHaveText('Moved three to position 2 of 3');
        await expect.poll(async () => {
            const saved = store.saved?.oai_settings;
            return saved?.bias_presets?.[saved.bias_preset_selected]?.map(entry => entry.text);
        }, { timeout: 15000 }).toEqual(['one', 'three', 'two']);
    });
}

test('a drag still moves a logit bias row', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    const store = await loadSettings(page, baseURL);
    await selectBackend(page, 'chat-completion');
    await showList(page, '.openai_logit_bias_list');

    const list = await fillLogitBiasList(page, ['one', 'two']);
    const texts = () => list.locator('.openai_logit_bias_text').evaluateAll(nodes => nodes.map(node => node.value));
    expect(await texts()).toEqual(['two', 'one']);

    // Dragging within the scroll sensitivity of the page's edge scrolls the page under the pointer, so the list is centred first.
    await list.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await settle(page);
    const from = await list.locator(':scope > *').last().locator('.drag-handle').boundingBox();
    const to = await list.locator(':scope > *').first().boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 12; step++) {
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + ((to.y - from.y - 6) * step) / 12);
    }
    await page.mouse.up();
    await expect.poll(texts).toEqual(['one', 'two']);
    await expect.poll(async () => {
        const saved = store.saved?.oai_settings;
        return saved?.bias_presets?.[saved.bias_preset_selected]?.map(entry => entry.text);
    }, { timeout: 15000 }).toEqual(['two', 'one']);
});

/**
 * The four sampler order lists that a drag could move and the lock holds shut. Each starts locked on purpose, so a locked list has
 * no keyboard route; the lock button is a button, and once it is pressed the list moves by Alt+Arrow like a drag.
 */
const LOCKED_BY_DEFAULT = [
    SAMPLER_LISTS[0],
    { name: 'KoboldCpp', backend: 'koboldcpp', list: '#koboldcpp_order', key: 'id', saved: saved => saved?.textgenerationwebui_settings?.sampler_order, asSaved: order => order.map(Number) },
    ...SAMPLER_LISTS.slice(1),
];

for (const [width, height] of [[1440, 900], [390, 844]]) {
    test.describe(`sampler order lists by keyboard at ${width}x${height}`, () => {
        test.use({ viewport: { width, height } });

        for (const { name, backend, list: selector, key, saved, prepare = async () => {}, asSaved = order => order } of LOCKED_BY_DEFAULT) {
            test(`${name}: locked it has no key route, unlocked Alt+Arrow moves a row, announces it, and the order is there after a reload`, async ({ page, baseURL }) => {
                test.setTimeout(120000);
                await loadSettings(page, baseURL, { keepSaves: true });
                await selectBackend(page, backend);
                await showList(page, selector);
                await prepare(page);

                const list = page.locator(selector);
                const rows = list.locator(':scope > div');
                const ids = () => rows.evaluateAll((nodes, dataKey) => nodes.map(node => node.dataset[dataKey]), key);
                const lock = page.locator(`[data-sampler-order-lock="${selector.slice(1)}"]`);
                const before = await ids();
                const moved = [before[1], before[0], ...before.slice(2)];

                await expect(lock).toHaveAttribute('aria-pressed', 'true');
                await rows.first().evaluate(node => node.focus());
                await page.keyboard.press('Alt+ArrowDown');
                expect(await ids(), 'a locked list does not move').toEqual(before);

                // Enter and Space each press the lock once: a second click would shut the list again.
                await lock.focus();
                await page.keyboard.press('Enter');
                await expect(lock).toHaveAttribute('aria-pressed', 'false');
                await page.keyboard.press('Space');
                await expect(lock).toHaveAttribute('aria-pressed', 'true');
                await page.keyboard.press('Space');
                await expect(lock).toHaveAttribute('aria-pressed', 'false');
                await rows.first().focus();
                // The save that holds the move must reach the server before the page goes, so the reload reads it.
                const reached = page.waitForResponse(response => response.url().endsWith('/api/settings/save')
                    && JSON.stringify(saved(JSON.parse(response.request().postData() ?? '{}'))) === JSON.stringify(asSaved(moved)));
                await page.keyboard.press('Alt+ArrowDown');
                expect(await ids()).toEqual(moved);
                await expect(rows.nth(1), 'the focus stays on the moved row').toBeFocused();
                await expect(page.locator('.sb-reorder-status')).toHaveText(/^Moved .+ to position 2 of \d+$/);
                await reached;

                await reloadApp(page);
                await showList(page, selector);
                expect(await ids(), 'the reload shows the moved order').toEqual(moved);
            });
        }
    });
}

test('the NovelAI sampler lock opens and shuts with one Enter or Space, as the other locks do', async ({ page, baseURL }) => {
    test.setTimeout(120000);
    await loadSettings(page, baseURL);
    await selectBackend(page, 'novelai');
    await showList(page, '#novel_order');

    const lock = page.locator('[data-sampler-order-lock="novel_order"]');
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await lock.focus();
    await page.keyboard.press('Enter');
    await expect(lock).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#novel_order')).not.toHaveClass(/ui-sortable-disabled/);
    await page.keyboard.press('Space');
    await expect(lock).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#novel_order')).toHaveClass(/ui-sortable-disabled/);
});

const DRAG_STEPS = 14;

/**
 * Drags `row` down by `rowsDown` rows with the mouse, in steps, and returns how far the lifted row was from the pointer at
 * each step and how far it was from its own column.
 *
 * jQuery UI draws the lifted row (`.ui-sortable-helper`) as an absolutely positioned box and places it from the nearest
 * positioned ancestor. A boxed list (`.ds-pref-group`) is also the containing block of such a box through its layout
 * containment, so a lifted row placed from the wrong ancestor sits away from the pointer by the distance between the two.
 *
 * jQuery UI lifts the row on the first pointer move after its `delay`, which is a time on the clock and not a number of
 * moves. The pointer therefore moves on the spot until the row is lifted, and only then does the drag begin.
 * @returns {Promise<{ lifted: number, vertical: number[], horizontal: number[] }>}
 */
async function dragRowByMouse(page, row, rowsDown) {
    await row.evaluate(node => node.scrollIntoView({ block: 'center' }));
    await settle(page);
    const box = await row.boundingBox();
    const grabX = box.x + 20;
    const grabY = box.y + box.height / 2;
    const grabOffset = grabY - box.y;
    const distance = box.height * rowsDown + 6;
    await page.mouse.move(grabX, grabY);
    await page.mouse.down();
    let nudge = 0;
    await expect.poll(async () => {
        await page.mouse.move(grabX, grabY + (nudge++ % 2) * 2);
        return page.evaluate(() => document.querySelector('.ui-sortable-helper') !== null);
    }, { message: 'a row was lifted while the pointer was held down' }).toBe(true);
    const vertical = [];
    const horizontal = [];
    let lifted = 0;
    for (let step = 1; step <= DRAG_STEPS; step++) {
        const pointerY = grabY + (distance * step) / DRAG_STEPS;
        // The pointer also drifts sideways, as a hand does; the lifted row stays in its column.
        await page.mouse.move(grabX + (40 * step) / DRAG_STEPS, pointerY);
        const helper = await page.evaluate(() => {
            const node = document.querySelector('.ui-sortable-helper');
            const rect = node?.getBoundingClientRect();
            return rect ? { top: rect.top, left: rect.left } : null;
        });
        if (!helper) continue;
        lifted++;
        vertical.push(Math.abs(helper.top + grabOffset - pointerY));
        horizontal.push(Math.abs(helper.left - box.x));
    }
    await page.mouse.up();
    return { lifted, vertical, horizontal };
}

/** How far a lifted row may be from the pointer: a drag rounds to whole pixels and the row is not a point. */
const DRAG_TOLERANCE = 3;

inEngines(() => {
    const DRAG_LISTS = [
        ...SAMPLER_LISTS,
        { name: 'KoboldCpp', backend: 'koboldcpp', list: '#koboldcpp_order', key: 'id', saved: saved => saved?.textgenerationwebui_settings?.sampler_order, asSaved: order => order.map(Number) },
        { name: 'ooba', backend: 'text-completion', list: '#sampler_priority_container', key: 'name', saved: saved => saved?.textgenerationwebui_settings?.sampler_priority },
        { name: 'NovelAI', backend: 'novelai', list: '#novel_order', key: 'id', saved: saved => saved?.nai_settings?.order, asSaved: (order, disabled) => order.filter(id => !disabled.includes(id)).map(Number) },
    ];

    for (const [width, height] of [[1440, 900], [390, 844]]) {
        test.describe(`a dragged sampler order row at ${width}x${height}`, () => {
            test.use({ viewport: { width, height } });

            for (const { name, backend, list: selector, key, saved, prepare = async () => {}, asSaved = order => order } of DRAG_LISTS) {
                test(`${name}: the lifted row stays under the pointer, and the saved order changes`, async ({ page, baseURL }) => {
                    test.setTimeout(120000);
                    const store = await loadSettings(page, baseURL);
                    await selectBackend(page, backend);
                    await showList(page, selector);
                    await prepare(page);
                    await page.locator(`[data-sampler-order-lock="${selector.slice(1)}"]`).click();
                    await expect(page.locator(selector)).not.toHaveClass(/ui-sortable-disabled/);

                    const rows = page.locator(selector).locator(':scope > div');
                    const ids = () => rows.evaluateAll((nodes, dataKey) => nodes.map(node => node.dataset[dataKey]), key);
                    const disabledIds = () => rows.evaluateAll((nodes, dataKey) => nodes.filter(node => node.classList.contains('disabled')).map(node => node.dataset[dataKey]), key);
                    const before = await ids();

                    const drag = await dragRowByMouse(page, rows.first(), 2);
                    expect(drag.lifted, 'the row stayed lifted at every step of the drag').toBe(DRAG_STEPS);
                    expect(Math.max(...drag.vertical), `the lifted row's distance from the pointer, per step: ${drag.vertical.map(Math.round)}`).toBeLessThanOrEqual(DRAG_TOLERANCE);
                    expect(Math.max(...drag.horizontal), `the lifted row's distance from the row's own column, per step: ${drag.horizontal.map(Math.round)}`).toBeLessThanOrEqual(DRAG_TOLERANCE);

                    const after = await ids();
                    expect(after.indexOf(before[0]), 'the dragged row moved down').toBeGreaterThan(0);
                    expect([...after].sort()).toEqual([...before].sort());
                    await expect.poll(async () => saved(store.saved), { timeout: 15000 }).toEqual(asSaved(after, await disabledIds()));
                });
            }
        });

        test.describe(`a dragged row of a sampler order list that is scrolled at ${width}x${height}`, () => {
            test.use({ viewport: { width, height } });

            test('the lifted row stays under the pointer, and the saved order changes', async ({ page, baseURL }) => {
                test.setTimeout(120000);
                const store = await loadSettings(page, baseURL);
                await selectBackend(page, 'text-completion');
                await showList(page, '#sampler_priority_container');
                await page.locator('[data-sampler-order-lock="sampler_priority_container"]').click();

                const list = page.locator('#sampler_priority_container');
                const rows = list.locator(':scope > div');
                const names = () => rows.evaluateAll(nodes => nodes.map(node => node.dataset.name));
                const before = await names();
                // The list is a box of its own with about five rows in view, so a row far down is reached by scrolling the list.
                await list.evaluate(node => { node.scrollTop = 130; });
                expect(await list.evaluate(node => node.scrollTop), 'the list scrolls').toBeGreaterThan(100);

                const drag = await dragRowByMouse(page, rows.nth(3), 1);
                expect(drag.lifted, 'the row stayed lifted at every step of the drag').toBe(DRAG_STEPS);
                expect(Math.max(...drag.vertical), `the lifted row's distance from the pointer, per step: ${drag.vertical.map(Math.round)}`).toBeLessThanOrEqual(DRAG_TOLERANCE);

                const after = await names();
                expect(after.indexOf(before[3]), 'the dragged row moved down').toBeGreaterThan(3);
                await expect.poll(() => store.saved?.textgenerationwebui_settings?.sampler_priority, { timeout: 15000 }).toEqual(after);
            });
        });

        test.describe(`a dragged logit bias row at ${width}x${height}`, () => {
            test.use({ viewport: { width, height } });

            test('the lifted row stays under the pointer, and the saved order changes', async ({ page, baseURL }) => {
                test.setTimeout(120000);
                const store = await loadSettings(page, baseURL);
                await selectBackend(page, 'chat-completion');
                await showList(page, '.openai_logit_bias_list');
                const list = await fillLogitBiasList(page, ['one', 'two', 'three', 'four']);
                const texts = () => list.locator('.openai_logit_bias_text').evaluateAll(nodes => nodes.map(node => node.value));
                expect(await texts()).toEqual(['four', 'three', 'two', 'one']);

                const drag = await dragRowByMouse(page, list.locator(':scope > *').first(), 2);
                expect(drag.lifted, 'the row stayed lifted at every step of the drag').toBe(DRAG_STEPS);
                expect(Math.max(...drag.vertical), `the lifted row's distance from the pointer, per step: ${drag.vertical.map(Math.round)}`).toBeLessThanOrEqual(DRAG_TOLERANCE);
                expect(Math.max(...drag.horizontal), `the lifted row's distance from the row's own column, per step: ${drag.horizontal.map(Math.round)}`).toBeLessThanOrEqual(DRAG_TOLERANCE);

                const after = await texts();
                expect(after.indexOf('four'), 'the dragged row moved down').toBeGreaterThan(0);
                await expect.poll(async () => {
                    const savedSettings = store.saved?.oai_settings;
                    return savedSettings?.bias_presets?.[savedSettings.bias_preset_selected]?.map(entry => entry.text);
                }, { timeout: 15000 }).toEqual([...after].reverse());
            });
        });
    }
});
