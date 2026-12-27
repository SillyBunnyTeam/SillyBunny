import { expect, test } from '@playwright/test';
import { quietChatForSmoke, selectSampleCharacter } from '../../support/helpers/chat-scroll-regression-helpers.js';
import { uniquePersona } from '../../support/helpers/conversation-seed.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { bootWithPersonas } from '../../support/helpers/persona-pages.js';

test.use({ contextOptions: { reducedMotion: 'reduce' }, viewport: { width: 1440, height: 900 } });
// Each case boots the whole app, which can use most of the default 30 s when several workers share one server.
test.describe.configure({ timeout: 90_000 });

const NAMES = ['Ann', 'Ben', 'Cat', 'Dan', 'Eve', 'Fay', 'Gus', 'Hal', 'Ida', 'Jon', 'Kay', 'Lea', 'Max', 'Nia', 'Oli', 'Pam', 'Quin', 'Ray', 'Sue', 'Tom'];

/** The app with twenty personas, Ann in use with two Scenario Notes, Ben in the closed folder Travels, and a chat that is open. */
async function start(page) {
    const personas = Object.fromEntries(NAMES.map(name => [name, uniquePersona()]));
    await bootWithPersonas(page, { library: NAMES.map(name => ({ avatar: personas[name], name, title: `${name} the tester` })) });
    await page.evaluate(async ({ ann, ben }) => {
        const { power_user } = await import('/scripts/power-user.js');
        const { createFolder, setFolder } = await import('/scripts/sillybunny-folders.js');
        const { setUserAvatar } = await import('/scripts/personas.js');
        const { setPersonasFavorite } = await import('/scripts/sillybunny-persona-labels.js');
        power_user.persona_descriptions[ann].appendices = [{ id: 'heist', name: 'Heist', description: 'Planning a job.' }, { id: 'night', name: 'Night Shift', description: 'After hours.' }];
        const folder = createFolder('personas', 'Travels', { expanded: false });
        setFolder('personas', [ben], folder.id ?? folder);
        await setPersonasFavorite([ann], true);
        await setUserAvatar(ann, { toastPersonaNameChange: false });
    }, { ann: personas.Ann, ben: personas.Ben });
    await quietChatForSmoke(page);
    await selectSampleCharacter(page);
    return personas;
}

const switcher = page => page.getByRole('dialog', { name: 'Quick Switcher' });
const field = page => page.getByRole('combobox', { name: 'Search Personas' });
const row = (page, name) => page.getByRole('treeitem', { name: new RegExp(`^${name}`) });
const bubble = page => page.locator('#sb-persona-bubble');
/** The key of the switcher: Command on Apple platforms, which Playwright's WebKit reports on every host. */
const shortcut = async (page, key) => `${await page.evaluate(async () => (await import('/scripts/sillybunny-platform.js')).isApplePlatform()) ? 'Meta' : 'Control'}+${key}`;
const activePersona = page => page.evaluate(async () => (await import('/scripts/personas.js')).user_avatar);

inEngines(() => {
    test('opens over the persona button at the persona in use, and leaves without a change', async ({ page }) => {
        const personas = await start(page);
        await bubble(page).click();
        await expect(switcher(page)).toBeVisible();
        await expect(field(page)).toBeFocused();
        await expect(bubble(page)).toHaveAttribute('aria-expanded', 'true');
        await expect(row(page, 'Ann')).toHaveAttribute('aria-selected', 'true');
        const [box, button] = [await switcher(page).boundingBox(), await bubble(page).boundingBox()];
        expect(box.height).toBeLessThanOrEqual(Math.ceil(900 * 0.66));
        expect(box.y + box.height).toBeLessThanOrEqual(button.y);
        expect(Math.abs(box.x - button.x)).toBeLessThanOrEqual(8);

        // The app clicks the message box a moment after a chat loads. That click is the app's, not the user's.
        await page.evaluate(() => document.getElementById('send_textarea').click());
        await expect(switcher(page)).toBeVisible();

        await page.keyboard.press('Escape');
        await expect(switcher(page)).toHaveCount(0);
        await expect(bubble(page)).toBeFocused();
        await expect(bubble(page)).toHaveAttribute('aria-expanded', 'false');

        await bubble(page).click();
        await expect(switcher(page)).toBeVisible();
        await bubble(page).click();
        await expect(switcher(page)).toHaveCount(0);

        await bubble(page).click();
        await expect(switcher(page)).toBeVisible();
        await page.locator('#chat').click({ position: { x: 600, y: 12 } });
        await expect(switcher(page)).toHaveCount(0);
        expect(await activePersona(page)).toBe(personas.Ann);
    });

    test('Ctrl+J in the middle of a message changes the persona by its name and returns to the message', async ({ page }) => {
        const personas = await start(page);
        const draft = page.locator('#send_textarea');
        await draft.fill('Half a sentence');
        await draft.press(await shortcut(page, 'j'));
        await expect(field(page)).toBeFocused();
        const before = await switcher(page).boundingBox();

        await page.keyboard.type('ben');
        // The folder of a match is open for the search, and the popover keeps its place under the pointer.
        await expect(page.getByRole('treeitem')).toHaveText([/^Travels/, /^Ben/]);
        expect(await switcher(page).boundingBox()).toEqual(before);
        await page.keyboard.press('Escape');
        await expect(field(page)).toHaveValue('');
        await expect(row(page, 'Ben')).toHaveCount(0);

        await page.keyboard.type('ben');
        await expect(row(page, 'Ben')).toBeVisible();
        await page.keyboard.press('Enter');
        await expect(switcher(page)).toHaveCount(0);
        await expect.poll(() => activePersona(page)).toBe(personas.Ben);
        await expect(draft).toBeFocused();
        await expect(draft).toHaveValue('Half a sentence');
        await expect(bubble(page)).toHaveAttribute('title', 'Persona: Ben');
    });

    test('the Scenario Notes of the persona in use turn on under its row, and open for editing', async ({ page }) => {
        await start(page);
        await bubble(page).click();
        await row(page, 'Ann').click();
        const note = page.getByRole('treeitem', { name: 'Night Shift' });
        await expect(note).toHaveAttribute('aria-checked', 'false');
        await note.click();
        await expect(note).toHaveAttribute('aria-checked', 'true');
        await expect(switcher(page)).toBeVisible();
        await expect(bubble(page)).toHaveAttribute('title', 'Persona: Ann + Night Shift');
        await row(page, 'Ann').click();
        await expect(row(page, 'Ann')).toContainText('1 Scenario Note on');
        await row(page, 'Ann').click();
        await page.getByRole('treeitem', { name: 'Edit Scenario Notes' }).click();
        await expect(switcher(page)).toHaveCount(0);
        await expect(page.locator('.sb-persona-editor .sb-persona-entry')).toBeVisible();
    });

    test('opens under the title over a settings page, and a character that is picked there shows its chat', async ({ page }) => {
        await start(page);
        const name = await page.evaluate(() => {
            const { characters, characterId } = window.SillyTavern.getContext();
            return characters.find((character, id) => id !== Number(characterId)).name;
        });
        await openPage(page, 'right:extensions');
        const settings = page.locator('#sb-settings-page');
        await expect(settings).toBeVisible();
        await page.keyboard.press(await shortcut(page, 'j'));
        await expect(switcher(page)).toBeVisible();
        const [box, title] = [await switcher(page).boundingBox(), await page.locator('#sb-topbar-title').boundingBox()];
        expect(Math.abs((box.x + box.width / 2) - (title.x + title.width / 2))).toBeLessThanOrEqual(2);

        // The arrow keys stay on the choice of the view; a press gives the focus back to the field.
        await page.getByRole('radio', { name: 'Personas' }).focus();
        await page.keyboard.press('ArrowRight');
        await expect(page.getByRole('radio', { name: 'Characters' })).toBeFocused();
        await page.getByRole('radio', { name: 'Groups' }).click();
        await expect(page.getByRole('combobox', { name: 'Search Groups' })).toBeFocused();
        await page.getByRole('radio', { name: 'Characters' }).click();
        const search = page.getByRole('combobox', { name: 'Search Characters' });
        await expect(search).toBeFocused();
        await search.fill(name);
        await page.keyboard.press('Enter');
        await expect(switcher(page)).toHaveCount(0);
        await expect(settings).toBeHidden();
        await expect.poll(() => page.evaluate(() => { const { characters, characterId } = window.SillyTavern.getContext(); return characters[characterId]?.name; })).toBe(name);
    });

    test('Conversation mode offers personas only, and changes its own persona', async ({ page }) => {
        const personas = await start(page);
        await page.keyboard.press(await shortcut(page, 'm'));
        await expect(page.locator('#sheld[data-sb-conversation-mode="on"]')).toBeAttached();
        await page.locator('[data-sb-conversation-action="open-persona-menu"]:visible').click();
        await page.getByRole('menuitem', { name: 'Switch Persona…' }).click();
        const dialog = page.getByRole('dialog', { name: 'Switch Persona' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('radio')).toHaveCount(0);
        await row(page, 'Cat').click();
        await expect(dialog).toHaveCount(0);
        await expect.poll(() => activePersona(page)).toBe(personas.Cat);
        await page.keyboard.press(await shortcut(page, 'j'));
        await expect(dialog).toBeVisible();
        await expect(row(page, 'Cat')).toHaveAttribute('aria-selected', 'true');
    });

    test('a second press while the switcher loads is dropped, and it opens once', async ({ page }) => {
        const requests = [];
        const file = /\/sillybunny-switcher\/index\.js/;
        page.on('request', request => { if (file.test(request.url())) requests.push(request.url()); });
        await page.route(file, async route => {
            await new Promise(resolve => setTimeout(resolve, 600));
            await route.fallback();
        });
        await start(page);
        expect(requests).toHaveLength(0);
        await bubble(page).dispatchEvent('click');
        await bubble(page).dispatchEvent('click');
        await expect(switcher(page)).toBeVisible({ timeout: 15_000 });
        await expect(switcher(page)).toHaveCount(1);
        expect(requests).toHaveLength(1);
    });

    test.describe('on a phone', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        // Playwright's Firefox does not support `isMobile`.
        test('is a sheet that opens no keyboard, with rows for a thumb, and a tap beside it closes it', { tag: '@no-firefox' }, async ({ page }) => {
            const personas = await start(page);
            await bubble(page).tap();
            await expect(switcher(page)).toBeVisible();
            await expect(field(page)).not.toBeFocused();
            const box = await switcher(page).boundingBox();
            expect(box.width).toBe(390);
            expect(Math.round(box.y + box.height)).toBe(844);
            await expect(row(page, 'Ann')).toBeInViewport({ ratio: 1 });
            const heights = await page.getByRole('treeitem').evaluateAll(rows => rows.map(node => node.getBoundingClientRect().height));
            expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);

            await page.touchscreen.tap(195, box.y / 2);
            await expect(switcher(page)).toHaveCount(0);
            await bubble(page).tap();
            await row(page, 'Dan').tap();
            await expect(switcher(page)).toHaveCount(0);
            await expect.poll(() => activePersona(page)).toBe(personas.Dan);
        });
    });
});
