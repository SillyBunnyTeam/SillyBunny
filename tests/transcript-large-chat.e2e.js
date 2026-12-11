import { expect, test } from '@playwright/test';
import { FORMS, ROLEPLAY_WINDOW_MAX, focusTranscriptFromComposer, focusedPlace, manyMessages } from './helpers/transcript.js';

/*
 * A chat of 500 messages: entering the transcript and moving between messages stay fast. Chromium only: the layout count is read
 * from the Chrome DevTools Protocol, which no other engine offers.
 *
 * The budgets are in time. A move that read every message (a layout per message) costs hundreds of milliseconds at 500 messages, and
 * these budgets are many times the cost of the move that is built. The layout passes are reported but not asserted: the page lays itself
 * out a few times in every frame even when nothing happens (roleplay about seven, 346 between two reads of the counter), which is more
 * than a move adds, so no count taken across a round trip can tell the two apart.
 *
 * Roleplay draws at most 200 of the 500 (the setting that limits it to the last hundred is raised to its ceiling), and numbers them as
 * the chat does: the first one it draws is message 301. Conversation draws all 500.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const COUNT = 500;
const PRESSES = 40;
/** The mean of 40 moves made in one task, which is every move's work (focus, scroll into view, toolbar) and no wait for a frame. */
const MEAN_MOVE_MS = 25;
/** The median of the real key presses, key down to focus change. */
const MEDIAN_KEY_TO_FOCUS_MS = 50;
/** A generous cap for the slowest move on a machine that runs other work; the numbers are in the report of the run. */
const SLOWEST_MOVE_MS = 250;

async function startMetrics(page) {
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    const read = async () => Object.fromEntries((await session.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
    return read;
}

async function recordMoves(page) {
    await page.evaluate(() => {
        window.__moves = [];
        let started = 0;
        document.addEventListener('keydown', () => { started = performance.now(); }, true);
        document.addEventListener('focusin', () => {
            if (started) window.__moves.push(performance.now() - started);
            started = 0;
        }, true);
    });
}

function summarise(durations) {
    const sorted = [...durations].sort((a, b) => a - b);
    return { moves: sorted.length, medianMs: Math.round(sorted[sorted.length >> 1] * 10) / 10, slowestMs: Math.round(sorted.at(-1) * 10) / 10 };
}

for (const form of Object.values(FORMS)) {
    test(`${form.name}: a chat of ${COUNT} messages keeps Tab entry and arrow moves fast, with no layout for each message`, async ({ page, baseURL }, testInfo) => {
        test.setTimeout(240_000);
        const open = form.name === 'roleplay'
            ? () => form.open(page, baseURL, { messages: manyMessages(COUNT), renderAll: true })
            : () => form.open(page, baseURL, { messages: manyMessages(COUNT) });
        await open();
        const drawn = form.name === 'roleplay' ? ROLEPLAY_WINDOW_MAX : COUNT;
        await expect(page.locator(form.item)).toHaveCount(drawn);
        const read = await startMetrics(page);
        await recordMoves(page);

        const beforeEntry = await read();
        await page.locator(form.composer).focus();
        const presses = await focusTranscriptFromComposer(page, form);
        const afterEntry = await read();
        expect(await focusedPlace(page)).toBe(COUNT);

        for (let press = 0; press < PRESSES; press++) await page.keyboard.press('ArrowUp');
        await expect.poll(() => focusedPlace(page)).toBe(COUNT - PRESSES);
        await page.keyboard.press('End');
        await expect.poll(() => focusedPlace(page)).toBe(COUNT);
        // What the page does by itself between two reads, at its worst of three.
        let idleLayouts = 0;
        for (let sample = 0; sample < 3; sample++) {
            const from = await read();
            await page.evaluate(() => 0);
            idleLayouts = Math.max(idleLayouts, (await read()).LayoutCount - from.LayoutCount);
        }
        const beforeMoves = await read();
        const meanMoveMs = await page.evaluate((presses) => {
            const started = performance.now();
            for (let press = 0; press < presses; press++) {
                document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
            }
            return (performance.now() - started) / presses;
        }, PRESSES);
        const afterMoves = await read();
        await expect.poll(() => focusedPlace(page)).toBe(COUNT - PRESSES);
        await page.keyboard.press('Home');
        await expect.poll(() => focusedPlace(page)).toBe(COUNT - drawn + 1);
        await page.keyboard.press('End');
        await expect.poll(() => focusedPlace(page)).toBe(COUNT);
        for (let press = 0; press < 10; press++) await page.keyboard.press('PageUp');

        const durations = await page.evaluate(() => window.__moves);
        const layoutsPerMove = Math.max(0, afterMoves.LayoutCount - beforeMoves.LayoutCount - idleLayouts) / PRESSES;
        const report = {
            form: form.name,
            messages: COUNT,
            drawn,
            tabEntry: { shiftTabPresses: presses, layouts: afterEntry.LayoutCount - beforeEntry.LayoutCount, styleRecalcs: afterEntry.RecalcStyleCount - beforeEntry.RecalcStyleCount },
            arrowMoves: { presses: PRESSES, meanMoveMs: Math.round(meanMoveMs * 10) / 10, idleLayouts, layoutsPerMove, styleRecalcsPerMove: (afterMoves.RecalcStyleCount - beforeMoves.RecalcStyleCount) / PRESSES, layoutMsPerMove: Math.round(((afterMoves.LayoutDuration - beforeMoves.LayoutDuration) / PRESSES) * 10_000) / 10 },
            keyToFocus: summarise(durations),
        };
        await testInfo.attach(`${form.name}-500-messages.json`, { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
        console.log(`TRANSCRIPT-500 ${JSON.stringify(report)}`);

        expect(meanMoveMs, 'the mean of 40 arrow moves made in one task, in ms').toBeLessThan(MEAN_MOVE_MS);
        expect(report.keyToFocus.medianMs, 'the median key press to its focus change, in ms').toBeLessThan(MEDIAN_KEY_TO_FOCUS_MS);
        expect(report.keyToFocus.slowestMs, 'the slowest key press to its focus change, in ms').toBeLessThan(SLOWEST_MOVE_MS);
    });
}
