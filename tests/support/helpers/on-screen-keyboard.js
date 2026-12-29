/*
 * An on-screen keyboard, as a page meets it.
 *
 * The Android app's WebView keeps its size and never shrinks `visualViewport` for the keyboard: the native host reports the
 * keyboard height, which `setHostKeyboardInset()` receives. A browser reports it through `visualViewport`, which Chromium
 * emulation cannot shrink, so a browser spec replaces it with an event target before the app loads.
 */

/**
 * What the Android shell bridge does for the page: a frozen host handle. Call it before the app loads.
 * @param {import('@playwright/test').Page} page
 */
export async function installAndroidHost(page) {
    await page.addInitScript(() => {
        Object.defineProperty(window, Symbol.for('sillybunny.androidHost'), { value: Object.freeze({}), configurable: false });
    });
}

/**
 * Reports a keyboard height as the Android host does.
 * @param {import('@playwright/test').Page} page
 * @param {number} inset CSS pixels; 0 closes the keyboard.
 */
export async function setHostKeyboard(page, inset) {
    await page.evaluate(async px => {
        const { HOST_KEYBOARD_INSET_EVENT, getHostKeyboardInset, setHostKeyboardInset } = await import('/scripts/viewport-coordinator.js');
        const previousInset = getHostKeyboardInset();
        const clamped = setHostKeyboardInset(px);
        if (clamped !== previousInset) {
            window.dispatchEvent(new CustomEvent(HOST_KEYBOARD_INSET_EVENT, { detail: { insetPx: clamped } }));
        }
    }, inset);
}

/**
 * Installs a `visualViewport` that a test can shrink, pan and zoom, from before the first script of the app runs.
 * @param {import('@playwright/test').Page} page
 */
export async function installSimulatedVisualViewport(page) {
    await page.addInitScript(() => {
        const viewport = new EventTarget();
        let keyboard = 0;
        let pan = 0;
        let zoom = 1;
        Object.defineProperties(viewport, {
            width: { get: () => innerWidth / zoom },
            height: { get: () => (innerHeight - keyboard) / zoom },
            scale: { get: () => zoom },
            offsetTop: { get: () => pan },
            offsetLeft: { value: 0 },
        });
        Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
        window.__setSimulatedKeyboard = (height, offsetTop) => {
            keyboard = height;
            pan = offsetTop;
            viewport.dispatchEvent(new Event('resize'));
        };
        window.__setSimulatedZoom = scale => {
            zoom = scale;
            viewport.dispatchEvent(new Event('resize'));
        };
    });
}

/**
 * Shrinks the simulated visual viewport by a keyboard, and pans it down as a browser does to show a field.
 * @param {import('@playwright/test').Page} page
 * @param {number} height CSS pixels; 0 closes the keyboard.
 * @param {{ pan?: number }} [options]
 */
export async function setSimulatedKeyboard(page, height, { pan = 0 } = {}) {
    await page.evaluate(([height, pan]) => window.__setSimulatedKeyboard(height, pan), [height, pan]);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} scale
 */
export async function setSimulatedZoom(page, scale) {
    await page.evaluate(value => window.__setSimulatedZoom(value), scale);
}
