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
 * it. The sky is the CSS gradient of the slot, so the pictures have none. The page loads none of Home's scripts, so this
 * module takes the pixel arithmetic and the picture names from Home's own modules.
 */

/** The login stylesheet has no theme choice: it is dark unless the system asks for light. */
export const LIGHT_QUERY = '(prefers-color-scheme: light)';

/** The window that has room for the picture beside the form. Keep it equal to the query of the column in `login.css`. */
export const COLUMN_QUERY = '(min-width: 50rem) and (min-height: 32.5rem)';

/** The window that is too short for a banner. Keep it equal to the query that hides the slot in `login.css`. */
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
 * builds nothing while the slot is hidden, so a window that shows no banner requests no picture.
 * @param {HTMLElement | null} slot `#loginArt` of the login page.
 * @returns {() => void} Stops listening and removes the picture.
 */
export function mountLoginArt(slot) {
    if (!slot || typeof matchMedia !== 'function') {
        return () => {};
    }
    const light = matchMedia(LIGHT_QUERY);
    const column = matchMedia(COLUMN_QUERY);
    const hidden = matchMedia(HIDDEN_QUERY);
    let currentId = null;

    const clear = () => {
        slot.replaceChildren();
        delete slot.dataset.sbArtFit;
        currentId = null;
    };

    const update = () => {
        if (hidden.matches || getComputedStyle(slot).display === 'none') {
            clear();
            return;
        }
        const id = chooseLoginArt({ day: light.matches, column: column.matches });
        if (id !== currentId) {
            slot.replaceChildren(createPixelFigure(id));
            currentId = id;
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

    for (const query of [light, column, hidden]) {
        query.addEventListener('change', update);
    }
    const stopScaleWatch = watchPixelScale(update);
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    resizeObserver?.observe(slot);
    update();

    return () => {
        for (const query of [light, column, hidden]) {
            query.removeEventListener('change', update);
        }
        stopScaleWatch();
        resizeObserver?.disconnect();
        clear();
    };
}
