import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke, selectSampleCharacter, waitForAnimationFrames } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

// Mobile shell smoke pack: pins the open/close contracts of the SillyBunny
// mobile shell (settings page, section navigation, character panel) so shell refactors have a net.
// Run with: SILLYBUNNY_TEST_BASE_URL=http://127.0.0.1:<port> npx playwright test mobile-shell-smoke.e2e.js

test.use({ contextOptions: { reducedMotion: 'reduce' } });
// Each case boots the whole app, which can use most of the default 30 s when
// several workers share one server.
test.describe.configure({ timeout: 60_000 });

const IPHONE_USER_AGENT = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const VIEWPORT_SURFACE_SELECTOR = [
    '#sb-settings-page:not([hidden])',
    // On phones only one pane of the settings page is on screen at a time.
    '#sb-settings-page:not([hidden]):not(.sb-settings-page--content) #sb-settings-sidebar',
    '#sb-settings-page.sb-settings-page--content:not([hidden]) #sb-settings-content',
    '#sb-settings-page.sb-settings-page--content:not([hidden]) .sb-settings-active-root',
    '#sb-universal-search.is-open .sb-universal-search-panel',
    '.sb-action-sheet:not([hidden])',
    '.sb-action-popover:not([hidden])',
    '.options-content',
    '#extensionsMenu',
    '.ica--tpanel.is-open',
    'dialog[open]',
    '#shadow_popup #dialogue_popup',
    '.autoComplete-wrap',
    '.ctx-menu',
].join(', ');
const IPAD_USER_AGENT = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// POST endpoints that only read. Any other request that is not a GET is
// answered here, so the pack never writes to the server.
const READ_ONLY_POSTS = new Set([
    '/api/avatars/get',
    '/api/backgrounds/all',
    '/api/backgrounds/folders',
    '/api/characters/all',
    '/api/characters/chats',
    '/api/characters/get',
    '/api/chats/get',
    '/api/chats/recent',
    '/api/groups/all',
    '/api/image-metadata/all',
    '/api/in-chat-agents/groups/list',
    '/api/presets/defaults',
    '/api/sd/comfy/workflows',
    '/api/secrets/read',
    '/api/server-admin/config/chat-completions/get',
    '/api/server-admin/install-type',
    '/api/stats/get',
    '/api/users/me',
]);

// The catch-all below answers first, so it still answers every write; the stubs of bootApp() keep what it lets through.
const SMOKE_BOOT = {
    writes: 'stubbed',
    settings: (settings) => {
        settings.power_user.auto_connect = false;
    },
};

async function interceptWrites(page, baseURL) {
    const origin = new URL(baseURL).origin;
    let settingsVersion = Date.now();

    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(new URL(baseURL).hostname);
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());

        if (url.origin !== origin) {
            return route.abort();
        }

        if (['GET', 'HEAD'].includes(request.method())
            || READ_ONLY_POSTS.has(url.pathname)
            || url.pathname.startsWith('/api/tokenizers/')) {
            return route.fallback();
        }

        // A settings save must return a newer version, or the app shows a save error.
        if (url.pathname === '/api/settings/save') {
            return route.fulfill({ json: { result: 'ok', version: ++settingsVersion } });
        }

        // Provider lists are fetched from the internet by the server.
        return route.fulfill({ json: url.pathname.endsWith('/providers') ? [] : {} });
    });
}

// Startup notices (for example a bundled character that could not be saved)
// are transient and can sit over menus that are being hit tested.
function clearToasts(page) {
    return page.evaluate(() => window.toastr?.remove());
}

function getOverlayStateSnapshot(page) {
    return page.evaluate(() => {
        // Backend, Customize and Characters share one settings page; a section
        // is open when the page is shown and its root is the active one.
        const isSettingsSectionOpen = (rootId) => {
            const settingsPage = document.getElementById('sb-settings-page');
            const root = document.getElementById(rootId);

            return Boolean(settingsPage
                && !settingsPage.hidden
                && root?.classList.contains('sb-settings-active-root')
                && root.getAttribute('aria-hidden') === 'false');
        };
        return {
            leftShellOpen: isSettingsSectionOpen('left-nav-panel'),
            rightShellOpen: isSettingsSectionOpen('user-settings-block'),
            characterPanelOpen: isSettingsSectionOpen('right-nav-panel'),
        };
    });
}

function getSettingsPageFit(page) {
    return page.evaluate(() => {
        const settingsPage = document.getElementById('sb-settings-page');
        const rect = settingsPage.getBoundingClientRect();

        return {
            isOpen: !settingsPage.hidden,
            top: Math.round(rect.top),
            bottom: Math.round(rect.bottom),
            viewportHeight: window.innerHeight,
        };
    });
}

function getComposerViewportFit(page) {
    return page.evaluate(() => {
        const composer = document.getElementById('form_sheld');
        const rect = composer?.getBoundingClientRect();

        if (!rect) {
            return null;
        }

        return {
            top: rect.top,
            bottom: rect.bottom,
            viewportHeight: window.innerHeight,
        };
    });
}

function getDocumentOverflow(page) {
    return page.evaluate(() => {
        const root = document.documentElement;

        return {
            horizontal: root.scrollWidth - root.clientWidth,
            vertical: root.scrollHeight - root.clientHeight,
        };
    });
}

function getIsMobileShellViewport(page) {
    return page.evaluate(() => window.SillyBunnyShell.isMobileViewport());
}

async function expectNoDocumentOverflow(page) {
    await expect.poll(async () => {
        const overflow = await getDocumentOverflow(page);
        const escapedSurfaces = await page.evaluate((selector) => {
            const viewport = window.visualViewport;
            const viewportBounds = {
                left: viewport?.offsetLeft ?? 0,
                top: viewport?.offsetTop ?? 0,
                right: (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth),
                bottom: (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
            };

            return Array.from(document.querySelectorAll(selector)).flatMap((element) => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                if (style.display === 'none'
                    || style.visibility === 'hidden'
                    || style.visibility === 'collapse'
                    || Number(style.opacity) === 0
                    || rect.width <= 1
                    || rect.height <= 1) {
                    return [];
                }

                const escaped = rect.left < viewportBounds.left - 1
                    || rect.top < viewportBounds.top - 1
                    || rect.right > viewportBounds.right + 1
                    || rect.bottom > viewportBounds.bottom + 1;
                return escaped ? [{
                    surface: element.id || element.className || element.tagName,
                    rect: [rect.left, rect.top, rect.right, rect.bottom],
                    viewport: Object.values(viewportBounds),
                }] : [];
            });
        }, VIEWPORT_SURFACE_SELECTOR);
        const violations = [];
        if (overflow.horizontal > 1) violations.push({ documentHorizontalOverflow: overflow.horizontal });
        if (overflow.vertical > 1) violations.push({ documentVerticalOverflow: overflow.vertical });
        violations.push(...escapedSurfaces);
        return JSON.stringify(violations);
    }).toBe('[]');
}

function openLeftShell(page) {
    // eslint-disable-next-line no-restricted-syntax -- A plain open restores the section's saved tab (the content view on phones), which openPage() does not do.
    return page.evaluate(() => window.SillyBunnyShell.openTab('left'));
}

// List/persona navigation APIs reveal mobile content; request the sidebar through its Back control.
async function openSettingsSection(page, shellKey, tabId) {
    await openPage(page, `${shellKey}:${tabId}`);

    const settingsPage = page.locator('#sb-settings-page');
    await expect(settingsPage).not.toHaveAttribute('hidden');
    if (await settingsPage.evaluate(element => element.classList.contains('sb-settings-page--content'))) await showSettingsSidebar(page);
    await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
}

function getSettingsTab(page, tabId) {
    return page.locator(`#sb-settings-tab-list .sb-settings-tab[data-sb-settings-tab="${tabId}"]`);
}

// Taps a sidebar tab the way a user does, which slides in the content view.
async function showSettingsTab(page, tabId) {
    const tab = getSettingsTab(page, tabId);

    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#sb-settings-page')).toHaveClass(/sb-settings-page--content/);
}

async function showSettingsSidebar(page) {
    await page.locator('#sb-settings-back').click();
    await expect(page.locator('#sb-settings-page')).not.toHaveClass(/sb-settings-page--content/);
}

async function closeSettingsPageThroughUi(page) {
    await page.locator('#sb-settings-close').click();
    await expect(page.locator('#sb-settings-page')).toHaveAttribute('hidden', '');
}

async function captureCheckpoint(page, testInfo, name) {
    const screenshotPath = testInfo.outputPath(`${name}.png`);

    await page.screenshot({ path: screenshotPath });
    await testInfo.attach(name, { path: screenshotPath, contentType: 'image/png' });
}

inEngines(() => {
    test.beforeEach(async ({ page, baseURL }) => {
        await interceptWrites(page, baseURL);
    });

    /**
 * What the composer does to a fixed descendant: its container and containment, and where a `position: fixed` box at the top left
 * of the viewport lands inside it. A container or layout containment makes the composer the containing block of its fixed
 * descendants, so a menu sheet would stop sticking to the viewport.
 */
    async function readComposerContainment(page) {
        return page.evaluate(() => {
            const composer = document.getElementById('form_sheld');
            const probe = document.createElement('div');
            probe.style.cssText = 'position: fixed; top: 0; left: 0; width: 8px; height: 8px;';
            composer.append(probe);
            const { top, left } = probe.getBoundingClientRect();
            probe.remove();
            const { containerType, contain } = getComputedStyle(composer);
            return { containerType, contain, top, left };
        });
    }

    test.describe('mobile shell smoke at iPhone 390x844', () => {
        test.use({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            userAgent: IPHONE_USER_AGENT,
        });

        test.beforeEach(async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });
            await clearToasts(page);
            await waitForAnimationFrames(page, 3);
        });

        test('primary chat starts without off-canvas document overflow @smoke', async ({ page }) => {
            const overflow = await getDocumentOverflow(page);
            expect(overflow.horizontal).toBeLessThanOrEqual(1);
            expect(overflow.vertical).toBeLessThanOrEqual(1);
        });

        test('the composer is no container and has no layout containment, so a fixed menu sheet keeps the viewport', async ({ page }) => {
            await expect(page.locator('html')).toHaveAttribute('data-sb-mobile-ui-mode', 'mobile');

            const composer = await readComposerContainment(page);

            expect(composer.containerType).toBe('normal');
            expect(composer.contain).not.toMatch(/layout|strict|content/);
            expect([composer.top, composer.left]).toEqual([0, 0]);
        });

        test('settings page opens without off-canvas document overflow @smoke', async ({ page }, testInfo) => {
            await openLeftShell(page);

            const settingsPage = page.locator('#sb-settings-page');
            await expect(settingsPage).not.toHaveAttribute('hidden');

            await captureCheckpoint(page, testInfo, 'settings-page');

            const overflow = await getDocumentOverflow(page);
            expect(overflow.horizontal).toBeLessThanOrEqual(1);
            expect(overflow.vertical).toBeLessThanOrEqual(1);

            await closeSettingsPageThroughUi(page);

            await expectNoDocumentOverflow(page);
        });

        test('settings page opens in mobile sidebar view', async ({ page }, testInfo) => {
            await expect(page.locator('html')).toHaveAttribute('data-sb-mobile-ui-mode', 'mobile');

            await openSettingsSection(page, 'left', 'sampling');
            const settingsPage = page.locator('#sb-settings-page');
            const sidebar = settingsPage.locator('#sb-settings-sidebar');
            const content = settingsPage.locator('#sb-settings-content');
            const samplingTab = getSettingsTab(page, 'sampling');

            // The named tab is preselected while the sidebar fills the page.
            await expect(samplingTab).toHaveAttribute('aria-selected', 'true');
            await expect(sidebar).toBeInViewport({ ratio: 1 });
            await expect(content).not.toBeInViewport();
            await expectNoDocumentOverflow(page);

            await showSettingsTab(page, 'sampling');
            await expect(settingsPage.locator('#sb-settings-content-title')).toHaveText('Sampling');
            await expect(content).toBeInViewport({ ratio: 1 });
            await expect(sidebar).not.toBeInViewport();

            await captureCheckpoint(page, testInfo, 'settings-content-view');
            await expectNoDocumentOverflow(page);

            // Back returns to the sidebar and hands focus to the selected tab.
            await showSettingsSidebar(page);
            await expect(samplingTab).toBeFocused();
            await expect(sidebar).toBeInViewport({ ratio: 1 });

            await showSettingsTab(page, 'sampling');
            await closeSettingsPageThroughUi(page);

            await expectNoDocumentOverflow(page);
        });

        test('settings Back and Close are at least 44px touch targets at 390 and 360 wide', async ({ page }) => {
            expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true);
            await openLeftShell(page);
            await expect(page.locator('#sb-settings-page')).toHaveClass(/sb-settings-page--content/);

            for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 780 }]) {
                await page.setViewportSize(viewport);

                for (const selector of ['#sb-settings-back', '#sb-settings-close']) {
                    const button = page.locator(selector);
                    await expect(button).toBeInViewport({ ratio: 1 });
                    const box = await button.boundingBox();
                    expect.soft(box.width, `${selector} width at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
                    expect.soft(box.height, `${selector} height at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
                }
            }

            await closeSettingsPageThroughUi(page);
        });

        test('chat chip sheet opens, closes on Escape, and stays inside the viewport', async ({ page }, testInfo) => {
            await selectSampleCharacter(page);
            const chip = page.locator('#sb-bottom-chat-bar .sb-bottom-chat-chip');
            await expect(chip).toBeVisible();
            await chip.click();
            const sheet = page.locator('#sb-bottom-chat-sheet');
            await expect(sheet).toBeVisible();
            await expect(chip).toHaveAttribute('aria-expanded', 'true');
            await expect(sheet.locator('#sb-bottom-chat-select')).toBeAttached();
            await captureCheckpoint(page, testInfo, 'chat-sheet-open');
            await expectNoDocumentOverflow(page);
            await page.keyboard.press('Escape');
            await expect(sheet).toBeHidden();
            await expect(chip).toHaveAttribute('aria-expanded', 'false');
            await expect(chip).toBeFocused();
        });

        test('opening each overlay closes competing mobile surfaces @smoke', async ({ page }) => {
            await openLeftShell(page);

            await expect.poll(() => getOverlayStateSnapshot(page)).toEqual({
                leftShellOpen: true,
                rightShellOpen: false,
                characterPanelOpen: false,
            });

            // toggleCharacterPanel opens Characters in the settings page and
            // closes the competing mobile surfaces first.
            await page.evaluate(() => window.SillyBunnyShell.openCharacters());

            await expect.poll(() => getOverlayStateSnapshot(page)).toEqual({
                leftShellOpen: false,
                rightShellOpen: false,
                characterPanelOpen: true,
            });

            // Switching sections leaves exactly one active root.
            // eslint-disable-next-line no-restricted-syntax -- With no tab the shell shows the page that was last shown, which openPage() does not name.
            await page.evaluate(() => window.SillyBunnyShell.openTab('right'));

            await expect.poll(() => getOverlayStateSnapshot(page)).toEqual({
                leftShellOpen: false,
                rightShellOpen: true,
                characterPanelOpen: false,
            });

            await expectNoDocumentOverflow(page);
        });

        test('every primary chat surface stays inside the document viewport', async ({ page }) => {
            test.setTimeout(120_000);
            await selectSampleCharacter(page);

            const detachedAutocompleteErrors = [];
            page.on('pageerror', error => {
                if (error.message.includes('Cannot read properties of null (reading \'getBoundingClientRect\')')) {
                    detachedAutocompleteErrors.push(error.message);
                }
            });
            const checkpoint = async (label) => {
                await test.step(label, async () => {
                    await waitForAnimationFrames(page, 2);
                    await expectNoDocumentOverflow(page);
                });
            };
            const settingsPage = page.locator('#sb-settings-page');
            const visitSection = async (name, shellKey, tabIds) => {
                await openSettingsSection(page, shellKey, tabIds[0]);
                await checkpoint(`${name} · sidebar`);
                for (const tabId of tabIds) {
                    await showSettingsTab(page, tabId);
                    await checkpoint(`${name} · ${tabId}`);
                    await showSettingsSidebar(page);
                }
            };

            await visitSection('Backend', 'left', ['connections', 'sampling', 'prompting', 'editor', 'context', 'agents']);
            await showSettingsTab(page, 'agents');
            await page.getByRole('button', { name: 'Agents Menu', exact: true }).click();
            await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
            const textareaFullscreenToggle = page.locator('#left-nav-panel .ds-row-textarea:has(#ica--helperPrefillMessages) .editor_maximize');
            await expect(textareaFullscreenToggle).toBeVisible();
            await textareaFullscreenToggle.click();
            await expect(page.locator('dialog.popup[open] textarea.maximized_textarea')).toBeVisible();
            await checkpoint('Agents textarea · fullscreen');
            await page.keyboard.press('Escape');
            await expect(page.locator('textarea.maximized_textarea')).toHaveCount(0);
            await checkpoint('Agents textarea · restored');
            await closeSettingsPageThroughUi(page);
            await checkpoint('Backend · closed');

            await visitSection('Customize', 'right', ['appearance', 'backgrounds', 'interface', 'bars', 'chat-style', 'messages', 'replies', 'characters-prompts', 'extensions', 'data-security', 'thumbnails', 'server', 'logs']);
            await page.keyboard.press('Escape');
            await expect(settingsPage).toHaveAttribute('hidden', '');
            await checkpoint('Customize · closed');

            await visitSection('Characters', 'characters', ['characters', 'groups', 'editor', 'world-info', 'persona', 'import']);
            await page.evaluate(() => window.SillyBunnyShell.closeCharacters());
            await expect(settingsPage).toHaveAttribute('hidden', '');
            await checkpoint('Characters · closed');
            await page.evaluate(async () => {
                const { AutoComplete } = await import('/scripts/autocomplete/AutoComplete.js');
                const detachedTextarea = document.createElement('textarea');
                document.body.append(detachedTextarea);
                new AutoComplete(detachedTextarea, () => false, async () => null, true);
                detachedTextarea.remove();
                window.dispatchEvent(new Event('resize'));
                await new Promise(resolve => setTimeout(resolve, 30));
            });
            expect(detachedAutocompleteErrors).toEqual([]);

            await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
            await checkpoint('Global search · open');
            await page.keyboard.press('Escape');
            await expect(page.locator('#sb-universal-search')).not.toHaveClass(/\bis-open\b/);
            await checkpoint('Global search · closed');
            await expect(settingsPage).toHaveAttribute('hidden', '');

            await page.evaluate(() => document.getElementById('sb-persona-bubble')?.click());
            await expect(page.locator('.sb-switcher')).toBeVisible();
            await checkpoint('Quick Switcher · open');
            await page.evaluate(() => document.getElementById('sb-persona-bubble')?.click());
            await expect(page.locator('.sb-switcher')).toHaveCount(0);
            await checkpoint('Quick Switcher · closed');

            for (const buttonId of ['options_button', 'extensionsMenuButton']) {
                await page.evaluate(id => document.getElementById(id)?.click(), buttonId);
                await checkpoint(`${buttonId} · open`);
                await page.evaluate(id => document.getElementById(id)?.click(), buttonId);
                await checkpoint(`${buttonId} · closed`);
            }

            const contextMenuBounds = await page.evaluate(async () => {
                const { ContextMenu } = await import('/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js');
                const childQuickReply = {
                    icon: '',
                    showLabel: true,
                    label: 'A long contextual quick reply that must remain reachable',
                    title: '',
                    message: '',
                    contextList: [],
                    isHidden: false,
                };
                const set = {
                    name: 'Context actions',
                    qrList: [childQuickReply],
                    execute() {},
                };
                const menu = new ContextMenu({
                    icon: '',
                    showLabel: true,
                    label: 'Root',
                    title: '',
                    message: '',
                    contextList: [{ set, isChained: false }],
                });

                menu.show({ clientX: window.innerWidth - 1, clientY: window.innerHeight / 2 });
                await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
                const rect = menu.menu.getBoundingClientRect();
                const bounds = {
                    left: rect.left,
                    top: rect.top,
                    right: rect.right,
                    bottom: rect.bottom,
                    viewportWidth: window.innerWidth,
                    viewportHeight: window.innerHeight,
                };
                menu.hide();
                return bounds;
            });
            expect(contextMenuBounds.left).toBeGreaterThanOrEqual(4);
            expect(contextMenuBounds.top).toBeGreaterThanOrEqual(4);
            expect(contextMenuBounds.right).toBeLessThanOrEqual(contextMenuBounds.viewportWidth - 4);
            expect(contextMenuBounds.bottom).toBeLessThanOrEqual(contextMenuBounds.viewportHeight - 4);
            await checkpoint('Quick Reply context menu · closed');

            const composer = page.locator('#send_textarea');
            const autocomplete = page.locator('.autoComplete-wrap');
            const originalComposerValue = await composer.inputValue();
            try {
                await composer.fill('');
                await composer.pressSequentially('/');
                await expect(autocomplete).toBeVisible();
                const autocompleteBounds = await autocomplete.boundingBox();
                expect(autocompleteBounds).not.toBeNull();
                expect(autocompleteBounds.x).toBeGreaterThanOrEqual(-1);
                expect(autocompleteBounds.y).toBeGreaterThanOrEqual(-1);
                expect(autocompleteBounds.x + autocompleteBounds.width).toBeLessThanOrEqual(391);
                expect(autocompleteBounds.y + autocompleteBounds.height).toBeLessThanOrEqual(845);
                await checkpoint('Composer autocomplete · open');
            } finally {
                await composer.fill(originalComposerValue);
            }
            await expect(autocomplete).toBeHidden();
            await checkpoint('Composer autocomplete · closed');

            const companionHandleStorageKey = 'ica--tracker-panel-handle-top-v2';
            const storedCompanionHandlePosition = await page.evaluate(key => localStorage.getItem(key), companionHandleStorageKey);
            try {
                for (const edge of ['right', 'left', 'top', 'bottom']) {
                    await page.evaluate(async ({ key, panelEdge }) => {
                        localStorage.setItem(key, JSON.stringify({ edge: panelEdge, fraction: 0.5 }));
                        const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
                        panel.openCompanionPanel();
                    }, { key: companionHandleStorageKey, panelEdge: edge });
                    await checkpoint(`Companion panel · ${edge} · open`);
                    await page.evaluate(async () => {
                        const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
                        panel.closeCompanionPanel();
                    });
                    await checkpoint(`Companion panel · ${edge} · closed`);
                }
            } finally {
                await page.evaluate(async ({ key, storedValue }) => {
                    const panel = await import('/scripts/extensions/in-chat-agents/companion/companion-panel.js');
                    panel.closeCompanionPanel();
                    if (storedValue === null) {
                        localStorage.removeItem(key);
                    } else {
                        localStorage.setItem(key, storedValue);
                    }
                }, { key: companionHandleStorageKey, storedValue: storedCompanionHandlePosition });
            }

            await page.evaluate(async () => {
                const { Popup, POPUP_TYPE } = await import('/scripts/popup.js');
                const popup = new Popup('<p>Viewport containment regression</p>', POPUP_TYPE.CONFIRM);
                window.__viewportContainmentPopup = popup;
                void popup.show();
            });
            await checkpoint('Generic popup · open');
            await page.evaluate(async () => {
                await window.__viewportContainmentPopup?.completeCancelled();
                delete window.__viewportContainmentPopup;
            });
            await checkpoint('Generic popup · closed');

            await page.evaluate(async () => {
                const { callPopup } = await import('/script.js');
                window.__viewportContainmentLegacyPopup = callPopup('<p>Legacy viewport containment regression</p>', 'confirm');
            });
            await expect(page.locator('#shadow_popup')).toBeVisible();
            const legacyPopupBounds = await page.locator('#dialogue_popup').boundingBox();
            expect(legacyPopupBounds).not.toBeNull();
            expect(legacyPopupBounds.x).toBeGreaterThanOrEqual(-1);
            expect(legacyPopupBounds.y).toBeGreaterThanOrEqual(-1);
            expect(legacyPopupBounds.x + legacyPopupBounds.width).toBeLessThanOrEqual(391);
            expect(legacyPopupBounds.y + legacyPopupBounds.height).toBeLessThanOrEqual(845);
            await checkpoint('Legacy popup · open');
            await page.locator('#dialogue_popup_cancel').click();
            await page.evaluate(async () => {
                await window.__viewportContainmentLegacyPopup;
                delete window.__viewportContainmentLegacyPopup;
            });
            await checkpoint('Legacy popup · closed');
        });

        // Firefox clamps a drag that ends below the bottom edge of the viewport: the sheet stops following the pointer and no
        // pointerup arrives, so the swipe down never closes it. Chromium and WebKit deliver both.
        test('the legacy popup is a bottom sheet with the affirmative action above Cancel, and a swipe down closes it', { tag: '@no-firefox' }, async ({ page }) => {
            const open = () => page.evaluate(async () => {
                const { callPopup } = await import('/script.js');
                window.__legacySheetResult = callPopup('<h3>Delete this chat?</h3><p>Legacy sheet.</p>', 'confirm');
            });
            const popup = page.locator('#dialogue_popup');
            await open();
            await expect(popup).toBeVisible();

            const sheet = await popup.boundingBox();
            expect(sheet.x).toBeLessThanOrEqual(1);
            expect(sheet.width).toBeGreaterThanOrEqual(389);
            expect(sheet.y + sheet.height).toBeGreaterThanOrEqual(843);
            const ok = await page.locator('#dialogue_popup_ok').boundingBox();
            const cancel = await page.locator('#dialogue_popup_cancel').boundingBox();
            expect(ok.y + ok.height).toBeLessThanOrEqual(cancel.y);
            for (const box of [ok, cancel]) expect(box.height).toBeGreaterThanOrEqual(32);
            // Both labels sit in the middle of their buttons: Cancel once had an inline display that put its label at the top.
            const labelOffsets = await page.locator('#dialogue_popup_controls > .menu_button').evaluateAll(buttons => buttons.map(button => {
                const range = document.createRange();
                range.selectNodeContents(button);
                const label = range.getBoundingClientRect();
                const box = button.getBoundingClientRect();
                return Math.abs((label.top + label.bottom) / 2 - (box.top + box.bottom) / 2);
            }));
            for (const offset of labelOffsets) expect(offset).toBeLessThanOrEqual(2);

            const handle = await popup.locator(':scope > .sb-dialog__handle').boundingBox();
            const x = handle.x + handle.width / 2;
            await page.mouse.move(x, handle.y + handle.height / 2);
            await page.mouse.down();
            await page.mouse.move(x, handle.y + 260, { steps: 8 });
            await page.mouse.up();
            await expect(page.locator('#shadow_popup')).toBeHidden();
            expect(await page.evaluate(() => window.__legacySheetResult)).toBe(false);
            expect(await popup.evaluate(node => node.style.transform)).toBe('');

            await open();
            await expect(popup).toBeVisible();
            const reopened = await popup.boundingBox();
            expect(reopened.y + reopened.height).toBeGreaterThanOrEqual(843);
            await page.locator('#dialogue_popup_cancel').click();
            await expect(page.locator('#shadow_popup')).toBeHidden();
        });

        test('nested Quick Reply menus stay reachable through viewport changes', async ({ page }) => {
            await page.evaluate(async () => {
                const { ContextMenu } = await import('/scripts/extensions/quick-reply/src/ui/ctx/ContextMenu.js');
                const leafQuickReply = {
                    icon: '',
                    showLabel: true,
                    label: 'Unbroken_nested_action_'.repeat(24),
                    title: '',
                    message: '',
                    contextList: [],
                    isHidden: false,
                };
                const nestedSet = {
                    name: 'Nested actions',
                    qrList: [leafQuickReply],
                    execute() {},
                };
                const parentQuickReply = {
                    icon: '',
                    showLabel: true,
                    label: 'Nested actions',
                    title: '',
                    message: '',
                    contextList: [{ set: nestedSet, isChained: false }],
                    isHidden: false,
                };
                const fillerQuickReplies = Array.from({ length: 30 }, (_, index) => ({
                    icon: '',
                    showLabel: true,
                    label: `Filler action ${index + 1}`,
                    title: '',
                    message: '',
                    contextList: [],
                    isHidden: false,
                }));
                const rootSet = {
                    name: 'Root actions',
                    qrList: [parentQuickReply, ...fillerQuickReplies],
                    execute() {},
                };
                const menu = new ContextMenu({
                    icon: '',
                    showLabel: true,
                    label: 'Root',
                    title: '',
                    message: '',
                    contextList: [{ set: rootSet, isChained: false }],
                });

                menu.show({ clientX: window.innerWidth - 1, clientY: window.innerHeight - 1 });
                window.__viewportContainmentContextMenu = menu;
            });

            const parentItem = page.locator('.ctx-menu:not(.ctx-sub-menu) > .ctx-has-children').first();
            await parentItem.locator('.ctx-expander').evaluate(element => element.click());
            await expect(page.locator('.ctx-sub-menu')).toBeVisible();

            const expectMenusContained = async () => {
                await clearToasts(page);
                await waitForAnimationFrames(page, 2);
                const bounds = await page.locator('.ctx-menu').evaluateAll(menus => menus.map(menu => {
                    const rect = menu.getBoundingClientRect();
                    const hitTarget = document.elementFromPoint(
                        Math.min(window.innerWidth - 1, Math.max(0, rect.left + (rect.width / 2))),
                        Math.min(window.innerHeight - 1, Math.max(0, rect.top + (rect.height / 2))),
                    );
                    return {
                        className: menu.className,
                        style: menu.getAttribute('style'),
                        left: rect.left,
                        top: rect.top,
                        right: rect.right,
                        bottom: rect.bottom,
                        viewportWidth: window.innerWidth,
                        viewportHeight: window.innerHeight,
                        visualViewportWidth: window.visualViewport?.width ?? null,
                        hitTestVisible: menu.classList.contains('ctx-sub-menu')
                            ? Boolean(hitTarget && menu.contains(hitTarget))
                            : Boolean(hitTarget?.closest('.ctx-menu')),
                    };
                }));

                expect(bounds.length).toBeGreaterThan(1);
                for (const rect of bounds) {
                    const diagnostic = JSON.stringify(rect);
                    expect(rect.left, diagnostic).toBeGreaterThanOrEqual(4);
                    expect(rect.top, diagnostic).toBeGreaterThanOrEqual(4);
                    expect(rect.right, diagnostic).toBeLessThanOrEqual(rect.viewportWidth - 4);
                    expect(rect.bottom, diagnostic).toBeLessThanOrEqual(rect.viewportHeight - 4);
                    expect(rect.hitTestVisible, diagnostic).toBe(true);
                }
                await expectNoDocumentOverflow(page);
            };

            try {
                await test.step('initial tall menu and nested submenu', async () => {
                    await expectMenusContained();
                    await page.locator('.ctx-sub-menu .ctx-item').first().hover();
                    await expect(page.locator('.ctx-sub-menu')).toBeVisible();
                });
                await test.step('visual viewport scroll repositions open menus', async () => {
                    const submenuPlacementCount = await page.evaluate(() => {
                        const rootMenu = window.__viewportContainmentContextMenu;
                        const subMenu = rootMenu.itemList.find(item => item.subMenu)?.subMenu;
                        const originalPlace = subMenu.place.bind(subMenu);
                        let placementCount = 0;
                        subMenu.place = () => {
                            placementCount += 1;
                            return originalPlace();
                        };
                        document.querySelector('.ctx-menu:not(.ctx-sub-menu)').style.left = '2000px';
                        window.visualViewport?.dispatchEvent(new window.Event('scroll'));
                        return placementCount;
                    });
                    expect(submenuPlacementCount).toBeGreaterThan(0);
                    await expectMenusContained();
                });
                await test.step('resize viewport', () => page.setViewportSize({ width: 320, height: 568 }));
                await test.step('keep nested submenu open', async () => {
                    await expect(page.locator('.ctx-sub-menu')).toBeVisible();
                });
                await test.step('assert resized menu containment', () => expectMenusContained());
            } finally {
                await page.evaluate(() => {
                    window.__viewportContainmentContextMenu?.hide();
                    delete window.__viewportContainmentContextMenu;
                });
            }
            await expect(page.locator('.ctx-menu')).toHaveCount(0);
        });

        test('keyboard-style viewport shrink re-syncs settings page bounds and recovers', async ({ page }) => {
            await openLeftShell(page);

            // The page sits below the top bar and takes its height from the shell
            // viewport, so its bottom edge must follow a viewport shrink (standing
            // in for the on-screen keyboard) and come back on restore.
            const expectPageFit = (viewportHeight) => expect.poll(async () => {
                const fit = await getSettingsPageFit(page);

                return fit.isOpen && fit.top > 0 && Math.abs(fit.bottom - viewportHeight) <= 2;
            }).toBe(true);

            await expectPageFit(844);

            await page.setViewportSize({ width: 390, height: 500 });

            await expectPageFit(500);
            await expect(page.locator('#sb-settings-close')).toBeInViewport({ ratio: 1 });
            await expectNoDocumentOverflow(page);

            await page.setViewportSize({ width: 390, height: 844 });

            await expectPageFit(844);

            await closeSettingsPageThroughUi(page);
            await expect(page.locator('html')).not.toHaveAttribute('data-sb-settings-open');

            await expectNoDocumentOverflow(page);
        });

        test('composer stays on screen through keyboard-style viewport shrink @smoke', async ({ page }, testInfo) => {
            await selectSampleCharacter(page);
            await page.setViewportSize({ width: 390, height: 500 });

            await expect.poll(async () => {
                const fit = await getComposerViewportFit(page);

                return fit !== null && fit.bottom <= fit.viewportHeight + 1;
            }).toBe(true);

            await expect(page.locator('#send_textarea')).toBeVisible();

            await captureCheckpoint(page, testInfo, 'composer-short-viewport');

            await page.setViewportSize({ width: 390, height: 844 });

            await expect.poll(async () => {
                const fit = await getComposerViewportFit(page);

                return fit !== null && fit.bottom <= fit.viewportHeight + 1;
            }).toBe(true);

            await expectNoDocumentOverflow(page);
        });
    });

    test.describe('mobile shell smoke at narrow 320x568', () => {
        test.use({
            viewport: { width: 320, height: 568 },
            isMobile: true,
            hasTouch: true,
            userAgent: IPHONE_USER_AGENT,
        });

        test('composer fits and the send target keeps its current floor', async ({ page }) => {
            await openQuietChatForSmoke(page, SMOKE_BOOT);

            // Compact mode and connection state come from the linked user profile;
            // normalize both so this measures the stylesheet contract, not the
            // profile. The displayNone class on #send_but is only a connection
            // visibility gate (RossAscends-mods.js), not a sizing rule.
            await page.evaluate(() => {
                document.documentElement.setAttribute('data-sb-compact-mode', 'false');
                document.getElementById('send_but')?.classList.remove('displayNone');
            });
            await waitForAnimationFrames(page, 2);

            const sendButtonBox = await page.locator('#send_but').boundingBox();

            // Ratchet floor: --sb-composer-action-size takes the touch target
            // floor (--sb-density-floor) on a coarse pointer, so the send target
            // measures 44px here. This only guards against shrinking below 24px.
            expect(sendButtonBox).not.toBeNull();
            expect(Math.min(sendButtonBox.width, sendButtonBox.height)).toBeGreaterThanOrEqual(24);

            const composerBox = await page.locator('#form_sheld').boundingBox();

            expect(composerBox).not.toBeNull();
            expect(composerBox.x).toBeGreaterThanOrEqual(-1);
            expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(321);

            await expectNoDocumentOverflow(page);
        });
    });

    test.describe('mobile shell smoke at tablet 768x1024', () => {
        test.use({
            viewport: { width: 768, height: 1024 },
            isMobile: true,
            hasTouch: true,
            userAgent: IPAD_USER_AGENT,
        });

        test('mobile shell stays active at the 768px boundary', async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });

            await expect.poll(() => getIsMobileShellViewport(page)).toBe(true);

            // The phone layout applies: one pane at a time, the saved tab in the
            // content view, and a back button to the sidebar.
            await openLeftShell(page);

            const settingsPage = page.locator('#sb-settings-page');
            await expect(settingsPage).not.toHaveAttribute('hidden');
            await expect(settingsPage).toHaveClass(/sb-settings-page--content/);
            await expect(page.locator('#sb-settings-back')).toBeVisible();
            await expect(page.locator('#sb-settings-content')).toBeInViewport({ ratio: 1 });
            await expect(page.locator('#sb-settings-sidebar')).not.toBeInViewport();

            // Opening another surface closes the settings page.
            await page.evaluate(() => window.SillyBunnyShell.openCharacters());

            await expect.poll(() => getOverlayStateSnapshot(page)).toMatchObject({
                characterPanelOpen: true,
                leftShellOpen: false,
            });

            await expectNoDocumentOverflow(page);
        });
    });

    test.describe('compact desktop smoke at 820x1180', () => {
        test.use({
            viewport: { width: 820, height: 1180 },
            isMobile: true,
            hasTouch: true,
            userAgent: IPAD_USER_AGENT,
        });

        test('the composer is the container of its own bar outside the mobile layout, which is the condition that the phone layout leaves out', async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });
            await expect(page.locator('html')).not.toHaveAttribute('data-sb-mobile-ui-mode', 'mobile');

            const composer = await readComposerContainment(page);

            expect(composer.containerType).toBe('inline-size');
        });

        test('mobile chrome stays dormant in the 769-1000px band', async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });

            await expect.poll(() => getIsMobileShellViewport(page)).toBe(false);

            // The settings page opens in its desktop layout: sidebar and content
            // side by side, no content-view switch and no back button.
            await openLeftShell(page);

            const settingsPage = page.locator('#sb-settings-page');
            await expect(settingsPage).not.toHaveAttribute('hidden');
            await expect(settingsPage).not.toHaveClass(/sb-settings-page--content/);
            await expect(page.locator('#sb-settings-back')).toBeHidden();
            await expect(page.locator('#sb-settings-sidebar')).toBeInViewport({ ratio: 1 });
            await expect(page.locator('#sb-settings-content')).toBeInViewport({ ratio: 1 });

            await expectNoDocumentOverflow(page);
        });
    });

    test.describe('desktop MovingUI containment at 1264x800', () => {
        test.use({ viewport: { width: 1264, height: 800 } });

        test('MovingUI cannot drag or resize registered side panels', async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });
            const original = await page.evaluate(async () => {
                const powerUserModule = await import('/scripts/power-user.js');
                await window.SillyBunnySidePanels.openSidePanel('floatingPrompt');
                const panel = document.querySelector('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"]');
                const source = document.getElementById('floatingPrompt');
                const snapshot = {
                    movingUI: powerUserModule.power_user.movingUI,
                    movingUIState: powerUserModule.power_user.movingUIState,
                    hadMovingUIClass: document.body.classList.contains('movingUI'),
                    rect: panel.getBoundingClientRect().toJSON(),
                };

                powerUserModule.power_user.movingUI = true;
                powerUserModule.power_user.movingUIState = {};
                document.body.classList.add('movingUI');
                const { initMovingUI } = await import('/scripts/RossAscends-mods.js');
                await initMovingUI();
                window.qaMovingUIPanel = panel;
                window.qaMovingUISource = source;
                return snapshot;
            });

            try {
                const title = page.locator('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"] .sb-side-panel__title');
                const box = await title.boundingBox();
                expect(box).not.toBeNull();
                await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
                await page.mouse.down();
                await page.mouse.move(box.x + box.width / 2 + 300, box.y + box.height / 2 + 150, { steps: 3 });
                await page.mouse.up();

                const current = await page.evaluate(async () => {
                    const module = await import('/scripts/power-user.js');
                    return {
                        rect: window.qaMovingUIPanel.getBoundingClientRect().toJSON(),
                        dragged: window.qaMovingUISource.hasAttribute('data-dragged'),
                        resize: getComputedStyle(window.qaMovingUISource).resize,
                        state: module.power_user.movingUIState,
                    };
                });
                expect(current.rect.left).toBe(original.rect.left);
                expect(current.rect.top).toBe(original.rect.top);
                expect(current.dragged).toBe(false);
                expect(current.resize).toBe('none');
                expect(current.state).toEqual({});
            } finally {
                await page.evaluate(async (snapshot) => {
                    const module = await import('/scripts/power-user.js');
                    module.power_user.movingUI = snapshot.movingUI;
                    module.power_user.movingUIState = snapshot.movingUIState;
                    document.body.classList.toggle('movingUI', snapshot.hadMovingUIClass);
                    window.SillyBunnySidePanels.closeSidePanel('floatingPrompt', { restoreFocus: false });
                }, original);
            }
        });

        test('contains corrupt persisted panel geometry before it can enlarge the document', async ({ page }) => {
            await openQuietChatForSmoke(page, { ...SMOKE_BOOT, selectCharacter: false });
            await openPage(page, 'left:prompting');
            await waitForAnimationFrames(page, 2);

            const snapshot = await page.evaluate(async () => {
                const module = await import('/scripts/power-user.js');
                const leftPanel = document.getElementById('left-nav-panel');
                const rightPanel = document.getElementById('right-nav-panel');
                const warning = document.getElementById('movingUIOffscreenWarning');
                const original = {
                    movingUI: module.power_user.movingUI,
                    movingUIState: module.power_user.movingUIState,
                    leftStyle: leftPanel.style.cssText,
                    rightStyle: rightPanel.style.cssText,
                    warningClass: warning?.className ?? '',
                };

                try {
                    module.power_user.movingUI = true;
                    module.power_user.movingUIState = {
                        'nav-panel-shared-size': {
                            position: 'fixed',
                            width: 600,
                            height: 500,
                            left: 1800,
                            top: 100,
                            right: -1136,
                            bottom: 200,
                        },
                    };

                    module.loadMovingUIState();
                    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

                    const rect = leftPanel.getBoundingClientRect();
                    return {
                        viewportWidth: window.innerWidth,
                        rootScrollWidth: document.documentElement.scrollWidth,
                        rect: {
                            left: rect.left,
                            right: rect.right,
                            width: rect.width,
                        },
                        state: { ...module.power_user.movingUIState['nav-panel-shared-size'] },
                        warningVisible: !warning?.classList.contains('displayNone'),
                    };
                } finally {
                    module.power_user.movingUI = original.movingUI;
                    module.power_user.movingUIState = original.movingUIState;
                    leftPanel.style.cssText = original.leftStyle;
                    rightPanel.style.cssText = original.rightStyle;
                    if (warning) {
                        warning.className = original.warningClass;
                    }
                    document.getElementById('sb-settings-close')?.click();
                }
            });

            expect(snapshot.rootScrollWidth).toBe(snapshot.viewportWidth);
            expect(snapshot.rect.left).toBeGreaterThanOrEqual(-1);
            expect(snapshot.rect.right).toBeLessThanOrEqual(snapshot.viewportWidth + 1);
            expect(snapshot.state.left).toBeGreaterThanOrEqual(0);
            expect(snapshot.state.left + snapshot.state.width).toBe(snapshot.viewportWidth);
            expect(snapshot.state.right).toBe(0);
            expect(snapshot.warningVisible).toBe(false);
            await expectNoDocumentOverflow(page);
        });
    });

    test.describe('desktop Escape at 1264x800', () => {
        test.use({ viewport: { width: 1264, height: 800 } });

        test('Escape closes one surface at a time, including floating portraits', async ({ page }) => {
            await openQuietChatForSmoke(page, SMOKE_BOOT);
            await clearToasts(page);
            const settingsPage = page.locator('#sb-settings-page');
            const search = page.locator('#sb-universal-search');
            const chatSidebar = page.locator('.sb-side-panel[data-sb-side-panel-id="sb-chat-sidebar"]');

            // Recent Chats is built the first time it opens, and only a chat can open it, so a chat is open here and the panel
            // is opened and closed once before the presses, as a user does it. It then stays in the page, closed.
            await page.evaluate(() => window.SillyBunnyShell.toggleChatSidebar());
            await expect(chatSidebar).toBeVisible();
            await page.evaluate(() => window.SillyBunnySidePanels.closeSidePanel('sb-chat-sidebar', { restoreFocus: false }));
            await expect(chatSidebar).toBeHidden();

            // Leaving Characters on World Info keeps #WorldInfo laid out in the closed page.
            await openPage(page, 'characters:world-info');
            await expect(settingsPage).not.toHaveAttribute('hidden');

            // Built the way the app builds a zoomed portrait: a draggable appended to the body.
            await page.evaluate(() => {
                const $ = window.jQuery;
                const portrait = $($('#zoomed_avatar_template').html());
                portrait.attr({ id: 'zoomFor_smoke', forChar: 'smoke' }).addClass('draggable');
                $('body').append(portrait);
                portrait.css('display', 'flex');
            });
            const portrait = page.locator('#zoomFor_smoke');

            // The open page hides the portrait, so Escape from outside the page leaves it alone.
            await page.evaluate(() => document.activeElement?.blur());
            await page.keyboard.press('Escape');
            await expect(portrait).toBeAttached();

            const authorsNote = page.locator('.sb-side-panel[data-sb-side-panel-id="floatingPrompt"]');
            await page.evaluate(() => window.SillyBunnySidePanels.openSidePanel('floatingPrompt'));
            await page.locator('#sb-settings-close').focus();
            await page.keyboard.press('Escape');
            await expect(settingsPage).toHaveAttribute('hidden', '');
            await expect(authorsNote).toBeVisible();
            await page.evaluate(() => window.SillyBunnySidePanels.closeSidePanel('floatingPrompt', { restoreFocus: false }));

            expect(await page.evaluate(() => window.jQuery('#WorldInfo').is(':visible'))).toBe(true);
            await expect(portrait).toBeVisible();
            await expect(chatSidebar).toBeAttached();
            await expect(chatSidebar).toBeHidden();

            // Global search marks its Escape as used, so that press leaves the portrait open.
            await page.evaluate(() => window.SillyBunnyShell.openGlobalSearch());
            await expect(search).toHaveClass(/\bis-open\b/);
            await page.keyboard.press('Escape');
            await expect(search).not.toHaveClass(/\bis-open\b/);
            await expect(portrait).toBeVisible();

            await page.keyboard.press('Escape');

            await expect(portrait).toHaveCount(0);
            await expect(chatSidebar).toBeAttached();
            await expect(settingsPage).toHaveAttribute('hidden', '');
        });
    });
});
