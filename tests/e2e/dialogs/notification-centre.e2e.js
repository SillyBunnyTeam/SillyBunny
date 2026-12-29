import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR, TOAST_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
// Each case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 90_000 });

const title = page => page.locator('#sb-topbar-title');
const mark = page => page.locator('.sb-topbar-brand');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const entries = page => centre(page).getByRole('listitem');
const entry = (page, name) => entries(page).filter({ hasText: name });
const banner = page => page.locator(NOTIFICATION_FORM_SELECTOR);
const doNotDisturb = page => centre(page).getByRole('switch', { name: 'Do Not Disturb' });
const clear = page => centre(page).getByRole('button', { name: 'Clear All Notifications' });
const boxOf = async locator => /** @type {{ x: number, y: number, width: number, height: number }} */ (await locator.boundingBox());
/** The key of the centre: Command on Apple platforms, which Playwright's WebKit reports on every host. */
const shortcut = async page => `${await page.evaluate(async () => (await import('/scripts/sillybunny-platform.js')).isApplePlatform()) ? 'Meta' : 'Control'}+Shift+M`;

function applySettings(settings) {
    // Getting Started raises a message of its own when a chat opens.
    applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true }) });
    // The app's own setting, which would win over the motion preference of the test.
    settings.power_user.reduced_motion = false;
}

/** The app with an empty list and no message on screen. */
async function start(page) {
    await bootApp(page, { writes: 'stubbed', settings: applySettings });
    await showToasts(page);
    await page.evaluate(async () => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        window.toastr.remove(undefined, { force: true });
        notificationStore.clear();
        window.sbPressed = [];
    });
    await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
}

/**
 * Raises messages whose banner is over at once, so that they are in the list, oldest first.
 * @param {import('@playwright/test').Page} page
 * @param {{ name: string, buttons?: string[], opens?: string, type?: string }[]} messages `opens` is a click action.
 */
async function list(page, messages) {
    await page.evaluate(async (all) => {
        for (const { name, buttons = [], opens, type = 'error' } of all) {
            const body = $('<div>').append($('<div>').text(`${name} text`));
            if (buttons.length > 0) {
                body.append($('<div>').append(buttons.map(label => $('<button type="button">').text(label).on('click', () => window.sbPressed.push(label)))));
            }
            const onclick = opens ? () => window.sbPressed.push(opens) : undefined;
            const $toast = window.toastr[type](body, name, { escapeHtml: false, timeOut: 1, extendedTimeOut: 1, onclick });
            await new Promise((resolve) => {
                const look = () => ($toast[0].closest('#sb-notification-list') ? resolve(undefined) : requestAnimationFrame(look));
                look();
            });
        }
    }, messages);
}

const pressed = page => page.evaluate(() => window.sbPressed);

// The timing of a hover, the events around a card that leaves, focus and the bar's layout differ between the engines.
inEngines(() => {
    test('the title opens the list, whose entries keep working, and the dot stands for what the list has not shown', async ({ page }) => {
        await start(page);
        const loaded = () => page.evaluate(() => performance.getEntriesByType('resource').filter(({ name }) => name.includes('sillybunny-notification-centre')).length);
        expect(await loaded(), 'the page has loaded nothing of the list').toBe(0);
        await expect(title(page)).toHaveAttribute('aria-expanded', 'false');
        const before = await boxOf(title(page));

        await list(page, [{ name: 'Import failed' }, { name: 'Draft found', type: 'warning', buttons: ['Restore', 'Discard'] }, { name: 'Update ready', type: 'info', opens: 'Extensions' }]);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'unseen');
        await expect(title(page)).toHaveAccessibleName(/, New Notifications$/);
        expect(await boxOf(title(page)), 'the title does not move for the dot').toEqual(before);

        await title(page).click();
        await expect(centre(page)).toBeVisible();
        await expect(title(page)).toHaveAttribute('aria-expanded', 'true');
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
        await expect(entries(page)).toHaveText([/Update ready/, /Draft found/, /Import failed/]);
        await expect(entry(page, 'Import failed').getByText('Just now')).toBeVisible();
        const [panel, bar, control] = [await boxOf(centre(page)), await boxOf(page.locator('#sb-topbar-primary')), await boxOf(title(page))];
        expect(Math.abs((panel.x + panel.width / 2) - (control.x + control.width / 2))).toBeLessThanOrEqual(1);
        expect(Math.round(panel.y - (bar.y + bar.height))).toBe(6);

        // An entry without an action stays, a button ends its message, and either action closes the list.
        await entry(page, 'Import failed').getByText('Import failed text').click();
        await entry(page, 'Draft found').getByRole('button', { name: 'Restore' }).click();
        await expect(centre(page)).toBeHidden();
        expect(await pressed(page)).toEqual(['Restore']);
        await title(page).click();
        await expect(entries(page)).toHaveText([/Update ready/, /Import failed/]);
        await entry(page, 'Update ready').getByText('Update ready text').click();
        await expect(centre(page)).toBeHidden();
        expect(await pressed(page)).toEqual(['Restore', 'Extensions']);

        await list(page, [{ name: 'Backup failed' }]);
        await title(page).click();
        await entry(page, 'Import failed').getByRole('button', { name: 'Dismiss' }).click();
        await expect(entries(page)).toHaveText([/Backup failed/]);
        await clear(page).click();
        await expect(entries(page)).toHaveCount(0);
        await expect(centre(page).getByText('No Notifications')).toBeVisible();
        await expect(clear(page)).toBeHidden();
        await expect(centre(page)).toBeVisible();
    });

    test('the keyboard opens it from the message box, walks the entries as one Tab stop, and goes back to the message', async ({ page }) => {
        await start(page);
        await quietChatForSmoke(page);
        await selectSampleCharacter(page);
        await list(page, [{ name: 'First' }, { name: 'Second', type: 'warning', buttons: ['Restore'] }, { name: 'Third' }, { name: 'Fourth', type: 'info', opens: 'Fourth' }]);
        const draft = page.locator('#send_textarea');
        await draft.fill('Half a sentence');
        await draft.press(await shortcut(page));
        await expect(entry(page, 'Fourth')).toBeFocused();
        await expect(entry(page, 'Fourth')).toHaveAccessibleName('Fourth');

        await page.keyboard.press('ArrowDown');
        await expect(entry(page, 'Third')).toBeFocused();
        await page.keyboard.press('End');
        await expect(entry(page, 'First')).toBeFocused();
        await page.keyboard.press('ArrowUp');
        await expect(entry(page, 'Second')).toBeFocused();

        // The stops are the current entry, its own controls, and the footer.
        const stops = [];
        for (let press = 0; press < 5; press++) {
            await page.keyboard.press('Tab');
            stops.push(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent || document.activeElement.getAttribute('role')));
        }
        expect(stops.slice(0, 4)).toEqual(['Dismiss', 'Restore', 'switch', 'Clear All Notifications']);
        await expect(entry(page, 'Second')).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(clear(page)).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(entry(page, 'Second').getByRole('button', { name: 'Restore' })).toBeFocused();

        await page.keyboard.press('Delete');
        await expect(entry(page, 'Second')).toHaveCount(0);
        await expect(entry(page, 'First'), 'the next entry takes the focus').toBeFocused();
        await page.keyboard.press('Backspace');
        await expect(entry(page, 'Third'), 'and after the last one, the entry before it').toBeFocused();

        await page.keyboard.press('Escape');
        await expect(centre(page)).toBeHidden();
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue('Half a sentence');

        await draft.press(await shortcut(page));
        await expect(entry(page, 'Fourth')).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(centre(page)).toBeHidden();
        expect(await pressed(page)).toEqual(['Fourth']);
        await draft.press(await shortcut(page));
        await expect(entry(page, 'Third')).toBeFocused();
        await page.keyboard.press('Delete');
        await expect(doNotDisturb(page), 'an empty list gives the focus to its footer').toBeFocused();
        await page.keyboard.press(await shortcut(page));
        await expect(centre(page)).toBeHidden();
        await expect(draft).toBeFocused();
    });

    test('while it is open no banner shows, a new message comes to its top and is announced, and a progress message waits behind it', async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            window.toastr.info('File 1 of 6', 'Vectorizing files', { timeOut: 0, extendedTimeOut: 0 });
            window.toastr.error('The server refused the last save.', 'Chat is not saved', { timeOut: 0, extendedTimeOut: 0 });
            window.toastr.error('It waits.', 'Import failed');
        });
        await expect(banner(page).filter({ hasText: 'Chat is not saved' })).toBeVisible();
        const progress = banner(page).filter({ hasText: 'Vectorizing files' });
        await expect(progress).toBeVisible();

        await title(page).click();
        await expect(entries(page)).toHaveText([/Import failed/, /Chat is not saved/]);
        await expect(progress).toBeHidden();
        await expect(banner(page)).toHaveCount(1);

        await page.evaluate(() => {
            window.toastr.error('The model did not answer.', 'Reply failed');
            window.toastr.success('Settings saved');
        });
        await expect(entries(page)).toHaveText([/Reply failed/, /Import failed/, /Chat is not saved/]);
        await expect(centre(page).getByRole('status')).toHaveText('Reply failedThe model did not answer.');
        await expect(page.locator(TOAST_FORM_SELECTOR), 'toasts are not the list\'s').toBeVisible();

        await page.keyboard.press('Escape');
        await expect(progress).toBeVisible();
        await expect(banner(page), 'the critical message does not come back').toHaveCount(1);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
    });

    test('a press outside, the title, a window and a menu close it, and it opens over a page', async ({ page }) => {
        await start(page);
        await list(page, [{ name: 'Import failed' }]);
        await title(page).click();
        await expect(centre(page)).toBeVisible();
        await title(page).click();
        await expect(centre(page)).toBeHidden();

        // The bar between two controls takes no focus, so only the press can close the list.
        await title(page).click();
        await expect(centre(page)).toBeVisible();
        const [search, control] = [await boxOf(page.locator('#sb-topbar-search-toggle')), await boxOf(title(page))];
        await page.mouse.click((search.x + search.width + control.x) / 2 + 30, control.y + control.height / 2);
        await expect(centre(page)).toBeHidden();

        // A surface that a key opens takes the focus out of the list.
        await title(page).click();
        await expect(centre(page)).toBeVisible();
        await page.keyboard.press('F1');
        await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible();
        await expect(centre(page)).toBeHidden();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog', { name: 'Help' })).toHaveCount(0);

        await openPage(page, 'right:extensions');
        await title(page).click();
        await expect(entry(page, 'Import failed')).toBeVisible();
        await expect(page.locator('#sb-settings-page')).toBeVisible();
        const [x, y] = await boxOf(entry(page, 'Import failed')).then(box => [box.x + 30, box.y + box.height / 2]);
        expect(await page.evaluate(([left, top]) => document.elementFromPoint(left, top).closest('#sb-notification-list') !== null, [x, y]), 'it is above the page').toBe(true);
        await page.keyboard.press('Escape');
        await expect(centre(page)).toBeHidden();
        await expect(page.locator('#sb-settings-page'), 'Escape closes one surface').toBeVisible();

        await title(page).click();
        await page.locator('#sb-mode-toggle').click();
        await expect(page.locator('#sb-mode-menu')).toBeVisible();
        await expect(centre(page)).toBeHidden();
    });

    test.describe('with motion', () => {
        test.use({ contextOptions: { reducedMotion: 'no-preference' } });

        test('two quick deletes keep the focus in the list, and Clear leaves a message that comes while the entries slide out', async ({ page }) => {
            await start(page);
            expect(await page.evaluate(async () => (await import('/scripts/sillybunny-motion.js')).prefersReducedMotion())).toBe(false);
            await list(page, ['First', 'Second', 'Third', 'Fourth', 'Fifth'].map(name => ({ name })));
            await page.keyboard.press(await shortcut(page));
            await expect(entry(page, 'Fifth')).toBeFocused();
            await page.keyboard.press('End');
            // Both keys in one task, so that the entry before the last one is on its way out when the focus passes over it.
            await page.evaluate(() => {
                for (let press = 0; press < 2; press++) {
                    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
                }
            });
            await expect(entries(page)).toHaveText([/Fifth/, /Fourth/, /Third/]);
            await expect(entry(page, 'Third')).toBeFocused();

            await page.evaluate(() => {
                document.querySelector('.sb-notification-centre__clear').click();
                window.toastr.error('It came late.', 'Late');
            });
            await expect(entries(page)).toHaveText([/Late/]);
            await expect(clear(page)).toBeEnabled();
            await page.keyboard.press('Escape');
            await expect(centre(page)).toBeHidden();
            await title(page).click();
            await expect(entries(page)).toHaveText([/Late/]);
        });
    });

    test('Do Not Disturb strikes the bell, holds back every banner but a critical one, and is still on after a reload', async ({ page }) => {
        await start(page);
        await title(page).click();
        await doNotDisturb(page).click();
        await expect(doNotDisturb(page)).toBeChecked();
        await page.keyboard.press('Escape');
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'dnd');
        await expect(title(page)).toHaveAccessibleName(/, Notifications, Do Not Disturb$/);

        await page.evaluate(() => {
            window.toastr.error('It goes to the list.', 'Import failed');
            window.toastr.error('It has a banner.', 'Chat is not saved', { timeOut: 0, extendedTimeOut: 0 });
        });
        await expect(banner(page)).toHaveText([/Chat is not saved/]);

        await reloadApp(page);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'dnd');
        await title(page).click();
        await expect(doNotDisturb(page)).toBeChecked();
        await doNotDisturb(page).click();
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
    });

    test('fifty entries scroll inside the window, and the keyboard reaches the last one', async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            for (let index = 1; index <= 55; index++) window.toastr.error(`Text ${index}`, `Failure ${index}`);
        });
        // End in the task in which the newest entry takes the focus, while most of the entries are not drawn yet.
        await page.evaluate(() => {
            document.getElementById('sb-notification-list').addEventListener('focusin', ({ target }) => {
                target.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
            }, { once: true });
        });
        await page.keyboard.press(await shortcut(page));
        await expect(entry(page, 'Failure 6')).toBeFocused();
        await expect(entries(page)).toHaveCount(50);
        const box = await boxOf(centre(page));
        expect(box.y + box.height).toBeLessThanOrEqual(DESKTOP.height - 8);
        await page.keyboard.press('Home');
        await expect(entry(page, 'Failure 55')).toBeFocused();
        await page.keyboard.press('End');
        await expect(entry(page, 'Failure 6')).toBeFocused();
        await expect(entry(page, 'Failure 6')).toBeInViewport();
        await expect(entries(page).filter({ hasText: 'Just now' })).toHaveCount(50);
    });

    test('the title becomes a bell with the dot on its corner where it does not fit, and no control leaves the bar', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await start(page);
        await list(page, [{ name: 'Import failed' }]);
        await expect(page.locator('html')).toHaveAttribute('data-sb-topbar-title', 'icon');
        await expect(title(page)).toHaveAccessibleName(/, New Notifications$/);
        const controls = await page.locator('#sb-topbar-inner button:visible, #sb-topbar-title').evaluateAll(nodes => nodes.map((node) => {
            const { left, right, width, height } = node.getBoundingClientRect();
            return { left, right, width, height };
        }).sort((a, b) => a.left - b.left));
        expect(controls).toHaveLength(7);
        controls.forEach((control, index) => {
            expect(control.width).toBeGreaterThanOrEqual(44);
            expect(control.height).toBeGreaterThanOrEqual(44);
            expect(control.left).toBeGreaterThanOrEqual(index === 0 ? 0 : controls[index - 1].right - 0.5);
            expect(control.right).toBeLessThanOrEqual(320);
        });
        await title(page).click();
        await expect(entry(page, 'Import failed')).toBeVisible();
    });
});

test.describe('on a phone', () => {
    test.use({ viewport: PHONE, hasTouch: true, isMobile: true, contextOptions: { reducedMotion: 'no-preference' } });

    /** A finger that goes up from the handle by `distance` px in `steps` moves of `pause` ms each, and leaves. */
    async function swipeUp(page, { distance, steps, pause }) {
        const box = await boxOf(page.locator('.sb-notification-centre__handle'));
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const client = await page.context().newCDPSession(page);
        await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let step = 1; step <= steps; step++) {
            await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - distance * step / steps }] });
            // The speed of the finger is what the test is about, so the pause is a time and no condition.
            // eslint-disable-next-line playwright/no-wait-for-timeout
            await page.waitForTimeout(pause);
        }
        await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await client.detach();
    }

    const atRest = page => expect.poll(() => centre(page).evaluate(node => node.getAnimations().length)).toBe(0);

    test('it is a panel under the bar with a quarter of the window free below it, and a swipe up, Back, the title and a tap outside close it', async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            for (let index = 1; index <= 20; index++) window.toastr.error(`Text ${index}`, `Failure ${index}`);
        });
        await title(page).tap();
        await expect(entry(page, 'Failure 20')).toBeVisible();
        await atRest(page);
        const [panel, bar] = [await boxOf(centre(page)), await boxOf(page.locator('#sb-topbar-primary'))];
        expect(panel.x).toBe(8);
        expect(panel.width).toBe(PHONE.width - 16);
        expect(panel.y).toBeGreaterThan(bar.y + bar.height);
        expect(panel.y + panel.height).toBeLessThanOrEqual(PHONE.height * 0.75);

        await swipeUp(page, { distance: 30, steps: 12, pause: 40 });
        await atRest(page);
        await expect(centre(page), 'a short pull springs back').toBeVisible();
        expect((await boxOf(centre(page))).y).toBe(panel.y);
        await swipeUp(page, { distance: 200, steps: 5, pause: 12 });
        await expect(centre(page)).toBeHidden();

        await title(page).tap();
        await expect(centre(page)).toBeVisible();
        await atRest(page);
        expect((await boxOf(centre(page))).y, 'it opens at its place after a swipe').toBe(panel.y);
        await centre(page).getByText('Do Not Disturb').tap();
        await expect(doNotDisturb(page), 'a tap on the footer that is no swipe is a tap').toBeChecked();
        await centre(page).getByText('Do Not Disturb').tap();
        await expect(doNotDisturb(page)).not.toBeChecked();
        expect(await page.evaluate(() => window.SillyBunnyShell.handleBackGesture())).toBe(true);
        await expect(centre(page)).toBeHidden();

        await title(page).tap();
        await expect(centre(page)).toBeVisible();
        await title(page).tap();
        await expect(centre(page)).toBeHidden();

        await title(page).tap();
        await expect(centre(page)).toBeVisible();
        await page.touchscreen.tap(PHONE.width / 2, PHONE.height * 0.8);
        await expect(centre(page)).toBeHidden();
    });
});
