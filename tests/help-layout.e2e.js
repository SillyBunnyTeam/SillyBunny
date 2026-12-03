import { chromium, expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { installFixtureChats } from './helpers/fixture-chats.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';
import { measureEvenness, readFigures } from './helpers/pixel-evenness.js';
import { variantContextOptions } from './helpers/surface-matrix.js';
import { bootSurfaceApp } from './helpers/surfaces/boot.js';

/*
 * The layout of the Help window: its rows follow the density setting on every page, and a topic body is styled from
 * its markup. The compact setting is stored before the app boots, as it is for a returning user, and the text size
 * goes through the app's own control (`applyVariant`).
 */

test.describe.configure({ timeout: 90_000 });

const HOST = 'dialog.sb-dialog-host[open]:not([closing])';
const HELP = `${HOST} .sbHelpDialog`;
const SIZES = [
    { id: '1440x900', wide: true },
    { id: '390x844', wide: false },
];
const DENSITIES = ['normal', 'compact'];

async function openHelp(page) {
    await page.evaluate(async () => {
        const { openHelpWindow } = await import('/scripts/sillybunny-help/help-window.js');
        await openHelpWindow();
    });
    await expect(page.locator(HELP)).toBeVisible();
}

/** The row metrics that the density tokens give a row, read through a probe inside the dialog surface so they resolve where the rows do. */
const readTokens = page => page.locator(HELP).evaluate((dialog) => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;min-height:var(--sb-density-row-min-height);padding-inline-start:var(--sb-density-row-padding-inline);column-gap:var(--sb-density-row-gap);display:flex';
    dialog.append(probe);
    const style = getComputedStyle(probe);
    const tokens = { minHeight: style.minHeight, paddingInline: style.paddingInlineStart, gap: style.columnGap };
    probe.remove();
    return tokens;
});

/** The sizes of the rows of the page that is shown: the content rows, and the sidebar rows where the sidebar is visible. */
async function readRows(page) {
    return page.locator(HELP).evaluate((dialog) => {
        const shown = element => element.getClientRects().length > 0;
        const pageRoot = [...dialog.querySelectorAll('.sbHelpPage')].find(shown);
        const describe = (row) => {
            const style = getComputedStyle(row);
            return { height: row.getBoundingClientRect().height, minHeight: style.minHeight, paddingInline: style.paddingInlineStart, gap: style.columnGap };
        };
        return {
            view: pageRoot?.dataset.sbHelpView ?? null,
            art: pageRoot?.querySelector('.sbArtFigure') !== null,
            content: pageRoot ? [...pageRoot.querySelectorAll('.ds-row')].filter(shown).map(describe) : [],
            sidebar: [...dialog.querySelectorAll('.sbHelpSidebar .sbHelpNavRow')].filter(shown).map(describe),
        };
    });
}

const navRow = (page, label) => page.locator(`${HELP} .sbHelpNavRow`, { has: page.locator('.ds-row-label', { hasText: new RegExp(`^${label}$`) }) });

/** Moves to a page of the window by its sidebar row, which on a phone pushes the page over the list of sections. */
async function showPage(page, label, view) {
    await navRow(page, label).click();
    await expect(page.locator(`${HELP} .sbHelpPage[data-sb-help-view="${view}"]`).last()).toBeVisible();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 250)))));
}

for (const size of SIZES) {
    for (const density of DENSITIES) {
        const variant = { viewport: size.id, density };
        test.describe(`${size.id}, ${density} density`, () => {
            test.use(variantContextOptions(variant));

            test('Help rows follow the density tokens on Overview as on a section page', async ({ page, baseURL }) => {
                await bootSurfaceApp(page, baseURL, { variant });
                expect(await page.evaluate(() => document.documentElement.dataset.sbCompactMode), 'the app took the density').toBe(String(density === 'compact'));
                await openHelp(page);

                const rowsAtStart = await readRows(page);
                const sidebarAtStart = rowsAtStart.sidebar;
                await showPage(page, 'Overview', 'index');
                const overview = await readRows(page);
                const overviewTokens = await readTokens(page);
                expect(overview.art, 'Overview shows its art, which is what the art rule of a dialog reacts to').toBe(true);
                expect(overview.content.length, 'Overview has content rows').toBeGreaterThan(0);

                if (size.wide) {
                    await showPage(page, 'Getting Around', 'section');
                } else {
                    // A phone pushed Overview over the list of sections; Back shows the list, and the section is pushed in its place.
                    await page.locator(`${HOST} .sb-dialog__back`).last().click();
                    await expect(page.locator(`${HELP} .sbHelpPage[data-sb-help-view="index"]`)).toBeHidden();
                    await showPage(page, 'Getting Around', 'section');
                }
                const section = await readRows(page);
                const sectionTokens = await readTokens(page);
                expect(section.art, 'a section page shows no art').toBe(false);

                // The tokens of the dialog are the same on both pages, so the density setting is the only thing that sizes a row.
                expect(overviewTokens, 'the row tokens of the dialog on Overview match those on a section page').toEqual(sectionTokens);

                // A sidebar row has the same height on Overview and on a section page. A phone covers the list while a page is open, so
                // its list is read before any page opens and compared with the tokens.
                const sidebarHeights = new Set([...overview.sidebar, ...section.sidebar].map(row => Math.round(row.height * 10)));
                if (size.wide) {
                    expect(overview.sidebar.length, 'the sidebar is beside Overview').toBeGreaterThan(0);
                    expect(sidebarHeights.size, `sidebar rows are one height on both pages (${[...sidebarHeights].join(', ')})`).toBe(1);
                } else {
                    expect(sidebarAtStart.length, 'the list of sections is the first page of a phone').toBeGreaterThan(0);
                    for (const row of sidebarAtStart) {
                        expect(row.minHeight, 'a sidebar row takes the density token').toBe(sectionTokens.minHeight);
                    }
                }

                // The content rows of Overview take the same row metrics as those of a section page and the tokens of the density.
                for (const row of overview.content) {
                    expect(row.minHeight, 'an Overview row is as high as the density says').toBe(sectionTokens.minHeight);
                    expect(row.paddingInline, 'an Overview row has the inset of the density').toBe(sectionTokens.paddingInline);
                    expect(row.gap, 'an Overview row has the gap of the density').toBe(sectionTokens.gap);
                }
                for (const row of section.content) {
                    expect(row.minHeight, 'a section row is as high as the density says').toBe(sectionTokens.minHeight);
                }
            });
        });
    }
}

/*
 * Help keeps the row sizes of its density setting while its front page shows art, so the art has to stay on whole device
 * pixels without the 44px rows that other windows with art rely on (`tests/art-pixel-evenness.e2e.js` measures Help at
 * normal density). This measures it at compact density, where the rows are lowest. Chromium runs at the screen scale
 * itself, because Playwright's `deviceScaleFactor` lays the page out in CSS pixels and shows seams that no screen has.
 */
test.describe('the art of Overview at compact density', () => {
    test.use({ serviceWorkers: 'block' });
    test.describe.configure({ timeout: 180_000 });

    const SCREENS = [
        { width: 1440, height: 900, mode: 'panel' },
        { width: 390, height: 844, mode: 'banner' },
    ];

    for (const scale of [1, 1.5, 2]) {
        for (const screen of SCREENS) {
            test(`is drawn in even blocks at ${screen.width}x${screen.height} on a screen of scale ${scale}`, async ({}, testInfo) => {
                const browser = await chromium.launch({ args: [`--force-device-scale-factor=${scale}`, `--window-size=${screen.width},${screen.height}`] });
                try {
                    const { baseURL, storageState } = testInfo.project.use;
                    const context = await browser.newContext({ viewport: null, baseURL, ...(storageState ? { storageState } : {}), serviceWorkers: 'block', reducedMotion: 'reduce' });
                    await context.addInitScript(() => { try { localStorage.setItem('sb-compact-mode', 'true'); } catch { /* The page may not allow storage. */ } });
                    const page = await context.newPage();
                    await protectMaintainerServer(page);
                    await installFixtureChats(page);
                    await openQuietChatForSmoke(page, { selectCharacter: false });
                    await expect(page.locator('#chat > .welcomePanel')).toBeAttached({ timeout: 30_000 });
                    expect(await page.evaluate(() => [devicePixelRatio, document.documentElement.dataset.sbCompactMode])).toEqual([scale, 'true']);

                    await openHelp(page);
                    if (screen.mode === 'banner') {
                        // A phone opens Help on its list of sections, and the front page is its first row.
                        await navRow(page, 'Overview').click();
                    }
                    const scope = 'dialog.sb-dialog-host[open]';
                    await expect.poll(() => page.locator(scope).evaluate(root => [...root.querySelectorAll('.sbPixelArt')].every(image => image.complete && image.naturalWidth > 0))).toBe(true);
                    await expect.poll(async () => {
                        const first = JSON.stringify(await readFigures(page, { scope }));
                        await page.waitForTimeout(250);
                        return first === JSON.stringify(await readFigures(page, { scope }));
                    }, { timeout: 10_000 }).toBe(true);

                    const step = Math.max(1, Math.round(scale));
                    const figures = await readFigures(page, { scope });
                    expect(figures.length, 'Overview draws its art').toBeGreaterThan(0);
                    expect(new Set(figures.map(figure => figure.mode))).toEqual(new Set([screen.mode]));
                    const drawn = figures.map((figure) => {
                        const drawnStep = (figure.width * scale) / figure.nativeWidth;
                        expect(Math.abs(drawnStep - Math.round(drawnStep)), `${figure.id} is ${drawnStep} device pixels per art pixel`).toBeLessThan(0.01);
                        expect(Math.round(drawnStep), `${figure.id} is drawn at the fixed step`).toBe(step);
                        return { ...figure, step };
                    });
                    const results = await measureEvenness(page, { figures: drawn, ratio: scale, shot: await page.screenshot() });
                    expect(results.reduce((sum, { total }) => sum + total, 0), 'the window has opaque art pixels to check').toBeGreaterThan(1000);
                    for (const { id, bad, offset } of results) {
                        expect(bad, `${id}: art pixels that are not one even block (best offset ${offset})`).toBe(0);
                    }
                } finally {
                    await browser.close();
                }
            });
        }
    }
});
