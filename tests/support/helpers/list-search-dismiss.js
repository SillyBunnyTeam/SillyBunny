import { expect, test } from '@playwright/test';

/**
 * What a list editor's search bar does with a press or a key outside it. It
 * closes by itself only while it is empty, and a filter counts as content. Each step is a test of its own, so
 * that a test boots the list once and runs one step.
 *
 * @typedef {object} SearchDismissParts
 * @property {import('@playwright/test').Page} page
 * @property {() => Promise<void>} reveal Presses the header toggle that shows the search. A list with `filter` passes the toggle itself, because pressing it again ends the search.
 * @property {import('@playwright/test').Locator} field The revealed search field.
 * @property {import('@playwright/test').Locator} input
 * @property {import('@playwright/test').Locator} sort The header button that anchors the Sort or Filter menu.
 * @property {() => Promise<void>} [openSort] Opens the menu when the header can fold the button into More.
 * @property {() => Promise<void>} chooseSort Picks an item in the open menu of `sort`. In a list with `filter` it is one that does not change the filter.
 * @property {import('@playwright/test').Locator} outside A target in the list, outside the field, that takes no focus when pressed.
 * @property {number} [outsideOffset=3] Distance in px of the press from the top-left corner of `outside`.
 * @property {string} [menuRole='menuitemradio'] Role of the items in the button's menu.
 * @property {import('@playwright/test').Locator} [focusable] A control outside the field that takes focus when pressed, and opens a menu.
 * @property {{ apply: () => Promise<void>, expectOn: () => Promise<void>, expectOff: () => Promise<void> }} [filter]
 *   `apply` turns a filter on through the header menu and leaves the menu closed; `expectOn` and `expectOff` read the
 *   rows (they hold with the field closed).
 */

/**
 * @param {SearchDismissParts} parts
 */
function helpers({ page, reveal, field, input, outside, outsideOffset = 3, menuRole = 'menuitemradio' }) {
    return {
        menus: page.getByRole(menuRole),
        popups: page.locator('.sb-action-popover, .sb-action-sheet'),
        // A mouse press at the spot, because a sheet's backdrop covers the target and a locator click waits for it to clear.
        async pressOutside() {
            const box = await outside.boundingBox();
            await page.mouse.click(box.x + outsideOffset, box.y + outsideOffset);
        },
        async openSearch() {
            await reveal();
            await expect(input).toBeFocused();
            await expect(field).toBeVisible();
        },
    };
}

const SORT_STEPS = [
    {
        title: 'opening the header sort closes the empty search and picking a sort leaves it closed',
        async run({ field, sort, openSort = () => sort.click(), chooseSort }, { menus, openSearch, pressOutside }) {
            await openSearch();
            await openSort();
            await expect(menus.first()).toBeVisible();
            await expect(field).toBeHidden();
            await chooseSort();
            await expect(menus).toHaveCount(0);
            await pressOutside();
            await expect(field).toBeHidden();
        },
    },
    {
        title: 'Escape returns to the header sort and leaves the empty search closed',
        async run({ page, field, sort, openSort = () => sort.click() }, { menus, openSearch, pressOutside }) {
            await openSearch();
            await openSort();
            await expect(menus.first()).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(menus).toHaveCount(0);
            await expect(field).toBeHidden();
            await expect(sort).toBeFocused();
            await pressOutside();
            await expect(field).toBeHidden();
        },
    },
    {
        title: 'a press outside closes the sort menu and leaves the empty search closed',
        async run({ field, sort, openSort = () => sort.click() }, { menus, openSearch, pressOutside }) {
            await openSearch();
            await openSort();
            await expect(menus.first()).toBeVisible();
            await pressOutside();
            await expect(menus).toHaveCount(0);
            await expect(field).toBeHidden();
            await pressOutside();
            await expect(field).toBeHidden();
        },
    },
    {
        title: 'Tab out of the empty field closes it without visiting Sort',
        async run({ page, field, sort }, { openSearch }) {
            await openSearch();
            await page.keyboard.press('Tab');
            await expect(sort).not.toBeFocused();
            await expect(field).toBeHidden();
        },
    },
    {
        title: 'a field with a query stays open through the sort menu and a press outside',
        async run({ field, input, sort, openSort = () => sort.click(), chooseSort }, { menus, openSearch, pressOutside }) {
            await openSearch();
            await input.fill('a');
            await openSort();
            await expect(menus.first()).toBeVisible();
            await chooseSort();
            await expect(menus).toHaveCount(0);
            await pressOutside();
            await expect(field).toBeVisible();
            await expect(input).toHaveValue('a');
            await input.fill('');
            await pressOutside();
            await expect(field).toBeHidden();
        },
    },
];

const FOCUSABLE_STEP = {
    title: 'a press on a control outside, after the sort menu, closes the empty search',
    async run({ field, sort, openSort = () => sort.click(), chooseSort, focusable }, { menus, popups, openSearch }) {
        await openSearch();
        await openSort();
        await expect(menus.first()).toBeVisible();
        await chooseSort();
        await focusable.click();
        await expect(field).toBeHidden();
        await expect(popups).toHaveCount(1);
    },
};

const FILTER_STEPS = [
    {
        title: 'a field with a filter and no query stays open on a press outside it',
        async run({ field, filter }, { openSearch, pressOutside }) {
            await openSearch();
            await filter.apply();
            await pressOutside();
            await expect(field).toHaveAttribute('data-state', 'open');
            await filter.expectOn();
        },
    },
    {
        title: 'a field with a filter and no query stays open when Tab leaves it',
        async run({ page, field, sort, filter }, { openSearch }) {
            await openSearch();
            await filter.apply();
            await expect(sort).toBeFocused();
            await page.keyboard.press('Tab');
            await expect(sort).not.toBeFocused();
            await expect(field).toHaveAttribute('data-state', 'open');
            await filter.expectOn();
        },
    },
    {
        title: 'pressing the toggle ends the search and its filter',
        async run({ field, reveal, filter }, { openSearch }) {
            await openSearch();
            await filter.apply();
            await filter.expectOn();
            await reveal();
            await expect(field).toBeHidden();
            await filter.expectOff();
            await reveal();
            await expect(field).toBeVisible();
            await filter.expectOff();
        },
    },
    {
        title: 'Escape ends the search and its filter',
        async run({ page, field, input, reveal, filter }, { openSearch }) {
            await openSearch();
            await filter.apply();
            await filter.expectOn();
            await input.focus();
            await page.keyboard.press('Escape');
            await expect(field).toBeHidden();
            await filter.expectOff();
            await reveal();
            await expect(field).toBeVisible();
            await filter.expectOff();
        },
    },
];

/**
 * Declares one test per step. Call it where the spec declares its tests.
 *
 * @param {object} options
 * @param {string} options.label Starts every title: `${label}: ${step}`.
 * @param {(fixtures: { page: import('@playwright/test').Page, baseURL: string | undefined }) => Promise<SearchDismissParts>} options.setup Boots the page and the list, and returns the parts. The search is closed.
 * @param {boolean} [options.focusable=false] The parts carry `focusable`.
 * @param {boolean} [options.filter=false] The list has a filter, and the parts carry `filter`.
 */
export function declareSearchDismissTests({ label, setup, focusable = false, filter = false }) {
    const steps = [...SORT_STEPS, ...(focusable ? [FOCUSABLE_STEP] : []), ...(filter ? FILTER_STEPS : [])];
    for (const { title, run } of steps) {
        test(`${label}: ${title}`, async ({ page, baseURL }) => {
            const parts = await setup({ page, baseURL });
            await run(parts, helpers(parts));
        });
    }
}
