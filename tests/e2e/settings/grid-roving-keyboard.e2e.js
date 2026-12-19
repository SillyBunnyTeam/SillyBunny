import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';
import { openPage } from '../../support/app/open.js';

/*
 * The grids with hundreds of cells are one Tab stop with arrow keys across the grid: the Appearance background tiles and the
 * icon picker (DESIGN.md, Keyboard in long lists). Before, each tile and each of about 1,200 icons was a Tab stop.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 120_000 });

const PREFIX = 'k4grid-';
const TILE_COUNT = 24;
const TILE_NAMES = Array.from({ length: TILE_COUNT }, (_, index) => `${PREFIX}${String(index).padStart(2, '0')}.png`);

async function seedBackgrounds(page) {
    await page.evaluate(async (names) => {
        const { getRequestHeaders } = await import('./script.js');
        const { getBackgrounds } = await import('./scripts/backgrounds.js');
        for (const [index, name] of names.entries()) {
            const canvas = document.createElement('canvas');
            canvas.width = 64;
            canvas.height = 36;
            const context = canvas.getContext('2d');
            context.fillStyle = `hsl(${index * 15}, 70%, 50%)`;
            context.fillRect(0, 0, 64, 36);
            const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
            const form = new FormData();
            form.append('avatar', new File([blob], name, { type: 'image/png' }));
            await fetch('/api/backgrounds/upload', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        }
        await getBackgrounds();
    }, TILE_NAMES);
}

async function removeBackgrounds(page) {
    await page.evaluate(async (prefix) => {
        const { getRequestHeaders } = await import('./script.js');
        const post = (path, body) => fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        const { images } = await (await post('/api/backgrounds/all', {})).json();
        for (const image of images) if (image.filename.startsWith(prefix)) await post('/api/backgrounds/delete', { bg: image.filename });
    }, PREFIX);
}

/** Tab presses from the control before a grid until focus leaves it, with the cells that took a stop. */
async function walkGrid(page, { before, grid, cell }) {
    await page.locator(before).focus();
    const stops = [];
    for (let step = 0; step < 40; step++) {
        await page.keyboard.press('Tab');
        const state = await page.evaluate(({ gridSelector, cellSelector }) => {
            const element = document.activeElement;
            const inside = Boolean(element?.closest(gridSelector));
            return { inside, cell: inside ? [...document.querySelectorAll(cellSelector)].indexOf(element?.closest(cellSelector)) : -1 };
        }, { gridSelector: grid, cellSelector: cell });
        if (state.inside) stops.push(state.cell);
        else if (stops.length) break;
    }
    return stops;
}

/** Where the focused cell lies in its grid. The offsets do not move while the page scrolls to the cell. */
const rectOfFocused = page => page.evaluate(() => ({ x: document.activeElement.offsetLeft, y: document.activeElement.offsetTop }));

inEngines(() => {
    test.describe('the Appearance background tiles', () => {
        test.beforeEach(async ({ page }) => {
            await bootApp(page, { writes: 'real' });
            await seedBackgrounds(page);
            await openPage(page, 'right:appearance');
            await expect(page.locator('#bg_tabs')).toBeVisible();
            await expect(page.locator(`#bg_menu_content .bg_example[bgfile^="${PREFIX}"]`)).toHaveCount(TILE_COUNT);
        });

        test.afterEach(async ({ page }) => {
            await removeBackgrounds(page).catch(() => {});
        });

        test('are one Tab stop, and the arrow keys cross the grid', async ({ page }) => {
            await page.locator('#bg_tabs').scrollIntoViewIfNeeded();
            const tiles = page.locator('#bg_menu_content .bg_example');
            const total = await tiles.count();
            expect(total).toBeGreaterThanOrEqual(TILE_COUNT);

            const stray = await page.evaluate(() => [...document.querySelectorAll('#bg_menu_content .bg_example')]
                .filter(tile => tile.getAttribute('tabindex') !== '0')
                .flatMap(tile => [tile, ...tile.querySelectorAll('button, a[href], [tabindex]')])
                .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0).length);
            expect(stray, 'tiles other than the current one that Tab reaches').toBe(0);

            const stops = await walkGrid(page, { before: '#bg-filter, #Backgrounds .sb-bg-search-field input', grid: '#bg_menu_content', cell: '#bg_menu_content .bg_example' });
            expect(new Set(stops).size, 'the grid is one tile in the Tab order').toBe(1);

            const current = page.locator('#bg_menu_content .bg_example[tabindex="0"]');
            await current.focus();
            await page.keyboard.press('Home');
            await expect(tiles.first()).toBeFocused();
            const first = await rectOfFocused(page);
            await page.keyboard.press('ArrowRight');
            await expect(tiles.nth(1)).toBeFocused();
            const second = await rectOfFocused(page);
            expect(second.x).toBeGreaterThan(first.x);
            expect(second.y).toBe(first.y);
            await page.keyboard.press('ArrowLeft');
            await expect(tiles.first()).toBeFocused();

            await page.keyboard.press('ArrowDown');
            const below = await rectOfFocused(page);
            expect(below.y).toBeGreaterThan(first.y);
            expect(Math.abs(below.x - first.x)).toBeLessThan(first.x ? 40 : 1000);
            await page.keyboard.press('ArrowUp');
            await expect(tiles.first()).toBeFocused();

            await page.keyboard.press('End');
            await expect(tiles.last()).toBeFocused();
            await page.keyboard.press('PageUp');
            await expect(tiles.last()).not.toBeFocused();
        });
    });

    test.describe('the icon picker', () => {
        test.beforeEach(async ({ page }) => {
            await bootApp(page, { writes: 'stubbed' });
            await page.evaluate(async () => {
                const { showFontAwesomePicker } = await import('./scripts/utils.js');
                window.__pickedIcon = showFontAwesomePicker();
            });
            await expect(page.locator('.sb-icon-picker .faPicker')).toBeVisible();
            await expect(page.locator('.faPicker > [data-result]').first()).toBeAttached();
        });

        test('is one Tab stop, and the arrow keys cross its grid', async ({ page }) => {
            const cells = page.locator('.faPicker > [data-result]:not(.hidden)');
            expect(await cells.count()).toBeGreaterThan(500);

            const stray = await page.evaluate(() => [...document.querySelectorAll('.faPicker > [data-result]')].filter(cell => cell.tabIndex >= 0).length);
            expect(stray, 'cells that Tab reaches').toBe(1);

            const stops = await walkGrid(page, { before: '.faQuery', grid: '.faPicker', cell: '.faPicker > [data-result]' });
            expect(new Set(stops).size).toBe(1);

            await page.locator('.faPicker > [data-result][tabindex="0"]').focus();
            await page.keyboard.press('Home');
            await expect(cells.first()).toBeFocused();
            const first = await rectOfFocused(page);
            await page.keyboard.press('ArrowRight');
            await expect(cells.nth(1)).toBeFocused();
            expect((await rectOfFocused(page)).y).toBe(first.y);
            await page.keyboard.press('ArrowDown');
            expect((await rectOfFocused(page)).y).toBeGreaterThan(first.y);
            await page.keyboard.press('End');
            await expect(cells.last()).toBeFocused();
        });

        test('skips icons that the filter hides, and Enter picks the focused icon', async ({ page }) => {
            await page.locator('.faQuery').fill('pencil');
            await expect.poll(() => page.locator('.faPicker > [data-result]:not(.hidden)').count()).toBeLessThan(20);
            const shown = page.locator('.faPicker > [data-result]:not(.hidden)');
            await shown.first().focus();
            await page.keyboard.press('End');
            await expect(shown.last()).toBeFocused();
            await page.keyboard.press('Home');
            await expect(shown.first()).toBeFocused();
            const icon = await shown.first().evaluate(cell => [...cell.classList].find(name => name.startsWith('fa-') && name !== 'fa-solid'));

            await page.keyboard.press('Enter');
            await expect(page.locator('.sb-icon-picker')).toHaveCount(0);
            expect(await page.evaluate(() => window.__pickedIcon)).toBe(icon);
        });
    });
});
