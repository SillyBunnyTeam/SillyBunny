import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { bootApp } from './support/app/boot.js';
import { inEngines } from './support/engines.js';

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

const bookOf = count => ({
    entries: Object.fromEntries(Array.from({ length: count }, (_, uid) => [uid, {
        uid, comment: `Drag entry ${uid}`, key: [`k${uid}`], keysecondary: [], content: `Content ${uid}`, constant: false, vectorized: false,
        selective: true, order: 100, position: 0, disable: false, displayIndex: uid,
    }])),
});

inEngines(() => {
    test.beforeEach(async ({ page }) => {
        books = new Map();
        await page.route('**/api/worldinfo/**', route => {
            const endpoint = new URL(route.request().url()).pathname.split('/').at(-1);
            const buffer = route.request().postDataBuffer();
            const payload = buffer ? JSON.parse((route.request().headers()['content-encoding'] === 'gzip' ? gunzipSync(buffer) : buffer).toString()) : {};
            if (endpoint === 'get') return route.fulfill({ status: books.has(payload.name) ? 200 : 404, json: books.get(payload.name) ?? {} });
            if (endpoint === 'list') return route.fulfill({ json: [...books].map(([name, data]) => ({ name, ...data })) });
            if (endpoint === 'edit' && payload.name === BOOK) {
                books.set(payload.name, structuredClone(payload.data));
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

    /** Scrolls the list until the row of `uid` is drawn, and returns its grip. */
    async function gripOf(page, uid) {
        await page.locator(LIST_BODY).evaluate((body, target) => { body.scrollTop = target * 56; }, uid);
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
});
