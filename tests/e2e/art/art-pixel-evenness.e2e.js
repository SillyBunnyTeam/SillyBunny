import { chromium, expect, test, webkit } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { installFixtureChats } from '../../support/helpers/fixture-chats.js';
import { applyHomeTestSettings } from '../../support/helpers/getting-started-state.js';
import { pauseClockSoon } from '../../support/helpers/page-clock.js';
import { measureEvenness, measureLayeredEvenness, readFigures } from '../../support/helpers/pixel-evenness.js';
import { getPixelArt } from '../../../public/scripts/sillybunny-home/art-sources.js';
import { stubWrites } from '../../support/app/writes.js';
import { inEngines } from '../../support/engines.js';

/*
 * Pixel art is even only when one art pixel is a whole number of real device pixels. Playwright's `deviceScaleFactor`
 * option is not a real screen: it makes `devicePixelRatio` report the factor, but the page is laid out in CSS pixels
 * and then scaled, so a box of 151.2 CSS px shows seams that no real screen shows, and a layout that is right on a real
 * screen can look uneven. These tests start a Chromium that runs at the scale itself, with
 * `--force-device-scale-factor` and a window of the size they want, and open a context with `viewport: null` so the
 * page takes the size of the window. `window.innerWidth`, `getBoundingClientRect` and screenshots then behave as they
 * do on a screen of that scale, and the first assertion of each test fails loudly when the launch did not take.
 */

test.describe.configure({ timeout: 180_000 });

const STARTUP_TIMEOUT = 30_000;
/**
 * The figures of the About banner that are drawn on a viewport of this height, worked out from the rules and not from the
 * layout code: the banner has the usual crop of Reisen (401 rows) cut to 30% of the height, and Tewi, whose head is 95 rows
 * lower and whose chin is on row 74, is drawn when the line under her chin is within 80% of the panel. A row is `step / scale`
 * CSS pixels.
 */
function aboutDrawn({ height, step, scale }) {
    const row = step / scale;
    const rows = Math.min(Math.floor(401 * 0.62), Math.floor(((0.3 * height - 12) * scale) / step + 1e-6));
    const chinLine = 12 + (95 + 74) * row;
    return chinLine <= 0.8 * (12 + rows * row) ? ['about-reisen', 'about-tewi'] : ['about-reisen'];
}

/** A figure with at least this many rows above the fade has opaque pixels in them, and a figure that does not draw has none. */
const MEASURED_ROWS_THAT_MUST_DRAW = 20;

/** Lets the page run on its own clock for a while, which is how a test waits for a frame to change or to stay. */
const pause = (page, ms) => page.evaluate(duration => new Promise(resolve => setTimeout(resolve, duration)), ms);

const openModule = (module, call) => `(async () => { await (await import('${module}')).${call}; })()`;

/** `banner` is a window whose art is a banner at every width. `art` lists the figures that a window with more than one must draw. */
const WINDOWS = [
    { name: 'About', banner: true, art: ['about-reisen', 'about-tewi'], open: openModule('/scripts/sillybunny-about.js', 'openAboutWindow()') },
    { name: 'Getting Started', open: openModule('/scripts/sillybunny-home/getting-started-window.js', 'openGettingStartedWindow()') },
    {
        name: 'Help',
        open: openModule('/scripts/sillybunny-help/help-window.js', 'openHelpWindow()'),
        // A phone opens Help on its list of sections, and the front page is its first row.
        after: page => page.locator('dialog.sb-dialog-host[open] .sb-list-editor__sidebar button.ds-row')
            .filter({ has: page.locator('.ds-row-label', { hasText: /^Overview$/ }) }).click(),
    },
    { name: 'Bundled Extras', open: openModule('/scripts/sillybunny-home/bundled-extras-window.js', 'openBundledExtrasWindow()') },
    { name: 'Keyboard Shortcuts', open: openModule('/scripts/sillybunny-shortcuts.js', 'openShortcutsWindow()') },
    { name: 'Welcome', open: openModule('/scripts/sillybunny-welcome.js', 'openWelcomeDialog()') },
];

/**
 * Figures that move are measured while they move, so a test of them asks for motion; every other test measures the still.
 * In the WebKit project the browser is WebKit, which cannot be started at a scale, so it takes the scale and the size from
 * its context instead.
 */
async function launch(testInfo, { scale, width, height, motion = false }) {
    const reducedMotion = motion ? 'no-preference' : 'reduce';
    const isWebKit = testInfo.project.use.browserName === 'webkit';
    const browser = isWebKit
        ? await webkit.launch()
        : await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, `--window-size=${width},${height}`] });
    const { baseURL, storageState } = testInfo.project.use;
    const context = await browser.newContext({
        ...(isWebKit ? { viewport: { width, height }, deviceScaleFactor: scale } : { viewport: null }),
        baseURL,
        ...(storageState ? { storageState } : {}),
        serviceWorkers: 'block',
        reducedMotion,
    });
    const page = await context.newPage();
    return { browser, page };
}

/**
 * The browser runs at the scale and size that the test asked for. A scale that a float cannot hold, such as 1.1, is
 * reported as the nearest float, and a window of 844 device pixels at 1.1 is 845 CSS pixels wide at most, so those two are
 * compared with the room that the rounding has.
 */
async function expectLaunched(page, { scale, width, height }) {
    const [ratio, innerW, innerH] = await page.evaluate(() => [devicePixelRatio, innerWidth, innerHeight]);
    expect(ratio, 'the browser runs at the scale that the test asked for').toBeCloseTo(scale, 5);
    expect(Math.abs(innerW - width), 'and at the width').toBeLessThanOrEqual(1);
    expect(Math.abs(innerH - height), 'and at the height').toBeLessThanOrEqual(1);
}

async function startHome(page, { scale, width, height }) {
    await installFixtureChats(page);
    await openQuietChatForSmoke(page, { selectCharacter: false, writes: 'stubbed', settings: settings => applyHomeTestSettings(settings) });
    await expect(page.locator('#chat > .welcomePanel')).toBeAttached({ timeout: STARTUP_TIMEOUT });
    await expectLaunched(page, { scale, width, height });
}

async function openAndSettle(page, { open, after }) {
    await page.evaluate(open);
    const host = page.locator('dialog.sb-dialog-host[open]');
    await expect(host).toBeVisible();
    await after?.(page);
    // Every picture decoded, and the layout stopped changing, which takes a few frames after the window opens.
    await expect.poll(() => host.evaluate(root => [...root.querySelectorAll('.sbPixelArt')].every(image => image.complete && image.naturalWidth > 0))).toBe(true);
    // A loaded picture can still be undecoded, and a screenshot of it then shows blocks that are not even.
    await host.evaluate(root => Promise.all([...root.querySelectorAll('.sbPixelArt')].map(image => image.decode().catch(() => {}))));
    await expect.poll(async () => {
        const first = JSON.stringify(await readFigures(page, { scope: 'dialog.sb-dialog-host[open]' }));
        await page.waitForTimeout(250);
        return first === JSON.stringify(await readFigures(page, { scope: 'dialog.sb-dialog-host[open]' }));
    }, { timeout: 10_000 }).toBe(true);
}

async function closeWindow(page) {
    for (let attempt = 0; attempt < 4 && await page.locator('dialog.sb-dialog-host[open]').count() > 0; attempt++) {
        await page.locator('dialog.sb-dialog-host[open] .sb-dialog__close, dialog.sb-dialog-host[open] .sb-dialog__cancel').last().click({ force: true });
        await page.waitForTimeout(300);
    }
    await expect(page.locator('dialog.sb-dialog-host[open]')).toHaveCount(0);
}

async function expectEven(page, { scale, step, expectMode, exactStep = false, eachFigure = false, drawn: expectedFigures = null, readOptions = { scope: 'dialog.sb-dialog-host[open]' } }) {
    const figures = await readFigures(page, readOptions);
    expect(figures.length).toBeGreaterThan(0);
    expect(new Set(figures.map(figure => figure.mode))).toEqual(new Set([expectMode]));
    // A banner may draw a pair at a lower step than the screen's when the pair is wider than the banner. The step a
    // figure really has must still be a whole number of device pixels, and never larger than the fixed step.
    const drawn = figures.map((figure) => {
        const drawnStep = (figure.width * scale) / figure.nativeWidth;
        expect(Math.abs(drawnStep - Math.round(drawnStep)), `${figure.id} is ${drawnStep} device pixels per art pixel`).toBeLessThan(0.01);
        expect(Math.round(drawnStep), `${figure.id} is no larger than the fixed step`).toBeLessThanOrEqual(step);
        if (exactStep) {
            expect(Math.round(drawnStep), `${figure.id} is drawn at the step that the rule gives`).toBe(step);
        }
        expect(Math.round(drawnStep), `${figure.id} is drawn`).toBeGreaterThanOrEqual(1);
        return { ...figure, step: Math.round(drawnStep) };
    });
    const shot = await page.screenshot();
    const results = await measureEvenness(page, { figures: drawn, ratio: scale, shot });
    // A figure that a banner cuts short, such as the second figure of a pair on a short screen, may show few rows or none, so
    // the pictures of a window are counted together.
    expect(results.reduce((sum, { total }) => sum + total, 0), 'the window has opaque art pixels to check').toBeGreaterThan(1000);
    if (eachFigure) {
        // Where the room is tall, every figure has to draw, and a second figure that does not draw must fail. The check reads
        // the rows above the fade, which a banner starts under the face of a shorter figure, so the figure has rows to read.
        // A step that the banner lowers to fit its figures decides how many rows it holds, so the expected figures may be a
        // function of the step.
        // A figure that is not drawn has no box, so it is not in the figures that were read.
        const expected = typeof expectedFigures === 'function' ? expectedFigures(drawn[0].step) : expectedFigures;
        expect(results.map(({ id }) => id), 'every figure of the window is drawn').toEqual(expected ?? figures.map(figure => figure.id));
        for (const [index, { id, total }] of results.entries()) {
            const figure = drawn[index];
            const aboveFade = Math.floor(((figure.panelTop + figure.panelHeight * figure.fade - figure.top) * scale) / figure.step);
            const measured = Math.min(Math.floor((figure.height * scale) / figure.step), aboveFade);
            expect(measured, `${id} has rows above the fade to measure`).toBeGreaterThanOrEqual(MEASURED_ROWS_THAT_MUST_DRAW);
            expect(total, `${id} has opaque art pixels in its ${measured} measured rows`).toBeGreaterThan(0);
        }
    }
    for (const { id, bad, offset } of results) {
        expect(bad, `${id}: art pixels that are not one even block (best offset ${offset})`).toBe(0);
    }
}

/*
 * 1.1 and 1.75 are what browser zoom gives on a 1x and a 2x screen. They are not whole, so the step rounds (to 1 and
 * to 2), and one CSS pixel is not a whole number of device pixels: the layout lands on fractions of a device pixel that
 * the art has to be placed around.
 */
const SCALES = [1, 1.1, 1.25, 1.5, 1.75, 2, 3];

// Playwright's Firefox ignores `deviceScaleFactor`, so it cannot show a screen of any scale but 1, and the tests below launch a
// browser of their own at the scale that they ask for. WebKit takes the scale from its context. Firefox runs none of them.
inEngines(() => {
    // eslint-disable-next-line playwright/valid-title -- an untitled group adds no segment to the title path of a test, as `inEngines()` does
    test.describe('', { tag: '@no-firefox' }, () => {
        for (const scale of SCALES) {
            const step = Math.max(1, Math.round(scale));
            test.describe(`on a screen of scale ${scale}`, () => {
                test(`every window draws its panel in even blocks of ${step} device pixels`, async ({}, testInfo) => {
                    const size = { scale, width: 1440, height: 900 };
                    const { browser, page } = await launch(testInfo, size);
                    try {
                        await startHome(page, size);
                        for (const window of WINDOWS) {
                            await test.step(window.name, async () => {
                                await openAndSettle(page, window);
                                await expectEven(page, { scale, step, expectMode: window.banner ? 'banner' : 'panel', eachFigure: true, drawn: window.art ? drawnStep => aboutDrawn({ ...size, step: drawnStep }) : null });
                                await closeWindow(page);
                            });
                        }
                    } finally {
                        await browser.close();
                    }
                });

                // WebKit paints a fractional scale by laying out in CSS pixels and scaling, which no real screen does. At 1.75 the
                // Getting Started figure of a phone-sized banner lands one device pixel off, so only a device can say what Safari draws.
                test(`a banner on a phone-sized window draws the top of the figure in even blocks of ${step} device pixels`, scale === 1.75 ? { tag: '@no-webkit' } : {}, async ({}, testInfo) => {
                    const size = { scale, width: 390, height: 844 };
                    const { browser, page } = await launch(testInfo, size);
                    try {
                        await startHome(page, size);
                        for (const window of WINDOWS) {
                            await test.step(window.name, async () => {
                                await openAndSettle(page, window);
                                await expectEven(page, { scale, step, expectMode: 'banner', eachFigure: true, drawn: window.art ? drawnStep => aboutDrawn({ ...size, step: drawnStep }) : null });
                                await closeWindow(page);
                            });
                        }
                    } finally {
                        await browser.close();
                    }
                });
            });
        }

        /*
 * A landscape phone is 390px tall, so a banner there shows at most 105 rows, cut across the figure at a whole art pixel.
 * The cut must not break the blocks.
 */
        for (const scale of [1, 1.1, 1.25, 1.75, 2, 3]) {
            const step = Math.max(1, Math.round(scale));
            test(`a banner on a landscape phone is cut at a whole art pixel and draws even blocks of ${step} device pixels at scale ${scale}`, async ({}, testInfo) => {
                const size = { scale, width: 844, height: 390 };
                const { browser, page } = await launch(testInfo, size);
                try {
                    await startHome(page, size);
                    for (const window of WINDOWS) {
                        await test.step(window.name, async () => {
                            await openAndSettle(page, window);
                            await expectEven(page, { scale, step, expectMode: 'banner' });
                            const heights = await page.locator('dialog.sb-dialog-host[open] .sbArtPanel').evaluate(panel => panel.getBoundingClientRect().height);
                            expect(heights, 'the banner is at most 30% of the height').toBeLessThanOrEqual(0.3 * await page.evaluate(() => innerHeight) + 0.5);
                            await closeWindow(page);
                        });
                    }
                } finally {
                    await browser.close();
                }
            });
        }

        /*
 * On a 1.5 screen a step-2 row is 4/3 CSS pixels, so 105 CSS pixels hold 78 rows, which is under 90. A banner then
 * takes step 1, a row of 2/3 CSS pixels, and shows 157 rows cut to 105 CSS pixels. It does not disappear.
 */
        test('a banner on a landscape phone of scale 1.5 steps down to one device pixel per art pixel and is still even', async ({}, testInfo) => {
            const size = { scale: 1.5, width: 844, height: 390 };
            const { browser, page } = await launch(testInfo, size);
            try {
                await startHome(page, size);
                for (const window of WINDOWS) {
                    await test.step(window.name, async () => {
                        await openAndSettle(page, window);
                        await expectEven(page, { scale: 1.5, step: 1, expectMode: 'banner', exactStep: true });
                        const height = await page.locator('dialog.sb-dialog-host[open] .sbArtPanel').evaluate(panel => panel.getBoundingClientRect().height);
                        expect(height, 'the banner is at most 30% of the height').toBeLessThanOrEqual(0.3 * await page.evaluate(() => innerHeight) + 0.5);
                        await closeWindow(page);
                    });
                }
            } finally {
                await browser.close();
            }
        });

        /*
 * A screen whose scale is not whole draws the pair of About at the lower whole step before it leaves the shorter face out: on a
 * 1.5 screen a window of 1280x720 (a 1920x1080 laptop at 150%) would hold her face only from 992px of height at step 2, and
 * holds it at step 1, one device pixel per art pixel, so both figures are drawn and every art pixel is one even block.
 */
        for (const [scale, width, height] of [[1.5, 1280, 720], [1.75, 1280, 800]]) {
            test(`About on a screen of scale ${scale} and ${width}x${height} draws both figures at step 1, in even blocks`, async ({}, testInfo) => {
                const size = { scale, width, height };
                const { browser, page } = await launch(testInfo, size);
                try {
                    await startHome(page, size);
                    const about = WINDOWS.find(window => window.name === 'About');
                    await openAndSettle(page, about);
                    await expectEven(page, { scale, step: 1, expectMode: 'banner', exactStep: true, eachFigure: true, drawn: about.art });
                } finally {
                    await browser.close();
                }
            });
        }

        /*
 * The splash draws the mascot at the largest whole step whose art is at most 42% of the viewport height. It is a still
 * picture on an opaque surface, so every opaque art pixel must be one even block of device pixels at that step.
 */
        /** The rows of the tallest splash picture, which decides the step of all three. */
        const SPLASH_TALLEST_ROWS = 371;

        for (const scale of [1, 1.1, 1.5, 1.75, 2, 3]) {
            for (const [width, height] of [[1440, 900], [390, 844]]) {
                test(`the splash draws every art pixel as an even block at ${width}x${height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                    const { browser, page } = await launch(testInfo, { scale, width, height });
                    try {
                        // The app starts for real once the hold is released, so its writes stay stubbed.
                        await stubWrites(page, { titlePath: testInfo.titlePath });
                        let releaseBoot = () => {};
                        const released = new Promise((resolve) => { releaseBoot = resolve; });
                        await page.route('**/api/settings/get', async (route) => {
                            await released;
                            await route.fallback();
                        });
                        await page.addInitScript(() => localStorage.setItem('sb-splash-character', 'both'));
                        // eslint-disable-next-line no-restricted-syntax -- The splash is read while the boot is held, so the page is not started through bootApp(), which waits for the app.
                        await page.goto('/', { waitUntil: 'domcontentloaded' });
                        const mascot = page.locator('#preloader .sb-boot-mascot');
                        await expect(mascot).toBeVisible({ timeout: STARTUP_TIMEOUT });
                        await expect.poll(() => mascot.evaluate(image => image.complete && image.naturalWidth)).toBeGreaterThan(0);
                        await expectLaunched(page, { scale, width, height });

                        // The step is the one the rule gives, not only a whole one.
                        const step = Math.max(1, Math.floor((0.42 * height * scale) / SPLASH_TALLEST_ROWS + 1e-6));
                        await expectEven(page, { scale, step, expectMode: 'panel', exactStep: true, readOptions: { scope: '#preloader', figureSelector: '.sb-boot-mascot' } });
                        releaseBoot();
                    } finally {
                        await browser.close();
                    }
                });
            }
        }

        /*
 * The hero of Home is drawn at the fixed step when it fits its band, and at a smaller whole step when it does not;
 * both are even. One that had to be shrunk to its band by a fraction cannot be even, so it is drawn with smooth
 * sampling instead, which is checked for what it is: smooth, no wider than the band, and not pixelated. The picture
 * sits on a panel, so the band has to hold the picture and the padding of the panel.
 */
        const HEROES = [
            { name: 'day', hour: 12, art: getPixelArt('hero-duo') },
            { name: 'night', hour: 21, art: getPixelArt('hero-duo-night') },
        ];

        /** What Home leaves the hero's panel on a 390px phone: the width of the band's content, and the padding of the panel. */
        const PHONE_BAND = 326;
        const PHONE_PANEL_PADDING = 12;

        /** At one device pixel per art pixel the picture is `art.width / scale` CSS pixels wide, which a phone band may not hold. */
        const isShrunk = ({ art, width, scale }) => width === 390 && art.width / scale + 2 * PHONE_PANEL_PADDING > PHONE_BAND;

        const HERO_FIGURES = { scope: '.welcomePanel', figureSelector: '.sbHomeHeroArt .sbArtFigure' };

        /** Opens Home with the hero of this hour and waits until the hero is drawn and has stopped changing. */
        async function openHero(testInfo, { scale, width, height, hour, motion = false }) {
            const { browser, page } = await launch(testInfo, { scale, width, height, motion });
            // A moving figure is measured with the clock stopped, so the clock is installed and runs until then.
            if (motion) await page.clock.install({ time: new Date(2026, 9, 30, hour, 0) });
            else await page.clock.setFixedTime(new Date(2026, 9, 30, hour, 0));
            await startHome(page, { scale, width, height });
            const hero = page.locator('.welcomePanel .sbHomeHeroArt');
            await expect(hero).toBeVisible();
            await expect.poll(() => hero.locator('img').first().evaluate(image => image.complete && image.naturalWidth)).toBeGreaterThan(0);
            await hero.scrollIntoViewIfNeeded();
            await expect.poll(async () => {
                const first = JSON.stringify(await readFigures(page, HERO_FIGURES));
                await page.waitForTimeout(250);
                return first === JSON.stringify(await readFigures(page, HERO_FIGURES));
            }, { timeout: 10_000 }).toBe(true);
            return { browser, page, hero };
        }

        for (const scale of [1, 1.1, 1.5, 1.75, 2, 3]) {
            for (const [width, height] of [[1440, 900], [390, 844]]) {
                for (const { name, hour } of HEROES.filter(entry => !isShrunk({ art: entry.art, width, scale }))) {
                    test(`the ${name} hero draws every art pixel as an even block at ${width}x${height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                        const { browser, page } = await openHero(testInfo, { scale, width, height, hour });
                        try {
                            // A wide Home keeps the fixed step, so the step is the one of the screen, not only a whole one.
                            const fixedStep = Math.max(1, Math.round(scale));
                            await expectEven(page, { scale, step: fixedStep, expectMode: 'panel', exactStep: width === 1440, readOptions: HERO_FIGURES });
                        } finally {
                            await browser.close();
                        }
                    });
                }
            }
        }

        for (const scale of [1, 1.1, 1.5, 1.75, 2, 3]) {
            for (const { name, hour, art } of HEROES.filter(entry => isShrunk({ art: entry.art, width: 390, scale }))) {
                test(`the ${name} hero is shrunk to its band and sampled smoothly at 390x844 on a screen of scale ${scale}`, async ({}, testInfo) => {
                    const { browser, hero } = await openHero(testInfo, { scale, width: 390, height: 844, hour });
                    try {
                        const read = await hero.evaluate((panel) => {
                            const band = panel.closest('.sbHomeBand');
                            const style = getComputedStyle(band);
                            const figure = panel.querySelector('.sbArtFigure');
                            return {
                                fit: panel.dataset.sbArtFit,
                                rendering: getComputedStyle(figure.querySelector('img')).imageRendering,
                                figureWidth: figure.getBoundingClientRect().width,
                                panelWidth: panel.getBoundingClientRect().width,
                                inner: band.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
                            };
                        });
                        expect(read.fit, 'the hero had to be shrunk by a fraction').toBe('smooth');
                        expect(read.rendering, 'and a shrunk picture is sampled smoothly, not as blocks of uneven size').toBe('auto');
                        expect(read.panelWidth, 'its panel fills its band').toBeCloseTo(read.inner, 0);
                        expect(read.figureWidth, 'and the picture is smaller than its file').toBeLessThan(art.width);
                    } finally {
                        await browser.close();
                    }
                });
            }
        }

        /*
 * Below the title the version adds a line to the height of the header, and the hero sits under the header. The line is
 * rounded up to a whole CSS pixel, so that the hero stays on a whole device pixel; a fractional line would draw it in uneven
 * blocks. The version is made long enough that the page itself puts it below the title.
 */
        for (const [scale, width, height] of [[1.1, 1440, 900], [1.5, 1440, 900], [1.75, 1440, 900], [2, 390, 844]]) {
            test(`the day hero stays even with the version below the title, at ${width}x${height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                const { browser, page } = await openHero(testInfo, { scale, width, height, hour: 12 });
                try {
                    const header = page.locator('.welcomePanel .sbHomeHeader');
                    await page.locator('.welcomePanel [data-sb-home-version]').evaluate((version) => { version.textContent = `v2.0.0-${'x'.repeat(80)}`; });
                    await expect.poll(() => header.evaluate(node => node.hasAttribute('data-sb-version-below')), { message: 'the page puts the long version below the title' }).toBe(true);
                    await expect.poll(async () => {
                        const first = JSON.stringify(await readFigures(page, HERO_FIGURES));
                        // Two frames apart, so that a layout that is still moving shows between the reads.
                        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
                        return first === JSON.stringify(await readFigures(page, HERO_FIGURES));
                    }, { timeout: 10_000 }).toBe(true);

                    const headerHeight = await header.evaluate(node => node.getBoundingClientRect().height);
                    // A layout unit is 1/64 of a device pixel, so a height that is whole in CSS pixels reads up to 0.02 off at a fractional scale.
                    expect(headerHeight, 'the header with the version below it is a whole number of CSS pixels tall').toBeCloseTo(Math.round(headerHeight), 1);
                    await expectEven(page, { scale, step: Math.max(1, Math.round(scale)), expectMode: 'panel', exactStep: width === 1440, readOptions: HERO_FIGURES });
                } finally {
                    await browser.close();
                }
            });
        }

        /*
 * A figure that moves is drawn from layers, each a picture of its own at its own place, so the blocks are even only when
 * every layer sits on whole device pixels at the step of the figure. The clock is stopped so that no frame changes under
 * the screenshot, the pictures that show are drawn onto a canvas at the step, and the screenshot has to show every
 * opaque pixel of the result as an even block. The page must have been opened with the clock installed.
 */
        async function expectLayersEven(page, { scale, step, selector, readOptions, minimumLayers }) {
            await pauseClockSoon(page);
            try {
                const [figure] = await readFigures(page, readOptions);
                const drawnStep = Math.round((figure.width * scale) / figure.nativeWidth);
                expect(Math.abs((figure.width * scale) / figure.nativeWidth - drawnStep), `${selector} is ${(figure.width * scale) / figure.nativeWidth} device pixels per art pixel`).toBeLessThan(0.01);
                expect(drawnStep, 'is no larger than the fixed step').toBeLessThanOrEqual(step);
                const shot = await page.screenshot();
                const result = await measureLayeredEvenness(page, { selector, figure: { ...figure, step: drawnStep }, ratio: scale, shot });
                expect(result.layers, 'the figure shows the pictures of its layers').toBeGreaterThanOrEqual(minimumLayers);
                expect(result.total, 'there are opaque art pixels to check').toBeGreaterThan(1000);
                expect(result.bad, `device pixels of the layers that are not one even block (best offset ${result.offset}, first at art pixels ${JSON.stringify(result.samples)}, of ${result.total})`).toBe(0);
            } finally {
                await page.clock.resume();
            }
        }

        /** Layers are measured at more scales than a still is: where the layout cuts a length differs by engine and by scale. */
        const LAYERED_SCALES = [1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

        const HERO_FIGURE_SELECTOR = '.welcomePanel .sbHomeHeroArt .sbArtFigure';

        for (const scale of LAYERED_SCALES) {
            for (const [width, height] of [[1440, 900], [390, 844]]) {
                for (const { name, hour, art } of HEROES.filter(entry => !isShrunk({ art: entry.art, width, scale }))) {
                    test(`the layers of the moving ${name} hero are even blocks at ${width}x${height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                        const { browser, page } = await openHero(testInfo, { scale, width, height, hour, motion: true });
                        try {
                            await expect(page.locator(HERO_FIGURE_SELECTOR)).toHaveAttribute('data-sb-art-motion', 'playing', { timeout: STARTUP_TIMEOUT });
                            await expectLayersEven(page, { scale, step: Math.max(1, Math.round(scale)), selector: HERO_FIGURE_SELECTOR, readOptions: HERO_FIGURES, minimumLayers: 3 });
                            expect(art.width).toBeGreaterThan(0);
                        } finally {
                            await browser.close();
                        }
                    });
                }
            }
        }

        for (const scale of LAYERED_SCALES) {
            for (const { name, hour } of HEROES.filter(entry => isShrunk({ art: entry.art, width: 390, scale }))) {
                test(`the moving ${name} hero keeps its still while it is shrunk to its band at 390x844 on a screen of scale ${scale}`, async ({}, testInfo) => {
                    const { browser, page } = await openHero(testInfo, { scale, width: 390, height: 844, hour, motion: true });
                    try {
                        const figure = page.locator(HERO_FIGURE_SELECTOR);
                        await expect(page.locator('.welcomePanel .sbHomeHeroArt')).toHaveAttribute('data-sb-art-fit', 'smooth');

                        await pause(page, 1500);

                        await expect(figure).not.toHaveAttribute('data-sb-art-motion', 'playing');
                        await expect(figure.locator('[data-sb-art-layer]')).toHaveCount(0);
                    } finally {
                        await browser.close();
                    }
                });
            }
        }

        /** The steps of Welcome that have art that moves, how many pictures show at once in each, and what leads to each. */
        const WELCOME_FIGURES = [
            { id: 'welcome-both', layers: 2, after: async () => {} },
            { id: 'welcome-persona-tewi', layers: 1, after: goToNextStep },
            { id: 'welcome-next-reisen', layers: 1, after: goToNextStep },
        ];

        /** Goes to the next step of Welcome once the page that is leaving has gone, so there is one button to press. */
        async function goToNextStep(page) {
            const next = page.getByRole('button', { name: 'Next', exact: true });
            await expect(next).toHaveCount(1);
            await next.click();
        }

        // On a 4-CPU runner WebKit reads the size of the Welcome figure up to a fifth off its step, a different amount each run, although
        // two reads 250 ms apart agree; Chromium reads the settled size. The cause is not found, so WebKit does not run these.
        for (const scale of LAYERED_SCALES) {
            test(`the layers of the figures of Welcome are even blocks while they move, on a screen of scale ${scale}`, { tag: '@no-webkit' }, async ({}, testInfo) => {
                const size = { scale, width: 1440, height: 900 };
                const { browser, page } = await launch(testInfo, { ...size, motion: true });
                try {
                    await page.clock.install({ time: new Date(2026, 9, 30, 12, 0) });
                    await startHome(page, size);
                    await page.evaluate(openModule('/scripts/sillybunny-welcome.js', 'openWelcomeDialog()'));
                    for (const { id, layers, after } of WELCOME_FIGURES) {
                        await test.step(id, async () => {
                            await after(page);
                            const selector = `.sb-dialog__page:not(.is-underlay):not(.is-leaving) .sbArtFigure[data-sb-art-placeholder="${id}"]`;
                            await expect(page.locator(selector)).toHaveAttribute('data-sb-art-motion', 'playing', { timeout: STARTUP_TIMEOUT });
                            const readOptions = { scope: 'dialog.sb-dialog-host[open]', figureSelector: `.sbArtFigure[data-sb-art-placeholder="${id}"]` };
                            await expect.poll(async () => {
                                const first = JSON.stringify(await readFigures(page, readOptions));
                                await pause(page, 250);
                                return first === JSON.stringify(await readFigures(page, readOptions));
                            }, { timeout: 10_000 }).toBe(true);
                            await expectLayersEven(page, { scale, step: Math.max(1, Math.round(scale)), selector, readOptions, minimumLayers: layers });
                        });
                    }
                } finally {
                    await browser.close();
                }
            });
        }
    });
});
