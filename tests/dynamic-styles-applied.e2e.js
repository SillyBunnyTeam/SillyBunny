import { expect, test } from '@playwright/test';
import { inEngines } from './support/engines.js';

// The sheet is answered by the route, so no request reaches a service worker's cache.
test.use({ serviceWorkers: 'block' });

const PAGE_PATH = '/sb-dynamic-styles-probe.html';
const SHEET_PATH = '/sb-dynamic-styles-probe/';
const PADDING = '37px';
const ROUNDS = 6;

// How a caller's sheet reaches `loadStylesheetAsync()`: not in the page at all, as a placeholder that the build leaves
// without a rel (`index.html`), and as a preload placeholder, which the loader adopts in place.
const SOURCES = [
    { name: 'a sheet that is not in the page', markup: null },
    { name: 'a deferred placeholder', markup: href => `<link data-sb-deferred-style data-sb-href="${href}" data-sb-media="all">` },
    { name: 'a deferred preload placeholder', markup: href => `<link rel="preload" as="style" data-sb-deferred-style href="${href}" data-sb-media="all">` },
];

// WebKit restarts a `<link>` load when its `media` changes, so whether a sheet applies when the loader's promise resolves
// differs per engine.
inEngines(() => {
    test.beforeEach(async ({ page }) => {
        await page.route(`**${PAGE_PATH}`, route => route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><html><head><title>probe</title></head><body></body></html>',
        }));
        await page.route(`**${SHEET_PATH}*.css`, route => {
            const name = new URL(route.request().url()).pathname.split('/').at(-1).replace(/\.css$/, '');
            return route.fulfill({
                contentType: 'text/css',
                headers: { 'cache-control': 'no-store' },
                body: `.${name} { padding-left: ${PADDING}; }`,
            });
        });
        await page.goto(PAGE_PATH);
    });

    // A WebKit `<link>` restarts its load when its `media` attribute changes, so a sheet that a loader switched from
    // `print` to `all` after `load` had not applied when the loader's promise resolved. A caller that measures the page
    // when the promise resolves (a Window that locks its height to its content) then measured it unstyled.
    for (const { name, markup } of SOURCES) {
        test(`a sheet that loadStylesheetAsync() has resolved applies, from ${name}`, async ({ page }) => {
            const outcomes = await page.evaluate(async ({ rounds, sheetPath, markupSource }) => {
                const { loadStylesheetAsync } = await import('/scripts/dynamic-styles.js');
                const makeMarkup = markupSource ? new Function('href', `return (${markupSource})(href);`) : null;
                const results = [];
                for (let round = 0; round < rounds; round++) {
                    const className = `sb-probe-${round}-${Math.random().toString(36).slice(2)}`;
                    const href = `${sheetPath}${className}.css`;
                    if (makeMarkup) document.head.insertAdjacentHTML('beforeend', makeMarkup(href));
                    const probe = document.createElement('div');
                    probe.className = className;
                    document.body.append(probe);
                    const link = await loadStylesheetAsync(href);
                    // Read in the task that the promise resolved in: a caller that measures after it has no frame to wait for.
                    results.push({
                        paddingLeft: getComputedStyle(probe).paddingLeft,
                        media: link.media,
                        inDocument: document.contains(link),
                    });
                }
                return results;
            }, { rounds: ROUNDS, sheetPath: SHEET_PATH, markupSource: markup ? markup.toString() : null });

            expect(outcomes).toHaveLength(ROUNDS);
            expect(outcomes.map(outcome => outcome.paddingLeft)).toEqual(Array(ROUNDS).fill(PADDING));
            expect(outcomes.map(outcome => outcome.media)).toEqual(Array(ROUNDS).fill('all'));
            expect(outcomes.every(outcome => outcome.inDocument)).toBe(true);
        });
    }

    // WebKit applies no stylesheet while another stylesheet link of the document is still loading, so a sheet whose own
    // `load` event has fired is not in effect yet. A Window that locked its height to rows that this sheet styles read the
    // unstyled rows then, and stayed too tall.
    for (const { name, markup } of SOURCES) {
        test(`a sheet that loadStylesheetAsync() has resolved applies while another sheet is still loading, from ${name}`, async ({ page }) => {
            let releaseSlowSheet;
            const slowSheetHeld = new Promise((resolve) => { releaseSlowSheet = resolve; });
            await page.route(`**${SHEET_PATH}slow.css`, async (route) => {
                await slowSheetHeld;
                await route.fulfill({ contentType: 'text/css', headers: { 'cache-control': 'no-store' }, body: '.slow { padding-left: 1px; }' });
            });

            await page.evaluate(async ({ sheetPath, markupSource }) => {
                const { loadStylesheetAsync } = await import('/scripts/dynamic-styles.js');
                const makeMarkup = markupSource ? new Function('href', `return (${markupSource})(href);`) : null;
                const fastHref = `${sheetPath}fast.css`;
                if (makeMarkup) document.head.insertAdjacentHTML('beforeend', makeMarkup(fastHref));
                const probe = document.createElement('div');
                probe.className = 'fast';
                document.body.append(probe);
                const state = { fastLoaded: false, paddingAtResolve: null };
                window.__stylesheetRace = state;
                // The held sheet is requested first, as a second caller that loads while the first is in flight.
                void loadStylesheetAsync(`${sheetPath}slow.css`).catch(() => {});
                const fast = loadStylesheetAsync(fastHref);
                const fastLink = [...document.querySelectorAll('link')].find(link => link.getAttribute('href')?.endsWith('fast.css') || link.getAttribute('data-sb-href')?.endsWith('fast.css'));
                fastLink.addEventListener('load', () => { state.fastLoaded = true; });
                // Read in the task that the promise resolved in: a caller that measures after it has no frame to wait for.
                window.__stylesheetRace.resolved = fast.then(() => { state.paddingAtResolve = getComputedStyle(probe).paddingLeft; });
            }, { sheetPath: SHEET_PATH, markupSource: markup ? markup.toString() : null });

            await page.waitForFunction(() => window.__stylesheetRace.fastLoaded);
            releaseSlowSheet();
            await page.evaluate(() => window.__stylesheetRace.resolved);

            expect(await page.evaluate(() => window.__stylesheetRace.paddingAtResolve)).toBe(PADDING);
        });
    }
});
