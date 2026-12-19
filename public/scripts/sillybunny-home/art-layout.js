import { readDialogAside, writeDialogAside } from '../sillybunny-editor/dialog-aside.js';
import { afterPageMotion, isPageMotionRunning } from '../sillybunny-editor/page-motion.js';
import { attachArtMotion } from './art-player.js';
import { getHeroCentre, getPixelArt } from './art-sources.js';
import {
    alignToDevicePixels,
    balancingLead,
    BANNER_FADE_START,
    bannerRows,
    createPixelFigure,
    describeFit,
    hasTransformedAncestor,
    largestStepThatFits,
    pixelCssSize,
    pixelStep,
    readDevicePixelRatio,
    sizePixelFigure,
    watchPixelScale,
} from './pixel-art.js';

/*
 * Where a character's art goes in a window or on Home. Wide enough: a panel beside the content, the whole figure.
 * Otherwise a banner above the content, from the head down to the hips at most, with a faded bottom edge. The panel
 * keeps the fixed step of the screen, so one character is the same size in every window. A banner may use a smaller
 * whole step when the row is too wide, when the screen is too short, and, on a screen whose scale is not whole, when a
 * shorter figure's face would otherwise be left out. The art is hidden when even that leaves too few rows. The choice depends on the size of each picture and on the room the host has, which only this code knows, so
 * the CSS holds a floor under it and never has to decide. A panel may ask for the banner at every width, and then the
 * window is not widened for it.
 */

/** The content column keeps at least this width beside a panel, at the default text size. */
export const MIN_CONTENT_WIDTH = 360;
/** Space between a panel and the content, and between rows of a window body. */
export const ART_GAP = 16;
/** Inside a panel, around the figures. Passed to the CSS as `--sb-art-pad`. */
export const PANEL_PADDING = 12;
/** Between two figures of one panel. Passed to the CSS as `--sb-art-figure-gap`. */
export const FIGURE_GAP = 8;
/** A panel that is already beside the content stays until the content column is this much too narrow. It stops a scrollbar from flipping the choice at the edge. */
const KEEP_TOLERANCE = 16;
/** A Dialog or Window is at most 90% of the viewport tall, and never closer than 16px to an edge. */
const WINDOW_HEIGHT_SHARE = 0.9;
const WINDOW_EDGE = 32;
/** A window that gets less than this share of an added width, such as a window the screen already limits, is not widened again. */
const MIN_WIDENING_GAIN = 0.05;
/** A widening is at most a probe and two corrections. A sidebar that takes a share of the added width needs more than one. */
const MAX_WIDENING_ROUNDS = 3;
/** A transform above the art, such as the open animation of a window, ends within this many frames. */
const ALIGN_WAIT_FRAMES = 90;
/** A banner is at most this share of the viewport height, so the content under it keeps the room on a short screen. */
export const BANNER_HEIGHT_SHARE = 0.3;
/**
 * A banner that could show fewer art rows than this is not shown. Fewer rows are a sliver of the head, which
 * says nothing about the character and still takes the room of the content.
 */
export const MIN_BANNER_ROWS = 90;
/**
 * A shorter figure of a banner is shown only when the line under its chin is within this share of the height of the panel,
 * which leaves at least 20% of the panel for the fade.
 */
export const CHIN_SHARE_LIMIT = 0.8;
/**
 * The smallest CSS size of an art pixel to which a banner shrinks its figures to keep a shorter face (`step / ratio`).
 * Below it the pair would be too small to read.
 */
export const MIN_SMALLER_STEP_UNIT = 0.5;
/** Room for the rounding of a division that lands exactly on a whole row. */
const ROW_EPSILON = 1e-6;

/** The text size that the app applies through `--fontScale`. */
function readTextScale() {
    return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--fontScale')) || 1;
}

/**
 * The scale of the screen: the fixed step and the ratio it was made for.
 * @returns {{ step: number, ratio: number }}
 */
function readFixedScale() {
    const ratio = readDevicePixelRatio();
    return { step: pixelStep(ratio), ratio };
}

/**
 * The sizes of a panel for one set of figures, at the fixed step. Figures stand on one line, bottom aligned.
 * @param {string[]} ids
 * @param {{ step: number, ratio: number }} scale
 * @returns {{ panelWidth: number, panelHeight: number }}
 */
export function measureArtPanel(ids, { step, ratio }) {
    const arts = ids.map(getPixelArt);
    const widths = arts.reduce((sum, art) => sum + pixelCssSize(art.width, step, ratio), 0);
    const tallest = Math.max(...arts.map(art => pixelCssSize(art.height, step, ratio)));
    return {
        panelWidth: widths + FIGURE_GAP * (arts.length - 1) + 2 * PANEL_PADDING,
        panelHeight: tallest + 2 * PANEL_PADDING,
    };
}

/**
 * How many art rows a banner may show at this scale without being taller than `BANNER_HEIGHT_SHARE` of the viewport.
 * A whole number of rows, so the cut falls between two art pixels.
 * @param {{ viewportHeight: number, step: number, ratio: number }} input
 * @returns {number} Can be below `MIN_BANNER_ROWS`, and below zero on a viewport that is shorter than the padding.
 */
export function maxBannerRows({ viewportHeight, step, ratio }) {
    const room = BANNER_HEIGHT_SHARE * viewportHeight - PANEL_PADDING;
    return Math.floor((room * ratio) / step + ROW_EPSILON);
}

/**
 * Whether a figure of a banner is drawn. A figure with no rows would still take its width and the gap beside it, and
 * would push the figure that is drawn off the middle, so it is left out. A shorter figure that has a chin row is drawn
 * only when its face fits above the fade: the line under its chin is within `CHIN_SHARE_LIMIT` of the panel. Otherwise
 * its head would stand in the fade, and the figure is left out.
 * @param {{ rows: number, chinLine?: number | null, panelHeight: number }} input `chinLine` is the CSS distance from the
 *   top of the panel to the line under the chin, or null for a figure that has no chin row to keep.
 * @returns {boolean}
 */
export function isFigureShown({ rows, chinLine = null, panelHeight }) {
    if (rows <= 0) {
        return false;
    }
    return chinLine === null || chinLine <= CHIN_SHARE_LIMIT * panelHeight;
}

/**
 * Whether a device pixel ratio is a whole number. A screen may report 1.9999999 for a scale of 2.
 * @param {number} ratio
 */
function isWholeScale(ratio) {
    return Math.abs(ratio - Math.round(ratio)) < 1e-6;
}

/**
 * The scale and the rows of a banner on a viewport of this height. The step is the largest whole one, from the
 * given scale down, that still shows `MIN_BANNER_ROWS`: a 1.5 screen cannot show 90 rows of step 2 in a landscape
 * phone, and shows them at step 1. The figures of a banner stand on one line, as in a panel, so the group shows the
 * usual crop of its tallest figure, cut shorter where the room is short, and a shorter figure shows that many rows less
 * the rows by which it is shorter: its head sits as far below the tallest head as it does in the panel. A shorter figure
 * that has a chin row keeps its face above the fade: the fade starts under the lowest chin that is shown, and a figure
 * whose chin is too low for that is not shown (`isFigureShown`). A figure that has no chin row is shown when it has rows.
 * The head and the shoulders are the top rows, so they stay. `hidden` lists figures that are left out whatever their rows,
 * such as a figure that the width fit has left out; they start no fade.
 * On a screen whose scale is not whole, a shorter figure that has a chin row and would be left out is tried at the lower
 * whole steps first, from the largest, while an art pixel stays at least `MIN_SMALLER_STEP_UNIT` CSS pixels: the whole
 * panel is drawn at the first step that shows every such face, and one device pixel per art pixel stays crisp. Where no
 * such step shows them, the fixed step is kept and the figure is left out.
 * @param {{ ids: string[], scale: { step: number, ratio: number }, viewportHeight: number, hidden?: number[], screenRatio?: number }} input
 *   `screenRatio` is the device pixel ratio of the screen, which says whether its scale is whole. It is the ratio of `scale`
 *   unless the width fit has enlarged that one to shrink the pair, which is always at step 1.
 * @returns {{ scale: { step: number, ratio: number }, rows: number[], shown: boolean[], fade: number } | null} `fade` is the
 *   share of the panel at which the fade starts. Null when even step 1 shows fewer rows.
 */
export function planBanner({ ids, scale, viewportHeight, hidden = [], screenRatio = scale.ratio }) {
    const arts = ids.map(getPixelArt);
    const heights = arts.map(art => art.height);
    const tallest = Math.max(...heights);
    const planAt = (step) => {
        const limit = maxBannerRows({ viewportHeight, step, ratio: scale.ratio });
        if (limit < MIN_BANNER_ROWS) {
            return null;
        }
        const groupRows = Math.min(bannerRows(tallest), limit);
        const rows = heights.map(height => Math.max(0, groupRows - (tallest - height)));
        const rowSize = pixelCssSize(1, step, scale.ratio);
        const panelHeight = PANEL_PADDING + groupRows * rowSize;
        let fade = BANNER_FADE_START;
        const shown = arts.map((art, index) => {
            const chinLine = art.height < tallest && art.chin !== undefined
                ? PANEL_PADDING + (tallest - art.height + art.chin) * rowSize
                : null;
            const isShown = !hidden.includes(index) && isFigureShown({ rows: rows[index], chinLine, panelHeight });
            if (isShown && chinLine !== null) {
                fade = Math.max(fade, chinLine / panelHeight);
            }
            return isShown;
        });
        return { scale: { step, ratio: scale.ratio }, rows, shown, fade };
    };
    let plan = null;
    for (let step = scale.step; step >= 1 && !plan; step--) {
        plan = planAt(step);
    }
    if (!plan || isWholeScale(screenRatio)) {
        return plan;
    }
    // A shorter figure with a chin row that the fixed step leaves out. A figure that the width fit left out is not one of them.
    const faceLeftOut = candidate => arts.some((art, index) => art.height < tallest && art.chin !== undefined && !hidden.includes(index) && !candidate.shown[index]);
    if (!faceLeftOut(plan)) {
        return plan;
    }
    for (let step = plan.scale.step - 1; step >= 1 && pixelCssSize(1, step, scale.ratio) >= MIN_SMALLER_STEP_UNIT; step--) {
        const smaller = planAt(step);
        if (smaller && !faceLeftOut(smaller)) {
            return smaller;
        }
    }
    return plan;
}

/**
 * A panel when the content column beside it keeps `minContentWidth` and the whole panel fits the height, a banner otherwise.
 * @param {{ contentWidth: number, availableHeight: number, panelWidth: number, panelHeight: number, current?: 'panel' | 'banner', minContentWidth?: number }} input
 *   `contentWidth` is the width of the host between its paddings, as it would be without a panel. `current` is the
 *   mode that is shown, which gets a little more room to stay.
 * @returns {'panel' | 'banner'}
 */
export function planArtMode({ contentWidth, availableHeight, panelWidth, panelHeight, current = 'banner', minContentWidth = MIN_CONTENT_WIDTH }) {
    const column = contentWidth - panelWidth - ART_GAP;
    const floor = current === 'panel' ? minContentWidth - KEEP_TOLERANCE : minContentWidth;
    return column >= floor && panelHeight <= availableHeight ? 'panel' : 'banner';
}

/**
 * @typedef {'panel' | 'banner' | 'hidden'} ArtMode A hidden panel takes no room, because the viewport is too short for a banner.
 */

/**
 * @typedef {'auto' | 'banner'} ArtPlacement `auto` is a panel beside the content where it fits, a banner above it where
 *   it does not. `banner` is a banner at every width.
 */

/**
 * @typedef {object} ArtController
 * @property {HTMLElement} panel
 * @property {string[]} ids
 * @property {{ id: string, figure: HTMLElement, motion: { stop: () => void, refresh: () => void } | null }[]} figures
 * @property {HTMLElement | null} host The element that holds the panel as a child: a window body, a Help page, or the Home empty state.
 * @property {boolean} seen Whether the panel has been in the document.
 * @property {boolean} alignQueued
 * @property {number} [alignFrame] Pending alignment animation frame handle.
 * @property {boolean} [motionStopped] True after `stop` ends figure motion so a reconnect re-attaches it.
 * @property {{ mode: ArtMode, size: { panelWidth: number, panelHeight: number }, metrics: { inset: number, insetBlock: number, rowGap: number } } | null} [lastHostPlan]
 * @property {'panel' | 'hero'} [kind] A hero is one figure fitted to the width of its band, with no panel, mode or window.
 * @property {ArtPlacement} [placement] `banner` keeps a panel a banner at every width. A hero has none.
 * @property {(() => void) | null} [cancelWait] Ends the wait for the pages of the window to stop moving.
 */

const HOST_ART_PROPERTIES = Object.freeze([
    '--sb-art-w',
    '--sb-art-h',
    '--sb-art-gap',
    '--sb-art-inset',
    '--sb-art-inset-block',
    '--sb-art-row-gap',
]);

/** @type {Set<ArtController>} */
const controllers = new Set();
let frame = 0;
let resizeObserver = null;
let stopScaleWatch = null;

/**
 * What the host itself spends around its content, read where it is laid out. The host pads and spaces its children
 * by its own rules, which change with the density and the presentation of the window.
 *
 * `inset` is the padding at each edge of the host. A host that centres a narrower column inside wider padding names
 * its edge padding in `--sb-art-base-inset`, so a panel is measured against the whole host and not the column;
 * `padding` is then the end padding that centres the column.
 * @param {HTMLElement} host
 * @returns {{ inset: number, padding: number, insetBlock: number, rowGap: number }}
 */
function readHostMetrics(host) {
    const style = getComputedStyle(host);
    const read = value => Number.parseFloat(value) || 0;
    const padding = read(style.paddingInlineEnd);
    const baseInset = style.getPropertyValue('--sb-art-base-inset').trim();
    return {
        inset: baseInset ? read(baseInset) : padding,
        padding,
        insetBlock: read(style.paddingBlockStart) + read(style.paddingBlockEnd),
        rowGap: read(style.rowGap),
    };
}

/**
 * The width of the host between its paddings, as it would be without a panel. A panel adds to the start padding, so
 * the end padding stands for the start padding that a panel would replace: every host pads both sides alike.
 * @param {HTMLElement} host
 * @param {number} [inset] The padding at each edge of the host, when the caller has read it already.
 */
function contentWidthOf(host, inset = readHostMetrics(host).inset) {
    return host.clientWidth - 2 * inset;
}

/**
 * The width of the column that a banner stands in. A host that centres its column pads it more than its edge inset
 * while no panel shows; while a panel shows, its padding holds the panel, so the edge inset stands for the column.
 * @param {HTMLElement} host
 * @param {ReturnType<typeof readHostMetrics>} metrics
 */
function bannerWidthOf(host, metrics) {
    return contentWidthOf(host, host.dataset.sbArtMode === 'panel' ? metrics.inset : Math.max(metrics.inset, metrics.padding));
}

/**
 * What the window spends on everything but the host. While a slide brings in a page, the old and the new page both
 * stand in the surface, so the height of the surface minus the host would count the old page as frame. The surface
 * minus its pages, plus the page minus the host, leaves out every page but the one of the host.
 * @param {HTMLElement} host
 * @param {HTMLElement} surface
 */
function frameHeightOf(host, surface) {
    const pages = host.closest('.sb-dialog__pages');
    const page = host.closest('.sb-dialog__page');
    if (!pages || !page || !surface.contains(pages)) {
        return surface.offsetHeight - host.offsetHeight;
    }
    return (surface.offsetHeight - pages.offsetHeight) + (page.offsetHeight - host.offsetHeight);
}

/**
 * The height that the content of a host can use: what the window may be tall, less its own frame and the padding of
 * the host. A host outside a window has no limit.
 * @param {HTMLElement} host
 * @param {HTMLElement | null} surface
 * @param {number} viewportHeight
 */
function availableHeightOf(host, surface, viewportHeight) {
    if (!surface) {
        return Number.POSITIVE_INFINITY;
    }
    const frameHeight = frameHeightOf(host, surface);
    const tallest = Math.min(viewportHeight * WINDOW_HEIGHT_SHARE, viewportHeight - WINDOW_EDGE);
    return tallest - frameHeight - readHostMetrics(host).insetBlock;
}

/** A sheet is as wide as the screen, so adding width to it changes nothing. */
function isSheet(surface) {
    return surface.closest('.sb-dialog-host')?.dataset.presentation === 'sheet';
}

/**
 * The next step of the widening of a window that still lacks `shortfall` of content width. A window with a sidebar,
 * such as Help, shares an added width between the sidebar and the page in its own proportions, so what a window needs
 * is worked out from the width that an earlier widening gained.
 * @param {object} input
 * @param {number} input.shortfall What the content column lacks. Zero or less when it has enough.
 * @param {number | null} input.gain The share of an added width that went to the content, or null when none was measured.
 * @param {boolean} input.probed Whether the gain comes from a probe, which is added only to measure it.
 * @param {number} input.room The width that the screen still lets the window grow by.
 * @returns {{ action: 'done' } | { action: 'take-back' } | { action: 'probe' | 'correct', extra: number }}
 *   `probe` adds the shortfall once to measure the gain. `correct` adds what the gain says is needed. `take-back`
 *   removes a probe that gained next to nothing, because the screen limits the window.
 */
export function planWidening({ shortfall, gain, probed, room }) {
    if (shortfall <= 0 || room <= 0) {
        return { action: 'done' };
    }
    if (gain === null) {
        return { action: 'probe', extra: Math.min(Math.ceil(shortfall), room) };
    }
    if (gain < MIN_WIDENING_GAIN) {
        return probed ? { action: 'take-back' } : { action: 'done' };
    }
    return { action: 'correct', extra: Math.min(Math.ceil(shortfall / Math.min(gain, 1)), room) };
}

/**
 * Widens the window by the width of the panel and its gap, and then by what the content column still lacks, never past
 * the screen. A window that was widened by an earlier layout has no first widening to measure, so the shortfall is
 * added once and measured. A sidebar that follows the new width in a frame of its own makes the content look wider
 * than it will be, so such a window listens for `DIALOG_ASIDE_EVENT` and follows in the same task. A correction can
 * still fall short, because the share of the sidebar changes with the width, so the corrections go on until the content
 * has its room or the rounds are used.
 * @param {object} input
 * @param {HTMLElement} input.host
 * @param {HTMLElement} input.surface
 * @param {number} input.panelWidth
 * @param {number} input.asideBefore The width that the window has already been given, which it never gives back while it is open.
 * @param {number} input.contentBefore The content width at `asideBefore`.
 * @param {number} input.minContentWidth
 * @param {number} input.room The width that the screen lets the window grow by from `asideBefore`.
 * @returns {number} The content width at the width that the window was left at.
 */
function widenForPanel({ host, surface, panelWidth, asideBefore, contentBefore, minContentWidth, room }) {
    const wanted = panelWidth + ART_GAP;
    const shortfallAt = content => minContentWidth - (content - wanted);
    let state = { aside: Math.max(asideBefore, wanted), content: contentBefore, gain: null, probed: false };
    if (state.aside !== asideBefore) {
        writeDialogAside(surface, state.aside);
        const content = contentWidthOf(host);
        state = { ...state, content, gain: (content - contentBefore) / (state.aside - asideBefore) };
    }
    let previous = state;
    for (let round = 0; round < MAX_WIDENING_ROUNDS; round++) {
        const step = planWidening({
            shortfall: shortfallAt(state.content),
            gain: state.gain,
            probed: state.probed,
            room: room - (state.aside - asideBefore),
        });
        if (step.action === 'done') {
            return state.content;
        }
        if (step.action === 'take-back') {
            writeDialogAside(surface, previous.aside);
            return previous.content;
        }
        const aside = state.aside + step.extra;
        writeDialogAside(surface, aside);
        const content = contentWidthOf(host);
        previous = state;
        state = { aside, content, gain: (content - state.content) / step.extra, probed: step.action === 'probe' };
    }
    return state.content;
}

function setFigures(controller, ids) {
    controller.figures.forEach(({ motion }) => motion?.stop());
    controller.ids = ids;
    const isConnected = controller.panel.isConnected;
    controller.motionStopped = !isConnected;
    controller.figures = ids.map((id) => {
        const figure = createPixelFigure(id);
        return { id, figure, motion: isConnected ? attachArtMotion(figure, id) : null };
    });
    controller.panel.replaceChildren(...controller.figures.map(({ figure }) => figure));
}

/**
 * Sets where the fade of a banner starts. The usual start is the fallback of the stylesheet, so it is not written.
 * @param {HTMLElement} panel
 * @param {number} [fade] A share of the height of the panel.
 */
function setFade(panel, fade) {
    if (fade === undefined || fade <= BANNER_FADE_START) {
        panel.style.removeProperty('--sb-art-fade');
        return;
    }
    panel.style.setProperty('--sb-art-fade', `${(fade * 100).toFixed(2)}%`);
}

/**
 * @param {ArtController} controller
 * @param {{ step: number, ratio: number }} scale
 * @param {number[]} [rows] The rows that each figure shows. A figure shows all of its rows when this is left out.
 * @param {boolean[]} [shown] Whether each figure is drawn. A figure that is left out takes neither width nor gap.
 */
function sizeFigures(controller, scale, rows, shown) {
    controller.figures.forEach(({ figure }, index) => {
        sizePixelFigure(figure, { ...scale, rows: rows?.[index] });
        figure.toggleAttribute('data-sb-art-hidden', shown?.[index] === false);
    });
}

function clearHostState(host) {
    delete host.dataset.sbArtMode;
    host.classList.remove('sbArtHost');
    for (const name of HOST_ART_PROPERTIES) {
        host.style.removeProperty(name);
    }
}

function applyHostState(host, { mode, size, metrics }) {
    // These writes come after every read of the layout, because the style sheets hold many `:has()` rules and a write
    // followed by a read restyles the whole document.
    host.classList.add('sbArtHost');
    // The surface is the container of the CSS floor. Its width does not change with the padding that a panel adds to the host.
    host.closest('.sb-dialog')?.classList.add('sbArtSurface');
    host.dataset.sbArtMode = mode;
    if (mode === 'panel') {
        host.style.setProperty('--sb-art-w', `${size.panelWidth}px`);
        host.style.setProperty('--sb-art-h', `${size.panelHeight}px`);
        host.style.setProperty('--sb-art-gap', `${ART_GAP}px`);
        host.style.setProperty('--sb-art-inset', `${metrics.inset}px`);
        host.style.setProperty('--sb-art-inset-block', `${metrics.insetBlock}px`);
        host.style.setProperty('--sb-art-row-gap', `${metrics.rowGap}px`);
        return;
    }
    for (const name of HOST_ART_PROPERTIES) {
        host.style.removeProperty(name);
    }
}

/**
 * @param {ArtController} controller
 * @param {object} layoutResult
 * @param {ArtMode} layoutResult.mode
 * @param {{ panelWidth: number, panelHeight: number }} layoutResult.size
 * @param {{ step: number, ratio: number }} layoutResult.scale The scale that the figures are drawn at.
 * @param {{ step: number, ratio: number }} layoutResult.fixed The fixed scale of the screen.
 * @param {number[]} [layoutResult.rows] The rows of a banner.
 * @param {boolean[]} [layoutResult.shown] Which figures of a banner are drawn.
 * @param {number} [layoutResult.fade] The share of the height of a banner at which its fade starts.
 * @param {{ inset: number, insetBlock: number, rowGap: number }} layoutResult.metrics What the host spends around its
 *   content, read before any write of this layout so that no read has to follow a write.
 */
function applyMode(controller, { mode, size, scale, fixed, rows, shown, fade, metrics }) {
    const { panel, host } = controller;
    panel.dataset.sbArtMode = mode;
    controller.lastHostPlan = { mode, size, metrics };
    if (mode !== 'hidden') {
        sizeFigures(controller, scale, rows, shown);
        setFade(panel, fade);
        panel.dataset.sbArtFit = describeFit(scale, fixed);
        // Whether the motion can play depends on the fit, which the line above has just set.
        controller.figures.forEach(({ motion }) => motion?.refresh());
    }
    if (!host) {
        return;
    }
    applyHostState(host, { mode, size, metrics });
}

function adoptHost(controller) {
    const host = controller.panel.parentElement;
    if (host === controller.host || !host) {
        return;
    }
    if (controller.host) {
        resizeObserver?.unobserve(controller.host);
        clearHostState(controller.host);
    }
    controller.host = host;
    resizeObserver?.observe(host);
}

/**
 * A banner is as wide as the window body, so on a phone a pair can be wider than the banner. The row then takes the
 * largest step that fits.
 */
function fitBanner(ids, scale, availableWidth) {
    return largestStepThatFits({ widths: ids.map(id => getPixelArt(id).width), gap: FIGURE_GAP, ...scale, availableWidth });
}

/**
 * The banner of a panel: the width fit of the figures that are drawn, and the rows of all of them. A figure that is left
 * out leaves the width, and the figures that remain may then fit a larger step, which changes the rows the group may show,
 * so the choice is worked out again. The passes are bounded, not monotone: a larger step lowers the rows, which can only
 * leave more figures out of the rows test, but the chin test depends on the size of a row as well, and a figure that
 * the rows test left out can pass it again. So a figure that the width fit has left out stays out of the later plans
 * (`hidden`), and the plan that is returned always fits the width that was fitted to it, however many figures there are.
 * The work ends after at most one pass for each figure.
 * @param {string[]} ids
 * @param {{ step: number, ratio: number }} fixed
 * @param {number} contentWidth The width that the banner has.
 * @param {number} viewportHeight
 */
function planBannerFor(ids, fixed, contentWidth, viewportHeight) {
    let leftOut = new Set();
    let widthFit = fitBanner(ids, fixed, contentWidth);
    let banner = planBanner({ ids, scale: widthFit, viewportHeight, screenRatio: fixed.ratio });
    for (let pass = 0; banner && pass < ids.length; pass++) {
        const next = new Set(banner.shown.flatMap((isShown, index) => (isShown ? [] : [index])));
        if (next.size === leftOut.size) {
            break;
        }
        leftOut = next;
        widthFit = fitBanner(ids.filter((_, index) => !leftOut.has(index)), fixed, contentWidth);
        banner = planBanner({ ids, scale: widthFit, viewportHeight, hidden: [...leftOut], screenRatio: fixed.ratio });
    }
    return { widthFit, banner };
}

/**
 * The hero is drawn at the fixed step when it fits the band, at the largest step that does when it does not, and
 * shrunk by a fraction only when one device pixel per art pixel is still wider than the band. The lavender panel
 * around the picture takes its padding from the band too, so the picture gets what is left. What the band has left
 * after that balances the picture on its panel (`balancingLead`).
 * @param {ArtController} controller
 * @returns {{ kind: 'hero', fit: { step: number, ratio: number }, fixed: { step: number, ratio: number }, lead: number } | null}
 */
function measureHero(controller) {
    const band = controller.panel.parentElement;
    if (!band) {
        return null;
    }
    if (band !== controller.host) {
        if (controller.host) {
            resizeObserver?.unobserve(controller.host);
        }
        controller.host = band;
        resizeObserver?.observe(band);
    }
    const style = getComputedStyle(band);
    const bandWidth = band.clientWidth - Number.parseFloat(style.paddingInlineStart) - Number.parseFloat(style.paddingInlineEnd);
    // A band that is not shown, such as in Compact, has no width. The figure keeps the size it had.
    if (bandWidth <= 0) {
        return null;
    }
    const fixed = readFixedScale();
    // The padding is the panel's own, from its style, because a narrow band gives it less than a window's panel has.
    // One side also holds the room of the last balance, so the side without it is the padding of the panel.
    const panelStyle = getComputedStyle(controller.panel);
    const padding = 2 * Math.min(Number.parseFloat(panelStyle.paddingLeft), Number.parseFloat(panelStyle.paddingRight));
    const availableWidth = bandWidth - padding;
    const { id, width } = getPixelArt(controller.ids[0]);
    const fit = largestStepThatFits({ widths: [width], ...fixed, availableWidth });
    const unit = pixelCssSize(1, fit.step, fit.ratio);
    const room = availableWidth - pixelCssSize(width, fit.step, fit.ratio);
    const lead = balancingLead({ width, centre: getHeroCentre(id), unit, room, ratio: readDevicePixelRatio() });
    return { kind: 'hero', fit, fixed, lead };
}

/**
 * @param {ArtController} controller
 * @param {NonNullable<ReturnType<typeof measureHero>>} plan
 */
function applyHero(controller, { fit, fixed, lead }) {
    sizePixelFigure(controller.figures[0].figure, fit);
    controller.panel.style.setProperty('--sb-art-lead', `${lead}px`);
    controller.panel.dataset.sbArtFit = describeFit(fit, fixed);
    controller.figures[0].motion?.refresh();
}

/**
 * Everything that a panel needs to know about its place, read before anything is written.
 * @param {ArtController} controller
 */
function measurePanel(controller) {
    adoptHost(controller);
    const { host, panel } = controller;
    // A host that is not drawn, such as a page that a slide has covered, has no width to decide on. It keeps its mode,
    // so the page does not come back in the wrong one.
    if (!host || host.clientWidth === 0) {
        return host && controller.lastHostPlan && !host.dataset.sbArtMode
            ? { kind: 'panel', restoreHost: controller.lastHostPlan }
            : null;
    }
    const fixed = readFixedScale();
    const size = measureArtPanel(controller.ids, fixed);
    const metrics = readHostMetrics(host);
    // A panel that asks for the banner has no widening and no choice to make, so it reads nothing else from the window
    // than the height of the viewport.
    if (controller.placement === 'banner') {
        const { widthFit, banner } = planBannerFor(controller.ids, fixed, bannerWidthOf(host, metrics), window.innerHeight);
        return banner
            ? { kind: 'panel', mode: 'banner', size, scale: banner.scale, fixed, rows: banner.rows, shown: banner.shown, fade: banner.fade, metrics, restoreAside: null }
            : { kind: 'panel', mode: 'hidden', size, scale: widthFit, fixed, metrics, restoreAside: null };
    }
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const surface = /** @type {HTMLElement | null} */ (host.closest('.sb-dialog'));
    const minContentWidth = MIN_CONTENT_WIDTH * readTextScale();
    // A window widens to hold the panel, and never narrows again while it is open, so moving between pages does not make it jump.
    const asideBefore = surface ? readDialogAside(surface) : 0;
    const contentBefore = contentWidthOf(host, metrics.inset);
    const bannerBefore = bannerWidthOf(host, metrics);
    const availableHeight = availableHeightOf(host, surface, viewport.height);
    // The window grows no further than the width of the screen. A window that a style rule limits sooner shows it as a
    // small gain, which `planWidening` takes back.
    const room = surface ? Math.max(0, viewport.width - surface.offsetWidth) : 0;
    // A window that cannot hold the panel in height or in width, and a sheet, are banners whatever their width, so they
    // are not widened to find out.
    const mayWiden = surface !== null
        && !isSheet(surface)
        && size.panelHeight <= availableHeight
        && Math.max(0, size.panelWidth + ART_GAP - asideBefore) <= room;
    const contentWidth = mayWiden
        ? widenForPanel({ host, surface, panelWidth: size.panelWidth, asideBefore, contentBefore, minContentWidth, room })
        : contentBefore;
    const mode = planArtMode({
        contentWidth,
        availableHeight,
        panelWidth: size.panelWidth,
        panelHeight: size.panelHeight,
        current: panel.dataset.sbArtMode === 'panel' ? 'panel' : 'banner',
        minContentWidth,
    });
    if (mode === 'panel') {
        return { kind: 'panel', mode, size, scale: fixed, fixed, metrics };
    }
    // The widening is taken back, and the banner is as wide as the host's column was before it.
    const restoreAside = surface && mayWiden ? { surface, aside: asideBefore } : null;
    const { widthFit, banner } = planBannerFor(controller.ids, fixed, bannerBefore, viewport.height);
    return banner
        ? { kind: 'panel', mode: 'banner', size, scale: banner.scale, fixed, rows: banner.rows, shown: banner.shown, fade: banner.fade, metrics, restoreAside }
        : { kind: 'panel', mode: 'hidden', size, scale: widthFit, fixed, metrics, restoreAside };
}

/**
 * @param {ArtController} controller
 * @param {NonNullable<ReturnType<typeof measurePanel>>} plan
 */
function applyPanel(controller, plan) {
    if (plan.restoreHost) {
        if (controller.host) {
            applyHostState(controller.host, plan.restoreHost);
        }
        return;
    }
    if (plan.restoreAside) {
        writeDialogAside(plan.restoreAside.surface, plan.restoreAside.aside);
    }
    applyMode(controller, plan);
    queueAlignment(controller);
}

/**
 * Reads what a controller needs to be laid out. Nothing is written but the window width of a widening, which the
 * reads that follow it depend on. The style sheets hold many `:has()` rules, so a read after a write restyles the whole
 * document, and the reads of all controllers come before the first write of any.
 * @param {ArtController} controller
 */
function measure(controller) {
    if (!controller.panel.isConnected) {
        return null;
    }
    controller.seen = true;
    if (controller.kind === 'hero') {
        return measureHero(controller);
    }
    return measurePanel(controller);
}

/**
 * @param {ArtController} controller
 * @param {NonNullable<ReturnType<typeof measure>>} plan
 */
function apply(controller, plan) {
    if (plan.kind === 'hero') {
        applyHero(controller, plan);
        return;
    }
    applyPanel(controller, plan);
}

/**
 * @param {ArtController} controller
 * @returns {boolean} Whether the panel had a place to be measured in.
 */
function layout(controller) {
    const plan = measure(controller);
    if (plan) {
        apply(controller, plan);
    }
    return plan !== null;
}

function queueAlignment(controller) {
    if (controller.alignQueued) {
        return;
    }
    controller.alignQueued = true;
    let waited = 0;
    const tick = () => {
        controller.alignFrame = 0;
        if (!controller.panel.isConnected) {
            controller.alignQueued = false;
            return;
        }
        if (hasTransformedAncestor(controller.panel) && waited++ < ALIGN_WAIT_FRAMES) {
            controller.alignFrame = requestAnimationFrame(tick);
            return;
        }
        controller.alignQueued = false;
        for (const { figure } of controller.figures) {
            alignToDevicePixels(figure);
        }
    };
    controller.alignFrame = requestAnimationFrame(tick);
}

/**
 * Takes a controller out of the layout, stops figure motion, and releases shared observers when it was the last.
 * A controller that is put back by `register` starts them again.
 * @param {ArtController} controller
 */
function stop(controller) {
    controllers.delete(controller);
    for (const entry of controller.figures) {
        entry.motion?.stop();
        entry.motion = null;
    }
    controller.motionStopped = true;
    if (controller.alignFrame) {
        cancelAnimationFrame(controller.alignFrame);
        controller.alignFrame = 0;
    }
    controller.alignQueued = false;
    controller.cancelWait?.();
    controller.cancelWait = null;
    if (controller.host) {
        resizeObserver?.unobserve(controller.host);
        if (controller.kind !== 'hero') {
            clearHostState(controller.host);
        }
        controller.host = null;
    }
    resizeObserver?.unobserve(controller.panel);
    if (controllers.size > 0) {
        return;
    }
    if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
    }
    stopScaleWatch?.();
    stopScaleWatch = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    window.removeEventListener('resize', scheduleLayout);
}

/**
 * While the pages of the window move, the panel keeps the layout it was mounted with, and the layout pass runs once
 * they have stopped.
 * @param {ArtController} controller
 */
function waitForPagesToRest(controller) {
    controller.cancelWait ??= afterPageMotion(controller.panel, () => {
        controller.cancelWait = null;
        scheduleLayout();
    });
}

function run() {
    frame = 0;
    const plans = [];
    for (const controller of [...controllers]) {
        if (controller.seen && !controller.panel.isConnected) {
            stop(controller);
            continue;
        }
        if (isPageMotionRunning(controller.panel)) {
            waitForPagesToRest(controller);
            continue;
        }
        plans.push([controller, measure(controller)]);
    }
    for (const [controller, plan] of plans) {
        if (plan) {
            apply(controller, plan);
        }
    }
}

function scheduleLayout() {
    if (!frame) {
        frame = requestAnimationFrame(run);
    }
}

/**
 * Lays out every panel now, in place of the next frame. A window that has just been filled calls this, so that its first
 * frame already has the width and the mode that the art gives it.
 */
export function layoutArtNow() {
    cancelAnimationFrame(frame);
    run();
}

function start() {
    if (stopScaleWatch) {
        return;
    }
    stopScaleWatch = watchPixelScale(scheduleLayout);
    window.addEventListener('resize', scheduleLayout);
    if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(scheduleLayout);
    }
}

/**
 * Puts a controller in the layout, and starts the observers when it is the first. It can be called again for a
 * controller that is already in.
 * @param {ArtController} controller
 */
function register(controller) {
    controllers.add(controller);
    start();
    resizeObserver?.observe(controller.panel);
}

const PANEL_TAG = 'sb-art-panel';

/**
 * The panel is a custom element for its connected callbacks. They run as soon as the panel enters the document, before
 * the code that inserted it goes on. A page that a slide brings in is measured right after it is inserted, so a panel
 * that decided its mode a frame later would give that measure the height of the wrong mode. They also take the panel
 * out of the layout when it leaves the document, and put it back when it returns. The panel holds the functions of
 * the module that made it, so a second copy of the module cannot leave a panel with the wrong controller.
 */
function definePanelElement() {
    if (customElements.get(PANEL_TAG)) {
        return;
    }
    customElements.define(PANEL_TAG, class extends HTMLElement {
        #hooks = null;

        bind(hooks) {
            this.#hooks = hooks;
        }

        connectedCallback() {
            this.#hooks?.connected();
        }

        disconnectedCallback() {
            this.#hooks?.disconnected();
        }
    });
}

/**
 * The art of a character as a panel or a banner. The panel is a direct child of the host once appended, so it takes
 * part in the host's own layout, and the host's other children stay where they are. It is `aria-hidden`.
 * It lays itself out when it enters the document and again whenever the host, the window or the screen scale changes.
 * @param {string[]} ids Names in the export spec. More than one stand side by side at the same step.
 * @param {{ placement?: ArtPlacement }} [options] `placement: 'banner'` is for art that always goes above the content.
 * @returns {{ panel: HTMLElement, setArts: (ids: string[]) => void }}
 */
export function createArtPanel(ids, options) {
    const { placement = 'auto' } = options ?? {};
    if (placement !== 'auto' && placement !== 'banner') {
        throw new Error(`Unknown art placement "${placement}". Use "auto" or "banner".`);
    }
    definePanelElement();
    const panel = /** @type {HTMLElement & { bind: (hooks: { connected: () => void, disconnected: () => void }) => void }} */ (document.createElement(PANEL_TAG));
    panel.className = 'sbArtPanel';
    panel.setAttribute('aria-hidden', 'true');
    panel.dataset.sbArtMode = 'banner';
    /** @type {ArtController} */
    const controller = { panel, ids: [], figures: [], host: null, seen: false, alignQueued: false, alignFrame: 0, motionStopped: false, lastHostPlan: null, cancelWait: null, placement };
    const place = (next) => {
        setFigures(controller, next);
        panel.style.setProperty('--sb-art-pad', `${PANEL_PADDING}px`);
        panel.style.setProperty('--sb-art-figure-gap', `${FIGURE_GAP}px`);
        // Sized for a banner before the panel is in the document, so its first frame already has the room it needs.
        const fixed = readFixedScale();
        const banner = planBanner({ ids: next, scale: fixed, viewportHeight: window.innerHeight });
        // A panel that is shown stays one until the next layout decides, so a change of figures does not flash a banner.
        if (panel.dataset.sbArtMode !== 'panel') {
            panel.dataset.sbArtMode = banner ? 'banner' : 'hidden';
        }
        sizeFigures(controller, banner?.scale ?? fixed, banner?.rows, banner?.shown);
        setFade(panel, banner?.fade);
    };
    place(ids);
    panel.bind({
        connected() {
            if (controller.motionStopped) {
                controller.motionStopped = false;
                for (const entry of controller.figures) {
                    entry.motion = attachArtMotion(entry.figure, entry.id);
                }
            }
            register(controller);
            // A window is filled before it is shown, and a page before it is unhidden, so the first read can find no width.
            // The code that inserted the panel has finished when the microtask runs, which is before the first frame.
            if (!layout(controller)) {
                queueMicrotask(() => layout(controller));
            }
        },
        disconnected() {
            stop(controller);
        },
    });
    return {
        panel,
        setArts(next) {
            if (next.length === controller.ids.length && next.every((id, index) => id === controller.ids[index])) {
                return;
            }
            place(next);
            if (controllers.has(controller)) {
                scheduleLayout();
            }
        },
    };
}

/**
 * The hero of Home: one picture in the band, centred above the text, on the same lavender panel that the art of a window
 * has. It is `aria-hidden`, and a screen reader reads the text of the band alone.
 * The layout and the motion of the hero hold it until `stop` runs, because it is a plain element and has no callback of
 * its own for leaving the document. Without `stop`, the layout drops it only when a later layout finds it removed.
 * @param {'hero-duo' | 'hero-duo-night'} id
 * @returns {{ panel: HTMLElement, stop: () => void }} `stop` ends the motion and takes the hero out of the layout.
 */
export function createHeroArt(id) {
    const figure = createPixelFigure(id);
    // The panel is what the band holds, and its class gives it the backdrop, the padding and the radius of a window's.
    const panel = document.createElement('span');
    panel.className = 'sbArtPanel sbHomeHeroArt';
    panel.setAttribute('aria-hidden', 'true');
    panel.dataset.sbArtMode = 'panel';
    panel.append(figure);
    // Sized for the fixed step before it is in the document, and fitted to its band as soon as the band has a width.
    sizePixelFigure(figure, readFixedScale());
    /** @type {ArtController} */
    const controller = { kind: 'hero', panel, ids: [id], figures: [{ id, figure, motion: attachArtMotion(figure, id) }], host: null, seen: false, alignQueued: false, alignFrame: 0, motionStopped: false, lastHostPlan: null, cancelWait: null };
    register(controller);
    return {
        panel,
        stop() {
            stop(controller);
        },
    };
}
