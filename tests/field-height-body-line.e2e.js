import { expect, test } from '@playwright/test';
import { waitForAppReady } from './helpers/app-ready.js';
import { fetchJsonOrSkip } from './helpers/route-fetch.js';
import { applyWelcomeSettings } from './helpers/welcome-dialog.js';

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' } });

const VIEWPORTS = [
    { name: 'desktop 1440x900', options: { viewport: { width: 1440, height: 900 } }, counters: ['Desktop Button Size', 'Bottom Bar Size'] },
    { name: 'phone 390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, counters: ['Mobile Button Size', 'Bottom Bar Size'] },
];

// Interface and Data & Security hold the number fields that sit in a row's suffix; Presets and Connections hold the fields of entry rows.
const PAGES = [
    { shell: 'right', tab: 'interface' },
    { shell: 'right', tab: 'data-security' },
    { shell: 'right', tab: 'appearance' },
    { shell: 'right', tab: 'messages' },
    { shell: 'left', tab: 'connections', api: 'openai', source: 'openrouter' },
    { shell: 'left', tab: 'prompting', api: 'openai', source: 'openrouter' },
    { shell: 'left', tab: 'sampling', api: 'openai', source: 'openrouter' },
];

async function loadApp(page, baseURL) {
    const origin = new URL(baseURL).origin;
    await page.route('**/api/settings/get', async route => {
        const data = await fetchJsonOrSkip(route);
        if (!data) return;
        const settings = JSON.parse(data.settings);
        settings.firstRun = false;
        applyWelcomeSettings(settings);
        data.settings = JSON.stringify(settings);
        return route.fulfill({ json: data });
    });
    await page.route('**/*', route => (new URL(route.request().url()).origin === origin ? route.fallback() : route.abort()));
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForAppReady(page);
}

async function openPage(page, { shell, tab, api, source }) {
    if (api) {
        await page.evaluate(({ api, source }) => {
            window.$('#main_api').val(api).trigger('change');
            window.$('#chat_completion_source').val(source).trigger('change');
        }, { api, source });
    }
    await page.evaluate(({ shell, tab }) => window.SillyBunnyShell.openTab(shell, tab), { shell, tab });
    await page.locator(`button[data-sb-settings-tab="${tab}"]`).evaluate(button => button.click());
    await expect(page.locator(`[data-sb-panel="${tab}"]`)).toHaveAttribute('aria-hidden', 'false');
}

/**
 * Marks every visible text field and select of the page and returns their names, so that a later read measures the
 * same elements even when the page builds more of them in between.
 */
const markFields = page => page.evaluate(() => [...document.querySelectorAll('#sb-settings-page :is(input.text_pole, select.text_pole)')]
    .filter(field => field.checkVisibility({ visibilityProperty: true }) && field.getBoundingClientRect().height > 0)
    .map((field, index) => {
        field.dataset.sbFieldProbe = String(index);
        return field.id || field.getAttribute('aria-label') || field.className;
    }));

const readMarkedHeights = page => page.evaluate(() => [...document.querySelectorAll('[data-sb-field-probe]')]
    .map(field => Math.round(field.getBoundingClientRect().height * 100) / 100));

for (const viewport of VIEWPORTS) {
    test.describe(`Field heights at ${viewport.name}`, () => {
        test.use(viewport.options);

        test('a text field and a select keep their height when the Body line height changes', async ({ page, baseURL }) => {
            test.setTimeout(120_000);
            await loadApp(page, baseURL);
            const checked = [];
            for (const target of PAGES) {
                await openPage(page, target);
                // A page builds its rows after it opens.
                await expect.poll(async () => (await markFields(page)).length, { message: `${target.tab} has fields`, timeout: 30_000 }).toBeGreaterThan(0);
                const names = await markFields(page);
                expect(await readMarkedHeights(page)).toHaveLength(names.length);
                // A page still lays out its rows for a moment after they exist (fonts, images), so the reference is the first read that two reads in a row agree on.
                let reference = await readMarkedHeights(page);
                await expect.poll(async () => {
                    const next = await readMarkedHeights(page);
                    const settled = JSON.stringify(next) === JSON.stringify(reference);
                    reference = next;
                    return settled;
                }, { message: `${target.tab} lays out its fields`, timeout: 15_000 }).toBe(true);
                // 1.2 and 2 lie on both sides of any Body value the product has used; the fields read the token, so a height that comes from their line height moves.
                for (const lineHeight of ['1.2', '2']) {
                    await page.evaluate(value => document.documentElement.style.setProperty('--sb-line-body', value), lineHeight);
                    await expect.poll(() => readMarkedHeights(page), { message: `${target.tab} with a Body line height of ${lineHeight}`, timeout: 15_000 }).toEqual(reference);
                }
                await page.evaluate(() => {
                    document.documentElement.style.removeProperty('--sb-line-body');
                    for (const field of document.querySelectorAll('[data-sb-field-probe]')) delete field.dataset.sbFieldProbe;
                });
                checked.push(...names);
            }
            // The number fields of the slider rows of Interface are the ones whose height came from their line.
            expect(checked).toEqual(expect.arrayContaining(viewport.counters));
        });
    });
}
