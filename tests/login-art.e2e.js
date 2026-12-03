import { chromium, expect, test, webkit } from '@playwright/test';
import { measureEvenness, readFigures } from './helpers/pixel-evenness.js';

/*
 * The login page shows both mascots in a column beside the form, or as a banner above it. Pixel art is even only when a
 * browser really runs at the screen scale, so the evenness tests start their own browser as `art-pixel-evenness.e2e.js`
 * does (Playwright's `deviceScaleFactor` option lays the page out in CSS pixels and shows seams that a screen does not).
 */

test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 120_000 });

const USERS = ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace'].map((name, index) => ({
    handle: name.toLowerCase(),
    name: `${name} Example`,
    created: index,
    avatar: '/img/ai4.png',
    password: true,
}));

/** Answers the account list, so the page has accounts to show without a server that holds them. */
async function routeUsers(page, users) {
    await page.route('**/api/users/*', (route) => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/users/list') {
            return users === null ? route.fulfill({ status: 204, body: '' }) : route.fulfill({ json: users });
        }
        if (pathname === '/api/users/login') {
            return route.fulfill({ status: 403, json: { error: 'Incorrect credentials' } });
        }
        return route.fallback();
    });
}

async function openLogin(page, { users = USERS.slice(0, 3), colorScheme } = {}) {
    if (colorScheme) {
        await page.emulateMedia({ colorScheme });
    }
    await routeUsers(page, users);
    await page.goto('/login.html', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#shadow_popup')).toHaveCSS('opacity', '1');
}

/** The picture of the slot, once it has loaded and been sized. */
async function shownArt(page) {
    const image = page.locator('#loginArt .sbArtFigure img');
    await expect(image).toHaveCount(1);
    await expect.poll(() => image.evaluate(node => node.complete && node.naturalWidth > 0)).toBe(true);
    return page.locator('#loginArt .sbArtFigure').evaluate(figure => ({
        id: figure.dataset.sbArtPlaceholder,
        width: figure.getBoundingClientRect().width,
        height: figure.getBoundingClientRect().height,
        left: figure.getBoundingClientRect().left,
        bottom: figure.getBoundingClientRect().bottom,
        slot: (() => {
            const box = figure.parentElement.getBoundingClientRect();
            return { width: box.width, height: box.height, left: box.left, bottom: box.bottom };
        })(),
        fit: figure.parentElement.dataset.sbArtFit,
    }));
}

async function launch(testInfo, { scale, width, height }) {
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
        reducedMotion: 'reduce',
    });
    return { browser, page: await context.newPage() };
}

async function expectLaunched(page, { scale, width, height }) {
    const [ratio, innerW, innerH] = await page.evaluate(() => [devicePixelRatio, innerWidth, innerHeight]);
    expect(ratio, 'the browser runs at the scale that the test asked for').toBeCloseTo(scale, 5);
    expect(Math.abs(innerW - width), 'and at the width').toBeLessThanOrEqual(1);
    expect(Math.abs(innerH - height), 'and at the height').toBeLessThanOrEqual(1);
}

test.describe('the column, on a screen of every whole scale', () => {
    for (const scale of [1, 2, 3]) {
        for (const colorScheme of ['light', 'dark']) {
            test(`draws both mascots in even blocks of ${scale} device pixels, ${colorScheme}`, async ({}, testInfo) => {
                const size = { scale, width: 1280, height: 800 };
                const { browser, page } = await launch(testInfo, size);
                try {
                    await openLogin(page, { colorScheme });
                    await expectLaunched(page, size);
                    const art = await shownArt(page);

                    expect(art.id).toBe(colorScheme === 'light' ? 'login-column-day' : 'login-column-night');
                    expect(art.fit).toBe('fixed');
                    expect(art.width, 'one art pixel is one CSS pixel').toBe(272);
                    expect(art.height).toBe(384);
                    expect(art.slot.width).toBe(272);
                    expect(art.slot.height).toBeGreaterThanOrEqual(384);
                    expect(art.bottom, 'the pair stands on the bottom edge of the slot').toBeCloseTo(art.slot.bottom, 1);

                    const figures = await readFigures(page, { scope: '#loginArt' });
                    const shot = await page.screenshot();
                    const [result] = await measureEvenness(page, { figures: figures.map(figure => ({ ...figure, step: scale })), ratio: scale, shot });
                    expect(result.total, 'there are opaque art pixels to check').toBeGreaterThan(1000);
                    expect(result.bad, `art pixels that are not one even block (best offset ${result.offset})`).toBe(0);
                } finally {
                    await browser.close();
                }
            });
        }
    }
});

test.describe('the column, on a screen of a scale that is not whole', () => {
    // The fixed step rounds the scale up on 1.5, 1.75 and 2.5, where the whole canvas no longer fits the slot, so the step goes
    // down. At 1.25 the fixed step is 1 and the canvas fits. WebKit takes its scale from the context, which lays the page out in
    // CSS pixels and shows seams that a screen does not, so these cases run in Chromium only.
    for (const [scale, step, fit] of [[1.25, 1, 'fixed'], [1.5, 1, 'step'], [1.75, 1, 'step'], [2.5, 2, 'step']]) {
        test(`draws ${step} device pixel(s) per art pixel at ${scale}, in even blocks`, async ({}, testInfo) => {
            test.skip(testInfo.project.use.browserName === 'webkit', 'WebKit cannot run at a fractional scale');
            const size = { scale, width: 1280, height: 800 };
            const { browser, page } = await launch(testInfo, size);
            try {
                await openLogin(page);
                await expectLaunched(page, size);
                const art = await shownArt(page);

                expect(art.fit).toBe(fit);
                expect((art.width * scale) / 272, 'whole device pixels per art pixel').toBeCloseTo(step, 2);
                expect(art.width, 'the whole canvas fits the slot').toBeLessThanOrEqual(art.slot.width + 0.01);

                const figures = await readFigures(page, { scope: '#loginArt' });
                const shot = await page.screenshot();
                const [result] = await measureEvenness(page, { figures: figures.map(figure => ({ ...figure, step })), ratio: scale, shot });
                expect(result.bad, `art pixels that are not one even block (best offset ${result.offset})`).toBe(0);
            } finally {
                await browser.close();
            }
        });
    }
});

test.describe('the banner, on a phone', () => {
    for (const scale of [1, 2, 3]) {
        test(`hangs the top of the picture from the slot and crops it evenly at scale ${scale}`, async ({}, testInfo) => {
            const size = { scale, width: 390, height: 844 };
            const { browser, page } = await launch(testInfo, size);
            try {
                await openLogin(page, { users: USERS.slice(0, 1) });
                await expectLaunched(page, size);
                const art = await shownArt(page);

                expect(art.id).toBe('login-banner-day');
                expect(art.slot.height, 'the banner is min(30dvh, 10.5rem)').toBeCloseTo(168, 1);
                expect(art.slot.width).toBeCloseTo(310, 1);
                expect((art.width * scale) / 352, 'whole device pixels per art pixel').toBeCloseTo(scale, 2);
                expect(art.left + art.width / 2, 'the slot crops both sides by the same amount').toBeCloseTo(art.slot.left + art.slot.width / 2, 0);
                expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            } finally {
                await browser.close();
            }
        });
    }

    // A window of 600px gives the slot the width of the picture (352px), so only the rows below the slot are cut.
    for (const scale of [1, 2, 3]) {
        for (const colorScheme of ['light', 'dark']) {
            test(`draws the rows that the slot shows in even blocks of ${scale} device pixels, ${colorScheme}`, async ({}, testInfo) => {
                const size = { scale, width: 600, height: 844 };
                const { browser, page } = await launch(testInfo, size);
                try {
                    await openLogin(page, { users: USERS.slice(0, 1), colorScheme });
                    await expectLaunched(page, size);
                    const art = await shownArt(page);
                    expect(art.id).toBe(colorScheme === 'light' ? 'login-banner-day' : 'login-banner-night');
                    expect(art.slot.width).toBeCloseTo(352, 1);

                    const figures = await readFigures(page, { scope: '#loginArt' });
                    const shot = await page.screenshot();
                    const shown = figures.map(figure => ({ ...figure, height: art.slot.height, step: scale }));
                    const [result] = await measureEvenness(page, { figures: shown, ratio: scale, shot });
                    expect(result.total, 'there are opaque art pixels to check').toBeGreaterThan(1000);
                    expect(result.bad, `art pixels that are not one even block (best offset ${result.offset})`).toBe(0);
                } finally {
                    await browser.close();
                }
            });
        }
    }

    // A phone of 412 CSS px at a device scale of 2.625 is the fractional case of the banner: the step is 3, one art pixel is 1.143 CSS px,
    // and the slot (332px) crops both sides of the picture (402px).
    for (const colorScheme of ['light', 'dark']) {
        test(`draws the part that the slot shows in even blocks of 3 device pixels at 412x915 and scale 2.625, ${colorScheme}`, async ({}, testInfo) => {
            test.skip(testInfo.project.use.browserName === 'webkit', 'WebKit cannot run at a fractional scale');
            const size = { scale: 2.625, width: 412, height: 915 };
            const { browser, page } = await launch(testInfo, size);
            try {
                await openLogin(page, { users: USERS.slice(0, 1), colorScheme });
                await expectLaunched(page, size);
                const art = await shownArt(page);
                expect(art.id).toBe(colorScheme === 'light' ? 'login-banner-day' : 'login-banner-night');
                expect((art.width * size.scale) / 352, 'whole device pixels per art pixel').toBeCloseTo(3, 2);

                const figures = await readFigures(page, { scope: '#loginArt' });
                const slot = await page.locator('#loginArt').boundingBox();
                const clip = { left: slot.x, top: slot.y, right: slot.x + slot.width, bottom: slot.y + slot.height, corner: 12 };
                const shot = await page.screenshot();
                const [result] = await measureEvenness(page, { figures: figures.map(figure => ({ ...figure, step: 3, clip })), ratio: size.scale, shot });
                expect(result.total, 'there are opaque art pixels to check').toBeGreaterThan(1000);
                expect(result.bad, `art pixels that are not one even block (best offset ${result.offset})`).toBe(0);
            } finally {
                await browser.close();
            }
        });
    }

    test.describe('in a window that starts dark', () => {
        test.use({ colorScheme: 'dark' });

        test('takes the night picture', async ({ page, browserName }) => {
            test.skip(browserName === 'firefox', 'Playwright\'s Firefox reports the light scheme to a page that it loads over HTTP, whatever the context asks');
            await page.setViewportSize({ width: 390, height: 844 });
            await openLogin(page);
            expect((await shownArt(page)).id).toBe('login-banner-night');
        });
    });

    test('keeps a whole step on every phone width, and the page does not scroll sideways', async ({ page }) => {
        for (const [width, height] of [[320, 568], [360, 640], [390, 844], [412, 915]]) {
            await page.setViewportSize({ width, height });
            await openLogin(page, { users: USERS.slice(0, 1) });
            const art = await shownArt(page);
            expect(art.id).toBe('login-banner-day');
            expect(art.slot.width, `slot at ${width}x${height}`).toBeCloseTo(Math.min(width - 32 - 48, 352), 0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
    });
});

test.describe('the slot', () => {
    test('is decoration: hidden from assistive technology, with no text and nothing to focus', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLogin(page);
        await shownArt(page);
        const slot = page.locator('#loginArt');
        await expect(slot).toHaveAttribute('aria-hidden', 'true');
        await expect(slot.locator('img')).toHaveAttribute('alt', '');
        expect(await slot.evaluate(node => node.innerText.trim())).toBe('');
        expect(await slot.locator('a, button, input, [tabindex]').count()).toBe(0);
    });

    test('keeps its box when the picture is taken out of it', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLogin(page, { users: USERS.slice(0, 2) });
        await shownArt(page);
        const slot = page.locator('#loginArt');
        const withArt = await slot.boundingBox();
        await slot.evaluate(node => node.replaceChildren());
        expect(await slot.boundingBox()).toEqual(withArt);
    });

    test('is not built in a window that is too short for a banner, and the page requests no login picture', async ({ page }) => {
        const requested = [];
        page.on('request', request => {
            if (/\/img\/sillybunny\/login-/.test(request.url())) requested.push(request.url());
        });
        await page.setViewportSize({ width: 844, height: 390 });
        await openLogin(page);
        await expect(page.locator('#loginArt')).toBeHidden();
        await expect(page.locator('#loginArt .sbArtFigure')).toHaveCount(0);
        expect(requested).toEqual([]);

        await page.setViewportSize({ width: 844, height: 700 });
        await expect(page.locator('#loginArt .sbArtFigure')).toHaveCount(1);
        await expect.poll(() => requested.length, { message: 'one picture is requested once the slot shows' }).toBe(1);
        await shownArt(page);
        // A late duplicate request would arrive after the picture has loaded.
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
        expect(requested.length, 'and no second one follows').toBe(1);
    });

    test('follows the colour scheme and the window without a reload', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLogin(page);
        expect((await shownArt(page)).id).toBe('login-column-day');

        await page.emulateMedia({ colorScheme: 'dark' });
        await expect(page.locator('#loginArt .sbArtFigure')).toHaveAttribute('data-sb-art-placeholder', 'login-column-night');

        await page.setViewportSize({ width: 600, height: 800 });
        await expect(page.locator('#loginArt .sbArtFigure')).toHaveAttribute('data-sb-art-placeholder', 'login-banner-night');
        await expect(page.locator('#loginArt .sbArtFigure')).toHaveCount(1);
    });

    test('draws a sky behind the picture by tone, and none under forced colours', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await openLogin(page, { colorScheme: 'light' });
        const day = await page.locator('#loginArt').evaluate(node => getComputedStyle(node).backgroundImage);
        await openLogin(page, { colorScheme: 'dark' });
        const night = await page.locator('#loginArt').evaluate(node => getComputedStyle(node).backgroundImage);
        expect(day).toContain('linear-gradient');
        expect(night).toContain('linear-gradient');
        expect(day).not.toBe(night);

        await page.emulateMedia({ forcedColors: 'active' });
        expect(await page.locator('#loginArt').evaluate(node => getComputedStyle(node).backgroundImage)).toBe('none');
    });
});

test.describe('when the art cannot start', () => {
    /** The form works when it can name an account, open its password field and get an answer from the server. */
    async function expectFormWorks(page) {
        const card = page.locator('#userList .userSelect').first();
        await expect(card).toBeVisible();
        await card.focus();
        await page.keyboard.press('Enter');
        await expect(page.locator('#passwordEntryBlock')).toBeVisible();
        await page.locator('#loginButton').click();
        await expect(page.getByRole('alert')).toHaveText('Incorrect credentials');
    }

    async function openBroken(page, route) {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.route(route.url, route.handler);
        await openLogin(page, { users: USERS.slice(0, 2) });
    }

    const notFound = r => r.fulfill({ status: 404, body: 'not found' });

    for (const [name, url] of [
        ['the art module is not found', '**/scripts/sillybunny-login-art.js'],
        ['the pixel module that it imports is not found', '**/scripts/sillybunny-home/pixel-art.js'],
        ['the table of pictures that it imports is not found', '**/scripts/sillybunny-home/art-sources.js'],
    ]) {
        test(`the form still logs in when ${name}`, async ({ page }) => {
            await openBroken(page, { url, handler: notFound });
            await expectFormWorks(page);
            await expect(page.locator('#loginArt img')).toHaveCount(0);
        });
    }

    test('the form still logs in when the module throws while it draws', async ({ page }) => {
        const warnings = [];
        page.on('console', message => message.type() === 'warning' && warnings.push(message.text()));
        await openBroken(page, {
            url: '**/scripts/sillybunny-home/art-sources.js',
            handler: r => r.fulfill({
                contentType: 'text/javascript',
                body: 'export function getPixelArt() { throw new Error("no such picture"); }',
            }),
        });
        await expectFormWorks(page);
        await expect(page.locator('#loginArt img')).toHaveCount(0);
        await expect.poll(() => warnings.some(text => text.includes('could not be drawn'))).toBe(true);
    });

    for (const [name, url] of [['a picture that is not found', '**/img/sillybunny/login-*'], ['a picture that the network drops', '**/img/sillybunny/login-*']]) {
        test(`shows no broken-image icon for ${name}`, async ({ page }) => {
            const dropped = name.includes('network');
            await openBroken(page, { url, handler: r => (dropped ? r.abort('connectionreset') : notFound(r)) });
            await expectFormWorks(page);
            // No element is left that an engine could fill with its broken-image icon.
            await expect(page.locator('#loginArt img')).toHaveCount(0);
            await expect(page.locator('#loginArt')).toHaveCSS('background-image', /linear-gradient/);
        });
    }
});

test.describe('the dialog around the column', () => {
    for (const [width, height] of [[800, 600], [1280, 720], [1920, 1080]]) {
        test(`keeps three account cards in a row, 136px wide, at ${width}x${height}`, async ({ page }) => {
            await page.setViewportSize({ width, height });
            await openLogin(page, { users: USERS.slice(0, 3) });
            await shownArt(page);

            const boxes = await page.locator('#userList .userSelect').evaluateAll(cards => cards.map((card) => {
                const box = card.getBoundingClientRect();
                return { top: box.top, width: box.width };
            }));
            expect(new Set(boxes.map(box => box.top)).size, 'one row').toBe(1);
            for (const box of boxes) {
                expect(box.width).toBeCloseTo(136, 0);
            }
            expect((await page.locator('#dialogue_popup').boundingBox()).width).toBeCloseTo(768, 0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        });
    }

    test('centres the form against the column', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 720 });
        await openLogin(page, { users: USERS.slice(0, 3) });
        await shownArt(page);
        const slot = await page.locator('#loginArt').boundingBox();
        const form = await page.locator('#dialogue_popup_text').boundingBox();
        expect(form.y + form.height / 2).toBeCloseTo(slot.y + slot.height / 2, 0);
    });

    test('keeps the column on the bottom edge when seven accounts make the dialog taller', async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 900 });
        await openLogin(page, { users: USERS });
        const art = await shownArt(page);
        expect(art.slot.height).toBeGreaterThan(384);
        expect(art.bottom).toBeCloseTo(art.slot.bottom, 1);
    });

    test('shows the banner above the form of a discreet login', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openLogin(page, { users: null });
        expect((await shownArt(page)).id).toBe('login-banner-day');
        await expect(page.locator('#userHandle')).toBeVisible();
    });
});
