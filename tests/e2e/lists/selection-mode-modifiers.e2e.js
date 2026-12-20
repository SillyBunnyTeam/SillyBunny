import { expect, test } from '@playwright/test';
import { gunzipSync } from 'node:zlib';
import { fetchJsonOrSkip } from '../../support/helpers/route-fetch.js';
import { bootApp } from '../../support/app/boot.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';

/*
 * Modifier selection in every list that has selection mode (DESIGN.md, Selection Mode: Modifier selection and Keys):
 * Ctrl+click and Shift+click start the mode from outside it, Shift with a move key extends it, and Shift+Ctrl+A clears it.
 * The Persona list and the World Info entry list stand for the lists; the unit tests cover the rest. World Info and Characters draw
 * only a part of a long list, and their own key handlers move the focus there. Roleplay messages keep Shift+click for their text,
 * so it starts nothing there.
 */

test.use({ contextOptions: { reducedMotion: 'reduce' } });
test.setTimeout(90_000);

const BOOK = `SELECTION_MODIFIERS_E2E_${Date.now()}`;
const SYNTHETIC_AVATARS = Array.from({ length: 5 }, (_, index) => `sb-selection-modifiers-${index}.png`);

/** The row that a click lands on, away from the controls at the ends of a row. */
const PRESS_AT = { position: { x: 200, y: 10 } };

const titleOf = scope => scope.locator('.sb-selection-title');

/** Which rows are checked, as their positions in the list. */
async function checkedPositions(rows) {
    return rows.evaluateAll(nodes => nodes.flatMap((node, index) => (node.querySelector(':scope > .sb-selection-check')?.checked ? [index] : [])));
}

function stubSettingsSave(page) {
    return page.route('**/api/settings/save', route => {
        const request = route.request();
        const body = request.headers()['content-encoding'] === 'gzip' ? gunzipSync(request.postDataBuffer()) : request.postDataBuffer();
        return route.fulfill({ json: { result: 'ok', version: JSON.parse(body.toString())._version + 1 } });
    });
}

/* ---------- Personas ---------- */

async function openPersonaList(page) {
    await stubSettingsSave(page);
    // Avatar files are not written: the list gets five more names, and each becomes an unnamed persona.
    await page.route('**/api/avatars/get', async (route) => {
        const avatars = await fetchJsonOrSkip(route);
        if (!avatars) return;
        return route.fulfill({ json: [...avatars, ...SYNTHETIC_AVATARS] });
    });
    await bootApp(page, { writes: 'stubbed' });
    await openPage(page, 'characters:persona');
    const editor = page.locator('#PersonaManagement .sb-persona-editor');
    const rows = editor.locator('.sb-persona-row');
    await expect.poll(() => rows.count()).toBeGreaterThanOrEqual(SYNTHETIC_AVATARS.length);
    return { editor, rows };
}

/* ---------- World Info ---------- */

const entry = (uid, comment) => ({
    uid, comment, key: [comment.toLowerCase()], keysecondary: [], content: `${comment} content`,
    constant: false, vectorized: false, selective: true, order: 100, position: 0, disable: false, displayIndex: uid,
});
const ENTRY_NAMES = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta'];

async function openBook(page, { names = ENTRY_NAMES, perPage = null } = {}) {
    await stubSettingsSave(page);
    const book = { entries: Object.fromEntries(names.map((name, uid) => [uid, entry(uid, name)])) };
    await page.route('**/api/worldinfo/**', (route) => {
        const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
        const buffer = route.request().postDataBuffer();
        const payload = buffer ? JSON.parse((route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString()) : {};
        if (endpoint === 'get') return route.fulfill({ status: payload.name === BOOK ? 200 : 404, json: payload.name === BOOK ? book : {} });
        if (endpoint === 'list') return route.fulfill({ json: [{ name: BOOK, ...book }] });
        return route.abort();
    });
    await bootApp(page, {
        writes: 'stubbed',
        backend: 'openai',
        settings: (settings, answer) => {
            answer.world_names = [BOOK];
            if (perPage) settings.accountStorage = { ...settings.accountStorage, WI_PerPage: String(perPage) };
        },
    });
    await page.evaluate(async (name) => {
        const { openWorldInfoEditor } = await import('./scripts/world-info.js');
        openWorldInfoEditor(name);
    }, BOOK);
    const editor = page.locator('#WorldInfo .sb-wi-editor');
    const rows = editor.locator('.sb-wi-row');
    if (names === ENTRY_NAMES) await expect(rows).toHaveCount(names.length);
    else await expect(rows.first()).toBeVisible();
    return { editor, rows };
}

/* ---------- Characters ---------- */

/** Opens the Characters list in the list view with `count` characters, all of them shown past Show More. */
async function openCharacters(page, count) {
    await stubSettingsSave(page);
    const characters = Array.from({ length: count }, (_, index) => {
        const data = {
            name: `QA modifier ${String(index).padStart(3, '0')}`, description: '', personality: '', scenario: '', first_mes: 'Hello', mes_example: '',
            creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '',
            extensions: { fav: false, talkativeness: 0.5 },
        };
        return {
            ...data, avatar: `qa-modifier-${index}.png`, chat: `qa-modifier-chat-${index}`, create_date: '2026-10-01', date_added: index + 1,
            spec: 'chara_card_v2', spec_version: '2.0', data,
        };
    });
    await page.route('**/api/characters/all', route => route.fulfill({ json: characters }));
    await bootApp(page, { writes: 'stubbed' });
    await page.evaluate(async () => {
        const { power_user } = await import('./scripts/power-user.js');
        power_user.charListGrid = false;
        document.body.classList.remove('charListGrid');
    });
    await openPage(page, 'characters:characters');
    const list = page.locator('.sb-character-list[data-mounted="true"]');
    const rows = list.locator('.character_select');
    const more = list.locator('.sb-list-show-more__button');
    await expect(rows.first()).toBeVisible();
    while (await more.isVisible()) {
        await more.click();
        await expect(more).toBeEnabled();
    }
    const box = list.locator('.sb-character-list__box');
    await box.evaluate(node => { node.scrollTop = 0; });
    await expect(list.locator('[data-sb-list-key$="qa-modifier-0.png"]')).toBeVisible();
    return { list, rows };
}

/**
 * Shift with a move key in a list of `total` rows that draws only some of them: the range covers the rows that are not drawn.
 * @param {{ root: import('@playwright/test').Locator, rows: import('@playwright/test').Locator, total: number }} options
 */
async function expectWindowedRanges(page, { root, rows, total }) {
    expect(await rows.count(), 'the list draws a part of its rows').toBeLessThan(total);
    const keyOf = () => page.evaluate(() => document.activeElement?.getAttribute('data-sb-list-key') ?? document.activeElement?.tagName);

    // From outside the mode, Shift+End starts it with every row.
    await rows.first().focus();
    const first = await keyOf();
    await page.keyboard.press('Shift+End');
    await expect(root).toHaveAttribute('data-selection-mode', 'true');
    await expect(titleOf(root)).toHaveText(`${total} selected`);
    expect(await keyOf()).not.toBe(first);

    // Inside the mode, a page down and one row more extend from the same anchor.
    await page.keyboard.press('Shift+Control+A');
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    await expect(titleOf(root)).toHaveText('1 selected');
    await page.keyboard.press('Shift+PageDown');
    const count = async () => Number.parseInt(await titleOf(root).textContent(), 10);
    const afterPage = await count();
    expect(afterPage).toBeGreaterThan(2);
    await page.keyboard.press('Shift+ArrowDown');
    expect(await count()).toBe(afterPage + 1);
    await page.keyboard.press('Shift+End');
    await expect(titleOf(root)).toHaveText(`${total} selected`);
}

/** The shared contract, run on a list: Ctrl+click, Shift+click, Shift+ArrowDown and Shift+Ctrl+A. */
async function expectModifierSelection(page, { root, rows, opened }) {
    const inMode = value => expect(root).toHaveAttribute('data-selection-mode', value);

    // Ctrl+click enters with that row, and the row does not open.
    await rows.nth(2).click({ modifiers: ['Control'], ...PRESS_AT });
    await inMode('true');
    expect(await checkedPositions(rows)).toEqual([2]);
    await expect(titleOf(root)).toHaveText('1 selected');
    await expect(opened).toHaveCount(0);

    // Ctrl+click on another row toggles it, and on the same row again clears it.
    await rows.nth(4).click({ modifiers: ['Control'], ...PRESS_AT });
    expect(await checkedPositions(rows)).toEqual([2, 4]);
    await rows.nth(4).click({ modifiers: ['Control'], ...PRESS_AT });
    expect(await checkedPositions(rows)).toEqual([2]);
    await rows.nth(4).click({ modifiers: ['Control'], ...PRESS_AT });
    expect(await checkedPositions(rows)).toEqual([2, 4]);

    // Shift+click selects from the row last clicked to this one, and keeps the other rows.
    await rows.nth(0).click({ modifiers: ['Shift'], ...PRESS_AT });
    expect(await checkedPositions(rows)).toEqual([0, 1, 2, 3, 4]);

    // Shift+Ctrl+A clears the selection and the mode stays.
    await page.keyboard.press('Shift+Control+A');
    await inMode('true');
    expect(await checkedPositions(rows)).toEqual([]);
    await expect(titleOf(root)).toHaveText('0 selected');

    await page.keyboard.press('Escape');
    await inMode('false');
    await expect(rows.locator(':scope > .sb-selection-check')).toHaveCount(0);

    // Shift+click from outside the mode selects from the row that has focus.
    await rows.nth(1).focus();
    await rows.nth(3).click({ modifiers: ['Shift'], ...PRESS_AT });
    await inMode('true');
    expect(await checkedPositions(rows)).toEqual([1, 2, 3]);
    await expect(opened).toHaveCount(0);
    await page.keyboard.press('Escape');
    await inMode('false');

    // Shift+ArrowDown from outside the mode enters it, and extends it with each press, with the focus on the new row.
    await rows.nth(0).focus();
    await page.keyboard.press('Shift+ArrowDown');
    await inMode('true');
    await expect(rows.nth(1)).toBeFocused();
    expect(await checkedPositions(rows)).toEqual([0, 1]);
    await page.keyboard.press('Shift+ArrowDown');
    await expect(rows.nth(2)).toBeFocused();
    expect(await checkedPositions(rows)).toEqual([0, 1, 2]);
    await page.keyboard.press('Shift+End');
    expect(await checkedPositions(rows)).toEqual(Array.from({ length: await rows.count() }, (_, index) => index));

    // Shift+Space takes no range: it toggles the focused row alone.
    await page.keyboard.press('Shift+Control+A');
    await rows.nth(0).focus();
    await page.keyboard.press('Space');
    await rows.nth(3).focus();
    await page.keyboard.press('Shift+Space');
    expect(await checkedPositions(rows)).toEqual([0, 3]);
    await page.keyboard.press('Escape');
    await inMode('false');

    // Ctrl+Space starts it with the focused row.
    await rows.nth(2).focus();
    await page.keyboard.press('Control+Space');
    await inMode('true');
    expect(await checkedPositions(rows)).toEqual([2]);
    await expect(rows.nth(2)).toBeFocused();
    await page.keyboard.press('Escape');
    await inMode('false');
}

inEngines(() => {
    test.describe('on a desktop', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        test('the Persona list takes Ctrl+click, Shift+click, Shift+ArrowDown and Shift+Ctrl+A', async ({ page }) => {
            const { editor, rows } = await openPersonaList(page);

            await expectModifierSelection(page, { root: editor, rows, opened: editor.locator('.sb-persona-entry') });
            await expect(editor).toHaveAttribute('data-selection-mode', 'false');
        });

        test('the World Info entry list takes Ctrl+click, Shift+click, Shift+ArrowDown and Shift+Ctrl+A', async ({ page }) => {
            const { editor, rows } = await openBook(page);

            await expectModifierSelection(page, { root: editor, rows, opened: editor.locator('.sb-wi-entry') });
            await expect(editor).toHaveAttribute('data-selection-mode', 'false');
        });

        test('a World Info page that draws only a part of its entries takes Shift with a move key across the rest', async ({ page }) => {
            const names = Array.from({ length: 150 }, (_, index) => `Entry ${String(index).padStart(3, '0')}`);
            const { editor, rows } = await openBook(page, { names, perPage: 500 });

            await expectWindowedRanges(page, { root: editor, rows, total: names.length });
            await expect(editor.locator('.sb-wi-entry')).toHaveCount(0);
        });

        test('a Characters list that draws only a part of its rows takes Shift with a move key across the rest', async ({ page }) => {
            const { list, rows } = await openCharacters(page, 120);

            await expectWindowedRanges(page, { root: list, rows, total: 120 });
            await expect(list).toBeVisible();
        });

        test('the first Shift+click in World Info takes a range from the list Tab stop', async ({ page }) => {
            const { editor, rows } = await openBook(page);

            await rows.nth(3).click({ modifiers: ['Shift'], ...PRESS_AT });

            await expect(editor).toHaveAttribute('data-selection-mode', 'true');
            expect(await checkedPositions(rows)).toEqual([0, 1, 2, 3]);
        });
    });

    test.describe('on a phone', () => {
        test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

        /** A long press is the one gesture of a touch screen, and it takes the one row that it is on, though a row has focus elsewhere. */
        async function expectLongPressSelectsOne(root, rows) {
            await rows.nth(0).focus();
            await rows.nth(3).dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 1, clientX: 100, clientY: 200 });
            await expect(root).toHaveAttribute('data-selection-mode', 'true');
            await rows.nth(3).dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1 });
            await rows.nth(3).dispatchEvent('click');
            expect(await checkedPositions(rows)).toEqual([3]);
            await expect(titleOf(root)).toHaveText('1 selected');
        }

        test('a long press selects one persona and takes no range', async ({ page }) => {
            const { editor, rows } = await openPersonaList(page);

            await expectLongPressSelectsOne(editor, rows);
            await expect(editor.locator('.sb-persona-entry')).toHaveCount(0);
        });

        test('a long press selects one World Info entry and takes no range', async ({ page }) => {
            const { editor, rows } = await openBook(page);

            await expectLongPressSelectsOne(editor, rows);
            await expect(editor.locator('.sb-wi-entry')).toHaveCount(0);
        });
    });

    /* ---------- Roleplay messages ---------- */

    test.describe('Roleplay messages', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        test('Shift+click on a message outside the mode starts nothing, so that its text can be selected', async ({ page }) => {
            await stubSettingsSave(page);
            await bootApp(page, { writes: 'stubbed' });
            await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
            await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                if (!context.characters.length) await context.getCharacters();
                const id = context.characters.findIndex(character => /Seraphina/.test(character?.name ?? ''));
                await context.selectCharacterById(id, { switchMenu: false });
            });
            await page.evaluate(() => document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close()));
            await page.evaluate(async () => {
                const context = window.SillyTavern.getContext();
                context.chat.length = 0;
                document.querySelector('#chat').replaceChildren();
                for (let index = 0; index < 6; index++) {
                    const at = new Date(Date.UTC(2026, 8, 30, 12, index)).toISOString();
                    context.chat.push({ name: index % 2 ? 'Tester' : 'Seraphina', is_user: index % 2 === 1, is_system: false, send_date: at, mes: `Message ${index}`, extra: {} });
                }
                await context.printMessages();
            });
            const messages = page.locator('#chat > .mes[mesid]');
            await expect(messages).toHaveCount(6);

            await messages.nth(1).locator('.mes_text').click();
            await messages.nth(4).locator('.mes_text').click({ modifiers: ['Shift'] });
            await messages.nth(2).locator('.mes_text').click({ modifiers: ['Control'] });
            await page.keyboard.press('Control+a');

            await expect(page.locator('#sheld')).not.toHaveAttribute('data-selection-mode', 'true');
            await expect(page.locator('#chat > .mes > .sb-selection-check')).toHaveCount(0);
        });
    });
});
