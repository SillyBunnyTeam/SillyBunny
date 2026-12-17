/**
 * Waits for a settled page. For the open steps of the registry and of `tests/support/app/open.js`. This module imports nothing
 * from Playwright, so the registry loads in Jest.
 */

const surfaceLabels = new WeakMap();

/**
 * Names the surface that a page is showing, so that a wait that times out in a step says which surface it was waiting for.
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 */
export function labelPage(page, label) {
    surfaceLabels.set(page, label);
}

/**
 * The label that `labelPage()` gave a page, or `The page`, for the message of a wait that times out.
 * @param {import('@playwright/test').Page} page
 */
export function pageLabel(page) {
    return surfaceLabels.get(page) ?? 'The page';
}

/**
 * Waits for the fonts and two frames, then until no animation or transition that has an end is running inside `root`
 * (an animation that repeats forever, such as a spinner, is ignored), so that a measured box is the settled one.
 * The wait is bounded: after `timeout` ms it fails with the animations that are still running and the surface's label.
 * @param {import('@playwright/test').Page} page
 * @param {{ root?: string, timeout?: number }} [options] `root` is a selector; the whole body when omitted.
 */
export async function settle(page, { root = 'body', timeout = 5000 } = {}) {
    await page.evaluate(() => document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
    // A registry root may use selector syntax that only Playwright knows (`:visible`, `:has-text()`), which the page cannot
    // query. Such a root is resolved here once; a CSS root is queried in the page on every frame, so that it follows an
    // element that the app builds again while it settles.
    const isCss = await page.evaluate((selector) => {
        try {
            document.querySelector(selector);
            return true;
        } catch {
            return false;
        }
    }, root);
    const resolved = isCss ? [] : await page.locator(root).elementHandles();
    const running = await page.evaluate(({ root, timeout, isCss, resolved }) => new Promise(resolve => {
        const scopes = () => {
            const found = isCss ? [...document.querySelectorAll(root)] : resolved.filter(node => node.isConnected);
            return found.length ? found : [document.body];
        };
        const pending = () => document.getAnimations().filter(animation => {
            const target = animation.effect?.target;
            const timing = animation.effect?.getComputedTiming?.();
            return target && timing && Number.isFinite(timing.endTime)
                && (animation.playState === 'running' || animation.playState === 'pending')
                // A closed settings drawer keeps its controls in the DOM under `content-visibility: hidden`, which skips their rendering.
                // Firefox never starts a transition there (it stays `pending`, with no start time), Chromium finishes it; either way the
                // element has no box, so no measured box waits on it.
                && (typeof target.checkVisibility !== 'function' || target.checkVisibility())
                && scopes().some(scope => scope.contains(target));
        });
        const describe = animation => {
            const target = animation.effect.target;
            const name = animation.animationName ?? animation.transitionProperty ?? 'animation';
            return `${target.localName}${target.id ? `#${target.id}` : ''} ${name}`;
        };
        const started = performance.now();
        const check = () => {
            const list = pending();
            if (list.length === 0 || performance.now() - started > timeout) {
                resolve(list.map(describe));
                return;
            }
            requestAnimationFrame(check);
        };
        check();
    }), { root, timeout, isCss, resolved });
    if (running.length) {
        throw new Error(`${pageLabel(page)}: ${running.length} animation(s) still running in ${root} after ${timeout} ms: ${running.slice(0, 5).join(', ')}.`);
    }
}

