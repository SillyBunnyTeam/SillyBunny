// Monospace web fonts load on first use; pages that display code or debug text activate the deferred font sheets and
// wait briefly for the face before painting so the first frame does not flash or change height on swap.
const CODE_FACE_WAIT_MS = 1500;
const CODE_FACE_STYLESHEETS = Object.freeze([
    { href: 'webfonts/AdwaitaMono/stylesheet.css?v=f1c2fe0a1d', id: 'deferred-adwaita-mono-css' },
    { href: 'webfonts/NotoSansMono/stylesheet.css?v=f864508806', id: 'deferred-noto-sans-mono-css' },
]);

/**
 * Loads one stylesheet and removes unmanaged failed links so the next opening retries cleanly; managed deferred placeholders stay in `<head>` for in-place retry.
 * @param {(href: string, options?: { id?: string }) => Promise<unknown>} loader
 * @param {{ href: string, id: string }} stylesheet
 * @returns {Promise<void>}
 */
export async function loadRetryableStyle(loader, { href, id }) {
    let link;
    try {
        const loading = loader(href, { id });
        link = document.getElementById(id);
        await loading;
    } catch (error) {
        // Leave failed deferred placeholders in <head> so dynamic-styles.js can replace them in place before user.css and preserve hashed built-asset URLs.
        const isManagedDeferredError = link instanceof HTMLLinkElement
            && link.hasAttribute('data-sb-deferred-style')
            && link.dataset.sbStyleState === 'error';
        if (link instanceof HTMLLinkElement && document.getElementById(id) === link && !isManagedDeferredError) {
            link.remove();
        }
        throw error;
    }
}

/**
 * Activates the deferred monospace font sheets and waits up to `CODE_FACE_WAIT_MS` for `--monoFontFamily` to load.
 * @param {(href: string, options?: { id?: string }) => Promise<unknown>} [loader]
 * @returns {Promise<void>}
 */
export function loadCodeFace(loader = globalThis.SillyBunnyAssets?.loadStylesheetAsync) {
    if (!loader || typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
        return Promise.resolve();
    }
    const family = getComputedStyle(document.documentElement).getPropertyValue('--monoFontFamily').trim();
    if (!family || typeof document.fonts?.load !== 'function') return Promise.resolve();
    return new Promise(resolve => {
        const timer = setTimeout(resolve, CODE_FACE_WAIT_MS);
        Promise.all(CODE_FACE_STYLESHEETS.map(stylesheet => loadRetryableStyle(loader, stylesheet).catch(() => {})))
            .then(() => document.fonts.load(`1em ${family}`))
            .catch(() => {})
            .finally(() => {
                clearTimeout(timer);
                resolve();
            });
    });
}
