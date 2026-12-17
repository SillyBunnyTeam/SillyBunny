/**
 * Stops an installed, running page clock a moment after its current time.
 * The installed clock follows real time, so the time read from the page is in the past when `pauseAt` reaches the page
 * after a slow round trip, and Playwright refuses to fast-forward to the past. Each refusal tries again with a larger lead.
 * @param {import('@playwright/test').Page} page
 */
export async function pauseClockSoon(page) {
    for (let lead = 20; ; lead *= 4) {
        try {
            await page.clock.pauseAt(await page.evaluate(ms => Date.now() + ms, lead));
            return;
        } catch (error) {
            if (lead >= 81920 || !/Cannot fast-forward to the past/.test(String(error))) throw error;
        }
    }
}
