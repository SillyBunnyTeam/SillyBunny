import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { showSettingsSidebar } from '../../support/helpers/settings-phone-pane.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

const publicRoot = fileURLToPath(new URL('../../../public/', import.meta.url));

const VIEWPORTS = [
    { name: 'desktop 1440x900', viewport: { width: 1440, height: 900 } },
    { name: 'phone 390x844', viewport: { width: 390, height: 844 } },
];

/** The sheets that the markup of `index.html` links, and the sheets that those import, as paths under `public/`. */
function readStaticStylesheets() {
    const known = new Set();
    const visit = file => {
        if (known.has(file)) return;
        known.add(file);
        // The server writes `css/user.css` itself, so a checkout may not have it.
        if (!existsSync(path.join(publicRoot, file))) return;
        const source = readFileSync(path.join(publicRoot, file), 'utf8');
        for (const [, specifier] of source.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;?]+)/gi)) {
            visit(specifier.startsWith('/') ? specifier.slice(1) : path.posix.join(path.posix.dirname(file), specifier));
        }
    };
    const html = readFileSync(path.join(publicRoot, 'index.html'), 'utf8');
    for (const [tag] of html.matchAll(/<link\b[^>]*>/g)) {
        if (!/\brel="stylesheet"/.test(tag)) continue;
        const href = /\bhref="([^"?]+)/.exec(tag)?.[1];
        if (href) visit(href);
    }
    return known;
}

inEngines(() => {
    for (const { name, viewport } of VIEWPORTS) {
        test.describe(`at ${name}`, () => {
            test.use({ viewport });

            test('a start-up module requests no stylesheet before load that the markup does not link', async ({ page }) => {
                const earlySheets = [];
                let loaded = false;
                page.on('request', request => {
                    const { pathname } = new URL(request.url());
                    if (!loaded && pathname.endsWith('.css')) earlySheets.push(pathname.slice(1));
                });
                page.on('load', () => { loaded = true; });
                await bootApp(page, { writes: 'stubbed' });
                await page.waitForLoadState('load');

                const linked = readStaticStylesheets();
                const unlinked = earlySheets.filter(sheet => !linked.has(sheet));
                expect(unlinked, 'a script asked for these sheets before the load event; load them when their surface opens').toEqual([]);
            });

            test('a shell that the page last showed requests no sheet of its own tab at start-up, while no page shows it', async ({ page }) => {
                // Each shell remembers its tab; these two tabs own a sheet that nothing else at start-up asks for.
                await page.addInitScript(() => {
                    localStorage.setItem('sb-left-tab', 'editor');
                    localStorage.setItem('sb-right-tab', 'extensions');
                });
                const requested = [];
                page.on('request', request => {
                    const { pathname } = new URL(request.url());
                    if (pathname.endsWith('.css')) requested.push(pathname.slice(1));
                });
                await bootApp(page, { writes: 'stubbed' });
                await page.waitForLoadState('load');
                // The start-up preload ran a task after `load`; the page shows no settings surface, so no sheet may follow.
                await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 1500)));

                expect(requested.filter(sheet => /^css\/(sillybunny-prompt-editor|extensions-panel)\.css$/.test(sheet))).toEqual([]);
                await expect(page.locator('#sb-settings-page')).toBeHidden();
            });

            test('Close is a filled circle on the page and on the list of pages', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await openPage(page, 'left:connections');
                const expectCircle = async selector => {
                    const close = page.locator(selector);
                    await expect(close).toBeInViewport({ ratio: 1 });
                    const { width, height, radius, fill } = await close.evaluate(element => {
                        const { width, height } = element.getBoundingClientRect();
                        const style = getComputedStyle(element);
                        return { width, height, radius: parseFloat(style.borderTopLeftRadius), fill: style.backgroundColor };
                    });
                    expect(width).toBeCloseTo(height, 0);
                    expect(radius).toBeGreaterThanOrEqual(width / 2);
                    expect(fill).not.toBe('rgba(0, 0, 0, 0)');
                };
                await expectCircle('#sb-settings-close');
                if (viewport.width <= 768) {
                    await showSettingsSidebar(page);
                    await expectCircle('#sb-settings-sidebar-close');
                }
            });

            test('the search entry of the sidebar draws one focus ring, round the entry and none on its input', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await openPage(page, 'right:interface');
                await showSettingsSidebar(page);
                const toggle = page.locator('#sb-settings-search-toggle');
                await toggle.click();
                await expect(toggle).toHaveAttribute('aria-expanded', 'true');
                const entry = page.locator('#sb-settings-search-row .sb-search-entry');
                const input = entry.locator('input');
                await expect(input).toBeVisible();

                const ringOf = node => node.evaluate(element => {
                    const style = getComputedStyle(element);
                    return { shadow: style.boxShadow, outline: style.outlineStyle };
                });
                // The sidebar puts the focus in the field a moment after it opens, so a focus or a blur before that step is undone by it.
                await expect(input).toBeFocused();
                await expect.poll(async () => (await ringOf(entry)).shadow).toContain('inset');
                expect(await ringOf(input)).toEqual({ shadow: 'none', outline: 'none' });

                await page.keyboard.press('Tab');
                await expect(input).not.toBeFocused();
                await expect.poll(async () => (await ringOf(entry)).shadow).not.toContain('inset');
            });

            test('a row that a search filters out is not displayed', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await openPage(page, 'right:replies');
                await showSettingsSidebar(page);
                const toggle = page.locator('#sb-settings-search-toggle');
                await toggle.click();
                await expect(toggle).toHaveAttribute('aria-expanded', 'true');
                await page.locator('#sb-settings-search-input').fill('smooth streaming');

                const panel = page.locator('[data-sb-panel="replies"]');
                await expect(panel.locator('.sb-settings-row--filtered').first()).toBeAttached();
                const displays = await panel.locator('.sb-settings-row--filtered').evaluateAll(rows => rows.map(row => getComputedStyle(row).display));
                expect(displays.length).toBeGreaterThan(0);
                expect([...new Set(displays)]).toEqual(['none']);
            });

            test('the Miscellaneous group of the Interface page is a column, not display: contents', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await openPage(page, 'right:interface');
                const group = page.locator('[data-sb-panel="interface"] [name="MiscellaneousToggles"]');
                await expect(group).toBeAttached();
                expect(await group.evaluate(node => { const style = getComputedStyle(node); return [style.display, style.flexDirection]; })).toEqual(['flex', 'column']);
            });
            test('the selected tab of the settings sidebar takes the selected hover fill, not the hover fill of the other tabs', async ({ page }) => {
                await bootApp(page, { writes: 'stubbed' });
                await openPage(page, 'right:interface');
                await showSettingsSidebar(page);
                const selected = page.locator('button.sb-settings-tab[aria-selected="true"]');
                const other = page.locator('button.sb-settings-tab[aria-selected="false"]').first();
                await expect(selected).toBeVisible();
                await expect(other).toBeVisible();

                /** What a fill variable resolves to where the tabs are: the computed value of a probe that paints it. */
                const resolveFill = variable => selected.evaluate((tab, name) => {
                    const probe = document.createElement('div');
                    probe.style.background = `var(${name})`;
                    tab.parentElement.append(probe);
                    const fill = getComputedStyle(probe).backgroundColor;
                    probe.remove();
                    return fill;
                }, variable);
                const selectedHoverFill = await resolveFill('--sb-flat-selected-hover-bg');
                const hoverFill = await resolveFill('--sb-flat-hover-bg');
                expect(selectedHoverFill).not.toBe(hoverFill);

                await selected.hover();
                await expect.poll(() => selected.evaluate(tab => getComputedStyle(tab).backgroundColor)).toBe(selectedHoverFill);
                await other.hover();
                await expect.poll(() => other.evaluate(tab => getComputedStyle(tab).backgroundColor)).toBe(hoverFill);
            });
        });
    }
});
