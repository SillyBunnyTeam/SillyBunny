import { expect } from '@playwright/test';
import { bootSurfaceApp, openSurface } from './surfaces/boot.js';
import { surfaceById } from './surfaces/index.js';

/**
 * One focus ring per Tab stop (DESIGN.md, Elevation, Focus Ring: "Do not stack it with an outline or an outer ring").
 *
 * A stop draws a ring on a *carrier*: the focused element or an ancestor that has an outline or a zero-blur `box-shadow` with a
 * spread, which it did not have while the focus was elsewhere. Exactly one carrier may show a ring, and it must be the element
 * that the case names (`drawer`): the control itself, or its field, row or card. The read matches the keyboard audit's ring check
 * (`keyboard-probe.js`), so a case that passes here leaves no `ring/two-rings` or `ring/no-ring` record of its stop.
 *
 * Reads computed styles only: it takes no screenshot and does not depend on the colour or the alpha of the ring. What that cannot see,
 * and the audit's reader cannot either:
 * - a ring that is painted under the content of its carrier (an inset shadow on a button that holds a picture): the style is there and
 *   the pixels are not; `transcript-focus-ring-paint.e2e.js` judges such a control by a capture;
 * - a ring on an element that is not an ancestor of the focused one (a sibling that lights up beside it);
 * - a ring on a pseudo-element (the message ring of the transcript is an `::after`).
 * The ring reader (`alphaOf` and `ringShadows`) is a copy of the one in `keyboard-probe.js`, which Playwright serialises and so cannot
 * import; `tests/unit/settings/focus-ring-reader.test.js` fails when the two differ.
 */

/** How many ancestors of the focused element can carry its ring. */
const ANCESTOR_DEPTH = 8;

/**
 * @typedef {object} RingCheck
 * @property {string} selector The control to focus: the first of its matches that is shown.
 * @property {string} [drawer] `closest()` selector of the element that draws the ring; the control itself when absent.
 * @property {string} [name] What the check is called in a failure message.
 * @property {string[]} [viewports] The viewports it applies to; both when absent.
 * @property {'outline'} [form] `outline` when the ring must be an outline outside the control (a control on a picture, DESIGN.md Focus
 *   Ring): an inset shadow would paint under the picture.
 */

/**
 * @typedef {object} RingCase
 * @property {string} surface Id of a surface of the registry.
 * @property {string} [state] Id of one of its states.
 * @property {RingCheck[]} checks
 */

export const RING_VIEWPORTS = ['1440x900', '390x844'];

/**
 * The cases that have a check at `viewport`.
 * @param {RingCase[]} cases
 * @param {string} viewport
 */
export const casesAt = (cases, viewport) => cases.filter(ringCase => ringCase.checks.some(check => !check.viewports || check.viewports.includes(viewport)));

/**
 * Computed ring state of an element and its ancestors, in the page. Returns one entry per node, from the element outwards.
 * @param {Element} element
 * @param {number} depth
 */
function readCarriers(element, depth) {
    const alphaOf = colour => {
        const slash = colour.match(/\/\s*([\d.]+%?)\s*\)$/);
        if (slash) {
            return slash[1].endsWith('%') ? parseFloat(slash[1]) / 100 : parseFloat(slash[1]);
        }
        const legacy = colour.match(/^rgba\(([^)]+)\)$/);
        if (legacy) {
            const parts = legacy[1].split(',');
            return parts.length > 3 ? parseFloat(parts[3]) : 1;
        }
        return colour === 'transparent' ? 0 : 1;
    };
    const ringShadows = value => {
        if (!value || value === 'none') {
            return '';
        }
        const parts = [];
        let depth = 0;
        let current = '';
        for (const char of value) {
            if (char === '(') depth++;
            if (char === ')') depth--;
            if (char === ',' && depth === 0) {
                parts.push(current.trim());
                current = '';
            } else {
                current += char;
            }
        }
        parts.push(current.trim());
        return parts.filter(shadow => {
            const lengths = shadow.replace(/(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|color)\([^)]*(?:\([^)]*\)[^)]*)*\)/g, ' ').match(/-?[\d.]+px/g) ?? [];
            const colour = shadow.match(/(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|color)\(.*\)/)?.[0] ?? '';
            return lengths.length >= 4 && parseFloat(lengths[0]) === 0 && parseFloat(lengths[1]) === 0 && parseFloat(lengths[2]) === 0
                && parseFloat(lengths[3]) > 0 && alphaOf(colour || 'rgb(0,0,0)') > 0;
        }).join(' | ');
    };
    const nodes = [element];
    for (let node = element.parentElement; node && node !== document.body && nodes.length <= depth; node = node.parentElement) {
        nodes.push(node);
    }
    return nodes.map(node => {
        const style = getComputedStyle(node);
        const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 && alphaOf(style.outlineColor) > 0
            ? `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} offset ${style.outlineOffset}` : '';
        return {
            path: `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${[...node.classList].slice(0, 3).map(name => `.${name}`).join('')}`,
            outline,
            shadow: ringShadows(style.boxShadow),
        };
    });
}

/**
 * Focuses `locator` the way a keyboard user does: after a key press, so `:focus-visible` matches, and reads the carriers that
 * show a ring that they did not show before. Does not click or hover.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} locator
 * @returns {Promise<{ visible: boolean, shown: string[], drawerPath: (drawer: string | undefined) => string | null }>}
 */
export async function readRingOf(page, locator) {
    await locator.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    const rest = await locator.evaluate(readCarriers, ANCESTOR_DEPTH);
    await page.keyboard.press('Tab');
    await locator.focus();
    await locator.evaluate(async (element, depth) => {
        // The ring of a field or a button eases in; its end state is the one to read.
        const nodes = [element];
        for (let node = element.parentElement; node && node !== document.body && nodes.length <= depth; node = node.parentElement) {
            nodes.push(node);
        }
        await Promise.all(nodes.flatMap(node => node.getAnimations())
            .filter(animation => animation instanceof window.CSSTransition && animation.playState === 'running')
            .map(animation => animation.finished.catch(() => {})));
    }, ANCESTOR_DEPTH);
    const visible = await locator.evaluate(element => document.activeElement === element && element.matches(':focus-visible'));
    const focused = await locator.evaluate(readCarriers, ANCESTOR_DEPTH);
    const shown = [];
    focused.forEach((carrier, index) => {
        if (carrier.outline && carrier.outline !== rest[index].outline) {
            shown.push(`${carrier.path} outline ${carrier.outline}`);
        }
        if (carrier.shadow && carrier.shadow !== rest[index].shadow) {
            shown.push(`${carrier.path} shadow ${carrier.shadow}`);
        }
    });
    return { visible, shown, carriers: focused.map(carrier => carrier.path) };
}

/** The thinnest ring DESIGN.md allows (Focus Ring: `inset 0 0 0 2px`). */
export const MIN_RING_WIDTH = 2;

const COLOUR_FUNCTION = /(?:rgba?|hsla?|color-mix|oklch|oklab|lab|lch|color)\([^)]*(?:\([^)]*\)[^)]*)*\)/g;

/**
 * The ring that the drawer of the focused control shows, read where the focus already is: a walk of Tab stops cannot focus
 * each stop again. `drawers` maps a selector of a control to the selector of the card or row that holds it and draws its ring
 * (`closest()`); a control that no entry matches gives `null`. The drawer is the ancestor that holds the control, not any
 * ancestor with a ring, and `width` is 0 when the ring there is transparent or absent.
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, string>} drawers
 * @returns {Promise<{ path: string | null, width: number } | null>}
 */
export async function readDrawerRing(page, drawers) {
    const active = await page.evaluateHandle(() => document.activeElement);
    try {
        const steps = await active.evaluate((element, [map, depth]) => {
            const drawer = Object.entries(map).find(([control]) => element.matches(control))?.[1];
            if (drawer === undefined) {
                return null;
            }
            let distance = 0;
            for (let node = element; node && distance <= depth; node = node.parentElement, distance++) {
                if (node.matches(drawer)) {
                    return distance;
                }
            }
            return -1;
        }, [drawers, ANCESTOR_DEPTH]);
        if (steps === null) {
            return null;
        }
        const carrier = steps < 0 ? undefined : (await active.evaluate(readCarriers, ANCESTOR_DEPTH))[steps];
        if (!carrier) {
            return { path: null, width: 0 };
        }
        const widths = [
            ...(carrier.outline.match(/^\S+ ([\d.]+)px/)?.slice(1) ?? []),
            ...carrier.shadow.split(' | ').filter(Boolean).map(shadow => shadow.replace(COLOUR_FUNCTION, ' ').match(/-?[\d.]+px/g)?.[3]),
        ].map(width => parseFloat(width));
        return { path: carrier.path, width: Math.max(0, ...widths.filter(Number.isFinite)) };
    } finally {
        await active.dispose();
    }
}

/**
 * Opens the surface of a case at a viewport and runs each check: the control takes a keyboard focus (`:focus-visible`), and
 * exactly one carrier shows a ring, the one the check names. Failures are soft, so one run names every control that is wrong.
 * @param {{ page: import('@playwright/test').Page, baseURL: string }} fixtures
 * @param {RingCase} ringCase
 * @param {string} viewport
 */
export async function expectOneRingPerStop({ page, baseURL }, ringCase, viewport) {
    const surface = surfaceById(ringCase.surface);
    await bootSurfaceApp(page, baseURL, { variant: { viewport }, needs: surface.needs });
    await openSurface(page, surface, { viewport, stateId: ringCase.state });
    for (const check of ringCase.checks.filter(candidate => !candidate.viewports || candidate.viewports.includes(viewport))) {
        await expectOneRing(page, check, `${ringCase.surface}${ringCase.state ? `~${ringCase.state}` : ''} @${viewport}: ${check.name ?? check.selector}`);
    }
}

/**
 * The control of a check takes a keyboard focus (`:focus-visible`), and exactly one carrier shows a ring, the one the check names.
 * Failures are soft, so one run names every control that is wrong.
 * @param {import('@playwright/test').Page} page
 * @param {RingCheck} check
 * @param {string} label
 */
export async function expectOneRing(page, check, label) {
    const locator = page.locator(`${check.selector} >> visible=true`).first();
    await expect(locator, `${label} is shown`).toBeVisible();
    const ring = await readRingOf(page, locator);
    expect.soft(ring.visible, `${label} takes a keyboard focus ring (:focus-visible)`).toBe(true);
    const expected = check.drawer
        ? await locator.evaluate((element, drawer) => {
            const node = element.closest(drawer);
            return node ? `${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${[...node.classList].slice(0, 3).map(name => `.${name}`).join('')}` : null;
        }, check.drawer)
        : ring.carriers[0];
    expect.soft(expected, `${label}: the drawer ${check.drawer ?? '(itself)'} exists`).not.toBeNull();
    expect.soft(ring.shown.map(entry => entry.split(' ')[0]), `${label}: one ring, on ${expected}; shown: ${JSON.stringify(ring.shown)}`).toEqual([expected]);
    if (check.form === 'outline') {
        expect.soft(ring.shown.map(entry => entry.split(' ')[1]), `${label}: the ring is an outline; shown: ${JSON.stringify(ring.shown)}`).toEqual(['outline']);
    }
}
