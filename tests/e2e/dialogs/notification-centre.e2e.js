import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { applyGettingStartedSettings, gettingStartedValue } from '../../support/helpers/getting-started-state.js';
import { showToasts } from '../../support/helpers/maintainer-server.js';
import { DESKTOP, PHONE } from '../../support/helpers/matrix.js';
import { NOTIFICATION_FORM_SELECTOR, TOAST_FORM_SELECTOR } from '../../support/helpers/toasts.js';
import { bootApp, reloadApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { ENGINES_TAG, EXCLUDED_FROM, inEngines } from '../../support/engines.js';

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: DESKTOP });
// Each case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 90_000 });

const title = page => page.locator('#sb-topbar-title');
const mark = page => page.locator('.sb-topbar-brand');
const centre = page => page.getByRole('dialog', { name: 'Notifications' });
const entries = page => centre(page).getByRole('listitem');
const entry = (page, name) => entries(page).filter({ hasText: name });
const banner = page => page.locator(NOTIFICATION_FORM_SELECTOR);
/** The cards of running work, which stand apart from the list. */
const works = page => centre(page).getByRole('list', { name: 'In Progress' }).getByRole('listitem');
const doNotDisturb = page => centre(page).getByRole('switch', { name: 'Do Not Disturb' });
const clear = page => centre(page).getByRole('button', { name: 'Clear All Notifications' });
const boxOf = async locator => /** @type {{ x: number, y: number, width: number, height: number }} */ (await locator.boundingBox());
/** The first press loads the list, and the title says for how long. On a busy server that can take longer than a wait for an element. */
const isLoaded = page => expect(title(page)).not.toHaveAttribute('aria-busy', 'true', { timeout: 30_000 });
/** The key of the centre: Command on Apple platforms, which Playwright's WebKit reports on every host. */
const shortcut = async page => `${await page.evaluate(async () => (await import('/scripts/sillybunny-platform.js')).isApplePlatform()) ? 'Meta' : 'Control'}+Shift+M`;

function applySettings(settings) {
    // Getting Started raises a message of its own when a chat opens.
    applyGettingStartedSettings(settings, { value: gettingStartedValue({ hidden: true }) });
    // The app's own setting, which would win over the motion preference of the test.
    settings.power_user.reduced_motion = false;
}

/**
 * Calls toastr from a script of that address, which decides whether running work has a Dismiss. A call from `page.evaluate()` has no
 * address in WebKit.
 */
async function callFrom(page, address, call) {
    await page.route(`**${address}`, route => route.fulfill({
        contentType: 'text/javascript',
        body: `export function run() {\n    const toast = ${call};\n    return toast;\n}`,
    }));
    await page.evaluate(async (path) => { window.sbWork = (await import(path)).run(); }, address);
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

        // The stops are the current entry, its own controls, Clear at the foot of the list, and the second column with its switch.
        const stops = [];
        for (let press = 0; press < 6; press++) {
            await page.keyboard.press('Tab');
            stops.push(await page.evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent || document.activeElement.getAttribute('role')));
        }
        expect(stops.slice(0, 5)).toEqual(['Dismiss', 'Restore', 'Clear All Notifications', 'Connect', 'switch']);
        await expect(entry(page, 'Second')).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(doNotDisturb(page)).toBeFocused();
        for (let press = 0; press < 3; press++) await page.keyboard.press('Shift+Tab');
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

    test('while it is open no banner shows, a new message comes to its top and is announced, and a question waits behind it', async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            window.toastr.info('Unsaved changes were made.', 'Draft', { timeOut: 0, extendedTimeOut: 0, stays: true });
            window.toastr.error('The server refused the last save.', 'Chat is not saved', { timeOut: 0, extendedTimeOut: 0 });
            window.toastr.error('It waits.', 'Import failed');
        });
        await expect(banner(page).filter({ hasText: 'Chat is not saved' })).toBeVisible();
        const question = banner(page).filter({ hasText: 'Draft' });
        await expect(question).toBeVisible();

        await title(page).click();
        await expect(entries(page)).toHaveText([/Import failed/, /Chat is not saved/]);
        await expect(question).toBeHidden();
        await expect(banner(page)).toHaveCount(1);

        await page.evaluate(() => {
            window.toastr.error('The model did not answer.', 'Reply failed');
            window.toastr.success('Settings saved');
        });
        await expect(entries(page)).toHaveText([/Reply failed/, /Import failed/, /Chat is not saved/]);
        await expect(page.locator('body > [aria-live="assertive"].sr-only')).toHaveText('Reply failedThe model did not answer.');
        await expect(page.locator(TOAST_FORM_SELECTOR), 'toasts are not the list\'s').toBeVisible();

        await page.keyboard.press('Escape');
        await expect(question).toBeVisible();
        await expect(banner(page), 'the critical message does not come back').toHaveCount(1);
        await expect(mark(page)).toHaveAttribute('data-sb-notifications', 'none');
    });

    test('a card answers the pointer and a press by what a press does, and Dismiss comes forward', async ({ page }) => {
        await start(page);
        await list(page, [{ name: 'Import failed' }, { name: 'Reply failed', opens: 'the settings' }]);
        await page.keyboard.press(await shortcut(page));
        const ink = name => entry(page, name).evaluate(card => Number(getComputedStyle(card, '::after').opacity));
        const circle = name => entry(page, name).getByRole('button', { name: 'Dismiss' }).evaluate(button => getComputedStyle(button).backgroundColor);
        await expect.poll(() => ink('Import failed')).toBe(0);
        const atRest = await circle('Import failed');
        await entry(page, 'Import failed').hover();
        await expect.poll(() => ink('Import failed')).toBeCloseTo(0.03, 3);
        await expect.poll(() => circle('Import failed')).not.toBe(atRest);
        await page.mouse.down();
        await expect.poll(() => ink('Import failed'), 'no press acts on it').toBeCloseTo(0.03, 3);
        await page.mouse.up();
        await entry(page, 'Reply failed').hover();
        await expect.poll(() => ink('Reply failed')).toBeCloseTo(0.06, 3);
        await page.mouse.down();
        await expect.poll(() => ink('Reply failed')).toBeCloseTo(0.12, 3);
        await page.mouse.move(5, 5);
        await page.mouse.up();
        expect(await pressed(page)).toEqual([]);
    });

    test('running work leaves its banner for a place apart from the list, and stays there with its Stop until its caller ends it', async ({ page }) => {
        await start(page);
        await list(page, [{ name: 'Import failed' }]);
        await callFrom(page, '/scripts/sb-test-work.js', 'window.toastr.info(\'<div>Reading the files</div><button type="button">Stop</button>\', \'Vectorizing files\', { timeOut: 0, extendedTimeOut: 0, escapeHtml: false })');
        await page.evaluate(() => void window.sbWork.find('.toast-message button').on('click', () => window.sbPressed.push('Stop')));
        await expect(banner(page).filter({ hasText: 'Vectorizing files' })).toBeVisible();
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'runs');
        await expect(title(page)).toHaveAccessibleName(/, New Notifications, In Progress$/);
        await expect(banner(page).filter({ hasText: 'Vectorizing files' }), 'the banner leaves as any other').toBeHidden({ timeout: 8000 });
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'runs');
        await page.evaluate(() => { window.sbWork[0].dataset.sbProgress = '0.25'; });
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'counts');

        await page.keyboard.press(await shortcut(page));
        await expect(entry(page, 'Import failed')).toBeFocused();
        await expect(works(page)).toHaveCount(1);
        await expect(entries(page).filter({ hasText: 'Vectorizing files' })).toHaveCount(1);
        await expect(page.locator('#sb-notification-list')).not.toContainText('Vectorizing files');
        await expect(works(page).getByRole('button')).toHaveText(['Stop']);

        await clear(page).click();
        await expect(entry(page, 'Import failed')).toHaveCount(0);
        await expect(works(page), 'Clear does not take it').toHaveCount(1);

        const stop = works(page).getByRole('button', { name: 'Stop' });
        await page.keyboard.press('Tab');
        await expect(works(page), 'Tab reaches its row, and then its Stop').toBeFocused();
        await page.keyboard.press('Tab');
        await expect(stop).toBeFocused();
        await page.keyboard.press('Enter');
        expect(await pressed(page)).toEqual(['Stop']);
        await expect(centre(page), 'the list stays open').toBeVisible();
        await expect(works(page), 'its caller ends it, not the press').toHaveCount(1);
        await page.evaluate(() => window.toastr.clear(window.sbWork));
        await expect(works(page)).toHaveCount(0);
        await expect(doNotDisturb(page), 'the focus stays in the list').toBeFocused();
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'none');
    });

    test('running work of an extension has Dismiss, which takes its card and the ring away, and under Do Not Disturb it has no banner', async ({ page }) => {
        await start(page);
        await title(page).click();
        await doNotDisturb(page).check();
        await page.keyboard.press('Escape');
        await expect(centre(page)).toBeHidden();
        await callFrom(page, '/scripts/extensions/third-party/Some-Extension/index.js', 'window.toastr.info(\'Step one\', \'Extension at work\', { timeOut: 0 })');
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'runs');
        await expect(page.locator('body > [aria-live="polite"].sr-only')).toHaveText('Extension at workStep one');
        await expect(banner(page)).toHaveCount(0);

        await title(page).click();
        await works(page).getByRole('button', { name: 'Dismiss' }).click();
        await expect(works(page)).toHaveCount(0);
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'none');
    });

    test('while a page covers the chat, a button returns to it, and the ring shows the reply that is being written', async ({ page }) => {
        await start(page);
        await selectSampleCharacter(page);
        const name = await page.evaluate(async () => (await import('/script.js')).name2);
        const chat = centre(page).getByRole('group', { name });
        await title(page).click();
        await expect(chat).toContainText('Not connected');
        await expect(chat.getByRole('button'), 'nothing lies over the chat').toHaveText(['Connect']);

        // What Generate() does at its start and at its end.
        await page.evaluate(async () => {
            const { deactivateSendButtons, eventSource, event_types, setSendButtonState } = await import('/script.js');
            setSendButtonState(true);
            await eventSource.emit(event_types.GENERATION_STARTED, 'normal', {}, false);
            deactivateSendButtons();
        });
        await expect(works(page)).toContainText('Writing a reply…');
        await expect(works(page).getByRole('button')).toHaveText(['Stop']);
        await expect(mark(page), 'the chat shows its reply itself').toHaveAttribute('data-sb-work', 'none');
        await page.keyboard.press('Escape');

        await openPage(page, 'right:extensions');
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'runs');
        await title(page).click();
        const back = chat.getByRole('button', { name });
        await back.focus();
        await page.keyboard.press('Enter');
        await expect(centre(page)).toBeHidden();
        await expect(page.locator('#sb-settings-page')).toBeHidden();
        await expect(mark(page)).toHaveAttribute('data-sb-work', 'none');

        await page.evaluate(async () => (await import('/script.js')).activateSendButtons());
        await title(page).click();
        await expect(works(page)).toHaveCount(0);
    });

    test('two columns: Tab stops once in each part and then at its foot, and the arrow keys stay in a part', async ({ page }) => {
        await start(page);
        await selectSampleCharacter(page);
        await list(page, [{ name: 'First' }, { name: 'Second' }]);
        await callFrom(page, '/scripts/sb-test-work.js', '[\'Reading\', \'Writing\'].map(name => window.toastr.info(`${name} it<button type="button">Stop</button>`, name, { timeOut: 0, escapeHtml: false }))');
        await page.keyboard.press(await shortcut(page));
        await expect(entry(page, 'Second')).toBeFocused();
        const [entryBox, chatBox] = [await boxOf(entry(page, 'Second')), await boxOf(centre(page).getByRole('group'))];
        expect(chatBox.x, 'the second column stands beside the list').toBeGreaterThan(entryBox.x + entryBox.width);
        expect(Math.abs(chatBox.y - entryBox.y)).toBeLessThanOrEqual(1);
        const [clearBox, quietBox] = [await boxOf(clear(page)), await boxOf(doNotDisturb(page))];
        expect(Math.abs(clearBox.y + clearBox.height / 2 - quietBox.y - quietBox.height / 2), 'the two feet are on one line').toBeLessThanOrEqual(1);

        const connect = centre(page).getByRole('button', { name: 'Connect' });
        for (const stop of [entry(page, 'Second').getByRole('button', { name: 'Dismiss' }), clear(page), connect, doNotDisturb(page), entry(page, 'Second')]) {
            await page.keyboard.press('Tab');
            await expect(stop).toBeFocused();
        }
        await connect.focus();
        await page.keyboard.press('ArrowDown');
        await expect(works(page).nth(0)).toBeFocused();
        await page.keyboard.press('End');
        await expect(works(page).nth(1)).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(works(page).nth(1).getByRole('button', { name: 'Stop' })).toBeFocused();
        await page.keyboard.press('Home');
        await expect(connect).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(clear(page)).toBeFocused();
    });

    test('a second press after Stop hits nothing that has moved under the pointer', async ({ page }) => {
        await start(page);
        await list(page, [{ name: 'Import failed', opens: 'the entry' }]);
        await callFrom(page, '/scripts/sb-test-work.js', `['Reading', 'Writing', 'Drawing'].map((name) => {
            const $toast = window.toastr.info(name + ' it<button type="button">Stop</button>', name, { timeOut: 0, escapeHtml: false });
            $toast.find('.toast-message button').on('click', () => { window.sbPressed.push(name); window.toastr.clear($toast); });
            return $toast;
        })`);
        await title(page).click();
        await expect(works(page)).toHaveCount(3);
        const place = await boxOf(works(page).nth(0).getByRole('button', { name: 'Stop' }));
        const middle = [place.x + place.width / 2, place.y + place.height / 2];
        // The rule holds for half a second, which a slow machine lets pass between the two presses.
        await page.evaluate(() => { const at = performance.now(); performance.now = () => at; });
        await page.mouse.click(...middle);
        await expect(works(page)).toHaveCount(2);
        await page.mouse.click(...middle);
        expect(await pressed(page), 'the next Stop has come under the pointer').toEqual(['Reading']);
        await page.evaluate(() => { delete performance.now; });
        await expect(async () => {
            await page.mouse.click(...middle);
            expect(await pressed(page), 'and it takes a press a moment later').toEqual(['Reading', 'Writing']);
        }).toPass({ timeout: 5000 });

        await works(page).getByRole('button', { name: 'Stop' }).focus();
        await page.keyboard.press('Enter');
        await expect(works(page)).toHaveCount(0);
        await expect(centre(page).getByText('No Tasks')).toBeVisible();
        await expect(doNotDisturb(page), 'the last task gives the focus to the switch').toBeFocused();
    });

    test('a message shows who it is about, with its status as a mark, as a banner and in the list', async ({ page }) => {
        await start(page);
        const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters.find(({ name }) => /Seraphina/.test(name)).avatar);
        await page.evaluate(from => void window.toastr.error('It was not saved.', 'Seraphina', { from: { avatar: from } }), avatar);
        const image = card => card.locator('.sb-notification-picture > img');
        await expect(image(banner(page))).toHaveAttribute('src', new RegExp(`type=avatar&file=${encodeURIComponent(avatar)}`));
        const statusOf = card => card.locator('.sb-notification-picture').evaluate(node => getComputedStyle(node, '::after').content);
        expect(await statusOf(banner(page))).not.toBe('none');
        await title(page).click();
        await expect(image(entry(page, 'Seraphina'))).toBeVisible();
        expect(await statusOf(entry(page, 'Seraphina'))).not.toBe('none');
        await expect(entry(page, 'Seraphina').locator('.sb-notification-picture')).toHaveCount(1);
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

    test('it closes a menu that is open, and gives the focus back to a control that is still there', async ({ page }) => {
        await start(page);
        await quietChatForSmoke(page);
        await selectSampleCharacter(page);
        await list(page, [{ name: 'Import failed' }]);
        const menus = [['#sb-mode-toggle', '#sb-mode-menu'], ['#options_button', '#options'], ['#extensionsMenuButton', '#extensionsMenu']];
        for (const [opener, menu] of menus) {
            for (const open of [async () => page.keyboard.press(await shortcut(page)), () => title(page).click()]) {
                await page.locator(opener).click();
                await expect(page.locator(menu)).toBeVisible();
                await open();
                // The menu of the chat modes starts to load Conversation mode, and the list waits in the same queue.
                await isLoaded(page);
                await expect(entry(page, 'Import failed')).toBeVisible();
                await expect(page.locator(menu), `${menu} closes`).toBeHidden();
                await expect(centre(page), 'and the list stays').toBeVisible();
                await page.keyboard.press('Escape');
                await expect(centre(page)).toBeHidden();
                expect(await page.evaluate(() => document.activeElement?.getClientRects().length), 'the focus is on something that is drawn').toBeGreaterThan(0);
                await expect(page.locator('body')).not.toBeFocused();
            }
        }
    });

    for (const how of ['Escape', 'a press elsewhere', 'a window that a key opens']) {
        test(`a first open that the user gives up on while it loads does not come: ${how}`, async ({ page }) => {
            await start(page);
            await list(page, [{ name: 'Import failed' }]);
            /** @type {(value?: unknown) => void} */
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            await page.route(/sillybunny-notification-centre\.js/, async (route) => {
                await held;
                await route.fallback();
            });
            const [search, control] = [await boxOf(page.locator('#sb-topbar-search-toggle')), await boxOf(title(page))];
            const givingUp = {
                'Escape': () => page.keyboard.press('Escape'),
                'a press elsewhere': () => page.mouse.click((search.x + search.width + control.x) / 2 + 30, control.y + control.height / 2),
                'a window that a key opens': async () => {
                    await page.keyboard.press('F1');
                    // Help loads its own files, one after the other.
                    await expect(page.getByRole('dialog', { name: 'Help' })).toBeVisible({ timeout: 30_000 });
                },
            };
            const requested = page.waitForRequest(/sillybunny-notification-centre\.js/);
            await title(page).click();
            await expect(title(page)).toHaveAttribute('aria-busy', 'true');
            await givingUp[how]();
            if (how !== 'a window that a key opens') await expect(title(page)).not.toHaveAttribute('aria-busy');
            await requested;
            const loaded = page.waitForResponse(/sillybunny-notification-centre\.js/);
            release();
            await loaded;
            // The module has run, and the open that waited for it would have come with it.
            await page.evaluate(() => import('/scripts/sillybunny-notification-centre.js').then(() => new Promise(resolve => setTimeout(resolve, 300))));
            await expect(page.locator('#sb-notification-centre')).toBeHidden();
            await expect(title(page)).not.toHaveAttribute('aria-busy');
            // It closes the window, and nothing happens where there is none.
            await page.keyboard.press('Escape');
            await expect(page.getByRole('dialog', { name: 'Help' })).toHaveCount(0);
            await title(page).click();
            await expect(entry(page, 'Import failed')).toBeVisible();
        });
    }

    test('the first press shows at once, asks for everything in one go, and opens with the row of work that has begun', async ({ page }) => {
        await start(page);
        const files = ['centre', 'kept', 'picture', 'side', 'swipe'].map(part => `sillybunny-notification-${part}.js`)
            .concat('sillybunny-press-guard.js', 'sillybunny-running-work.js', 'sillybunny-open-chat.js', 'personas.js');
        // WebKit asks again for a file that is still loading when another one imports it, and waits for both answers. So a release holds for
        // every request of the file, also for one that comes later.
        const held = new Map(files.map((file) => {
            let release = () => {};
            const released = new Promise((resolve) => { release = resolve; });
            return [file, { release, released }];
        }));
        const asked = new Set();
        await page.route(url => files.some(file => url.pathname.endsWith(`/${file}`)), async (route) => {
            const file = new URL(route.request().url()).pathname.split('/').pop();
            asked.add(file);
            await held.get(file).released;
            await route.fallback();
        });
        // What the list says in the moment in which it opens.
        await page.evaluate(async () => {
            const control = document.getElementById('sb-topbar-title');
            new MutationObserver(() => {
                if (control.getAttribute('aria-expanded') === 'true') window.sbFirst ??= document.getElementById('sb-notification-centre').textContent;
            }).observe(control, { attributes: true, attributeFilter: ['aria-expanded'] });
            const { showRunningWork } = await import('/scripts/sillybunny-request-errors.js');
            showRunningWork('test', { title: 'Work that runs', text: 'Writing…' });
        });
        const resting = await title(page).evaluate(node => getComputedStyle(node).backgroundColor);
        await title(page).click();
        await page.mouse.move(0, 400);
        await expect(title(page)).toHaveAttribute('aria-busy', 'true');
        await expect(title(page)).not.toHaveCSS('background-color', resting);
        // None of them is answered yet.
        await expect.poll(() => [...asked].sort()).toEqual([...files].sort());

        // The row's own file is the last to come.
        const others = files.filter(file => file !== 'sillybunny-running-work.js');
        const loaded = Promise.all(others.map(file => page.waitForResponse(response => response.url().includes(file)).then(response => response.finished())));
        others.forEach(file => held.get(file).release());
        await loaded;
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
        await expect(title(page)).toHaveAttribute('aria-busy', 'true');
        held.get('sillybunny-running-work.js').release();
        await isLoaded(page);
        await expect(centre(page)).toBeVisible();
        expect(await page.evaluate(() => window.sbFirst)).toContain('Work that runs');
        await expect(title(page)).not.toHaveAttribute('aria-busy');
    });

    test('a card that its caller removes from the page leaves the focus in the list, and the last one leaves the empty page', async ({ page }) => {
        await start(page);
        await list(page, ['First', 'Second', 'Third'].map(name => ({ name })));
        await page.keyboard.press(await shortcut(page));
        await expect(entry(page, 'Third')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(entry(page, 'Second')).toBeFocused();
        const removeCard = name => page.evaluate(text => [...document.querySelectorAll('#sb-notification-list > *')].find(card => card.textContent.includes(text)).remove(), name);
        await removeCard('Second');
        await expect(entry(page, 'First'), 'the next entry takes the focus').toBeFocused();
        await removeCard('First');
        await expect(entry(page, 'Third'), 'and after the last one, the entry before it').toBeFocused();
        await removeCard('Third');
        await expect(doNotDisturb(page)).toBeFocused();
        await expect(centre(page).getByText('No Notifications')).toBeVisible();
        await expect(clear(page)).toBeHidden();

        // A message that is gone before the frame in which it would have come into the list.
        await page.evaluate(() => {
            window.toastr.error('It was a mistake.', 'Withdrawn')[0].remove();
        });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expect(centre(page).getByText('No Notifications')).toBeVisible();
        expect(await page.evaluate(async () => (await import('/scripts/sillybunny-toast-motion.js')).notificationStore.entries.length)).toBe(0);
        await page.keyboard.press('Tab');
        await expect(doNotDisturb(page), 'no Tab stop is on a card that is gone').toBeFocused();
    });

    test('a message that reads from right to left does so in the list too', async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            window.toastr.error('אי אפשר לשמור', 'שמירה', { rtl: true, timeOut: 1, extendedTimeOut: 1 });
            window.toastr.error('It reads from left to right.', 'Import failed', { timeOut: 1, extendedTimeOut: 1 });
        });
        await expect.poll(() => page.locator('#sb-notification-list > *').count()).toBe(2);
        await title(page).click();
        const directionOf = locator => locator.evaluate(node => getComputedStyle(node).direction);
        expect(await directionOf(entry(page, 'שמירה'))).toBe('rtl');
        expect(await directionOf(entry(page, 'Import failed'))).toBe('ltr');
        const [card, dismiss] = [await boxOf(entry(page, 'שמירה')), await boxOf(entry(page, 'שמירה').getByRole('button', { name: 'Dismiss' }))];
        expect(dismiss.x + dismiss.width / 2, 'Dismiss is at the end of the row').toBeLessThan(card.x + card.width / 2);
    });

    test.describe('with motion', () => {
        test.use({ contextOptions: { reducedMotion: 'no-preference' } });

        test('two messages at once scale into the open list, and a burst comes in without motion and is drawn whole', async ({ page }) => {
            await start(page);
            await title(page).click();
            await expect(centre(page).getByText('No Notifications')).toBeVisible();
            await page.evaluate(() => {
                window.sbMoved = [];
                const animate = Element.prototype.animate;
                Element.prototype.animate = function (...args) {
                    // The light of a new entry moves nothing, and it is drawn on a pseudo-element.
                    if (this.parentElement?.id === 'sb-notification-list' && !args[1]?.pseudoElement) window.sbMoved.push(this.querySelector('.toast-title').textContent);
                    return animate.apply(this, args);
                };
                window.toastr.error('It waits.', 'First');
                window.toastr.error('It waits.', 'Second');
            });
            await expect(entries(page)).toHaveText([/Second/, /First/]);
            expect(await page.evaluate(() => window.sbMoved.sort())).toEqual(['First', 'Second']);

            await page.evaluate(async () => {
                window.sbMoved = [];
                for (let index = 1; index <= 30; index++) {
                    window.toastr.error(`Text ${index}`, `Failure ${index}`);
                    await new Promise(resolve => setTimeout(resolve, 5));
                }
            });
            await expect(entries(page)).toHaveCount(32);
            await expect(entries(page).first()).toContainText('Failure 30');
            expect(await page.evaluate(() => window.sbMoved.length), 'the first of a burst can still move').toBeLessThanOrEqual(3);
            await expect(centre(page).getByText('Just now')).toHaveCount(32);
        });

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
        // End and Delete in the task in which the newest entry takes the focus, while most of the entries are not drawn yet.
        await page.evaluate(() => {
            document.getElementById('sb-notification-list').addEventListener('focusin', ({ target }) => {
                const press = (node, key) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
                press(target, 'End');
                press(document.activeElement, 'Delete');
            }, { once: true });
        });
        await page.keyboard.press(await shortcut(page));
        await expect(entry(page, 'Failure 7'), 'the entry before the last one has the focus').toBeFocused();
        await expect(entries(page)).toHaveCount(49);
        await page.evaluate(() => window.toastr.error('Text 56', 'Failure 56'));
        await expect(entries(page)).toHaveCount(50);
        const box = await boxOf(centre(page));
        expect(box.y + box.height).toBeLessThanOrEqual(DESKTOP.height - 8);
        await page.keyboard.press('Home');
        await expect(entry(page, 'Failure 56')).toBeFocused();
        await page.keyboard.press('End');
        await expect(entry(page, 'Failure 7')).toBeFocused();
        await expect(entry(page, 'Failure 7')).toBeInViewport();
        await expect(entries(page).filter({ hasText: 'Just now' })).toHaveCount(50);
    });

    test('the title becomes a bell with the dot on its corner where it does not fit, and no control leaves the bar, at every size of the buttons', async ({ page }) => {
        await page.setViewportSize({ width: 320, height: 640 });
        await start(page);
        await list(page, [{ name: 'Import failed' }]);
        for (const scale of [1, 1.1, 1.3]) {
            // The setting writes this property.
            await page.evaluate((value) => {
                document.documentElement.style.setProperty('--sb-mobile-button-scale', String(value));
                window.dispatchEvent(new Event('resize'));
            }, scale);
            await expect(page.locator('html')).toHaveAttribute('data-sb-topbar-title', 'icon');
            await expect(title(page)).toHaveAccessibleName(/, New Notifications$/);
            await expect.poll(async () => {
                const controls = await page.locator('#sb-topbar-inner button:visible, #sb-topbar-title').evaluateAll(nodes => nodes.map((node) => {
                    const { left, right, width, height } = node.getBoundingClientRect();
                    return { left, right, width, height };
                }).sort((a, b) => a.left - b.left));
                return controls.map((control, index) => ({
                    isTarget: control.width >= 44 && control.height >= 44,
                    startsAfterTheOneBefore: control.left >= (index === 0 ? 0 : controls[index - 1].right - 0.5),
                    isInTheWindow: control.right <= 320,
                }));
            }, { message: `buttons at ${scale * 100}%` }).toEqual(new Array(7).fill({ isTarget: true, startsAfterTheOneBefore: true, isInTheWindow: true }));
        }
        await title(page).click();
        await expect(entry(page, 'Import failed')).toBeVisible();
        await page.keyboard.press('Escape');

        // An extension adds its button, and the title has the room that is left.
        await page.evaluate(() => document.querySelector('#rightNavHolder').insertAdjacentHTML('afterend',
            '<div id="an-extension" class="drawer"><div class="drawer-toggle drawer-header"><div class="drawer-icon fa-solid fa-layer-group fa-fw closedIcon"></div></div></div>'));
        await expect(page.locator('#sb-topbar-inner #an-extension')).toBeVisible();
        await expect.poll(() => page.locator('#sb-topbar-inner button:visible, #sb-topbar-title, #an-extension').evaluateAll((nodes) => {
            const boxes = nodes.map(node => node.getBoundingClientRect()).sort((a, b) => a.left - b.left);
            return boxes.every((box, index) => box.width > 0 && box.right <= 320 && (index === 0 || box.left >= boxes[index - 1].right - 0.5));
        })).toBe(true);
    });
});

test('a message that the app raises as it starts has its card, its button and its place in the list', async ({ page }) => {
    await page.addInitScript(() => {
        // The app starts at this event, so nothing of it speaks before.
        document.addEventListener('DOMContentLoaded', () => window.toastr?.error('Refresh the page.', 'Startup error', { timeOut: 0, extendedTimeOut: 0 }), { capture: true });
    });
    await bootApp(page, { writes: 'stubbed', settings: applySettings });
    await showToasts(page);
    const card = page.locator('#toast-container > .sb-form-notification', { hasText: 'Startup error' });
    await expect(card).toBeVisible();
    await expect(card.getByRole('button', { name: 'Dismiss' })).toBeVisible();
    await title(page).click();
    await expect(entry(page, 'Startup error')).toBeVisible();
});

test('a failure of the app that offers its details is one entry while the details are the same', async ({ page }) => {
    await start(page);
    const counts = await page.evaluate(async () => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        notificationStore.setDoNotDisturb(true);
        const { eventSource, event_types } = await import('/scripts/events.js');
        const { ToolManager } = await import('/scripts/tool-calling.js');
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        const { isWebLlmSupported } = await import('/scripts/extensions/shared.js');
        if (!('gpu' in navigator)) Object.defineProperty(navigator, 'gpu', { value: {} });
        const toolError = cause => ToolManager.showToolCallError([new Error('It did not answer', { cause })]);
        // The Restore of the tag manager, without its window and without the file chooser.
        const input = Object.assign(document.createElement('input'), { type: 'file', id: 'tag_view_restore_input' });
        const restore = Object.assign(document.createElement('div'), { className: 'tag_view_restore' });
        document.body.append(input, restore);
        input.addEventListener('click', event => event.preventDefault());
        restore.click();
        const backup = async (name) => {
            const newest = () => notificationStore.entries[0]?.entry.element;
            const before = newest();
            const file = new File([JSON.stringify({ tags: [{ name }], tag_map: {} })], 'tags.json');
            Object.defineProperty(input, 'files', { configurable: true, value: [file] });
            input.dispatchEvent(new Event('change'));
            for (let wait = 0; wait < 100 && newest() === before; wait++) {
                /** @type {HTMLElement|null} */ (document.querySelector('dialog.popup[open] .popup-button-cancel'))?.click();
                await new Promise(resolve => setTimeout(resolve, 50));
            }
        };
        const callers = {
            script: [() => executeSlashCommandsWithOptions('/no-such-command'), () => executeSlashCommandsWithOptions('/another-command')],
            execution: ['one', 'two'].map(name => () => executeSlashCommandsWithOptions(`/run ${name}`, { handleExecutionErrors: true })),
            tools: [() => toolError('search'), () => toolError('dice')],
            tags: [() => backup('No ID'), () => backup('No ID either')],
            reload: [() => {
                $('#experimental_macro_engine').trigger('input');
                return eventSource.emit(event_types.SETTINGS_UPDATED);
            }],
            webLlm: [() => {
                sessionStorage.removeItem('webllm_extension_warning_shown');
                return isWebLlmSupported();
            }],
        };
        const result = {};
        for (const [name, failures] of Object.entries(callers)) {
            notificationStore.clear();
            for (const fail of failures) {
                for (let time = 0; time < 3; time++) await fail();
            }
            // A critical one is a banner, and the others are in the list.
            result[name] = [...document.querySelectorAll('.sb-form-notification')].filter(card => notificationStore.has(card)).length;
        }
        notificationStore.setDoNotDisturb(false);
        return result;
    });
    expect(counts).toEqual({ script: 2, execution: 2, tools: 2, tags: 2, reload: 1, webLlm: 1 });
});

test.describe('a toast over the open list', () => {
    test.use({ contextOptions: { reducedMotion: 'no-preference' } });

    /** Where the one toast stands, and what of the panel it lies over. */
    const look = page => page.evaluate(() => {
        // The panel has no footer before the first open.
        const box = node => node?.getBoundingClientRect() ?? new DOMRect();
        const over = (first, second) => first.left < second.right && second.left < first.right && first.top < second.bottom && second.top < first.bottom;
        const toast = box(document.querySelector('#sb-toast-overlay > .sb-form-toast'));
        const panel = box(document.getElementById('sb-notification-centre'));
        // The feet of the two columns stand on one line.
        const base = box([...document.querySelectorAll('.sb-notification-centre__foot')].find(foot => foot.offsetHeight > 0));
        return { overBase: over(toast, base), overPanel: over(toast, panel), aboveBase: Math.round(base.top - toast.bottom), belowPanel: Math.round(toast.top - panel.bottom), fromEdge: Math.round(innerHeight - toast.bottom) };
    });
    const rest = (page, expected) => expect.poll(() => look(page)).toMatchObject(expected);
    const say = page => page.evaluate(() => { window.toastr.success('48 characters, 112 chats', '', { timeOut: 60_000 }); });
    const setPosition = (page, position) => page.evaluate(async (where) => {
        window.toastr.clear(undefined, { force: true });
        (await import('/scripts/sillybunny-toast-motion.js')).setToastPosition(where);
    }, position);
    const fill = (page, count) => page.evaluate(async (all) => {
        const { notificationStore } = await import('/scripts/sillybunny-toast-motion.js');
        notificationStore.setDoNotDisturb(true);
        for (let index = 1; index <= all; index++) window.toastr.error(`Text ${index}`, `Failure ${index}`);
        notificationStore.setDoNotDisturb(false);
    }, count);

    test('at the bottom goes above the footer of a list that reaches its place, also as the list grows and shrinks, and comes back after it', async ({ page }) => {
        await start(page);
        await setPosition(page, 'toast-bottom-center');
        await say(page);
        await rest(page, { fromEdge: 24 });
        await title(page).click();
        await expect(centre(page)).toBeVisible();
        await rest(page, { overPanel: false, fromEdge: 24 });

        await fill(page, 30);
        await rest(page, { overBase: false, overPanel: true, aboveBase: 24 });
        await clear(page).click();
        await expect(entries(page)).toHaveCount(0);
        await rest(page, { overPanel: false, fromEdge: 24 });
        await fill(page, 30);
        await rest(page, { aboveBase: 24 });
        await page.keyboard.press('Escape');
        await expect(centre(page)).toBeHidden();
        await rest(page, { fromEdge: 24 });
    });

    test('that comes while the list is open comes in at its place, and one beside the list stays where it is', async ({ page }) => {
        await start(page);
        await fill(page, 30);
        await setPosition(page, 'toast-bottom-center');
        await title(page).click();
        await expect(entries(page)).toHaveCount(30);
        const tops = await page.evaluate(async () => {
            window.toastr.success('48 characters, 112 chats', '', { timeOut: 60_000 });
            const seen = new Set();
            for (let frame = 0; frame < 20; frame++) {
                await new Promise(requestAnimationFrame);
                seen.add(Math.round(document.getElementById('sb-toast-overlay').getBoundingClientRect().bottom));
            }
            return [...seen];
        });
        expect(tops, 'the strip that it slides in does not move under it').toHaveLength(1);
        await rest(page, { aboveBase: 24 });

        await setPosition(page, 'toast-bottom-right');
        await say(page);
        await rest(page, { overPanel: false, fromEdge: 24 });
    });

    test('at the top goes below a short list, and above the footer of a long one', async ({ page }) => {
        await start(page);
        await setPosition(page, 'toast-top-center');
        await fill(page, 1);
        await title(page).click();
        await expect(entry(page, 'Failure 1')).toBeVisible();
        await say(page);
        await rest(page, { overPanel: false, belowPanel: 24 });
        await fill(page, 30);
        await rest(page, { overBase: false, overPanel: true, aboveBase: 24 });
        await page.keyboard.press('Escape');
        await expect(centre(page)).toBeHidden();
        await expect.poll(() => page.evaluate(() => Math.round(document.querySelector('#sb-toast-overlay > .sb-form-toast').getBoundingClientRect().top - document.getElementById('sb-topbar-primary').getBoundingClientRect().bottom))).toBeLessThan(40);
    });
});

test.describe('on a phone', () => {
    test.use({ viewport: PHONE, hasTouch: true, isMobile: true, contextOptions: { reducedMotion: 'no-preference' } });

    /** A finger that goes up from the handle by `distance` px in `steps` moves of `pause` ms each, by its own clock, and leaves. */
    async function swipeUp(page, { distance, steps, pause }) {
        const box = await boxOf(page.locator('.sb-notification-centre__handle'));
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        const client = await page.context().newCDPSession(page);
        const start = Date.now() / 1000;
        const touch = (type, step, touchPoints) => client.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: start + step * pause / 1000 });
        await touch('touchStart', 0, [{ x, y }]);
        for (let step = 1; step <= steps; step++) {
            await touch('touchMove', step, [{ x, y: y - distance * step / steps }]);
        }
        await touch('touchEnd', steps + 1, []);
        await client.detach();
    }

    const atRest = page => expect.poll(() => centre(page).evaluate(node => node.getAnimations().length)).toBe(0);

    /** The corner of the first entry runs parallel to the panel's when its radius is the panel's less the room between the two. */
    async function expectParallelCorners(page) {
        await atRest(page);
        const { panel, entry: first, room } = await centre(page).evaluate((node) => {
            const card = node.querySelector('#sb-notification-list > .sb-form-notification');
            const [outer, inner] = [node, card].map(part => part.getBoundingClientRect());
            const [ofPanel, ofEntry] = [node, card].map(part => Number.parseFloat(getComputedStyle(part).borderTopLeftRadius));
            return { panel: ofPanel, entry: ofEntry, room: [inner.left - outer.left, inner.top - outer.top] };
        });
        expect(room.map(distance => Math.round(panel - distance)), 'the radius that is parallel, by the room at the side and at the top').toEqual([first, first]);
    }

    // Firefox has no `isMobile` contexts: Playwright refuses the option there.
    const onPhones = { tag: [ENGINES_TAG, EXCLUDED_FROM.firefox] };

    test('one task has its row below the list, and more fold into a heading that opens over the list, whose first entry stays whole', onPhones, async ({ page }) => {
        await start(page);
        await list(page, ['A', 'B', 'C', 'D', 'E', 'F'].map(name => ({ name: `Failure ${name}` })));
        const work = names => callFrom(page, '/scripts/sb-test-work.js', `${JSON.stringify(names)}.map(name => window.toastr.info(name + ' it<button type="button">Stop</button>', name, { timeOut: 0, escapeHtml: false }))`);
        await title(page).tap();
        await expect(centre(page).getByText('In Progress')).toBeHidden();
        await expect(centre(page).getByText('No Tasks')).toBeHidden();
        await work(['Reading']);
        await expect(works(page)).toHaveCount(1);
        const heading = centre(page).getByRole('button', { name: /^In Progress/ });
        await expect(heading, 'one row does not fold').toHaveCount(0);
        await expect(centre(page).getByRole('heading', { name: 'In Progress' })).toBeVisible();
        const row = await boxOf(works(page));
        expect(row.y).toBeGreaterThan((await boxOf(page.locator('.sb-notification-centre__view'))).y);

        await page.evaluate(() => window.toastr.info('Writing it', 'Writing', { timeOut: 0 }));
        await expect(heading).toHaveAttribute('aria-expanded', 'false');
        await expect(heading).toContainText('2');
        await expect(works(page)).toHaveCount(0);
        await page.evaluate(() => ['Drawing', 'Loading', 'Sending'].forEach(name => window.toastr.info(`${name} it`, name, { timeOut: 0 })));
        await expect(heading).toContainText('5');
        await heading.tap();
        await expect(works(page)).toHaveCount(5);
        const whole = async () => {
            const [first, view, panel] = [await boxOf(entry(page, 'Failure F')), await boxOf(page.locator('.sb-notification-centre__view')), await boxOf(centre(page))];
            return { first: first.y >= view.y - 1 && first.y + first.height <= view.y + view.height + 1, panel: panel.y + panel.height <= PHONE.height };
        };
        await expect.poll(whole).toEqual({ first: true, panel: true });
        await heading.tap();
        await expect(works(page)).toHaveCount(0);

        await heading.focus();
        await page.evaluate(() => ['Writing', 'Drawing', 'Loading', 'Sending'].forEach(name => window.toastr.clear(window.$('.toast').filter((_, card) => card.textContent.includes(`${name} it`)))));
        await expect(works(page)).toHaveCount(1);
        await expect(works(page), 'the heading is no button for one task, and its focus goes to the row').toBeFocused();
    });

    test('no first word breaks beside the time, and a long name of an extension leaves the time in its card', onPhones, async ({ page }) => {
        await start(page);
        await page.evaluate(() => {
            document.documentElement.style.setProperty('--fontScale', '2');
            window.toastr.error('It is over.', 'Configuration is missing', { from: { extension: 'third-party/SillyTavern-WorldInfo-Recommender' } });
            window.toastr.error('It did not answer.', 'Couldn’t load the list');
        });
        await title(page).tap();
        await expect(entry(page, 'Couldn’t load the list')).toBeVisible();
        const look = await page.evaluate(() => [...document.querySelectorAll('#sb-notification-list > .toast')].map((card) => {
            const text = card.querySelector('.toast-title').lastChild;
            const word = document.createRange();
            word.setStart(text, 0);
            word.setEnd(text, text.data.indexOf(' '));
            const [box, time] = [card, card.querySelector('.sb-notification-time')].map(node => node.getBoundingClientRect());
            return { lines: new Set([...word.getClientRects()].map(({ top }) => Math.round(top))).size, isInside: time.left >= box.left && time.right <= box.right };
        }));
        expect(look).toEqual([{ lines: 1, isInside: true }, { lines: 1, isInside: true }]);
    });

    test('a window with room for two columns has them, whatever the device is', onPhones, async ({ page }) => {
        await page.setViewportSize({ width: 844, height: 390 });
        await start(page);
        await list(page, [{ name: 'Import failed' }]);
        await title(page).tap();
        await expect(centre(page).getByText('No Tasks')).toBeVisible();
        const [first, quiet] = [await boxOf(entry(page, 'Import failed')), await boxOf(doNotDisturb(page))];
        expect(quiet.x).toBeGreaterThan(first.x + first.width);
        const clearBox = await boxOf(clear(page));
        expect(Math.abs(clearBox.y + clearBox.height / 2 - quiet.y - quiet.height / 2), 'the two feet are on one line').toBeLessThanOrEqual(1);
        expect(Math.abs(clearBox.x - first.x), 'Clear is at the start of the list').toBeLessThanOrEqual(1);
        await expectParallelCorners(page);
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(centre(page).getByText('No Tasks')).toBeHidden();
        await expect(doNotDisturb(page)).toBeVisible();
        await expectParallelCorners(page);
        const panel = await boxOf(centre(page));
        const middle = panel.x + panel.width / 2;
        const [startBox, endBox] = [await boxOf(clear(page)), await boxOf(doNotDisturb(page))];
        expect(startBox.x + startBox.width).toBeLessThan(middle);
        expect(endBox.x).toBeGreaterThan(middle);
        await clear(page).focus();
        await page.keyboard.press('Tab');
        await expect(doNotDisturb(page), 'Tab goes from the start of the foot to its end').toBeFocused();
        await clear(page).tap();
        await expect(clear(page)).toBeHidden();
        await atRest(page);
        expect((await boxOf(doNotDisturb(page))).x, 'the switch keeps its place without Clear').toBe(endBox.x);
    });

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

        expect(panel.height * 0.3, 'the flick is too short to close it by its distance').toBeGreaterThan(125);
        await swipeUp(page, { distance: 120, steps: 3, pause: 8 });
        await expect(centre(page), 'a short, fast flick closes it').toBeHidden();
        await title(page).tap();
        await expect(centre(page)).toBeVisible();
        await atRest(page);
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
