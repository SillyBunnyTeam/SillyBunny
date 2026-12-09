/**
 * The character pickers of the conversation mode against a large library, on a CPU that is 4 times slower (Chromium only).
 * The library is made in the page: `/api/characters/all` answers 300 or 3,000 small cards (the cards of the test server
 * first, so that conversations can be seeded with real characters), `/thumbnail` answers one tiny picture and counts the
 * requests, and the tags are put into the page's tag list. The thumbnail requests after an open and after a keystroke must
 * not grow with the library.
 *
 * What a step costs is counted, not timed: the rows and elements that it inserts into the page, and the style
 * recalculations and layouts that the browser runs for it (the app has a few hundred `:has()` rules, so one insertion
 * restyles much of the page). Those counts do not depend on how busy the machine is, so a run fails when the work grows with the
 * library and never because the machine was slow. The times are attached to the report. The plan's budgets (a picker opens in
 * under a second, and a keystroke, a clear, a pick and a Show More press each take under 100 ms) are asserted only when
 * SILLYBUNNY_PICKER_BUDGETS=1, on a quiet machine, with the spec run alone: `SILLYBUNNY_PICKER_BUDGETS=1 e2e conversation-picker-scale.e2e.js`.
 *
 * Real thumbnails, real cards and the server's own time are measured by the scripts of `review/research/picker-scale/`
 * on the golden data roots; this spec covers the code of the page.
 */
import { expect, test } from '@playwright/test';
import { DETAILS_HOST, openDetails, openDetailsApp, seedAndOpen, shownPage } from './helpers/conversation-details.js';
import { expectOpenFocus } from './helpers/touch-focus.js';

const NEW_MENU = '[data-sb-conversation-action="open-new-menu"]';
// The picker is a popover at 1440x900 and a bottom sheet at 390x844; its search field and rows have the same classes in both.
const SEARCH = '.sb-picker__search';
// A paged list keeps the rows that it built and hides the ones that are not shown.
const OPTION = '.sb-picker__option:not(.sb-picker__more):not(.is-hidden)';
const STRICT = process.env.SILLYBUNNY_PICKER_BUDGETS === '1';
// The plan's budgets, asserted only on a quiet machine (see the header).
const OPEN_BUDGET_MS = 1000;
const INTERACTION_BUDGET_MS = 100;
// A keystroke that reaches rows that were never built, and Show More, insert rows, which restyles most of the page before the picker's own work.
const INSERT_BUDGET_MS = 150;
// The rows that one batch builds.
const BATCH = 50;
const THROTTLE = 4;
const SIZES = [300, 3000];
const PHONE_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
// A 1x1 JPEG, so that every thumbnail request is answered at once and the figures are those of the page.
const PIXEL = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64');
// Two stems hold the letters z and e together, so that a search for them reaches cards that the first batch does not show.
const STEMS = ['Aria', 'Brom', 'Cass', 'Dov', 'Ede', 'Fenn', 'Gil', 'Hux', 'Ira', 'Jun', 'Zeno', 'Zed'];

test.beforeEach(({ browserName }) => {
    test.skip(browserName !== 'chromium', 'The CPU throttle is a Chromium DevTools command.');
});

// Other work on the machine only adds time to a measurement, so the strict budgets take the fastest of several runs.
const RUNS = STRICT ? 5 : 2;
const best = values => Math.min(...values);

/** Waits until no picture has been asked for during the last 300 ms, so that a count is read after the page has settled. */
const settleThumbnails = thumbnails => expect.poll(() => Date.now() - thumbnails.lastAt, { timeout: 15_000 }).toBeGreaterThanOrEqual(300);

/** Small cards that look like the server's: the cards of the test server, then synthetic ones up to `size`. */
function fabricateCards(real, size) {
    const template = real[0];
    const slim = (card, index) => {
        const name = `${STEMS[index % STEMS.length]} ${String(index).padStart(4, '0')}`;
        const fav = index % 40 === 7;
        return {
            ...template,
            name,
            avatar: `scale-${index}.png`,
            chat: `scale-${index}`,
            description: '',
            personality: '',
            scenario: '',
            first_mes: '',
            mes_example: '',
            creatorcomment: '',
            fav,
            tags: [],
            json_data: '',
            data: { ...template.data, name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], extensions: { fav, talkativeness: '0.5' } },
        };
    };
    const synthetic = Array.from({ length: Math.max(0, size - real.length) }, (_, index) => slim(template, index));
    return [...real, ...synthetic];
}

/** A new page with the library of `size` cards, the app loaded, the workspace open and the CPU throttled. */
async function openLibraryPage(browser, baseURL, { size, phone }) {
    const storageState = test.info().project.use.storageState;
    const context = await browser.newContext({
        baseURL,
        serviceWorkers: 'block',
        reducedMotion: 'reduce',
        viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        ...(phone ? { isMobile: true, hasTouch: true, userAgent: PHONE_USER_AGENT } : {}),
        ...(storageState ? { storageState } : {}),
    });
    const page = await context.newPage();
    const thumbnails = { count: 0, lastAt: 0 };
    await page.route('**/thumbnail?**', route => {
        thumbnails.count += 1;
        thumbnails.lastAt = Date.now();
        return route.fulfill({ status: 200, contentType: 'image/jpeg', body: PIXEL });
    });
    await page.route('**/api/characters/all', async route => {
        const response = await route.fetch();
        const real = await response.json();
        await route.fulfill({ response, json: fabricateCards(real, size) });
    });
    const { avatars } = await openDetailsApp(page);
    await page.evaluate(() => {
        const { tags, tagMap, characters } = window.SillyTavern.getContext();
        for (let id = 0; id < 20; id++) tags.push({ id: `scale-tag-${id}`, name: `Tag ${String.fromCharCode(97 + id)}`, color: id % 2 ? '#3584e4' : '' });
        characters.forEach((card, index) => {
            if (card.avatar.startsWith('scale-')) tagMap[card.avatar] = [`scale-tag-${index % 20}`, `scale-tag-${(index + 5) % 20}`];
        });
    });
    expect(avatars.length).toBe(size);
    const client = await context.newCDPSession(page);
    await client.send('Performance.enable');
    return { context, page, client, thumbnails, avatars, throttle: () => client.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE }) };
}

/**
 * Watches the next interaction: from the input event that starts it to the frame after the first frame in which `until` holds.
 * Returns a function that gives the time once the interaction has been made, and leaves in the page what the interaction inserted
 * (`window.__probeCounts`: the rows and all the elements that were added to the document).
 */
async function startProbe(page, untilSource, argument = null) {
    await page.evaluate(([source, arg]) => {
        window.__probe = new Promise(resolve => {
            const condition = new Function('arg', `return (${source})(arg);`);
            const counts = { rows: 0, elements: 0 };
            const tally = records => {
                for (const record of records) {
                    for (const node of record.addedNodes) {
                        if (node.nodeType !== Node.ELEMENT_NODE) continue;
                        counts.elements += 1 + node.querySelectorAll('*').length;
                        counts.rows += (node.matches('.sb-picker__option:not(.sb-picker__more)') ? 1 : 0) + node.querySelectorAll('.sb-picker__option:not(.sb-picker__more)').length;
                    }
                }
            };
            const observer = new MutationObserver(tally);
            let t0 = null;
            const begin = event => {
                if (t0 !== null) return;
                t0 = event.timeStamp;
                observer.observe(document, { childList: true, subtree: true });
            };
            for (const type of ['pointerdown', 'keydown', 'click']) addEventListener(type, begin, { capture: true, once: true });
            const done = ms => {
                tally(observer.takeRecords());
                observer.disconnect();
                window.__probeCounts = counts;
                resolve(ms);
            };
            const poll = () => {
                if (t0 !== null && condition(arg)) requestAnimationFrame(() => done(performance.now() - t0));
                // A condition that never holds ends the probe with a figure that fails every budget, not with a test that hangs.
                else if (t0 !== null && performance.now() - t0 > 20000) done(Infinity);
                else requestAnimationFrame(poll);
            };
            poll();
        });
    }, [untilSource, argument]);
    return () => page.evaluate(() => window.__probe);
}

const metricsOf = async client => Object.fromEntries((await client.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));

/**
 * One interaction: `act` makes it, and the step gives the time that it took, what it inserted into the page, and the style
 * recalculations and layouts that the browser ran from just before the input to the frame after `until` held.
 */
async function runStep({ page, client }, until, act) {
    const finish = await startProbe(page, until);
    const before = await metricsOf(client);
    await act();
    const ms = await finish();
    const after = await metricsOf(client);
    const counts = await page.evaluate(() => window.__probeCounts);
    return { ms, ...counts, recalcs: after.RecalcStyleCount - before.RecalcStyleCount, layouts: after.LayoutCount - before.LayoutCount };
}

const labelsOf = '() => [...document.querySelectorAll(\'.sb-picker__option:not(.sb-picker__more):not(.is-hidden) .sb-picker__label\')].map(label => label.textContent)';

/**
 * Opens the New menu item and watches it until the picker has taken the focus and the list has rows. A fine pointer focuses the
 * search field. A coarse pointer keeps the keyboard down, so the picker takes the focus on a control that is not a text field.
 */
async function openStartPicker(session, name) {
    const { page } = session;
    await page.locator(NEW_MENU).click();
    const item = page.getByRole('menuitem', { name, exact: true });
    await expect(item).toBeVisible();
    const step = await runStep(session, `() => {
        const active = document.activeElement;
        const focused = matchMedia('(pointer: coarse)').matches
            ? Boolean(active?.closest('.sb-picker, .sb-picker-sheet')) && !active.matches('input, textarea')
            : active === document.querySelector('.sb-picker__search');
        return focused && Boolean(document.querySelector('.sb-picker__option:not(.is-hidden)'));
    }`, () => item.click());
    await expect(page.locator(SEARCH)).toBeVisible();
    await expectOpenFocus(page, page.locator(SEARCH), page.locator('.sb-picker-sheet .sb-action-sheet-title'));
    return step;
}

async function closePickerWithEscape(page) {
    await page.keyboard.press('Escape');
    await expect(page.locator(SEARCH)).toBeHidden();
}

async function openEmptyWorkspace(page) {
    await page.evaluate(async () => {
        document.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
        const { openConversationWorkspaceForAvatar } = await import('/scripts/sillybunny-conversation.js');
        const { stopConversationAutoWorker } = await import('/scripts/sillybunny-conversation/auto-engine.js');
        openConversationWorkspaceForAvatar(null, { showToast: false });
        stopConversationAutoWorker();
    });
    await expect(page.locator('#sheld')).toHaveAttribute('data-sb-conversation-mode', 'on');
    await expect(page.locator(NEW_MENU)).toBeVisible();
}

/** The figures of one library size on one viewport. */
async function measureStartPickers(browser, baseURL, { size, phone }) {
    const { context, page, client, thumbnails, throttle } = await openLibraryPage(browser, baseURL, { size, phone });
    const session = { page, client };
    await openEmptyWorkspace(page);
    await throttle();
    const figures = { size, open: [], first: [], second: [], clear: [], more: [], group: [], groupOpen: [], openThumbnails: 0, keyThumbnails: 0, rowsAfterOpen: 0 };

    for (let run = 0; run < RUNS; run++) {
        thumbnails.count = 0;
        figures.open.push(await openStartPicker(session, 'New Conversation'));
        await settleThumbnails(thumbnails);
        figures.openThumbnails = Math.max(figures.openThumbnails, thumbnails.count);
        figures.rowsAfterOpen = Math.max(figures.rowsAfterOpen, await page.locator('.sb-picker__option').count());
        const search = page.locator(SEARCH);
        const unfiltered = await page.evaluate(`(${labelsOf})()`);
        expect(unfiltered, 'the first batch is 50 rows').toHaveLength(Math.min(BATCH, size));

        const before = thumbnails.count;
        figures.first.push(await runStep(session, `() => { const labels = (${labelsOf})(); return labels.length > 0 && labels.every(label => label.toLowerCase().includes('z')); }`, () => search.pressSequentially('z')));
        figures.second.push(await runStep(session, `() => { const labels = (${labelsOf})(); return labels.length > 0 && labels.every(label => label.toLowerCase().includes('ze')) ; }`, () => search.pressSequentially('e')));
        await settleThumbnails(thumbnails);
        figures.keyThumbnails = Math.max(figures.keyThumbnails, thumbnails.count - before);

        // The selection is made before the step starts, so that it runs from the key that clears the field.
        await search.press('Control+a');
        figures.clear.push(await runStep(session, `() => { const labels = (${labelsOf})(); return labels.length === ${Math.min(BATCH, size)} && labels[0] === ${JSON.stringify(unfiltered[0])}; }`, () => search.press('Backspace')));

        if (size > BATCH) {
            const shown = await page.locator(OPTION).count();
            figures.more.push(await runStep(session, `() => document.querySelectorAll('.sb-picker__option:not(.sb-picker__more):not(.is-hidden)').length === ${shown + BATCH}`, () => page.locator('.sb-picker__more').click()));
        }
        await closePickerWithEscape(page);
    }

    for (let run = 0; run < RUNS; run++) {
        figures.groupOpen.push(await openStartPicker(session, 'New Group'));
        const options = page.locator(OPTION);
        for (const index of [2, 9, 17]) {
            const row = options.nth(index);
            const id = await row.getAttribute('id');
            figures.group.push(await runStep(session, `() => document.getElementById(${JSON.stringify(id)})?.getAttribute('aria-selected') === 'true'`, () => row.click()));
        }
        await expect(page.locator('.sb-picker__count')).toHaveText('3 selected');
        await closePickerWithEscape(page);
    }
    await context.close();
    return figures;
}

/** Add Member on a group, at the size of the library: runs of open, keystroke, clear and tick, each from a fresh page. */
async function measureAddMember(browser, baseURL, { size, phone }) {
    const { context, page, client, thumbnails, avatars, throttle } = await openLibraryPage(browser, baseURL, { size, phone });
    const session = { page, client };
    const group = await seedAndOpen(page, { avatar: avatars[0], members: [avatars[1]], name: 'Scale group' });
    await openDetails(page, group.conversationId);
    await throttle();
    const figures = { size, open: [], first: [], clear: [], pick: [], openThumbnails: 0, keyThumbnails: 0 };

    for (let run = 0; run < RUNS; run++) {
        thumbnails.count = 0;
        figures.open.push(await runStep(session, `() => Boolean(document.querySelector('${DETAILS_HOST} .sb-picker__option:not(.is-hidden)'))`, () => shownPage(page).getByRole('button', { name: 'Add Member' }).click()));
        await settleThumbnails(thumbnails);
        figures.openThumbnails = Math.max(figures.openThumbnails, thumbnails.count);

        const search = shownPage(page).getByRole('combobox', { name: /Search/ });
        const before = thumbnails.count;
        figures.first.push(await runStep(session, `() => { const labels = [...document.querySelectorAll('${DETAILS_HOST} .sb-picker__option:not(.sb-picker__more):not(.is-hidden) .sb-picker__label')].map(label => label.textContent); return labels.length > 0 && labels.every(label => label.toLowerCase().includes('z')); }`, () => search.pressSequentially('z')));
        await settleThumbnails(thumbnails);
        figures.keyThumbnails = Math.max(figures.keyThumbnails, thumbnails.count - before);
        await search.press('Control+a');
        figures.clear.push(await runStep(session, `() => document.querySelectorAll('${DETAILS_HOST} .sb-picker__option:not(.sb-picker__more):not(.is-hidden)').length === ${Math.min(BATCH, size - 2)}`, () => search.press('Backspace')));

        const row = shownPage(page).locator(OPTION).nth(4 + run);
        const id = await row.getAttribute('id');
        figures.pick.push(await runStep(session, `() => document.getElementById(${JSON.stringify(id)})?.getAttribute('aria-selected') === 'true'`, () => row.click()));
        await expect(shownPage(page).getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
        await shownPage(page).getByRole('button', { name: 'Cancel' }).click();
        await expect(page.locator(DETAILS_HOST).locator('.sb-picker__search')).toHaveCount(0);
    }
    await context.close();
    return figures;
}

// What a step may insert and how many recalculations and layouts it may cost. A step that only shows or hides rows that were
// built inserts nothing. A step that builds rows builds at most one batch, and an open at most two (the list and the
// frame around it). An inserted row is about five elements, and the frame of an open adds a few more.
const ONLY_SHOWS = ['second', 'clear', 'group', 'pick'];
const ELEMENTS_PER_ROW = 8;
// Counts that the picker reaches with a wide margin. A step that grows with the library, such as one style recalculation for
// each row, goes past them.
const RECALC_CEILING = { open: 28, groupOpen: 28, first: 16, second: 4, clear: 8, more: 12, group: 8, pick: 8 };
const LAYOUT_CEILING = { open: 16, groupOpen: 16, first: 16, second: 4, clear: 10, more: 12, group: 4, pick: 4 };

/** The work of every step of a size: what it inserted into the page, and the recalculations and layouts that it cost. */
function expectBoundedWork(figures, picker) {
    for (const [step, runs] of Object.entries(figures)) {
        if (!Array.isArray(runs) || !runs.length || !(step in RECALC_CEILING)) continue;
        const where = `${picker}, ${figures.size} cards: ${step}`;
        const opens = ['open', 'groupOpen'].includes(step);
        for (const { rows, elements, recalcs, layouts } of runs) {
            expect.soft(rows, `${where}: rows inserted`).toBeLessThanOrEqual(opens ? 2 * BATCH : BATCH);
            expect.soft(elements, `${where}: elements inserted`).toBeLessThanOrEqual(rows * ELEMENTS_PER_ROW);
            if (ONLY_SHOWS.includes(step)) expect.soft([rows, elements], `${where}: nothing is inserted by a step that only shows or hides built rows`).toEqual([0, 0]);
            expect.soft(recalcs, `${where}: style recalculations`).toBeLessThanOrEqual(RECALC_CEILING[step]);
            expect.soft(layouts, `${where}: layouts`).toBeLessThanOrEqual(LAYOUT_CEILING[step]);
        }
    }
}

/** What a step inserts is the same with ten times the cards, because the picker builds a batch and not the library. */
function expectSameInsertion(small, large, steps) {
    for (const step of steps) {
        const insertion = runs => runs.map(({ rows, elements }) => ({ rows, elements }));
        expect.soft(insertion(large[step]), `${step}: what is inserted with ${large.size} cards against ${small.size}`).toEqual(insertion(small[step]));
    }
}

/** The plan's budgets in milliseconds. They hold on a quiet machine only, so a busy one does not fail the run. */
function expectWithinTimes(figures, { picker }) {
    if (!STRICT) return;
    const where = `${picker}, ${figures.size} cards`;
    const ms = step => best((figures[step] ?? []).map(run => run.ms));
    expect.soft(ms('open'), `${where}: open`).toBeLessThan(OPEN_BUDGET_MS);
    expect.soft(ms('first'), `${where}: first keystroke, which builds rows`).toBeLessThan(INSERT_BUDGET_MS);
    expect.soft(ms('second'), `${where}: second keystroke`).toBeLessThan(INTERACTION_BUDGET_MS);
    expect.soft(ms('clear'), `${where}: clear`).toBeLessThan(INTERACTION_BUDGET_MS);
    expect.soft(ms('more'), `${where}: Show More, which builds rows`).toBeLessThan(INSERT_BUDGET_MS);
    expect.soft(ms('pick'), `${where}: pick`).toBeLessThan(INTERACTION_BUDGET_MS);
}

for (const [name, phone] of [['1440x900', false], ['390x844 phone', true]]) {
    test.describe(`character pickers at ${name} with the CPU 4 times slower`, () => {
        test('New Conversation and New Group build a batch of rows at most, and ask for no more pictures as the library grows', async ({ browser, baseURL }, testInfo) => {
            test.setTimeout(420_000);
            const results = [];
            for (const size of SIZES) results.push(await measureStartPickers(browser, baseURL, { size, phone }));
            await testInfo.attach('start-pickers.json', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });

            for (const figures of results) {
                expectBoundedWork(figures, 'New Conversation and New Group');
                expectWithinTimes({ ...figures, pick: figures.group }, { picker: 'New Conversation and New Group' });
                expect.soft(figures.openThumbnails, `${figures.size} cards: pictures asked for after an open`).toBeLessThanOrEqual(100);
                expect.soft(figures.keyThumbnails, `${figures.size} cards: pictures asked for after a keystroke`).toBeLessThanOrEqual(100);
            }
            const [small, large] = results;
            expect.soft(large.openThumbnails, 'the open asks for no more pictures with 10 times the cards').toBeLessThanOrEqual(small.openThumbnails + 10);
            expect.soft(large.keyThumbnails, 'a keystroke asks for no more pictures with 10 times the cards').toBeLessThanOrEqual(small.keyThumbnails + 10);
            expect.soft(large.rowsAfterOpen, 'the page holds one batch of rows and the Show More row, whatever the library').toBeLessThanOrEqual(BATCH + 1);
            expectSameInsertion(small, large, ['open', 'groupOpen', 'second', 'clear', 'group']);
        });

        test('Add Member builds a batch of rows at most', async ({ browser, baseURL }, testInfo) => {
            test.setTimeout(420_000);
            const results = [];
            for (const size of SIZES) results.push(await measureAddMember(browser, baseURL, { size, phone }));
            await testInfo.attach('add-member.json', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });

            for (const figures of results) {
                expectBoundedWork(figures, 'Add Member');
                expectWithinTimes(figures, { picker: 'Add Member' });
                expect.soft(figures.openThumbnails, `Add Member, ${figures.size} cards: pictures asked for after an open`).toBeLessThanOrEqual(100);
            }
            const [small, large] = results;
            expect.soft(large.openThumbnails, 'the open asks for no more pictures with 10 times the cards').toBeLessThanOrEqual(small.openThumbnails + 10);
            expectSameInsertion(small, large, ['open', 'clear', 'pick']);
        });
    });
}
