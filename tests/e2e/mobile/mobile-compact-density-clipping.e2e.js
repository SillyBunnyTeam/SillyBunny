import { expect, test } from '@playwright/test';
import { openQuietChatForSmoke, waitForAnimationFrames } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { resetConversations, seedConversation, alternatingMessages } from '../../support/helpers/conversation-seed.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

// Compact Mode on a phone shrinks rows and bars, and a bar that fixed its height cut the text that no longer fitted: the title of
// a settings page went out through the top of the pane when its description wrapped to two or three lines. These tests measure
// geometry on a touch context at 360 and 390px: the header of each settings page holds its title and description, a title that is
// a short fixed label is not cut, the bar is no taller in Compact Mode than in the normal density, and its buttons keep the 44px floor.
// The same contexts check that a select row shows a short value whole beside a long title, and that the top bar's default
// title is not cut where the bar has room for it.
// Run with: SILLYBUNNY_TEST_BASE_URL=http://127.0.0.1:<port> npx playwright test mobile-compact-density-clipping.e2e.js

test.use({ contextOptions: { reducedMotion: 'reduce' }, isMobile: true, hasTouch: true });
test.describe.configure({ timeout: 120_000 });

/** The width from which the top bar has room for its default title "SillyBunny". */
const LABEL_FITS_FROM = 390;

const PAGES = [
    { shell: 'left', tab: 'connections', title: 'Connections' },
    { shell: 'left', tab: 'sampling', title: 'Sampling' },
    { shell: 'left', tab: 'agents', title: 'Agents' },
    { shell: 'right', tab: 'appearance', title: 'Appearance' },
    { shell: 'right', tab: 'data-security', title: 'Data' },
    { shell: 'right', tab: 'backgrounds', title: 'Backgrounds & Effects' },
    { shell: 'right', tab: 'bars', title: 'Bars & Panels' },
    { shell: 'right', tab: 'chat-style', title: 'Chat Style' },
    { shell: 'right', tab: 'replies', title: 'Replies' },
    { shell: 'right', tab: 'characters-prompts', title: 'Characters & Prompts' },
    { shell: 'right', tab: 'thumbnails', title: 'Thumbnails' },
    { shell: 'right', tab: 'server', title: 'Server' },
    { shell: 'right', tab: 'extensions', title: 'Extensions' },
    { shell: 'characters', tab: 'characters', title: 'Characters' },
    { shell: 'characters', tab: 'world-info', title: 'World Info' },
];

/** Select rows whose value is short but sat in a 40% share of the row, so a long title cut it on a phone: [shell, tab, [title, value][]]. */
const SELECT_ROW_VALUES = [
    ['right', 'bars', [['MovingUI Preset', 'Default']]],
    ['right', 'interface', [['Keyboard', 'Select with Tab or Enter']]],
    ['right', 'messages', [['Enter to Send', 'Automatic (PC)']]],
    ['right', 'characters-prompts', [['Example Messages Behavior', 'Gradual push-out'], ['Char List Subheader', 'Character Version']]],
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

inEngines(() => {
    for (const width of [360, 390]) {
        test.describe(`${width}px wide`, () => {
            test.use({ viewport: { width, height: 780 } });

            test('the header bar of a settings page holds its title and description in Compact Mode', async ({ page }) => {
                page.setDefaultTimeout(15_000);
                await page.addInitScript(() => localStorage.setItem('sb-compact-mode', 'true'));
                await openQuietChatForSmoke(page, { writes: 'stubbed' });
                await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', 'true');

                let wrapped = 0;
                for (const { shell, tab, title } of PAGES) {
                    await openPage(page, `${shell}:${tab}`);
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
                await page.addInitScript(() => localStorage.setItem('sb-compact-mode', 'true'));
                await openQuietChatForSmoke(page, { writes: 'stubbed' });
                await openPage(page, 'left:connections');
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

            for (const compact of [false, true]) {
                test(`${compact ? 'Compact' : 'normal'} density: a select row keeps the whole of a short value`, async ({ page }) => {
                    page.setDefaultTimeout(15_000);
                    await page.addInitScript(value => localStorage.setItem('sb-compact-mode', value), String(compact));
                    await openQuietChatForSmoke(page, { writes: 'stubbed' });
                    await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', String(compact));

                    for (const [shell, tab, rows] of SELECT_ROW_VALUES) {
                        await openPage(page, `${shell}:${tab}`);
                        for (const [title, value] of rows) {
                            const row = page.locator('#sb-settings-page .ds-select-row').filter({ has: page.locator('.ds-row-label', { hasText: new RegExp(`^${title}$`) }) });
                            await expect(row.locator('.ds-select-row__value'), `${title} at ${width}px`).toHaveText(value);
                            const read = await row.locator('.ds-select-row__value').evaluate(element => ({
                                overflowX: element.scrollWidth - element.clientWidth,
                                rowOverflowX: element.closest('.ds-select-row').scrollWidth - element.closest('.ds-select-row').clientWidth,
                            }));
                            // A value that fits shows whole: no ellipsis, and nothing runs out of the row.
                            expect(read.overflowX, `${title} = "${value}" is cut at ${width}px`).toBeLessThanOrEqual(0);
                            expect(read.rowOverflowX, `${title} runs out of its row at ${width}px`).toBeLessThanOrEqual(0);
                        }
                    }
                });

                // A narrower bar shortens the title or hides it by design (the bar hides it when less than 60px of it would show).
                if (width >= LABEL_FITS_FROM) {
                    test(`${compact ? 'Compact' : 'normal'} density: the default title of the top bar is not cut`, async ({ page }) => {
                        page.setDefaultTimeout(15_000);
                        await page.addInitScript(value => localStorage.setItem('sb-compact-mode', value), String(compact));
                        await openQuietChatForSmoke(page, { selectCharacter: false, writes: 'stubbed' });
                        await expect(page.locator('html')).toHaveAttribute('data-sb-compact-mode', String(compact));
                        // The Conversation workspace is where the bar shows the default label: no character is open there.
                        const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters[0].avatar);
                        await resetConversations(page);
                        await seedConversation(page, { avatar, replace: true, chats: [{ messages: alternatingMessages(['Hello there, traveller.', 'Hi! How are you?']) }] });
                        await page.evaluate(async openAvatar => {
                            const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
                            await openConversationWorkspaceForAvatar(openAvatar, { showToast: false });
                        }, avatar);
                        await expect(page.locator('#sb-topbar-title')).toHaveText('SillyBunny');

                        await waitForAnimationFrames(page, 3);
                        await expect(page.locator('#sb-topbar-title')).toBeVisible();
                        const overflowX = await page.locator('#sb-topbar-title').evaluate(element => element.scrollWidth - element.clientWidth);
                        expect(overflowX, `the title of the bar is cut at ${width}px`).toBeLessThanOrEqual(0);
                    });
                }
            }
        });
    }
});
