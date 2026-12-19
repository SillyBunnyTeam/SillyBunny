/**
 * Width of the top window surface in every frame from the moment a window opens.
 *
 * `startWindowWidthLog(page)` installs a loop before the window is asked for. After each frame has rendered (a message
 * posted from the animation frame callback runs after the frame) the loop records `offsetWidth` of the surface of the
 * topmost open dialog. `offsetWidth` is the layout width, which the scale of the opening animation does not change. The
 * first sample is therefore the width that the first frame of the window had, and a window that widens later shows two
 * widths in the log.
 */

/** @param {import('@playwright/test').Page} page */
export async function startWindowWidthLog(page) {
    await page.evaluate(() => {
        const widths = [];
        const channel = new MessageChannel();
        const state = { widths, stopped: false };
        window.__windowWidthLog = state;
        channel.port1.onmessage = () => {
            const dialogs = [...document.querySelectorAll('dialog[open]:not([closing])')];
            const surface = dialogs.at(-1)?.querySelector('.sb-dialog');
            if (surface) widths.push(surface.offsetWidth);
            if (!state.stopped) requestAnimationFrame(() => channel.port2.postMessage(0));
        };
        requestAnimationFrame(() => channel.port2.postMessage(0));
    });
}

/**
 * Stops the loop, after one more frame so that the last state is in the log.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<number[]>} The width after each frame in which a window was open.
 */
export function stopWindowWidthLog(page) {
    return page.evaluate(() => new Promise((resolve) => {
        const state = window.__windowWidthLog;
        requestAnimationFrame(() => requestAnimationFrame(() => {
            state.stopped = true;
            resolve(state.widths);
        }));
    }));
}
