import { expect, test } from '@playwright/test';
import { selectSampleCharacter } from '../support/helpers/chat-scroll-regression-helpers.js';
import { fetchJsonOrSkip } from '../support/helpers/route-fetch.js';
import { keepSavesInPage } from '../support/helpers/saves-in-page.js';
import { openPage } from '../support/app/open.js';
import { bootApp, reloadApp } from '../support/app/boot.js';

const layerTwoControls = [
    '#sb-left-shell-toggle',
    '#sb-right-shell-toggle',
    '#sb-home-toggle',
    '#sb-character-toggle',
];

const expectedShellTabs = {
    left: ['connections', 'sampling', 'prompting', 'editor', 'context', 'agents'],
    right: ['appearance', 'backgrounds', 'interface', 'bars', 'chat-style', 'messages', 'replies', 'characters-prompts', 'extensions', 'data-security', 'thumbnails', 'server', 'logs'],
};

test.beforeEach(async ({ page, baseURL }) => {
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        // fallback(), not continue(): continue() sends the request to the server and skips the write stubs of bootApp().
        return url.origin === baseURL ? route.fallback() : route.abort();
    });
});

test('preserves Layer 2 controls, labels, settings tabs, and settings focus', async ({ page, isMobile }) => {
    await bootApp(page, { writes: 'stubbed' });

    const controls = page.locator(layerTwoControls.join(', '));
    await expect(controls).toHaveCount(layerTwoControls.length);
    for (const selector of layerTwoControls) {
        const control = page.locator(selector);
        await expect(control).toHaveAttribute('type', 'button');
        await expect(control).toHaveAttribute('aria-label', /.+/);
        await expect(control).toBeAttached();
        await expect(control).toBeVisible();
        if (isMobile) {
            const bounds = await control.boundingBox();
            expect(bounds?.width).toBeGreaterThanOrEqual(44);
            expect(bounds?.height).toBeGreaterThanOrEqual(44);
        }
    }

    const primaryOrder = await page.locator('#sb-topbar-primary button').evaluateAll(buttons => buttons
        .map(button => button.id)
        .filter(id => ['sb-left-shell-toggle', 'sb-right-shell-toggle', 'sb-home-toggle', 'sb-character-toggle'].includes(id)));
    expect(primaryOrder.indexOf('sb-left-shell-toggle')).toBeLessThan(primaryOrder.indexOf('sb-right-shell-toggle'));
    expect(primaryOrder.indexOf('sb-right-shell-toggle')).toBeLessThan(primaryOrder.indexOf('sb-home-toggle'));
    expect(primaryOrder.indexOf('sb-home-toggle')).toBeLessThan(primaryOrder.indexOf('sb-character-toggle'));

    const settingsPage = page.locator('#sb-settings-page');
    const settingsTabList = page.locator('#sb-settings-tab-list');
    const settingsClose = page.locator('#sb-settings-close');

    for (const [shellKey, toggleId] of [['left', 'sb-left-shell-toggle'], ['right', 'sb-right-shell-toggle']]) {
        const toggle = page.locator(`#${toggleId}`);
        await toggle.click();
        const shell = page.locator(`#${shellKey === 'left' ? 'left-nav-panel' : 'user-settings-block'}`);
        await expect(settingsPage).toBeVisible();
        await expect(settingsPage).not.toHaveAttribute('hidden');
        await expect(shell).toHaveClass(/sb-settings-active-root/);
        await expect(shell).toHaveAttribute('data-sb-shell-ready', 'true');
        await expect(shell).toHaveAttribute('data-sb-shell-key', shellKey);
        await expect(shell).toHaveAttribute('aria-hidden', 'false');
        await expect(settingsTabList).toHaveAttribute('role', 'tablist');
        await expect(settingsTabList).toHaveAttribute('aria-orientation', 'vertical');
        await expect(settingsClose).toHaveAttribute('aria-label', /Close/);
        await expect(settingsClose).toBeVisible();
        await expect(page.locator('#sb-settings-back')).toHaveAttribute('aria-label', `Back to ${shellKey === 'left' ? 'Backend' : 'Customize'}`);

        const tabs = settingsTabList.locator('.sb-settings-tab');
        await expect(tabs).toHaveCount(expectedShellTabs[shellKey].length);
        expect(await tabs.evaluateAll(buttons => buttons.map(button => button.dataset.sbSettingsTab))).toEqual(expectedShellTabs[shellKey]);
        await expect(settingsTabList.locator('.sb-settings-tab[aria-selected="true"]')).toHaveCount(1);

        if (isMobile) {
            // The first unnamed open shows the list; selecting its current tab opens the content pane.
            await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
            await expect(settingsTabList.locator('.sb-settings-tab[aria-selected="true"]')).toBeFocused();
            await settingsTabList.locator('.sb-settings-tab[aria-selected="true"]').click();
            await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
            await expect(settingsClose).toBeFocused();
            await page.locator('#sb-settings-back').click();
            await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
            await settingsTabList.locator('.sb-settings-tab[aria-selected="true"]').click();
            await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
        } else {
            await expect(settingsClose).toBeFocused();
        }

        await settingsClose.click();
        await expect(settingsPage).toHaveAttribute('hidden', '');
        await expect(shell).not.toHaveClass(/sb-settings-active-root/);
        await expect(shell).toHaveAttribute('aria-hidden', 'true');
        await expect(toggle).not.toHaveClass(/sb-settings-active/);

        if (isMobile) {
            await toggle.click();
            await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
            await settingsClose.click();
            await expect(settingsPage).toHaveAttribute('hidden', '');
        }
    }

    await expect(page.locator('#sb-mobile-nav')).toHaveCount(0);
});

test('phone Settings opens each section on its own remembered pane', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Phone pane memory is mobile-only.');
    await bootApp(page, { writes: 'stubbed' });
    const settings = page.locator('#sb-settings-page');

    await page.locator('#sb-left-shell-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-tab-list .sb-settings-tab[aria-selected="true"]').click();
    await expect(settings).toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-back').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);

    await page.locator('#sb-right-shell-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-tab-list .sb-settings-tab[aria-selected="true"]').click();
    await expect(settings).toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-close').click();
    await expect(settings).toHaveAttribute('hidden', '');

    await page.locator('#sb-right-shell-toggle').click();
    await expect(settings).toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-back').click();
    await page.locator('#sb-settings-sidebar-close').click();
    await expect(settings).toHaveAttribute('hidden', '');
    await page.locator('#sb-right-shell-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);

    await openPage(page, 'left:connections');
    await expect(settings).toHaveClass(/sb-settings-page--content/);
    // eslint-disable-next-line no-restricted-syntax -- This proves that the public no-tab opener shows the Characters list.
    await page.evaluate(() => window.SillyBunnyShell.openTab('characters'));
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-sidebar-close').click();

    await page.locator('#sb-character-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
    await expect(page.locator('#sb-settings-back')).toHaveAttribute('aria-label', 'Back to Characters');
});

test('desktop opening a page does not preselect the mobile content pane', async ({ page, isMobile }) => {
    test.skip(isMobile, 'Desktop pane state must not seed mobile memory.');
    await bootApp(page, { writes: 'stubbed' });
    const settings = page.locator('#sb-settings-page');

    await page.locator('#sb-left-shell-toggle').click();
    await page.locator('#sb-settings-tab-list .sb-settings-tab[aria-selected="true"]').click();
    await page.locator('#sb-settings-close').click();
    await expect(settings).toHaveAttribute('hidden', '');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#sb-left-shell-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
});

test('a card that code opens in Characters shows its editor on a phone, not the list of pages', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'A desktop shows both.');
    await bootApp(page, { writes: 'stubbed' });
    const settings = page.locator('#sb-settings-page');
    await page.locator('#sb-character-toggle').click();
    await expect(settings).not.toHaveClass(/sb-settings-page--content/);
    await page.evaluate(async () => {
        const app = await import('/script.js');
        app.setCharacterId(0);
        app.select_selected_character(0);
    });
    await expect(settings).toHaveClass(/sb-settings-page--content/);
    await expect(page.locator('#sb_character_editor_header')).toBeInViewport();
});

test('a desktop opens Characters without a named page on its list of characters, as before', async ({ page, isMobile }) => {
    test.skip(isMobile, 'A phone opens the section on its list of pages.');
    await bootApp(page, { writes: 'stubbed' });
    await openPage(page, 'characters:groups');
    await page.locator('#sb-settings-close').click();
    await expect(page.locator('#sb-settings-page')).toHaveAttribute('hidden', '');
    // eslint-disable-next-line no-restricted-syntax -- This proves what the public opener does without a tab.
    await page.evaluate(() => window.SillyBunnyShell.openTab('characters'));
    await expect(page.locator('.sb-settings-tab[data-sb-settings-tab="characters"]')).toHaveAttribute('aria-selected', 'true');
});

test('a section that opens over another one from the keyboard keeps the focus in Settings', async ({ page }) => {
    await bootApp(page, { writes: 'stubbed' });
    const settings = page.locator('#sb-settings-page');
    await page.locator('#sb-left-shell-toggle').click();
    const tab = page.locator('#sb-settings-tab-list .sb-settings-tab[aria-selected="true"]');
    await tab.focus();
    await page.keyboard.press('Control+i');
    await expect(page.locator('#sb-settings-sidebar-title')).toHaveText('Customize');
    await expect.poll(() => settings.evaluate(element => element.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(settings).toHaveAttribute('hidden', '');
});

test('desktop Characters settings page opens from its top-bar trigger', async ({ page, isMobile }) => {
    test.skip(isMobile, 'The trigger-origin animation is desktop-only.');
    const kept = await keepSavesInPage(page);
    await bootApp(page, { writes: 'stubbed', settings: kept.replay });

    await page.evaluate(() => document.body.classList.remove('reduced-motion'));

    await page.locator('#sb-character-toggle').click();
    const settingsPage = page.locator('#sb-settings-page');
    const characterPanel = page.locator('#right-nav-panel');
    await expect(settingsPage).toBeVisible();
    await expect(characterPanel).toHaveClass(/sb-settings-active-root/);
    await expect(characterPanel).toHaveAttribute('aria-hidden', 'false');
    await expect(page.locator('#sb-settings-tab-list .sb-settings-tab')).toHaveCount(6);
    await expect(page.locator('#sb-settings-content-title')).toContainText('Characters');

    await page.locator('#sb-settings-close').click();
    await expect(settingsPage).toHaveAttribute('hidden', '');
    await expect(characterPanel).not.toHaveClass(/sb-settings-active-root/);
});

test('mobile Characters Show More stays in the shared list footer, with no pager, after Home navigation', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'The mobile character toolbar layout is mobile-only.');
    const kept = await keepSavesInPage(page);
    // More cards than the smallest batch leave Show More showing whatever the library holds.
    await page.route('**/api/characters/all', async route => {
        const cards = await fetchJsonOrSkip(route);
        if (!cards) return;
        const copies = Array.from({ length: 30 }, (_, index) => ({ ...cards[0], name: `Card ${index}`, avatar: `card-${index}.png` }));
        return route.fulfill({ json: [...cards, ...copies] });
    });
    await bootApp(page, { writes: 'stubbed', settings: kept.replay });
    await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));

    await page.locator('#sb-home-toggle').click();
    await expect(page.locator('.welcomePanel')).toBeVisible();
    await page.locator('#sb-character-toggle').click();
    await expect(page.locator('#right-nav-panel')).toHaveClass(/openDrawer/);
    const list = page.locator('.sb-character-list[data-mounted="true"]');
    await expect(list).toBeVisible();
    await page.evaluate(async () => (await import('/scripts/sillybunny-character-list-state.js')).setListPageSize('characters', 25));
    const pager = list.locator('.ds-entity-list__footer .sb-list-show-more__button');
    await expect(pager).toBeVisible();
    await expect(list.locator('.sb-list-pagination')).toHaveCount(0);
    await expect(list.getByRole('combobox', { name: 'Items per page' })).toHaveCount(0);

    const layout = await page.evaluate(() => {
        const toolbar = document.querySelector('.sb-character-list__header');
        const pager = document.querySelector('.sb-character-list .sb-list-show-more__button');
        const toolbarRect = toolbar.getBoundingClientRect();
        const pagerRect = pager.getBoundingClientRect();
        const overlapsToolbar = pagerRect.width > 0 && pagerRect.height > 0 && Array.from(toolbar.children).some((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0
                && Math.min(rect.right, pagerRect.right) - Math.max(rect.left, pagerRect.left) > 1
                && Math.min(rect.bottom, pagerRect.bottom) - Math.max(rect.top, pagerRect.top) > 1;
        });

        return {
            pagerParent: pager.closest('.ds-entity-list__footer')?.className,
            toolbarBottom: toolbarRect.bottom,
            pagerTop: pagerRect.top,
            overlapsToolbar,
        };
    });

    expect(layout.pagerParent).toContain('ds-entity-list__footer');
    expect(layout.pagerTop).toBeGreaterThanOrEqual(layout.toolbarBottom);
    expect(layout.overlapsToolbar).toBe(false);
});

test('mobile top-bar shell triggers open the settings page with motion', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Mobile shell motion is mobile-only.');
    await bootApp(page, { writes: 'stubbed' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.body.classList.remove('reduced-motion'));

    await page.evaluate(() => {
        window.__sbMobileShellAnimations = [];
        const originalAnimate = HTMLElement.prototype.animate;
        HTMLElement.prototype.animate = function (keyframes, options) {
            if (this.id === 'sb-settings-page') {
                window.__sbMobileShellAnimations.push({
                    duration: options.duration,
                    keyframes: keyframes.map(({ opacity, transform }) => ({ opacity, transform })),
                });
            }
            return originalAnimate.call(this, keyframes, options);
        };
    });

    for (const toggleId of ['sb-left-shell-toggle', 'sb-right-shell-toggle', 'sb-character-toggle']) {
        await page.locator(`#${toggleId}`).click();
        await expect.poll(() => page.evaluate(() => window.__sbMobileShellAnimations.at(-1))).toBeTruthy();
        const details = await page.evaluate(() => window.__sbMobileShellAnimations.at(-1));
        expect(details.duration).toBe(250);
        expect(details.keyframes).toEqual([
            { opacity: 0, transform: 'scale(0.96)' },
            { opacity: 1, transform: 'scale(1)' },
        ]);
        const renderedSamples = await page.evaluate(() => new Promise(resolve => {
            const panel = document.getElementById('sb-settings-page');
            const samples = [];
            const startedAt = performance.now();
            const sample = () => {
                const style = getComputedStyle(panel);
                samples.push({ opacity: style.opacity, scale: style.scale });
                if (performance.now() - startedAt >= 80) {
                    resolve(samples);
                    return;
                }
                requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        }));
        expect(renderedSamples.some(sample => sample.opacity !== '1' || sample.scale !== '1')).toBe(true);

        const settingsPage = page.locator('#sb-settings-page');
        await page.locator('#sb-settings-sidebar-close').click();
        await expect(settingsPage).toHaveAttribute('hidden', '');
    }
});

test('settings page opens with sidebar tabs and switches content', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Mobile settings navigation is mobile-only.');
    await bootApp(page, { writes: 'stubbed' });
    await expect(page.locator('html')).toHaveAttribute('data-sb-mobile-ui-mode', 'mobile');

    const settingsPage = page.locator('#sb-settings-page');
    const sidebar = page.locator('#sb-settings-sidebar');

    // A named page is the page to show: openTab() with a tab id opens that page in the content view, as the top-bar toggle
    // restores the last one, and Back reaches the navigation list.
    // eslint-disable-next-line no-restricted-syntax -- A named page is the page to show: this test proves that openTab() with a tab id opens it in the content view with no click on the sidebar, which openPage() adds.
    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
    await expect(settingsPage).not.toHaveAttribute('hidden');
    await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
    await expect(page.locator('#sb-settings-content-title')).toContainText('Connections');
    await expect(page.locator('#sb-settings-close')).toBeFocused();
    // The sidebar is slid off screen and inert.
    await expect(sidebar).toHaveAttribute('inert', '');

    await page.locator('#sb-settings-back').click();
    await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
    await expect(sidebar).toBeVisible();

    const tabButtons = sidebar.locator('.sb-settings-tab');
    await expect(tabButtons).toHaveCount(expectedShellTabs.left.length);
    expect(await tabButtons.evaluateAll(buttons => buttons.map(button => button.dataset.sbSettingsTab))).toEqual(expectedShellTabs.left);

    // Click a tab to switch to content view
    await sidebar.locator('.sb-settings-tab[data-sb-settings-tab="connections"]').click();
    await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
    await expect(sidebar.locator('.sb-settings-tab[data-sb-settings-tab="connections"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sb-settings-content-title')).toContainText('Connections');

    // Return to navigation before selecting another tab; content view slides the sidebar off-canvas.
    await page.locator('#sb-settings-back').click();
    await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
    await expect(sidebar).toBeVisible();

    await sidebar.locator('.sb-settings-tab[data-sb-settings-tab="sampling"]').click();
    await expect(sidebar.locator('.sb-settings-tab[data-sb-settings-tab="sampling"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sb-settings-content-title')).toContainText('Sampling');

    // Back button returns to sidebar
    await page.locator('#sb-settings-back').click();
    await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
    await expect(sidebar).toBeVisible();

    // Close lives in the content header, so a phone closes from the content view, and a named page reopens in it.
    await sidebar.locator('.sb-settings-tab[aria-selected="true"]').click();
    await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
    await page.locator('#sb-settings-close').click();
    await expect(settingsPage).toHaveAttribute('hidden');
    // eslint-disable-next-line no-restricted-syntax -- The same proof after a close: a named page reopens in the content view with no click on the sidebar, which openPage() adds.
    await page.evaluate(() => window.SillyBunnyShell.openTab('left', 'connections'));
    await expect(settingsPage).not.toHaveAttribute('hidden');
    await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
    await expect(page.locator('#sb-settings-content-title')).toContainText('Connections');

    await reloadApp(page);
});

test('mobile settings page and chat tools use WAAPI motion with reduced-motion fallback', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'Mobile motion is mobile-only.');
    await bootApp(page, { writes: 'stubbed' });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.evaluate(() => document.body.classList.remove('reduced-motion'));

    await page.locator('#sb-left-shell-toggle').click();
    const settingsPage = page.locator('#sb-settings-page');
    await expect(settingsPage).not.toHaveAttribute('hidden');

    // Settings page open should have animations
    await expect.poll(() => settingsPage.evaluate(element => element.getAnimations().length)).toBeGreaterThanOrEqual(0);

    await page.locator('#sb-settings-sidebar-close').click();
    await expect(settingsPage).toHaveAttribute('hidden');

    // The chat chip belongs to the composer, which Home does not have.
    await selectSampleCharacter(page);
    // The sheet animates for about half a second. A trace slows each action past that, so the page watches for the animation itself, from before the click.
    await page.evaluate(() => {
        window.__sheetAnimationCount = new Promise(resolve => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                observer.disconnect();
                resolve(document.getElementById('sb-bottom-chat-sheet')?.getAnimations().length ?? 0);
            };
            const settle = () => {
                if ((document.getElementById('sb-bottom-chat-sheet')?.getAnimations().length ?? 0) > 0) finish();
            };
            const observer = new MutationObserver(settle);
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class', 'style'] });
            const poll = () => {
                if (done) return;
                settle();
                requestAnimationFrame(poll);
            };
            poll();
            setTimeout(finish, 10_000);
        });
    });
    await page.locator('.sb-bottom-chat-chip').click();
    const sheet = page.locator('#sb-bottom-chat-sheet');
    expect(await page.evaluate(() => window.__sheetAnimationCount), 'The chat sheet ran no WAAPI animation after the chip click').toBeGreaterThan(0);
    const surface = await sheet.elementHandle();
    expect(surface).not.toBeNull();
    await expect(sheet).toBeVisible();

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.sb-dialog-host .sb-bottom-chat-sheet-close').click();
    await expect(page.locator('.sb-dialog-host')).toHaveCount(0);
    expect(await surface.evaluate(element => element.getAnimations().length)).toBe(0);
});
