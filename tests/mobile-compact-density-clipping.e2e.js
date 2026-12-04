import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from './chat-scroll-regression-helpers.js';
import { protectMaintainerServer } from './helpers/maintainer-server.js';

// Compact Mode on a phone shrinks rows and bars, and a bar that fixed its height cut the text that no longer fitted: the title of
// a settings page went out through the top of the pane when its description wrapped to two or three lines. These tests measure
// geometry on a touch context at 360 and 390px: the header of each settings page holds its title and description, a title that is
// a short fixed label is not cut, the bar is no taller in Compact Mode than in the normal density, and its buttons keep the 44px floor.
// Run with: SILLYBUNNY_TEST_BASE_URL=http://127.0.0.1:<port> npx playwright test mobile-compact-density-clipping.e2e.js

test.use({ serviceWorkers: 'block', contextOptions: { reducedMotion: 'reduce' }, isMobile: true, hasTouch: true });
test.describe.configure({ timeout: 120_000 });

const PAGES = [
    { shell: 'left', tab: 'connections', title: 'Connections' },
    { shell: 'left', tab: 'sampling', title: 'Sampling' },
    { shell: 'left', tab: 'agents', title: 'Agents' },
    { shell: 'right', tab: 'appearance', title: 'Appearance' },
    { shell: 'right', tab: 'data-security', title: 'Data & Security' },
    { shell: 'right', tab: 'extensions', title: 'Extensions' },
    { shell: 'characters', tab: 'characters', title: 'Characters' },
    { shell: 'characters', tab: 'world-info', title: 'World Info' },
];

/** Reads the settings page's header bar and what it holds; the density is switched on the root, as the setting does. */
function readHeader(compact) {
    const root = document.documentElement;
    root.dataset.sbCompactMode = String(compact);
    const header = document.getElementById('sb-settings-content-header');
    const title = document.getElementById('sb-settings-content-title');
    const subtitle = document.getElementById('sb-settings-content-subtitle');
    const buttons = [...header.querySelectorAll('button')].filter(button => button.getClientRects().length > 0);
    const box = header.getBoundingClientRect();
    const inside = element => {
        const rect = element.getBoundingClientRect();
        return { top: rect.top - box.top, bottom: box.bottom - rect.bottom };
    };
    return {
        height: box.height,
        overflow: header.scrollHeight - header.clientHeight,
        title: { text: title.textContent, ...inside(title), overflowX: title.scrollWidth - title.clientWidth, overflowY: title.scrollHeight - title.clientHeight },
        subtitle: subtitle.textContent.trim() ? { ...inside(subtitle), lines: Math.round(subtitle.getBoundingClientRect().height / parseFloat(getComputedStyle(subtitle).lineHeight)) } : null,
        buttons: buttons.map(button => {
            const rect = button.getBoundingClientRect();
            return { id: button.id, width: rect.width, height: rect.height, ...inside(button) };
        }),
    };
}

for (const width of [360, 390]) {
    test.describe(`${width}px wide`, () => {
        test.use({ viewport: { width, height: 780 } });

        test('the header bar of a settings page holds its title and description in Compact Mode', async ({ page }) => {
            page.setDefaultTimeout(15_000);
            await protectMaintainerServer(page);
            await page.addInitScript(() => localStorage.setItem('sb-compact-mode', 'true'));
            await openQuietChatForSmoke(page);
            await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', 'true');

            let wrapped = 0;
            for (const { shell, tab, title } of PAGES) {
                await page.evaluate(([s, t]) => window.SillyBunnyShell.openTab(s, t), [shell, tab]);
                await expect(page.locator('#sb-settings-content-title')).toHaveText(title);
                await expect.poll(() => page.evaluate(() => document.getElementById('sb-settings-content-subtitle').textContent.trim().length > 0)).toBe(true);

                const dense = await page.evaluate(readHeader, true);
                const normal = await page.evaluate(readHeader, false);
                await page.evaluate(() => { document.documentElement.dataset.sbCompactMode = 'true'; });

                const label = `${tab} at ${width}px`;
                // The bar's own box holds everything it contains.
                expect(dense.overflow, `${label}: the bar's content is taller than the bar`).toBeLessThanOrEqual(1);
                expect(dense.title.top, `${label}: the title starts above the bar`).toBeGreaterThanOrEqual(-0.5);
                expect(dense.title.bottom, `${label}: the title ends below the bar`).toBeGreaterThanOrEqual(-0.5);
                expect(dense.subtitle.top, `${label}: the description starts above the bar`).toBeGreaterThanOrEqual(-0.5);
                expect(dense.subtitle.bottom, `${label}: the description ends below the bar`).toBeGreaterThanOrEqual(-0.5);
                // A short fixed title is never cut: no ellipsis, and the line box is whole.
                expect(dense.title.overflowX, `${label}: the title is cut at its end`).toBeLessThanOrEqual(1);
                expect(dense.title.overflowY, `${label}: the title is cut at its foot`).toBeLessThanOrEqual(1);
                // The buttons keep the 44px target of a coarse pointer and stay inside the bar.
                expect(dense.buttons.length).toBeGreaterThan(0);
                for (const button of dense.buttons) {
                    expect(button.width, `${label}: ${button.id} is narrower than a finger`).toBeGreaterThanOrEqual(43.5);
                    expect(button.height, `${label}: ${button.id} is shorter than a finger`).toBeGreaterThanOrEqual(43.5);
                    expect(button.top, `${label}: ${button.id} starts above the bar`).toBeGreaterThanOrEqual(-0.5);
                    expect(button.bottom, `${label}: ${button.id} ends below the bar`).toBeGreaterThanOrEqual(-0.5);
                }
                // Compact is the denser density: the bar is never taller than the normal one.
                expect(dense.height, `${label}: the bar is taller in Compact Mode`).toBeLessThanOrEqual(normal.height + 0.5);
                wrapped += Number(dense.subtitle.lines > 1);
            }
            // The bug needed a wrapped description; the pages above must keep covering that case.
            expect(wrapped).toBeGreaterThan(0);
        });

        test('the settings sidebar header holds its title in Compact Mode', async ({ page }) => {
            page.setDefaultTimeout(15_000);
            await protectMaintainerServer(page);
            await page.addInitScript(() => localStorage.setItem('sb-compact-mode', 'true'));
            await openQuietChatForSmoke(page);
            await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
            await page.evaluate(() => document.getElementById('sb-settings-back').click());
            await expect(page.locator('#sb-settings-page')).not.toHaveClass(/sb-settings-page--content/);
            await expect(page.locator('#sb-settings-sidebar-title')).toBeVisible();

            const read = await page.evaluate(() => {
                const header = document.getElementById('sb-settings-sidebar-header');
                const title = document.getElementById('sb-settings-sidebar-title');
                const box = header.getBoundingClientRect();
                const rect = title.getBoundingClientRect();
                return {
                    height: box.height,
                    overflow: header.scrollHeight - header.clientHeight,
                    top: rect.top - box.top,
                    bottom: box.bottom - rect.bottom,
                    overflowX: title.scrollWidth - title.clientWidth,
                    overflowY: title.scrollHeight - title.clientHeight,
                    buttons: [...header.querySelectorAll('button')].filter(button => button.getClientRects().length > 0).map(button => {
                        const buttonRect = button.getBoundingClientRect();
                        return { width: buttonRect.width, height: buttonRect.height };
                    }),
                };
            });
            expect(read.overflow).toBeLessThanOrEqual(1);
            expect(read.top).toBeGreaterThanOrEqual(-0.5);
            expect(read.bottom).toBeGreaterThanOrEqual(-0.5);
            expect(read.overflowX).toBeLessThanOrEqual(1);
            expect(read.overflowY).toBeLessThanOrEqual(1);
            for (const button of read.buttons) {
                expect(button.width).toBeGreaterThanOrEqual(43.5);
                expect(button.height).toBeGreaterThanOrEqual(43.5);
            }
        });
    });
}
