import { getPixelArt } from './sillybunny-home/art-sources.js';
import {
    createPixelFigure,
    describeFit,
    largestStepThatFits,
    pixelStep,
    readDevicePixelRatio,
    sizePixelFigure,
    watchPixelScale,
} from './sillybunny-home/pixel-art.js';

/*
 * The picture of the login page: both mascots, by day or by night, tall in the column beside the form or as a banner above
 * it. The sky is a CSS gradient on the slot, so the pictures have none. Nothing here may stop the form from working: the
 * caller loads this module apart from the form, and a failure in it leaves the slot empty.
 */

/** The page is dark unless the system asks for light. */
export const LIGHT_QUERY = '(prefers-color-scheme: light)';

/** The window that has room for the picture beside the form. It must equal the query that lays the column out, or the picture and the layout disagree. */
export const COLUMN_QUERY = '(min-width: 50rem) and (min-height: 32.5rem)';

/** The window that is too short for a banner. It must equal the query that hides the slot, or a hidden slot would still request a picture. */
export const HIDDEN_QUERY = '(max-height: 30rem)';

/**
 * The smallest CSS size of an art pixel in the banner. The banner picture has 212 rows so that it still fills a slot of
 * 168 CSS pixels at this size.
 */
export const MIN_BANNER_UNIT = 0.8;

const EPSILON = 1e-6;

/**
 * @param {{ day: boolean, column: boolean }} state
 * @returns {string} The name of the picture in `PIXEL_ART`.
 */
export function chooseLoginArt({ day, column }) {
    return `login-${column ? 'column' : 'banner'}-${day ? 'day' : 'night'}`;
}

/**
 * The scale at which the picture is drawn. The column shows the whole canvas, so the step goes down by whole device
 * pixels until the canvas fits the slot in both directions, and only when one device pixel per art pixel is still too
 * large does the canvas shrink by a fraction. The banner shows the top of the canvas and the slot crops the rest, so it
 * keeps the fixed step, raised where an art pixel would be too small to fill the slot.
 * @param {object} input
 * @param {'column' | 'banner'} input.layout
 * @param {{ width: number, height: number }} input.art The canvas in art pixels.
 * @param {{ step: number, ratio: number }} input.scale The fixed step of the screen.
 * @param {{ width: number, height: number }} input.slot CSS pixels.
 * @returns {{ step: number, ratio: number }} A larger `ratio` than the one given means that the canvas was shrunk.
 */
export function planLoginScale({ layout, art, scale, slot }) {
    if (layout === 'banner') {
        const lowest = Math.ceil(MIN_BANNER_UNIT * scale.ratio - EPSILON);
        return { step: Math.max(scale.step, lowest), ratio: scale.ratio };
    }
    const byWidth = largestStepThatFits({ widths: [art.width], ...scale, availableWidth: slot.width });
    const byHeight = largestStepThatFits({ widths: [art.height], ...scale, availableWidth: slot.height });
    if (byHeight.ratio !== byWidth.ratio) {
        return byHeight.ratio > byWidth.ratio ? byHeight : byWidth;
    }
    return byHeight.step < byWidth.step ? byHeight : byWidth;
}

/**
 * Keeps the picture of the slot right for the colour scheme, the layout, the screen scale and the size of the slot, and
 * builds nothing while the slot is hidden, so a window that shows no banner requests no picture. It never throws: a
 * failure is reported once and leaves the slot empty.
 * @param {HTMLElement | null} slot The illustration slot of the login page.
 * @returns {() => void} Stops listening and removes the picture.
 */
export function mountLoginArt(slot) {
    if (!slot || typeof matchMedia !== 'function') {
        return () => {};
    }
    try {
        return startLoginArt(slot);
    } catch (error) {
        console.warn('The login art could not start.', error);
        return () => {};
    }
}

/** @param {HTMLElement} slot */
function startLoginArt(slot) {
    const light = matchMedia(LIGHT_QUERY);
    const column = matchMedia(COLUMN_QUERY);
    const hidden = matchMedia(HIDDEN_QUERY);
    const queries = [light, column, hidden];
    let currentId = null;
    let chosenId = null;
    // A picture that failed to load or to draw is not asked for again while it stays the chosen one, so a resize does not
    // repeat the request. Another choice, or the browser coming back online, lets it try once more.
    let failedId = null;
    let warned = false;

    const clear = () => {
        slot.replaceChildren();
        delete slot.dataset.sbArtFit;
        currentId = null;
    };

    // An empty alternative text hides a broken-image icon in most engines, not in all, so the picture is removed.
    const build = (id) => {
        const figure = createPixelFigure(id);
        // An error that arrives after the figure was replaced belongs to the old picture and must not clear the new one.
        figure.firstElementChild.addEventListener('error', () => {
            if (slot.firstElementChild === figure) {
                failedId = id;
                clear();
            }
        }, { once: true });
        slot.replaceChildren(figure);
        currentId = id;
    };

    const render = () => {
        chosenId = null;
        if (hidden.matches || getComputedStyle(slot).display === 'none') {
            clear();
            return;
        }
        const id = chooseLoginArt({ day: light.matches, column: column.matches });
        chosenId = id;
        if (id === failedId) {
            return;
        }
        failedId = null;
        // Something else may have emptied the slot while the id stayed the same.
        if (id !== currentId || !slot.firstElementChild) {
            build(id);
        }
        const { width, height } = slot.getBoundingClientRect();
        if (!(width > 0 && height > 0)) {
            return;
        }
        const ratio = readDevicePixelRatio();
        const fixed = { step: pixelStep(ratio), ratio };
        const scale = planLoginScale({
            layout: column.matches ? 'column' : 'banner',
            art: getPixelArt(id),
            scale: fixed,
            slot: { width, height },
        });
        sizePixelFigure(/** @type {HTMLElement} */ (slot.firstElementChild), scale);
        slot.dataset.sbArtFit = describeFit(scale, fixed);
    };

    const update = () => {
        try {
            render();
        } catch (error) {
            // The same rule as a picture that fails to load: a draw that throws once would throw at every event, and each
            // event would build the picture and request it again.
            failedId = chosenId;
            clear();
            if (!warned) {
                warned = true;
                console.warn('The login art could not be drawn.', error);
            }
        }
    };

    const retry = () => {
        failedId = null;
        update();
    };

    let stopScaleWatch = () => {};
    let resizeObserver = null;
    const stop = () => {
        for (const query of queries) {
            query.removeEventListener?.('change', update);
        }
        globalThis.removeEventListener?.('online', retry);
        stopScaleWatch();
        resizeObserver?.disconnect();
    };
    try {
        for (const query of queries) {
            query.addEventListener('change', update);
        }
        globalThis.addEventListener('online', retry);
        stopScaleWatch = watchPixelScale(update);
        resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
        resizeObserver?.observe(slot);
    } catch (error) {
        stop();
        throw error;
    }
    update();

    return () => {
        stop();
        clear();
    };
}
