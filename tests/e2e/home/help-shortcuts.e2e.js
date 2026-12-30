import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { SHORTCUTS_COPY } from '../../support/helpers/copy-about.js';
import { sizeFreeTestFor } from '../../support/helpers/matrix.js';
import { bootApp } from '../../support/app/boot.js';

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.describe.configure({ timeout: 60_000 });

const VIEWPORTS = [
    { name: 'desktop 1440x900', options: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone 390x844', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
];
const STARTUP_TIMEOUT = 20_000;

const OPEN_HOSTS = 'dialog[open]:not([closing])';
const HELP = `${OPEN_HOSTS} .sbHelpDialog`;
const SHORTCUTS = `${OPEN_HOSTS} .sbShortcutsDialog`;
const MODE_TOGGLE = '#sb-mode-toggle';

/**
 * The first heading of a topic page's body. Every topic's template has one, and a status page has none. A body heading is an
 * `h4` under the page's own `h3` title, and an `h3` on a pushed phone page, which has no title heading.
 */
const BODY_HEADING = ':is(h3, h4):not(.sbHelpPageTitle)';
const topicBody = (page, id) => page.locator(`${HELP} .sbHelpPage[data-sb-help-view="topic"][data-sb-help-id="${id}"] > ${BODY_HEADING}`).first();

const TOPIC_PAGE = '.sbHelpPage[data-sb-help-view="topic"]';

/** Opens Help and a section of it, which is the way in on a phone as well as on a desktop. */
async function openHelpAtSection(page, sectionTitle) {
    await page.keyboard.press('F1');
    await page.locator(`${HELP} .sbHelpNavRow`, { hasText: sectionTitle }).click();
}

/** Opens the topic of a link row on the page that is shown. */
async function clickTopic(page, topicTitle) {
    await page.locator(`${HELP} .sbHelpPage button`, { hasText: topicTitle }).first().click();
}

async function openConnectTopic(page) {
    await openHelpAtSection(page, 'Models and Connections');
    await clickTopic(page, 'Connect to a Model');
}

/**
 * Records how topic pages enter the document. A page that has its body in place enters once, with the body's headings
 * inside it. A heading that enters on its own was swapped in after the page.
 */
async function watchTopicPages(page) {
    await page.evaluate((bodyHeading) => {
        const pageSelector = '.sbHelpPage[data-sb-help-view="topic"]';
        const slotSelector = `${pageSelector} > ${bodyHeading}`;
        window.__topicPageEvents = [];
        new MutationObserver((records) => {
            for (const node of records.flatMap(record => [...record.addedNodes])) {
                if (!(node instanceof Element)) continue;
                const topicPage = node.matches(pageSelector) ? node : node.querySelector(pageSelector);
                if (topicPage) {
                    window.__topicPageEvents.push({ event: 'page', id: topicPage.dataset.sbHelpId, slot: topicPage.querySelector(`:scope > ${bodyHeading}`) !== null });
                } else if (node.matches(slotSelector) || node.querySelector(slotSelector)) {
                    window.__topicPageEvents.push({ event: 'slot-after-page' });
                }
            }
        }).observe(document.body, { childList: true, subtree: true });
    }, BODY_HEADING);
}

/**
 * Starts the app on Home, with Welcome closed and no write reaching the data root.
 * @param {import('@playwright/test').Page} page
 * @param {{ platform?: string }} [options] `platform` is what `navigator.platform` says, for a spec of the Apple modifier.
 */
async function boot(page, { platform = null } = {}) {
    if (platform) {
        await page.addInitScript((value) => {
            Object.defineProperty(Navigator.prototype, 'platform', { get: () => value, configurable: true });
        }, platform);
    }
    await bootApp(page, { writes: 'stubbed' });
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on', { timeout: STARTUP_TIMEOUT });
    await recordKeydowns(page);
}

/** Starts the app with a chat open, so `#send_textarea` is on the page. */
async function bootWithChat(page) {
    await openQuietChatForSmoke(page, { writes: 'stubbed' });
    await expect(page.locator('#send_textarea')).toBeVisible();
    await recordKeydowns(page);
}

/**
 * Records, for every keydown, whether it was cancelled by the time it bubbled to the window. A handler that held the
 * key back from the browser (F1 would otherwise open the browser's own help) has called `preventDefault` by then.
 */
async function recordKeydowns(page) {
    await page.evaluate(() => {
        window.__keydowns = [];
        window.addEventListener('keydown', event => window.__keydowns.push({ key: event.key, prevented: event.defaultPrevented }));
    });
}

const lastKeydown = page => page.evaluate(() => window.__keydowns.at(-1));

/** Waits out the frames in which a window that was wrongly opened would show up. */
async function settle(page) {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150)))));
}

async function closeTopDialog(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
}

/** Escape goes back one pushed page at a time, so a window that stacks pages needs more than one. */
async function closeEveryDialog(page) {
    for (let attempt = 0; attempt < 4 && await page.locator(OPEN_HOSTS).count() > 0; attempt++) {
        await page.keyboard.press('Escape');
        await settle(page);
    }
    await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
}

/** A dialog of the editor family that is not Help or Keyboard Shortcuts. */
async function openOtherDialog(page) {
    await page.evaluate(async () => {
        const { openDialog } = await import('/scripts/sillybunny-editor/dialog.js');
        openDialog({ tier: 'dialog', title: 'Other dialog', content: document.createElement('p') });
    });
    await expect(page.locator(`${OPEN_HOSTS} .sb-dialog`)).toBeVisible();
}

/** The general shortcuts of the registry, as Playwright presses them. */
const GENERAL_KEYS = {
    'Mod+?': 'Control+?',
    'F1': 'F1',
    'F10': 'F10',
    'F6': 'F6',
    'Shift+F6': 'Shift+F6',
    'Mod+O': 'Control+o',
    'Mod+U': 'Control+u',
    'Mod+I': 'Control+i',
    'Mod+P': 'Control+p',
    'Mod+F': 'Control+f',
    'Mod+M': 'Control+m',
    'Mod+J': 'Control+j',
    'Mod+Shift+M': 'Control+Shift+M',
};

/** The Markdown hotkeys of the registry, with what each makes of the selected word. */
const FORMATTING = {
    'Ctrl+B': { press: 'Control+b', result: '**word**' },
    'Ctrl+I': { press: 'Control+i', result: '*word*' },
    'Ctrl+U': { press: 'Control+u', result: '__word__' },
    'Ctrl+K': { press: 'Control+k', result: '`word`' },
    'Ctrl+Shift+~': { press: 'Control+Shift+Backquote', result: '~~word~~' },
};

const registryOf = (page, scope) => page.evaluate(async (wanted) => {
    const { getShortcuts } = await import('/scripts/sillybunny-shortcuts.js');
    return getShortcuts().filter(entry => entry.scope === wanted).map(entry => entry.keys.join('+'));
}, scope);

/** The selected tab of the settings page, which says which section its content shows. */
const settingsTab = page => page.locator('#sb-settings-page .sb-settings-tab[aria-selected="true"]');

for (const { name, options } of VIEWPORTS) {
    test.describe(`Help and Keyboard Shortcuts keys, ${name}`, () => {
        test.use(options);
        // Only the tests that lay out Learn More or open a topic page use `test`; the rest do not depend on the size.
        const sizeFreeTest = sizeFreeTestFor(test, options.viewport);

        test.describe('on Home', () => {
            test.beforeEach(async ({ page }) => {
                await boot(page);
            });

            sizeFreeTest('F1 opens Help and holds the key back from the browser', async ({ page }) => {
                await page.keyboard.press('F1');

                await expect(page.locator(HELP)).toBeVisible();
                await expect(page.locator(SHORTCUTS)).toHaveCount(0);
                expect(await lastKeydown(page)).toEqual({ key: 'F1', prevented: true });
            });

            // The divider follows the splitter pattern: Tab reaches it, Left and Right move it, and it has no other key. A narrow window
            // shows the sections as a page of their own, so it has no divider to reach.
            if (options.viewport.width > 768) {
                test('the sidebar divider of Help is a separator that Left and Right move, and Enter and Space leave it alone', async ({ page }) => {
                    await page.keyboard.press('F1');
                    const divider = page.locator(`${HELP} .sb-list-editor__divider`);
                    await expect(divider).toHaveAttribute('role', 'separator');
                    await expect(divider).toHaveAttribute('aria-orientation', 'vertical');
                    await expect(divider).toHaveAccessibleName('Resize Sidebar');
                    await divider.focus();
                    await expect(divider).toBeFocused();
                    const width = async () => Number(await divider.getAttribute('aria-valuenow'));
                    const start = await width();
                    await page.keyboard.press('ArrowRight');
                    await expect.poll(width).toBe(start + 10);
                    await page.keyboard.press('ArrowLeft');
                    await page.keyboard.press('ArrowLeft');
                    await expect.poll(width).toBe(start - 10);
                    for (const key of ['Enter', 'Space']) {
                        await page.keyboard.press(key);
                        await expect(divider).toBeFocused();
                        expect(await width()).toBe(start - 10);
                    }
                });
            } else {
                test('a narrow Help window has no sidebar divider to reach', async ({ page }) => {
                    await page.keyboard.press('F1');
                    await expect(page.locator(HELP)).toBeVisible();
                    await expect(page.locator(`${HELP} .sb-list-editor__divider`)).toBeHidden();
                });
            }

            sizeFreeTest('Ctrl+? opens Keyboard Shortcuts and holds the key back', async ({ page }) => {
                await page.keyboard.press('Control+?');

                await expect(page.locator(SHORTCUTS)).toBeVisible();
                await expect(page.locator(HELP)).toHaveCount(0);
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: true });
            });

            sizeFreeTest('Super+? opens nothing and is left to the system, because the modifier of the app here is Ctrl', async ({ page }) => {
                await page.keyboard.press('Meta+?');
                await settle(page);

                await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: false });
            });

            sizeFreeTest('a plain question mark and Ctrl with another key open nothing', async ({ page }) => {
                await page.keyboard.press('?');
                await page.keyboard.press('Control+/');
                await page.keyboard.press('Control+F1');
                await page.keyboard.press('Shift+F1');
                await settle(page);

                await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
            });

            sizeFreeTest('the AltGr question mark opens nothing and is left to the layout', async ({ page }) => {
                await page.keyboard.press('Control+Alt+?');
                await settle(page);

                await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: false });
            });

            sizeFreeTest('a window that is open is not opened again: the key does nothing', async ({ page }) => {
                await page.keyboard.press('F1');
                await expect(page.locator(HELP)).toBeVisible();

                await page.keyboard.press('F1');
                await settle(page);

                await expect(page.locator(OPEN_HOSTS)).toHaveCount(1);
                await expect(page.locator(HELP)).toHaveCount(1);
                expect(await lastKeydown(page)).toEqual({ key: 'F1', prevented: true });
            });

            sizeFreeTest('Ctrl+? over Help shows Keyboard Shortcuts as a page of the same window, and Back returns to Help', async ({ page }) => {
                await page.keyboard.press('F1');
                await expect(page.locator(HELP)).toBeVisible();

                await page.keyboard.press('Control+?');

                await expect(page.locator(SHORTCUTS)).toBeVisible();
                await expect(page.locator(OPEN_HOSTS)).toHaveCount(1);

                await page.keyboard.press('Control+?');
                await settle(page);
                await expect(page.locator(SHORTCUTS)).toHaveCount(1);

                await page.locator(`${OPEN_HOSTS} .sb-dialog__back:visible`).click();
                await expect(page.locator(SHORTCUTS)).toBeHidden();
                await expect(page.locator(HELP)).toBeVisible();
                await expect(page.locator(OPEN_HOSTS)).toHaveCount(1);
            });

            sizeFreeTest('another modal blocks both keys, and the browser still does not get F1', async ({ page }) => {
                await openOtherDialog(page);

                await page.keyboard.press('F1');
                expect(await lastKeydown(page)).toEqual({ key: 'F1', prevented: true });
                await page.keyboard.press('Control+?');
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: true });
                await settle(page);

                await expect(page.locator(HELP)).toHaveCount(0);
                await expect(page.locator(SHORTCUTS)).toHaveCount(0);
                await expect(page.locator(OPEN_HOSTS)).toHaveCount(1);

                await closeTopDialog(page);
                await page.keyboard.press('F1');
                await expect(page.locator(HELP)).toBeVisible();
            });

            sizeFreeTest('a legacy popup blocks both keys as well', async ({ page }) => {
                await page.evaluate(async () => {
                    const { callGenericPopup, POPUP_TYPE } = await import('/scripts/popup.js');
                    void callGenericPopup('A popup', POPUP_TYPE.TEXT);
                });
                await expect(page.locator('dialog.popup[open]:not([closing])')).toBeVisible();

                await page.keyboard.press('F1');
                await page.keyboard.press('Control+?');
                await settle(page);

                await expect(page.locator(HELP)).toHaveCount(0);
                await expect(page.locator(SHORTCUTS)).toHaveCount(0);
            });

            sizeFreeTest('Keyboard Shortcuts lists F1 and Ctrl+?, and notes the Formatting group', async ({ page }) => {
                await page.keyboard.press('Control+?');
                const window = page.locator(SHORTCUTS);
                await expect(window).toBeVisible();

                const keysOf = label => window.locator('.ds-row', { has: page.getByText(label, { exact: true }) }).locator('kbd.sbKeys');
                await expect(keysOf('Help')).toHaveText('F1');
                await expect(keysOf('Keyboard Shortcuts')).toHaveText('Ctrl+?');

                const note = window.locator('.ds-pref-group-subtitle');
                await expect(note).toHaveCount(1);
                await expect(note).toHaveText(SHORTCUTS_COPY.formattingNote);
                await expect(note).not.toHaveAttribute('data-sb-copy-placeholder', /.*/);
            });

            sizeFreeTest('a key of Keyboard Shortcuts is libadwaita\'s keycap, with a lower edge that is lighter on the light tone', async ({ page }) => {
                await page.keyboard.press('Control+?');
                const window = page.locator(SHORTCUTS);
                await expect(window).toBeVisible({ timeout: 15_000 });

                const read = () => window.locator('kbd.sbKeys > kbd', { hasText: /^\?$/ }).evaluate((key) => {
                    const style = getComputedStyle(key);
                    const row = key.closest('.ds-row').getBoundingClientRect();
                    const probe = document.createElement('div');
                    probe.style.cssText = 'position:absolute;visibility:hidden;border-radius:var(--sb-radius-inner);background-color:var(--sb-raised-bg);padding-left:var(--spacing-xs)';
                    key.closest('dialog').append(probe);
                    const expected = getComputedStyle(probe);
                    const look = {
                        radius: [style.borderTopLeftRadius, expected.borderTopLeftRadius],
                        fill: [style.backgroundColor, expected.backgroundColor],
                        padding: [[style.paddingLeft, style.paddingRight], [expected.paddingLeft, expected.paddingLeft]],
                        minWidth: style.minWidth,
                        width: key.getBoundingClientRect().width,
                        edge: style.boxShadow,
                        keyHeight: key.getBoundingClientRect().height,
                        rowHeight: row.height,
                    };
                    probe.remove();
                    return look;
                });

                const dark = await read();
                expect(dark.radius[0]).toBe(dark.radius[1]);
                expect(dark.fill[0]).toBe(dark.fill[1]);
                expect(dark.padding[0]).toEqual(dark.padding[1]);
                expect(dark.minWidth).toBe('20px');
                expect(dark.width, 'a short key is its minimum width and its padding, as in libadwaita').toBeCloseTo(32, 0);
                expect(dark.edge).toMatch(/ 0px -2px 0px 0px inset$/);
                expect(dark.keyHeight, 'a key fits inside its row').toBeLessThan(dark.rowHeight);
                const alpha = edge => Number(/ \/ ([\d.]+)\)/.exec(edge)?.[1] ?? 1);
                await page.evaluate(() => { document.documentElement.dataset.sbSurfaceTone = 'light'; });
                const light = await read();
                expect(light.edge).toMatch(/ 0px -2px 0px 0px inset$/);
                expect(alpha(dark.edge)).toBeCloseTo(0.36, 2);
                expect(alpha(light.edge)).toBeCloseTo(0.07, 2);
            });

            sizeFreeTest('Keyboard Shortcuts has a search that filters the rows by label and by key, hides a group with no row, and shows a status page when nothing matches', async ({ page }) => {
                await page.keyboard.press('Control+?');
                const window = page.locator(SHORTCUTS);
                await expect(window).toBeVisible();
                const rows = window.locator('.ds-row:visible');
                const total = await rows.count();

                await window.getByRole('button', { name: 'Search Shortcuts' }).click();
                const entry = window.getByRole('searchbox', { name: 'Search Shortcuts' });
                await expect(entry).toBeVisible();
                await expect(entry).toHaveAttribute('placeholder', 'Search shortcuts');

                await entry.fill('swipe');
                await expect(rows).toHaveCount(2);
                await expect(window.locator('.ds-pref-group-heading:visible')).toHaveText(['Chat']);

                await entry.fill('ctrl+o');
                await expect(rows).toHaveCount(1);
                await expect(rows.first()).toContainText('Home');

                await entry.fill('zzzz');
                await expect(rows).toHaveCount(0);
                const status = window.locator('.sb-status-page[data-state="no-results"]');
                await expect(status).toBeVisible();
                await expect(status.locator('.sb-status-page__title')).toHaveText('No Results Found');

                await entry.fill('');
                await expect(rows).toHaveCount(total);
                await expect(status).toBeHidden();
            });

            sizeFreeTest('every general shortcut of the registry has its key pinned here, and does what its row says', async ({ page }) => {
                expect(await registryOf(page, 'general')).toEqual(Object.keys(GENERAL_KEYS));

                await test.step('Ctrl+U opens Backend settings on Connections', async () => {
                    await page.keyboard.press(GENERAL_KEYS['Mod+U']);
                    await expect(page.locator('#sb-settings-page')).toBeVisible();
                    await expect(page.locator('#sb-settings-page [data-sb-shell-key="left"]')).toBeAttached();
                    await expect(settingsTab(page)).toHaveAttribute('data-sb-settings-tab', 'connections');
                });

                await test.step('Ctrl+I opens Customize on Appearance', async () => {
                    await page.keyboard.press(GENERAL_KEYS['Mod+I']);
                    await expect(settingsTab(page)).toHaveText(/Appearance/);
                });

                await test.step('Ctrl+P opens Characters', async () => {
                    await page.keyboard.press(GENERAL_KEYS['Mod+P']);
                    await expect(settingsTab(page)).toHaveText(/Characters/);
                });

                await test.step('Ctrl+O returns to Home', async () => {
                    await page.keyboard.press(GENERAL_KEYS['Mod+O']);
                    await expect(page.locator('#sb-settings-page')).toBeHidden();
                    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-home', 'on');
                });

                await test.step('F10 opens the Main Menu of Home', async () => {
                    await page.keyboard.press(GENERAL_KEYS.F10);
                    await expect(page.locator('.sb-action-popover, .sb-action-sheet')).toBeVisible();
                    await page.keyboard.press('Escape');
                    await expect(page.locator('.sb-action-popover, .sb-action-sheet')).toHaveCount(0);
                });

                await test.step('Ctrl+J opens the quick switcher, and closes it', async () => {
                    await page.keyboard.press(GENERAL_KEYS['Mod+J']);
                    await expect(page.locator('.sb-switcher')).toBeVisible();
                    await page.keyboard.press(GENERAL_KEYS['Mod+J']);
                    await expect(page.locator('.sb-switcher')).toHaveCount(0);
                });

                await test.step('Ctrl+Shift+M opens the notification centre, and closes it', async () => {
                    const centre = page.getByRole('dialog', { name: 'Notifications' });
                    await page.keyboard.press(GENERAL_KEYS['Mod+Shift+M']);
                    await expect(centre).toBeVisible();
                    await page.keyboard.press(GENERAL_KEYS['Mod+Shift+M']);
                    await expect(centre).toBeHidden();
                });

                await test.step('Ctrl+F opens search', async () => {
                    await expect(page.locator('#sb-universal-search')).not.toHaveClass(/is-open/);
                    await page.keyboard.press(GENERAL_KEYS['Mod+F']);
                    await expect(page.locator('#sb-universal-search')).toHaveClass(/is-open/);
                });

                await test.step('Ctrl+M switches the mode', async () => {
                    const before = await page.locator(MODE_TOGGLE).getAttribute('aria-label');
                    await page.keyboard.press(GENERAL_KEYS['Mod+M']);
                    await expect(page.locator(MODE_TOGGLE)).not.toHaveAttribute('aria-label', before);
                });

                await test.step('F1 and Ctrl+? open their windows', async () => {
                    await page.keyboard.press(GENERAL_KEYS.F1);
                    await expect(page.locator(HELP)).toBeVisible();
                    await closeTopDialog(page);
                    await page.keyboard.press(GENERAL_KEYS['Mod+?']);
                    await expect(page.locator(SHORTCUTS)).toBeVisible();
                });
            });
        });

        test.describe('in the message box', () => {
            test.beforeEach(async ({ page }) => {
                await bootWithChat(page);
                await page.locator('#send_textarea').fill('draft');
                await page.locator('#send_textarea').focus();
            });

            sizeFreeTest('F1 and Ctrl+? open their windows from #send_textarea and leave the draft alone', async ({ page }) => {
                await page.keyboard.press('F1');
                await expect(page.locator(HELP)).toBeVisible();
                await closeTopDialog(page);
                await expect(page.locator('#send_textarea')).toHaveValue('draft');

                await page.locator('#send_textarea').focus();
                await page.keyboard.press('Control+?');
                await expect(page.locator(SHORTCUTS)).toBeVisible();
                await closeTopDialog(page);
                await expect(page.locator('#send_textarea')).toHaveValue('draft');
            });

            sizeFreeTest('F6 and Shift+F6 move focus between the transcript and the message box, and leave the draft alone', async ({ page }) => {
                await page.keyboard.press(GENERAL_KEYS['Shift+F6']);
                await expect(page.locator('#chat').locator(':focus')).toHaveCount(1);

                await page.keyboard.press(GENERAL_KEYS.F6);
                await expect(page.locator('#send_textarea')).toBeFocused();
                await expect(page.locator('#send_textarea')).toHaveValue('draft');
            });

            sizeFreeTest('the AltGr question mark in #send_textarea opens no window and leaves the draft alone', async ({ page }) => {
                await page.keyboard.press('Control+Alt+?');
                await settle(page);

                await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
                await expect(page.locator('#send_textarea')).toHaveValue('draft');
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: false });
            });

            sizeFreeTest('the Markdown hotkeys of the registry format the selected word, once the setting is on', async ({ page }) => {
                await page.evaluate(async () => {
                    const { power_user } = await import('/scripts/power-user.js');
                    power_user.enable_md_hotkeys = true;
                });
                expect(await registryOf(page, 'formatting')).toEqual(Object.keys(FORMATTING));

                for (const [label, { press, result }] of Object.entries(FORMATTING)) {
                    await test.step(label, async () => {
                        await page.locator('#send_textarea').fill('word');
                        await page.keyboard.press('Control+a');
                        await page.keyboard.press(press);
                        await expect(page.locator('#send_textarea')).toHaveValue(result);
                        await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
                    });
                }
            });

            sizeFreeTest('the Markdown hotkeys do nothing while the setting is off', async ({ page }) => {
                await page.evaluate(async () => {
                    const { power_user } = await import('/scripts/power-user.js');
                    power_user.enable_md_hotkeys = false;
                });
                await page.locator('#send_textarea').fill('word');
                await page.keyboard.press('Control+a');

                await page.keyboard.press('Control+b');

                await expect(page.locator('#send_textarea')).toHaveValue('word');
            });
        });

        test.describe('on an Apple platform', () => {
            test.beforeEach(async ({ page }) => {
                await boot(page, { platform: 'MacIntel' });
            });

            sizeFreeTest('Cmd+? opens Keyboard Shortcuts and holds the key back, and Ctrl+? does nothing', async ({ page }) => {
                await page.keyboard.press('Control+?');
                await settle(page);
                await expect(page.locator(OPEN_HOSTS)).toHaveCount(0);
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: false });

                await page.keyboard.press('Meta+?');

                await expect(page.locator(SHORTCUTS)).toBeVisible();
                expect(await lastKeydown(page)).toEqual({ key: '?', prevented: true });
            });

            sizeFreeTest('lists the Keyboard Shortcuts key as Command and a question mark', async ({ page }) => {
                await page.keyboard.press('F1');
                await expect(page.locator(HELP)).toBeVisible();
                await closeTopDialog(page);
                await page.keyboard.press('Meta+?');
                const row = page.locator(SHORTCUTS).locator('.ds-row', { has: page.getByText('Keyboard Shortcuts', { exact: true }) });

                await expect(row.locator('kbd kbd')).toHaveText(['⌘', '?']);
            });
        });

        test.describe('Learn More in Getting Started', () => {
            test.beforeEach(async ({ page }) => {
                await boot(page);
            });

            const STEPS = [
                { title: 'Connect a Model', topic: 'connect-to-a-model' },
                { title: 'Set Up a Preset', topic: 'choose-a-preset' },
                { title: 'Get a Character Card', topic: 'add-a-character' },
                { title: 'Start Chatting', topic: 'start-a-chat' },
            ];
            const GETTING_STARTED = `${OPEN_HOSTS} .sbGettingStartedDialog`;
            const stepRow = (page, title) => page.locator(`${GETTING_STARTED} .sbHomeStepRow`, { has: page.locator('.ds-row-label', { hasText: title }) });

            async function openGettingStarted(page) {
                await page.evaluate(async () => (await import('/scripts/sillybunny-home/windows.js')).openGettingStarted());
                await expect(stepRow(page, 'Connect a Model')).toBeVisible();
            }

            test('each step keeps Show Me and Skip beside its text and has Learn More under the text, all inside the row', async ({ page }) => {
                await openGettingStarted(page);

                for (const { title } of STEPS) {
                    const row = stepRow(page, title);
                    await expect(row.locator('.ds-row-text button')).toHaveText('Learn More');
                    const beside = await row.locator('.ds-row-suffix button:visible').allTextContents();
                    // Skip goes once a step is done, so it may be absent.
                    expect(beside.filter(text => text !== 'Skip'), title).toEqual(['Show Me']);
                    expect(beside.at(0), title).toBe('Show Me');
                    const fit = await row.evaluate((node) => {
                        const box = node.getBoundingClientRect();
                        return [...node.querySelectorAll('button.sbHomeFlatButton')]
                            .filter(button => button.offsetParent !== null)
                            .every((button) => {
                                const rect = button.getBoundingClientRect();
                                return rect.left >= box.left - 1 && rect.right <= box.right + 1;
                            }) && node.scrollWidth <= node.clientWidth + 1;
                    });
                    expect(fit, title).toBe(true);
                }
            });

            for (const direction of ['ltr', 'rtl']) {
                test(`the text of Learn More starts where the title of its step starts, in ${direction}`, async ({ page }) => {
                    await openGettingStarted(page);
                    await page.evaluate(dir => document.documentElement.setAttribute('dir', dir), direction);

                    for (const { title } of STEPS) {
                        const offset = await stepRow(page, title).evaluate((row, dir) => {
                            const label = row.querySelector('.ds-row-label').getBoundingClientRect();
                            const range = document.createRange();
                            range.selectNodeContents(row.querySelector('.ds-row-text button'));
                            const text = range.getBoundingClientRect();
                            return dir === 'rtl' ? label.right - text.right : text.left - label.left;
                        }, direction);
                        expect(Math.abs(offset), title).toBeLessThanOrEqual(1);
                    }
                });
            }

            test('Learn More on each step closes the window and opens Help at the topic of that step', async ({ page }) => {
                for (const { title, topic } of STEPS) {
                    await openGettingStarted(page);

                    await stepRow(page, title).getByRole('button', { name: 'Learn More' }).click();

                    await expect(page.locator(GETTING_STARTED)).toHaveCount(0);
                    await expect(page.locator(HELP)).toBeVisible();
                    const topicPage = page.locator(`${HELP} .sbHelpPage[data-sb-help-view="topic"]`);
                    await expect(topicPage).toHaveCount(1);
                    await expect(topicPage).toBeVisible();
                    await expect(topicPage).toHaveAttribute('data-sb-help-id', topic);
                    await expect(topicBody(page, topic)).toHaveCount(1);
                    await closeEveryDialog(page);
                }
            });
        });

        test.describe('Help topic pages', () => {
            test.beforeEach(async ({ page }) => {
                await boot(page);
            });

            test('a topic page shows the written body of its template, with no copy placeholder', async ({ page }) => {
                const requested = page.waitForRequest(request => new URL(request.url()).pathname === '/scripts/templates/help/connect-to-a-model.html');
                await openConnectTopic(page);

                await requested;
                const body = topicBody(page, 'connect-to-a-model');
                await expect(body).toHaveCount(1);
                await expect(body).toHaveText('Before You Start');
                await expect(page.locator(`${HELP} ${TOPIC_PAGE} [data-sb-copy-placeholder]`)).toHaveCount(0);
            });

            test('the text of a topic page comes from the file of its template', async ({ page }) => {
                await page.route('**/scripts/templates/help/connect-to-a-model.html', route => route.fulfill({
                    contentType: 'text/html',
                    body: '<p data-from-template="yes">Text of the template</p><p>A second paragraph</p>',
                }));
                await openConnectTopic(page);

                await expect(page.locator(`${HELP} [data-from-template="yes"]`)).toHaveText('Text of the template');
                await expect(page.locator(HELP).getByText('A second paragraph')).toBeVisible();
                await expect(topicBody(page, 'connect-to-a-model')).toHaveCount(0);
            });

            test('the page appears with its body in place: nothing is swapped in after it, and it waits for a slow template', async ({ page }) => {
                let release;
                const held = new Promise((resolve) => { release = resolve; });
                await page.route('**/scripts/templates/help/connect-to-a-model.html', async (route) => {
                    await held;
                    await route.fallback();
                });
                await watchTopicPages(page);
                await openHelpAtSection(page, 'Models and Connections');

                await clickTopic(page, 'Connect to a Model');
                await settle(page);
                await expect(page.locator(TOPIC_PAGE)).toHaveCount(0);
                release();

                await expect(topicBody(page, 'connect-to-a-model')).toHaveText('Before You Start');
                await settle(page);
                expect(await page.evaluate(() => window.__topicPageEvents)).toEqual([{ event: 'page', id: 'connect-to-a-model', slot: true }]);
            });

            test('a template that does not load shows Topic Not Loaded, the failure is logged, and Try Again shows the body once the template loads', async ({ page }) => {
                const errors = [];
                page.on('console', (message) => {
                    if (message.type() === 'error') errors.push(message.text());
                });
                let reachable = false;
                await page.route('**/scripts/templates/help/connect-to-a-model.html', route => (reachable ? route.fallback() : route.abort()));
                await watchTopicPages(page);

                await openConnectTopic(page);

                const status = page.locator(`${HELP} ${TOPIC_PAGE} .sb-status-page`);
                await expect(status.locator('.sb-status-page__title')).toHaveText('Topic Not Loaded');
                await expect(status.locator('.sb-status-page__description')).toHaveText('The topic could not be loaded.');
                await expect(topicBody(page, 'connect-to-a-model')).toHaveCount(0);
                await settle(page);
                expect(errors.some(text => text.includes('"connect-to-a-model"') && text.includes('help/connect-to-a-model'))).toBe(true);

                await status.getByRole('button', { name: 'Try Again' }).click();
                await expect(status.locator('.sb-status-page__title')).toHaveText('Topic Not Loaded');
                await expect(status.getByRole('button', { name: 'Try Again' })).toBeFocused();

                reachable = true;
                await status.getByRole('button', { name: 'Try Again' }).click();
                await expect(topicBody(page, 'connect-to-a-model')).toHaveText('Before You Start');
                await expect(page.locator(`${HELP} .sb-status-page`)).toHaveCount(0);
                await expect(page.locator(`${HELP} ${TOPIC_PAGE} .sbHelpOpenPage button`)).toBeVisible();
                const pageEvents = await page.evaluate(() => window.__topicPageEvents);
                expect(pageEvents.filter(event => event.event === 'page')).toEqual([{ event: 'page', id: 'connect-to-a-model', slot: false }]);
            });

            test('two quick clicks on two topics show the body of the second, even when the first template answers last', async ({ page }) => {
                let releaseFirst;
                const firstHeld = new Promise((resolve) => { releaseFirst = resolve; });
                await page.route('**/scripts/templates/help/choose-a-preset.html', async (route) => {
                    await firstHeld;
                    await route.fulfill({ contentType: 'text/html', body: '<p data-from-template="first">Body of the first</p>' });
                });
                await page.route('**/scripts/templates/help/fix-a-connection-problem.html', route => route.fulfill({
                    contentType: 'text/html',
                    body: '<p data-from-template="second">Body of the second</p>',
                }));
                await openConnectTopic(page);
                await expect(topicBody(page, 'connect-to-a-model')).toHaveCount(1);

                await clickTopic(page, 'Choose a Preset');
                await clickTopic(page, 'A Connection Error Appears');
                await expect(page.locator(`${HELP} [data-from-template="second"]`)).toHaveText('Body of the second');
                releaseFirst();
                await settle(page);

                await expect(page.locator(`${HELP} [data-from-template="first"]`)).toHaveCount(0);
                await expect(page.locator(`${HELP} [data-from-template="second"]`)).toHaveCount(1);
                await expect(page.locator(`${HELP} ${TOPIC_PAGE}`)).toHaveCount(1);
                await expect(page.locator(`${HELP} ${TOPIC_PAGE}`)).toHaveAttribute('data-sb-help-id', 'fix-a-connection-problem');
            });

            sizeFreeTest('every topic of the model has a template file that the server serves', async ({ page }) => {
                const results = await page.evaluate(async () => {
                    const { getHelpSections } = await import('/scripts/sillybunny-help/topics.js');
                    const topics = getHelpSections().flatMap(section => section.topics);
                    return Promise.all(topics.map(async (topic) => {
                        const response = await fetch(`/scripts/templates/${topic.template}.html`);
                        return { id: topic.id, status: response.status, text: await response.text() };
                    }));
                });

                expect(results).toHaveLength(80);
                for (const { id, status, text } of results) {
                    expect(status, id).toBe(200);
                    expect(text, id).toContain('<h4>');
                    expect(text, id).not.toContain('data-sb-copy-placeholder');
                }
            });
        });
    });
}
