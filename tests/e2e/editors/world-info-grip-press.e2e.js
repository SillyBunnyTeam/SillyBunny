import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from '../../support/app/boot.js';
import { inEngines } from '../../support/engines.js';

// The World Info list drags its rows with the real jQuery UI sortable. A page of more than 100 rows draws a window of them, and
// the whole page is mounted while a grip is pressed, so that the sortable can collect every row and its auto-scroll can reach
// them. The press is made with the real pointer against the real widget.

const BOOK = 'SB_WI_DRAG_BOOK';
const CUSTOM_SORT = '13';
const GRIP = '.sb-wi-grip';
const LIST_BODY = '#WorldInfo .sb-wi-list-body';
const ROWS = '#WorldInfo .sb-wi-row';
/** A page of up to this many rows is drawn whole, and a longer one is drawn as a window of at most this many. */
const WINDOW_AT_MOST = 100;
/** The most rows that a press on a grip may mount. A press mounts the whole page, so the bound is the page size; a smaller window would lower it. */
const MOUNTED_AT_PRESS_AT_MOST = 1000;

let books = new Map();
let saves = 0;

const bookOf = count => ({
    entries: Object.fromEntries(Array.from({ length: count }, (_, uid) => [uid, {
        uid, comment: `Drag entry ${uid}`, key: [`k${uid}`], keysecondary: [], content: `Content ${uid}`, constant: false, vectorized: false,
        selective: true, order: 100, position: 0, disable: false, displayIndex: uid,
    }])),
});

inEngines(() => {
    test.beforeEach(async ({ page }) => {
        books = new Map();
        saves = 0;
        await page.route('**/api/worldinfo/**', route => {
            const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
            const buffer = route.request().postDataBuffer();
            const payload = buffer ? JSON.parse((route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString()) : {};
            if (endpoint === 'get') return route.fulfill({ status: books.has(payload.name) ? 200 : 404, json: books.get(payload.name) ?? {} });
            if (endpoint === 'list') return route.fulfill({ json: [...books].map(([name, data]) => ({ name, ...data })) });
            if (endpoint === 'edit' && payload.name === BOOK) {
                books.set(payload.name, structuredClone(payload.data));
                saves++;
                return route.fulfill({ json: { ok: true, name: payload.name } });
            }
            return route.abort();
        });
        await bootApp(page, { writes: 'stubbed', backend: 'openai', settings: (settings, answer) => { answer.world_names = [...books.keys()]; } });
        await page.emulateMedia({ reducedMotion: 'reduce' });
    });

    /** Opens a book of `count` entries in the custom sort, with every entry on one page. */
    async function openCustomBook(page, count, pageSize) {
        books.set(BOOK, bookOf(count));
        await page.evaluate(async ({ size, sort }) => {
            const { accountStorage } = await import('./scripts/util/AccountStorage.js');
            accountStorage.setItem('WI_PerPage', size);
            const { updateWorldInfoList } = await import('./scripts/world-info.js');
            await updateWorldInfoList();
            const order = document.getElementById('world_info_sort_order');
            order.value = sort;
            order.dispatchEvent(new Event('change', { bubbles: true }));
        }, { size: String(pageSize), sort: CUSTOM_SORT });
        await page.evaluate(async name => (await import('./scripts/world-info.js')).openWorldInfoEditor(name), BOOK);
        await expect(page.locator(ROWS).first()).toBeVisible();
    }

    /** Scrolls the list until the row of `uid` is drawn, and returns its grip. `firstUid` is the uid of the first row of the page. */
    async function gripOf(page, uid, firstUid = 0) {
        await page.locator(LIST_BODY).evaluate((body, rows) => { body.scrollTop = rows * 56; }, uid - firstUid);
        const grip = page.locator(`${ROWS}[data-uid="${uid}"] ${GRIP}`);
        await expect(grip).toBeVisible();
        return grip;
    }

    async function center(locator) {
        const box = await locator.boundingBox();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }

    test.describe('a page of 1000 rows', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        test('mounts at most the page at a grip press, and draws a window again after the press', async ({ page }) => {
            await openCustomBook(page, 1000, 1000);
            const mounted = () => page.locator(ROWS).count();
            const grip = await gripOf(page, 500);
            const beforePress = await mounted();
            expect(beforePress, 'a long page draws a window, not every row').toBeLessThanOrEqual(WINDOW_AT_MOST);

            const start = await center(grip);
            await page.mouse.move(start.x, start.y);
            await page.mouse.down();
            const whileHeld = await mounted();
            await page.mouse.move(start.x, start.y + 10, { steps: 3 });
            await page.mouse.up();

            expect(whileHeld, 'rows mounted while a grip is held').toBeLessThanOrEqual(MOUNTED_AT_PRESS_AT_MOST);
            expect(whileHeld, 'the press mounted the rows that the window had not drawn').toBeGreaterThan(beforePress);
            await expect.poll(mounted, 'the window comes back after the press').toBeLessThanOrEqual(WINDOW_AT_MOST);
        });
    });

    /** The uids of the stored book, in the order that the list shows them in the custom sort. */
    const storedOrder = () => Object.values(books.get(BOOK).entries).sort((a, b) => a.displayIndex - b.displayIndex).map(entry => entry.uid);

    /** `count` uids in their stored order, with `from` moved to sit right before `to`. */
    function orderAfterDrag(count, from, to) {
        const order = Array.from({ length: count }, (_, uid) => uid);
        order.splice(order.indexOf(from), 1);
        order.splice(order.indexOf(to), 0, from);
        return order;
    }

    /** Moves the pointer to a place in steps, as a hand does, so that the sortable sees each move. */
    const glideTo = (page, { x, y }) => page.mouse.move(x, y, { steps: 12 });

    /**
 * Moves the pointer a little at `at` until the list has scrolled to `scrollTop`. The sortable scrolls one step for each move of the
 * pointer, so a pointer that rests scrolls nothing. The loop ends on the scroll, and its bound only stops a list that never scrolls.
 */
    async function pushAgainstEdge(page, at, scrollTop) {
        const current = () => page.locator(LIST_BODY).evaluate(node => node.scrollTop);
        for (let moves = 0; moves < 400 && await current() < scrollTop; moves++) await page.mouse.move(at.x + moves % 2, at.y);
    }

    /** Lets the frames and the tasks that a drop started run, so that an entry that would open has opened. */
    const afterDrop = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 300)))));

    test.describe('a drop that ends on a row', () => {
        test.use({ viewport: { width: 1440, height: 900 } });

        // The press is on the grip and the release is to the side of it, on the entry that lands under the pointer. The click that follows
        // the release goes to the common ancestor of the two, which is that row, and it must not open the entry.
        test('reorders and saves without opening an entry, and a click still opens one', async ({ page }) => {
            await openCustomBook(page, 6, 500);
            const editor = page.locator('#WorldInfo .sb-wi-editor');
            const rowOf = uid => page.locator(`${ROWS}[data-uid="${uid}"]`);
            const dragOffGrip = async (from, to, at) => {
                const start = await center(rowOf(from).locator(GRIP));
                const over = await rowOf(to).boundingBox();
                await page.mouse.move(start.x, start.y);
                await page.mouse.down();
                await page.mouse.move(start.x + 150, over.y + over.height * at, { steps: 15 });
                await page.mouse.up();
            };

            await dragOffGrip(1, 3, 0.7);
            await expect.poll(() => storedOrder(), 'the dropped order is saved').toEqual(orderAfterDrag(6, 1, 4));
            await afterDrop(page);
            await expect(editor).toHaveAttribute('data-open', 'false');
            await expect(page.locator(`${ROWS}.is-selected`)).toHaveCount(0);

            await rowOf(5).locator('.ds-entity-row__title').click();
            await expect(editor).toHaveAttribute('data-open', 'true');
            await expect(rowOf(5)).toHaveClass(/is-selected/);

            await dragOffGrip(0, 3, 0.7);
            await expect.poll(() => storedOrder().indexOf(0), 'the second drop is saved').toBeGreaterThan(0);
            await afterDrop(page);
            await expect(editor).toHaveAttribute('data-open', 'true');
            await expect(page.locator(`${ROWS}.is-selected`)).toHaveCount(1);
            await expect(rowOf(5)).toHaveClass(/is-selected/);
        });
    });

    for (const { width, height } of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
        test.describe(`a drag with the real sortable at ${width}px`, () => {
            test.use({ viewport: { width, height } });

            // 100 rows are drawn whole, so nothing is mounted by the press; the longer books draw a window.
            for (const count of [100, 101, 250]) {
                test(`in a book of ${count} entries saves the new order of every entry once`, async ({ page }) => {
                    await openCustomBook(page, count, 500);
                    const grip = await gripOf(page, 60);
                    const start = await center(grip);
                    const target = await center(page.locator(`${ROWS}[data-uid="58"] ${GRIP}`));

                    await page.mouse.move(start.x, start.y);
                    await page.mouse.down();
                    await page.mouse.move(start.x, start.y - 8, { steps: 3 });
                    await glideTo(page, { x: start.x, y: target.y - 6 });
                    await page.mouse.up();

                    await expect.poll(() => storedOrder().indexOf(60), 'the saved position of the dragged entry').toBe(58);
                    expect(storedOrder(), 'every entry is kept, once, in the dropped order').toEqual(orderAfterDrag(count, 60, 58));
                    await expect.poll(() => page.locator(ROWS).count(), 'the list is drawn from the saved book').toBeLessThanOrEqual(WINDOW_AT_MOST);
                    expect(saves, 'the drop is saved once').toBe(1);
                    await expect(page.locator(`${ROWS}[data-uid="60"]`).locator('xpath=preceding-sibling::*[1]')).toHaveAttribute('data-uid', '57');
                });
            }

            test('on the second page of a book of 700 entries leaves the other pages as they were', async ({ page }) => {
                await openCustomBook(page, 700, 500);
                await page.locator('#WorldInfo .sb-list-pagination__next').click();
                const grip = await gripOf(page, 560, 500);
                const start = await center(grip);
                const target = await center(page.locator(`${ROWS}[data-uid="558"] ${GRIP}`));
                expect(await page.locator(ROWS).count(), 'the second page of 200 rows draws a window').toBeLessThanOrEqual(WINDOW_AT_MOST);

                await page.mouse.move(start.x, start.y);
                await page.mouse.down();
                await page.mouse.move(start.x, start.y - 8, { steps: 3 });
                await glideTo(page, { x: start.x, y: target.y - 6 });
                await page.mouse.up();

                await expect.poll(() => storedOrder().indexOf(560), 'the saved position of the dragged entry').toBe(558);
                expect(storedOrder(), 'the first page keeps its entries, and nothing is lost or doubled').toEqual(orderAfterDrag(700, 560, 558));
                await expect.poll(() => page.locator(ROWS).count(), 'the page is drawn from the saved book').toBeLessThanOrEqual(WINDOW_AT_MOST);
                expect(saves, 'the drop is saved once').toBe(1);
            });

            test('with the grip held at the bottom edge of the list scrolls it to rows that no window drew, and the drop lands there', async ({ page }) => {
                await openCustomBook(page, 150, 500);
                const grip = await gripOf(page, 40);
                const start = await center(grip);
                const body = await page.locator(LIST_BODY).boundingBox();
                const edge = body.y + body.height - 4;
                const scrollTop = () => page.locator(LIST_BODY).evaluate(node => node.scrollTop);
                const scrolledFrom = await scrollTop();
                const drawn = new Set(await page.locator(ROWS).evaluateAll(rows => rows.map(row => row.dataset.uid)));
                expect(drawn.size, 'a long page draws a window, not every row').toBeLessThanOrEqual(WINDOW_AT_MOST);

                await page.mouse.move(start.x, start.y);
                await page.mouse.down();
                await page.mouse.move(start.x, start.y + 10, { steps: 3 });
                await glideTo(page, { x: start.x, y: edge });
                await pushAgainstEdge(page, { x: start.x, y: edge }, scrolledFrom + 56 * 20);
                expect(await scrollTop(), 'the list scrolled while the pointer was held at its edge').toBeGreaterThan(scrolledFrom + 56 * 20);

                // The placeholder trails the pointer while the list scrolls under it and catches up when the pointer leaves the edge.
                const line = edge - 40;
                await glideTo(page, { x: start.x, y: line });
                const reached = await page.locator(ROWS).evaluateAll((rows, at) => rows
                    .filter(row => row.dataset.uid !== undefined && !row.classList.contains('ui-sortable-helper'))
                    .map(row => ({ uid: row.dataset.uid, rect: row.getBoundingClientRect() }))
                    .filter(({ rect }) => rect.top <= at && rect.bottom >= at - 56)
                    .map(({ uid }) => uid), line);
                await page.mouse.up();

                expect(reached.length, 'a row is under the pointer').toBeGreaterThan(0);
                const neighbour = Number(reached.at(-1));
                expect(drawn.has(String(neighbour)), 'the row under the pointer was not drawn when the press started').toBe(false);
                await expect.poll(() => Math.abs(storedOrder().indexOf(40) - storedOrder().indexOf(neighbour)), 'the dropped entry sits beside the row that it was dropped on').toBeLessThanOrEqual(3);
                expect(storedOrder().indexOf(40), 'the dragged entry left its place').toBeGreaterThan(60);
                expect([...storedOrder()].sort((a, b) => a - b), 'every entry is kept, once').toEqual(Array.from({ length: 150 }, (_, uid) => uid));
            });
        });
    }
});
