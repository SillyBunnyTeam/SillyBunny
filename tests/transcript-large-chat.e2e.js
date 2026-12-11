import { expect, test } from '@playwright/test';
import { FORMS, ROLEPLAY_WINDOW_MAX, focusTranscriptFromComposer, focusedPlace, manyMessages } from './helpers/transcript.js';

/*
 * A chat of 500 messages: entering the transcript and moving between messages stay fast, and a move does not force a layout of the
 * page for each message. Chromium only: the layout count is read from the Chrome DevTools Protocol, which no other engine offers.
 *
 * The page lays itself out a few times in every frame even when nothing happens (roleplay about seven), and the two reads of the counter
 * are a round trip apart. So the layouts of a run of presses, dispatched to the focused message in a single `evaluate`, are compared
 * with those of an empty `evaluate` read the same way; a move that read every message would add hundreds of passes on top. The time
 * from key to focus is measured on real presses.
 *
 * Roleplay draws at most 200 of the 500 (the setting that limits it to the last hundred is raised to its ceiling), and numbers them as
 * the chat does: the first one it draws is message 301. Conversation draws all 500. Each move reads the
 * layout counter of the page before and after a run of 40 presses; a move that read every message would raise it by hundreds.
 */

test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

const COUNT = 500;
const PRESSES = 40;
/** Layout passes that one move may cost: the scroll that brings the message into view, and the toolbar that appears on it. */
const LAYOUTS_PER_MOVE = 3;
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
        await page.evaluate((presses) => {
            for (let press = 0; press < presses; press++) {
                document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
            }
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
            arrowMoves: { presses: PRESSES, idleLayouts, layoutsPerMove, styleRecalcsPerMove: (afterMoves.RecalcStyleCount - beforeMoves.RecalcStyleCount) / PRESSES, layoutMsPerMove: Math.round(((afterMoves.LayoutDuration - beforeMoves.LayoutDuration) / PRESSES) * 10_000) / 10 },
            keyToFocus: summarise(durations),
        };
        await testInfo.attach(`${form.name}-500-messages.json`, { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
        console.log(`TRANSCRIPT-500 ${JSON.stringify(report)}`);

        expect(layoutsPerMove, 'layout passes for one arrow move').toBeLessThanOrEqual(LAYOUTS_PER_MOVE);
        expect(report.keyToFocus.slowestMs, 'the slowest key press to its focus change, in ms').toBeLessThan(SLOWEST_MOVE_MS);
    });
}
