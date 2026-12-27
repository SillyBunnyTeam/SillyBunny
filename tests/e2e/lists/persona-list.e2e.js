import { expect, test } from '@playwright/test';
import { openPicker } from '../../support/helpers/open-picker.js';
import { openPage } from '../../support/app/open.js';
import { inEngines } from '../../support/engines.js';
import { declareSearchDismissTests } from '../../support/helpers/list-search-dismiss.js';
import {
    bootWithPersonas, openPersonaList, personaEntry, personaList, personaListButton,
} from '../../support/helpers/persona-pages.js';
import { showSettingsSidebar } from '../../support/helpers/settings-phone-pane.js';

const LIBRARY = [
    { avatar: 'e2e-ann.png', name: 'Ann Archer', title: 'Zxqv Cartographer' },
    { avatar: 'e2e-ben.png', name: 'Ben Baker', description: 'A baker.\nWith a second line.' },
    { avatar: 'e2e-cleo.png', name: 'Cleo Carver' },
];
const [ANN, BEN] = LIBRARY;

const usedPersona = page => page.evaluate(async () => (await import('/scripts/personas.js')).user_avatar);
const row = (page, { name }) => personaList(page).getByRole('listitem', { name, exact: true });
const tab = (page, id) => page.locator(`button[data-sb-settings-tab="${id}"]`);
const leaveDialog = page => page.locator('dialog.popup[open]:not([closing])');

async function openTab(page, id) {
    await showSettingsSidebar(page);
    await tab(page, id).click();
}

test.setTimeout(60_000);

inEngines(() => {
    for (const { label, use } of [
        { label: 'desktop', use: { viewport: { width: 1440, height: 900 } } },
        { label: 'phone', use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
    ]) {
        test.describe(`Personas tab on a ${label}`, () => {
            test.use(use);
            test.beforeEach(({ page }) => bootWithPersonas(page, { library: LIBRARY }));

            test('a click uses the persona and the page stays open, with that row as the current one', async ({ page }) => {
                const list = await openPersonaList(page);
                await row(page, ANN).click();
                await expect(row(page, ANN)).toHaveAttribute('aria-current', 'true');
                await row(page, BEN).click();
                await expect(row(page, BEN)).toHaveAttribute('aria-current', 'true');
                await expect(list.locator('[aria-current="true"]')).toHaveCount(1);
                expect(await usedPersona(page)).toBe(BEN.avatar);
                await expect(list).toBeVisible();
                await expect(personaEntry(page)).toHaveCount(0);
            });

            test('the pencil opens the persona in the Editor tab without using it, and Back returns to its row', async ({ page }) => {
                const used = await usedPersona(page);
                await openPersonaList(page);
                await row(page, BEN).getByRole('button', { name: 'Edit', exact: true }).click();
                const entry = personaEntry(page);
                await expect(entry.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(BEN.name);
                await expect(tab(page, 'editor')).toHaveAttribute('aria-selected', 'true');
                await expect(personaList(page)).toBeHidden();
                expect(await usedPersona(page)).toBe(used);

                await entry.getByRole('button', { name: 'Back', exact: true }).click();
                await expect(tab(page, 'persona')).toHaveAttribute('aria-selected', 'true');
                await expect(entry).toHaveCount(0);
                await expect(row(page, BEN)).toBeInViewport();
                await expect.poll(() => row(page, BEN).evaluate(node => node.contains(document.activeElement))).toBe(true);
            });

            test('the Editor tab keeps an open persona with its unsaved text, and asks before another page or persona takes its place', async ({ page }) => {
                await openPersonaList(page);
                await row(page, ANN).getByRole('button', { name: 'Edit', exact: true }).click();
                const entry = personaEntry(page);
                const description = entry.getByRole('textbox', { name: 'Persona Description', exact: true });
                await description.fill('Unsaved text');

                await openTab(page, 'persona');
                await leaveDialog(page).getByText('Cancel', { exact: true }).click();
                await expect(leaveDialog(page)).toHaveCount(0);
                await expect(tab(page, 'editor')).toHaveAttribute('aria-selected', 'true');
                await expect(description).toHaveValue('Unsaved text');

                await openTab(page, 'persona');
                await leaveDialog(page).getByText('Save', { exact: true }).click();
                await expect(personaList(page)).toBeVisible();
                await expect(row(page, ANN).locator('.ds-entity-row__subtitle')).toHaveText(ANN.title);
                expect(await page.evaluate(async id => (await import('/scripts/personas.js')).getPersonaRecord(id).descriptor.description, ANN.avatar)).toBe('Unsaved text');

                await openTab(page, 'editor');
                await expect(description).toHaveValue('Unsaved text');
                await openTab(page, 'persona');
                await row(page, BEN).getByRole('button', { name: 'Edit', exact: true }).click();
                await expect(entry.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(BEN.name);
            });

            test('Grid View shows cards, stays through a reload, and its cards are used and edited as rows are', async ({ page }) => {
                await openPersonaList(page);
                await personaListButton(page, 'view').click();
                await expect(personaList(page).locator('.sb-persona-list__rows')).toHaveCSS('display', 'grid');
                await expect(personaListButton(page, 'view')).toHaveAccessibleName('List View');
                await row(page, BEN).locator('.ds-entity-row__avatar').click();
                await expect(row(page, BEN)).toHaveAttribute('aria-current', 'true');
                const [avatar, name] = await Promise.all(['.ds-entity-row__avatar', '.ds-entity-row__title'].map(part => row(page, BEN).locator(part).boundingBox()));
                expect(name.y).toBeGreaterThanOrEqual(avatar.y + avatar.height);
                await personaListButton(page, 'view').click();
                await expect(personaList(page).locator('.sb-persona-list__rows')).not.toHaveCSS('display', 'grid');
            });

            test('a tag from the editor shows on the row, filters the list, and the Tag Manager lists the persona under it', async ({ page }) => {
                await openPersonaList(page);
                await row(page, ANN).getByRole('button', { name: 'Edit', exact: true }).click();
                const entry = personaEntry(page);
                const tagRow = entry.locator('[data-sb-editor-field="tags"]');
                await tagRow.locator('.ds-select-row__trigger').click();
                const tagEditorPicker = openPicker(page, Boolean(use.isMobile));
                await tagEditorPicker.getByRole('combobox').or(tagEditorPicker.getByRole('searchbox')).fill('Harbour');
                await tagEditorPicker.getByRole('option', { name: 'Create Tag Harbour' }).click();
                await expect(tagRow.locator('.ds-row-subtitle')).toHaveText('Harbour');
                await page.keyboard.press('Escape');
                await expect(tagEditorPicker).toBeHidden();
                await expect(entry.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
                await entry.getByRole('button', { name: 'Back', exact: true }).click();

                await expect(row(page, ANN).locator('.ds-tag-chips .tag')).toHaveText('Harbour');
                await personaList(page).getByRole('button', { name: 'Show Tag List', exact: true }).click();
                const filterPicker = openPicker(page, Boolean(use.isMobile));
                await filterPicker.getByRole('option', { name: 'Harbour', exact: true }).click();
                await expect(personaList(page).getByRole('listitem')).toHaveCount(1);
                await page.keyboard.press('Escape');
                await expect(filterPicker).toBeHidden();

                await personaListButton(page, 'more').click();
                await page.getByRole('menuitem', { name: 'Manage Tags', exact: true }).click();
                const tagId = await page.evaluate(async () => (await import('/scripts/tags.js')).tags.find(tag => tag.name === 'Harbour').id);
                await expect(page.locator(`#tag_view_list .tag_view_item[id="${tagId}"] .tag_view_counter_value`)).toHaveText('1');
            });
        });
    }
});

test.describe('Personas tab', () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test('the arrow keys move between the rows, and Enter uses the one with the focus', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        await openPersonaList(page);
        await row(page, ANN).focus();
        await page.keyboard.press('ArrowDown');
        await expect(row(page, BEN)).toBeFocused();
        await page.keyboard.press('Enter');
        await expect(row(page, BEN)).toHaveAttribute('aria-current', 'true');
        expect(await usedPersona(page)).toBe(BEN.avatar);
        await expect(row(page, BEN)).toBeFocused();
    });

    test('rows, header buttons and badges have names, and SillyTavern\'s own panel stays hidden', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        await page.evaluate(async id => (await import('/scripts/personas.js')).setPersonaDefault(id, true), ANN.avatar);
        const list = await openPersonaList(page);
        for (const listed of await list.getByRole('listitem').all()) {
            await expect(listed).toHaveAccessibleName(/\S/);
            await expect(listed.locator('.ds-entity-row__avatar img')).toBeVisible();
            await expect(listed.locator('.ds-entity-row__avatar img')).toHaveAttribute('loading', 'lazy');
        }
        await expect(row(page, ANN).getByRole('img', { name: 'Default Persona', exact: true })).toBeVisible();
        await expect(row(page, ANN).locator('.ds-entity-row__subtitle')).toHaveText(ANN.title);
        await expect(row(page, BEN).locator('.ds-entity-row__subtitle')).toHaveText('A baker.');
        const names = await list.locator('.sb-character-list__header').getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
        expect(names).toEqual(['Search', 'New', 'Grid View', 'View Options', 'More…']);
        for (const child of await page.locator('#PersonaManagement > :not(.sb-persona-list)').all()) await expect(child).toBeHidden();
    });

    test('the persona in use is on screen when the tab opens, in a later batch too', async ({ page }) => {
        const library = Array.from({ length: 70 }, (_, index) => ({ avatar: `e2e-batch-${index}.png`, name: `Batch ${String(index).padStart(2, '0')}` }));
        await bootWithPersonas(page, { library });
        await page.evaluate(async id => (await import('/scripts/personas.js')).usePersona(id), library[64].avatar);
        await openPersonaList(page);
        await expect(row(page, library[64])).toBeInViewport();
        await expect(row(page, library[64])).toHaveAttribute('aria-current', 'true');
    });

    test('the list loads in batches behind Show More and has no pager', async ({ page }) => {
        const library = Array.from({ length: 28 }, (_, index) => ({ avatar: `e2e-batch-${index}.png`, name: `Batch ${String(index).padStart(2, '0')}` }));
        await bootWithPersonas(page, { library });
        await page.evaluate(async () => {
            const { accountStorage } = await import('/scripts/util/AccountStorage.js');
            accountStorage.setItem('Personas_PerPage', '5');
            // The persona in use would load its batch, and its name sorts it after the others.
            await (await import('/scripts/personas.js')).usePersona('e2e-batch-0.png');
        });
        const list = await openPersonaList(page);
        await expect(list.getByRole('listitem')).toHaveCount(25);
        await expect(list.locator('.sb-list-pagination')).toHaveCount(0);
        const showMore = list.locator('.sb-list-show-more__button');
        await showMore.click();
        await expect(list.locator('.sb-list-show-more')).toBeHidden();
        expect(await list.getByRole('listitem').count()).toBeGreaterThanOrEqual(library.length);
    });

    test('a persona is found by its title as well as its name', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        const list = await openPersonaList(page);
        await personaListButton(page, 'search').click();
        const search = list.locator('.sb-persona-search');
        await search.fill('Cartographer');
        await expect(list.getByRole('listitem')).toHaveCount(1);
        await expect(row(page, ANN)).toBeVisible();
        await search.fill('baker');
        await expect(row(page, BEN)).toBeVisible();
        await search.fill('Quokkaless');
        await expect(list.getByRole('listitem')).toHaveCount(0);
        await expect(list.locator('.sb-status-page__title')).toHaveText('No Results Found');
    });

    test('the order and Rows Shown change the list, and Select files the selected personas into a folder', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        const folderId = await page.evaluate(async () => (await import('/scripts/sillybunny-folders.js')).createFolder('personas', 'Cast').id);
        const list = await openPersonaList(page);
        const more = personaListButton(page, 'more');
        const sort = personaListButton(page, 'sort');
        const names = () => list.getByRole('listitem').evaluateAll(rows => rows.map(listed => listed.getAttribute('aria-label')).filter(name => / (?:Archer|Baker|Carver)$/.test(name)));

        await more.click();
        await page.getByRole('menuitem', { name: 'Rows Shown…', exact: true }).click();
        await expect(page.getByRole('menuitemradio', { name: '50', exact: true })).toBeChecked();
        await page.getByRole('menuitemradio', { name: '100', exact: true }).click();
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/util/AccountStorage.js')).accountStorage.getItem('Personas_PerPage'))).toBe('100');
        await expect(more).toBeFocused();

        await expect(sort).toHaveAttribute('aria-pressed', 'false');
        await sort.click();
        await page.getByRole('menuitemradio', { name: 'Z-A', exact: true }).click();
        await expect(sort).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(names).toEqual(['Cleo Carver', 'Ben Baker', 'Ann Archer']);

        await more.click();
        await page.getByRole('menuitem', { name: 'Select', exact: true }).click();
        await expect(list.locator('.sb-character-list__header')).toBeHidden();
        const used = await usedPersona(page);
        await row(page, ANN).click();
        await row(page, BEN).click();
        await expect(list.locator('.sb-selection-title')).toHaveText('2 selected');
        expect(await usedPersona(page)).toBe(used);
        await list.locator('.sb-character-list__selection-bar [data-action-id="folder"]').click();
        await page.getByRole('menuitemradio', { name: 'Cast', exact: true }).click();
        await expect(list.locator('.sb-character-list__header')).toBeVisible();
        expect(await page.evaluate(async ids => {
            const { getFolderId } = await import('/scripts/sillybunny-folders.js');
            return ids.map(id => getFolderId('personas', id));
        }, LIBRARY.map(({ avatar }) => avatar))).toEqual([folderId, folderId, null]);
    });

    test('favorites have a star, come first in their own order, and are what the star of the filter row shows', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        const list = await openPersonaList(page);
        const cleo = LIBRARY[2];
        await row(page, cleo).getByRole('button', { name: `Actions for ${cleo.name}`, exact: true }).click();
        await page.getByRole('menuitemcheckbox', { name: 'Favorites', exact: true }).click();
        await expect(row(page, cleo).getByRole('img', { name: 'Favorites', exact: true })).toBeVisible();
        await personaListButton(page, 'sort').click();
        await page.getByRole('menuitemradio', { name: 'Favorites', exact: true }).click();
        await expect(list.getByRole('listitem').first()).toHaveAccessibleName(cleo.name);
        const star = list.getByRole('button', { name: 'Show Only Favorites', exact: true });
        await star.click();
        await expect(list.getByRole('listitem')).toHaveCount(1);
        await star.click();
        await expect(row(page, cleo)).toHaveCount(0);
        await star.click();
        await expect(row(page, cleo)).toBeVisible();
    });

    test('after a persona is closed, the Editor tab shows the character of the chat again', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        await openPersonaList(page);
        await row(page, ANN).getByRole('button', { name: 'Edit', exact: true }).click();
        await personaEntry(page).getByRole('button', { name: 'Back', exact: true }).click();
        await expect(personaList(page)).toBeVisible();
        await tab(page, 'editor').click();
        await expect(page.locator('#sb_character_editor_empty, #rm_ch_create_block').filter({ visible: true })).toBeVisible();
        await expect(personaEntry(page)).toHaveCount(0);
    });

    test('a character that is opened takes the Editor tab from a persona that was left there', async ({ page }) => {
        await bootWithPersonas(page, { library: LIBRARY });
        await openPersonaList(page);
        await row(page, ANN).getByRole('button', { name: 'Edit', exact: true }).click();
        await expect(personaEntry(page)).toBeVisible();
        await tab(page, 'characters').click();
        await page.evaluate(async () => {
            const { characters, select_selected_character, setCharacterId } = await import('/script.js');
            if (!characters.length) throw new Error('The running instance needs a character for this test');
            setCharacterId(0);
            select_selected_character(0);
        });
        await expect(page.locator('#rm_ch_create_block.sb-active-right-menu')).toBeVisible();
        await expect(personaEntry(page)).toBeHidden();
        await openPage(page, 'characters:characters');
        await tab(page, 'editor').click();
        await expect(page.locator('#rm_ch_create_block.sb-active-right-menu')).toBeVisible();
    });

    declareSearchDismissTests({
        label: 'the search bar',
        focusable: true,
        setup: async ({ page }) => {
            await bootWithPersonas(page, { library: LIBRARY });
            const list = await openPersonaList(page);
            const field = list.locator('.sb-list-search-bar');
            return {
                page,
                reveal: () => personaListButton(page, 'search').click(),
                field,
                input: field.getByRole('searchbox'),
                sort: personaListButton(page, 'sort'),
                chooseSort: () => page.getByRole('menuitemradio', { name: 'Z-A', exact: true }).click(),
                outside: list.locator('.sb-character-list__header'),
                focusable: personaListButton(page, 'more'),
            };
        },
    });
});
