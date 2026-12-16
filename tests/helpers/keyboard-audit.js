/**
 * The driver of the keyboard audit (`audit/surface-keyboard.e2e.js`): opens one surface and runs the six checks of `docs/DESIGN.md`'s keyboard
 * rule on it, and returns the gaps as observations for `keyboard-baseline.js`.
 *
 *   reach     From the surface's opener, Tab and Shift+Tab reach every visible, enabled control, or its group by the roving rule (an arrow key
 *             from a stop reaches the rest); an overlay takes the focus when it opens; a menu moves between its rows with the arrow keys.
 *   ring      Each stop shows one focus ring: a ring that is new against the control and its five nearest ancestors before the focus came, and a
 *             pixel difference on the control's box.
 *   activate  Return and Space activate a sample of the surface's controls that the audit can undo (never one that deletes, sends or saves).
 *   escape    Esc closes the overlay (or pops one level) within four presses, and the focus goes back to the opener.
 *   menu      A row that a secondary click opens a menu on opens it with the Menu key and with Shift+F10 too; a secondary click does not run an action.
 *   drag      A sortable row or handle moves with Alt+Down or Alt+Up.
 *
 * Every wait is for a state: the end of the opening motion through the surface's own ready check, then `quiet()`, which waits for the fonts,
 * two frames, the animations that have an end and the requests in flight. No wait is a number of milliseconds, and no step is repeated.
 * Every walk is bounded by a count (`WALK_LIMIT`) and not by time, so two runs on one tree walk the same stops.
 */

import { causeOf } from './keyboard-causes.js';
import { initKeyboardRecorder, installKeyboardProbe } from './keyboard-probe.js';
import { isOverlaySurface } from './surface-matrix.js';
import { bootSurfaceApp, openSurface, readySelectors, rebootSurfaceApp } from './surfaces/boot.js';
import { backendsOf } from './surfaces/index.js';
import { intendedFor } from './surfaces/intended-gaps.js';
import { OPENERLESS } from './surfaces/openerless.js';
import { settle } from './surfaces/settle.js';

/* eslint-disable no-await-in-loop -- a keyboard walk is sequential by nature: each press depends on where the focus is */

/** The stops of one walk before it is cut. A surface with more is a gap of its own (a long run of Tab stops), and what lies beyond is not judged. */
const WALK_LIMIT = 60;
/** The controls that a ring check confirms with pixels, and the presses of an arrow chain. Counts, so that a run is the same every time. */
const PIXEL_SUSPECTS = 40;
const ARROW_CHAIN = 80;
/** The stops of one description (the same selector) whose ring is read: the buttons of a long transcript look alike, and three of them show it. */
const RING_SAMPLES = 3;
const ESCAPE_PRESSES = 4;
/** How long a surface that has taken an Escape has to be gone: the longest fade of a menu or a drop-down, with room for a loaded machine. */
const ESCAPE_FADE_MS = 1500;
/** The messages of a transcript whose own Tab loop and menu are walked, and the Tab presses of one loop. */
/** A secondary click is judged by what the page changes after it, so the page has to be still before it: a thumbnail that loads late would count as a change. */
const MUTATION_QUIET_MS = 400;
const MUTATION_QUIET_LIMIT_MS = 3000;
const ITEM_SAMPLES = 16;
const ITEM_LOOP = 25;
/**
 * Controls of a message that have no name and are not in its Tab loop, and the row of the message's menu that stands for each: the avatar is
 * not a Tab stop and the menu's View Avatar opens it (decision K-2a), and the swipe arrows and the swipe counter are out of the loop and the menu
 * moves between swipes and opens the swipe history.
 */
const MENU_STANDS_FOR = Object.freeze([
    { control: /mesAvatarWrapper > div\.avatar|sb-conversation-message-avatar/, label: /^view avatar/ },
    { control: /div\.swipe_left/, label: /^previous swipe/ },
    { control: /div\.swipe_right/, label: /^next swipe/ },
    { control: /div\.swipes-counter/, label: /^jump to swipe history/ },
]);
/** Surfaces whose keyboard use is a type-ahead list driven from a text field (its own test), not a menu or a dialog. */
/** The surface that is the primary menu, and the viewport that has a key board for F10: F10 is probed once, on the page as it boots, and recorded on this surface. */
const F10_SURFACE = 'menu.home.main';
const F10_VIEWPORT = '1440x900';
/**
 * The requests that a key press can wait for: a module, a style, a font. A fetch or a stream is not waited for: a surface that is loading holds its
 * request on purpose, and what a surface fetches is waited for through its own ready check.
 */
const TRACKED_TYPES = new Set(['document', 'stylesheet', 'script', 'font']);
const TYPE_AHEAD = /^menu\.(?:autocomplete|select2)\./;
/** A tooltip carries no control and no essential information (`DESIGN.md`, Tooltips), so no keyboard rule applies to it. */
const NOT_INTERACTIVE = /^menu\.tooltip\./;

export const initScript = initKeyboardRecorder;

/**
 * Tracks the requests in flight of a page, so that `quiet()` can wait for them.
 * @param {import('@playwright/test').Page} page
 * @param {string} baseURL The app's address: only requests to it are tracked.
 * @returns {Set<import('@playwright/test').Request>}
 */
export function trackPending(page, baseURL) {
    const pending = new Set();
    const origin = new URL(baseURL).origin;
    // Only what the app's own server answers: a font or style from another host may never answer on a machine with no route to it.
    page.on('request', request => TRACKED_TYPES.has(request.resourceType()) && request.url().startsWith(origin) && pending.add(request));
    page.on('requestfinished', request => pending.delete(request));
    page.on('requestfailed', request => pending.delete(request));
    return pending;
}

/**
 * Waits until the page has stopped reacting to what was just done: fonts and two frames, no animation or transition that has an end, and no
 * request in flight that started after `before` was taken (a module that a key press loads for the first time). A request that was in flight
 * before the action, such as a poll, is not waited for.
 * @param {import('@playwright/test').Page} page
 * @param {Set<import('@playwright/test').Request>} pending
 * @param {ReadonlySet<import('@playwright/test').Request>} [before] The requests in flight when the action began.
 */
export async function quiet(page, pending, before = new Set()) {
    const open = () => [...pending].filter(request => !before.has(request));
    for (;;) {
        try {
            await settle(page);
        } catch (error) {
            // A key can make the page load another one (a Welcome page that goes on, a reload): the next step opens the surface again.
            if (/Execution context was destroyed|navigation/.test(error.message)) {
                await page.waitForLoadState('load');
                return;
            }
            throw error;
        }
        if (open().length === 0) {
            return;
        }
        await new Promise(resolve => {
            const check = () => {
                if (open().length === 0) {
                    page.off('requestfinished', check);
                    page.off('requestfailed', check);
                    resolve();
                }
            };
            page.on('requestfinished', check);
            page.on('requestfailed', check);
        });
    }
}

/**
 * Runs the checks on one surface, or one state of it (opened on top of the surface, as the registry defines), at one viewport.
 * @param {{ page: import('@playwright/test').Page, baseURL: string, surface: import('./surfaces/index.js').Surface, viewport: string, pending: Set<unknown>, stateId?: string, progress?: { step?: string } }} input `progress.step` names the step that the audit is in, for the message of a stall.
 * @returns {Promise<{ observations: object[], notes: string[], judged: Record<string, boolean>, intended: Array<{ check: string, kind: string }>, opener: object | null, fault?: string }>} `intended` lists the gaps that a decision makes intended (`surfaces/intended-gaps.js`), which are not observations. `judged` says which checks could run; a check that could not is no gap. `fault` is a fault of the registry (an overlay with no opener that is not explained), not a gap.
 */
export async function auditSurface({ page, baseURL, surface, viewport, pending, stateId, progress = {} }) {
    const variant = { viewport };
    const backend = backendsOf(surface)[0];
    const observations = [];
    const notes = [];
    /** The gaps that a decision makes intended (`surfaces/intended-gaps.js`): named in the notes, and not recorded. */
    const intended = [];
    const judged = { reach: false, ring: false, activate: false, escape: false, menu: false, drag: false };
    const state = stateId === undefined ? undefined : surface.states?.find(candidate => candidate.id === stateId);
    // A state with a root of its own (a menu or a dialog that the surface opens) is an overlay whatever the surface is.
    let overlay = isOverlaySurface(surface) || state?.root !== undefined;
    /** The selector of what is open: the state's root when it has one, else what the surface says the keyboard acts on, else its root. */
    const rootSelector = state?.root ?? surface.keyboardRoot ?? surface.root;
    const ev = (work, argument) => page.evaluate(work, argument);
    /** Runs an action, then waits for what it started. */
    const act = async action => {
        const before = new Set(pending);
        const result = await action();
        await quiet(page, pending, before);
        return result;
    };
    const press = key => act(() => page.keyboard.press(key));
    const label = `${surface.id}${stateId ? ` state ${stateId}` : ''}`;
    const step = message => {
        progress.step = message;
    };
    const note = message => notes.push(`${label} at ${viewport}: ${message}`);
    const gap = (check, kind, control, hints = {}) => {
        const decision = intendedFor({ surface: surface.id, stateId, check, kind });
        if (decision) {
            intended.push({ check, kind });
            note(`intended, so no record: ${check}/${kind} on ${control.sel}. ${decision.decision}`);
            return;
        }
        const observation = { surface: surface.id, ...(stateId && { state: stateId }), owner: surface.owner, viewport, check, kind, target: control.sel, name: control.name, hints };
        observations.push({ ...observation, cause: causeOf(observation) });
    };

    /**
     * The control that a user opened the surface with: the last click or Return or Space on a control outside it that was shown when it was
     * pressed. A trusted event is preferred; a click that a step made through the DOM on a shown control counts when no trusted one did,
     * because the control is the same (a click on a text field is the app's own focus timer and does not count). A control that is gone now
     * (a menu item) is the opener, and is not focusable, so no focus returns to it.
     */
    const findOpener = () => ev(() => {
        const kb = window.__kb;
        const candidates = window.__kbActions.filter(action => action.visible && action.target instanceof Element && !kb.root.contains(action.target));
        const last = candidates.filter(action => action.trusted).at(-1)
            ?? candidates.filter(action => action.kind === 'click' && !action.target.matches('input, textarea, select, [contenteditable]')).at(-1);
        if (!last) {
            return null;
        }
        const control = last.target.closest('button, a, [role="button"], [tabindex], .menu_button, .interactable, summary, input, label') ?? last.target;
        // A secondary click opens a context menu, whose key is Shift+F10 (or the Menu key); anything else is opened with Return.
        return {
            ...kb.describe(control),
            focusable: control.isConnected && control.tabIndex >= 0 && kb.isVisible(control),
            native: control.matches('button, a[href], summary, input'),
            via: last.kind === 'contextmenu' ? 'contextmenu' : 'activate',
            trusted: last.trusted,
        };
    });
    let opener = null;
    async function open() {
        await ev(() => { window.__kbActions.length = 0; });
        await openSurface(page, surface, { viewport, backend, stateId });
        await ev(installKeyboardProbe);
        const handle = await page.locator(rootSelector).first().elementHandle();
        await ev(element => window.__kb.setRoot(element), handle);
        await handle.dispose();
        opener = await findOpener();
    }
    /** Starts again from a fresh page when a probe closed the surface or changed it. The ids that the page handed out belong to the old page. */
    async function reopen() {
        await rebootSurfaceApp(page, { variant });
        await open();
    }
    /** Whether the root is shown; a page that is gone (it navigated) has no probe, and the surface is not open. */
    const stillOpen = () => ev(() => window.__kb?.rootVisible() ?? false).catch(() => false);

    /** The part of the escape check that needs the opener: where the focus went after the surface closed. */
    const focusAfterClose = () => ev(openerId => {
        const kb = window.__kb;
        const openerElement = kb.els[openerId];
        if (!openerElement?.isConnected || !kb.isVisible(openerElement)) {
            return 'opener-gone';
        }
        const active = document.activeElement;
        if (active === openerElement || openerElement.contains(active)) {
            return 'opener';
        }
        return !active || active === document.body ? 'body' : 'elsewhere';
    }, opener?.id);
    /** Closes the surface with Esc (up to four presses), and says whether it closed. */
    async function escapeFromSurface() {
        // A type-ahead list belongs to its text field, which keeps the focus: Esc is pressed there.
        if (!TYPE_AHEAD.test(surface.id) && !await ev(() => window.__kb.hasFocusInside())) {
            const firstStop = (await ev(() => window.__kb.collect())).find(candidate => candidate.tabIndex >= 0)?.id;
            if (firstStop !== undefined) {
                await ev(id => window.__kb.focusId(id), firstStop);
            }
        }
        for (let count = 0; count < ESCAPE_PRESSES; count++) {
            await press('Escape');
            // A surface that fades out is shown until the fade ends, and a loaded machine takes longer to end it than the presses take to come: the next Escape would judge it open.
            await page.waitForFunction(() => !window.__kb.rootVisible(), null, { timeout: ESCAPE_FADE_MS }).catch(() => {});
            if (!await stillOpen()) {
                return true;
            }
        }
        return false;
    }
    /**
     * Opens the surface again the way a keyboard user does: the focus on the opener, and Return (Shift+F10 for a secondary click). Says whether the
     * opener answered the key (`responded`) and whether the surface is open with what its ready check names (`opened`). An opener that answered
     * and did not open the surface is one step of several (a Search button of a window whose surface is a search with no result), and no gap.
     * @returns {Promise<{ opened: boolean, responded: boolean }>}
     */
    async function openFromOpener() {
        if (!opener?.focusable || !await ev(id => window.__kb.focusId(id), opener.id)) {
            return { opened: false, responded: true };
        }
        await ev(id => window.__kb.beginMeasure(id), opener.id);
        await press(opener.via === 'contextmenu' ? 'Shift+F10' : 'Enter');
        const measured = await ev(() => window.__kb.endMeasure());
        const responded = measured.clicks > 0 || measured.stateChanged || measured.overlayDelta > 0 || measured.keyHandled;
        // The surface's root is a new element once it is built again, so it is asked for by its selector.
        if (!await page.locator(rootSelector).first().isVisible()) {
            return { opened: false, responded };
        }
        // The surface's own ready check says when what it shows is there (a dialog that fetches its rows).
        const ready = readySelectors(surface, { stateId, backend, viewport });
        const shown = await Promise.all(ready.map(selector => page.locator(selector).first().waitFor({ state: 'visible', timeout: 5000 }).then(() => true, () => false)));
        if (!shown.every(Boolean)) {
            return { opened: false, responded };
        }
        const handle = await page.locator(rootSelector).first().elementHandle();
        await ev(element => window.__kb.setRoot(element), handle);
        await handle.dispose();
        return { opened: true, responded };
    }
    /** Starts again from a fresh page and, for an overlay that has an opener, opens it from the opener with the keyboard. The ids that the page handed out belong to the old page. */
    async function reopenAsUser() {
        await reopen();
        if (!stateId && !TYPE_AHEAD.test(surface.id) && overlay && opener?.focusable && await escapeFromSurface() && !(await openFromOpener()).opened) {
            await reopen();
        }
    }
    const ensureOpen = async () => {
        if (!await stillOpen()) {
            await reopenAsUser();
        }
    };

    step('boot');
    await bootSurfaceApp(page, baseURL, { variant, needs: surface.needs });
    step('booted');
    if (surface.id === F10_SURFACE && viewport === F10_VIEWPORT && stateId === undefined) {
        // F10 with the focus on the page opens the primary menu: the page as booted, before this surface is opened.
        await ev(installKeyboardProbe);
        await ev(() => { window.__kb.setRoot(document.body); document.activeElement?.blur?.(); });
        const before = await ev(() => window.__kb.overlays().map(overlay => overlay.id));
        await press('F10');
        judged.menu = true;
        if (!(await ev(() => window.__kb.overlays().map(overlay => overlay.id))).some(id => !before.includes(id))) {
            gap('menu', 'f10', { sel: 'body', name: 'F10 with the focus on the page' });
        }
        await reopen();
    } else {
        await open();
    }
    const rootDescription = await ev(() => window.__kb.describe(window.__kb.root));
    // A surface that is the content of a frame (a status page in a window) is closed and opened by the frame, which is a surface of its own.
    // The settings page is a named region and no dialog, but it frames its content in the same way: it has its own surfaces for the Esc and the opener checks.
    if (overlay && await ev(() => {
        const frame = 'dialog, [role="dialog"], #sb-settings-page, section.sb-dialog, .sb-action-popover, .sb-action-sheet, .sb-custom-popover, .sb-picker, .sb-picker-sheet';
        return !window.__kb.root.matches(frame) && Boolean(window.__kb.root.parentElement?.closest(frame));
    })) {
        overlay = false;
        note('the surface is the content of a frame, whose own surface carries the Esc and the opener checks');
    }
    if (NOT_INTERACTIVE.test(surface.id)) {
        note('a tooltip has no control and carries no essential information, so no keyboard rule applies');
        return { observations, notes, judged, intended, opener: null };
    }
    // An overlay opens from a control that a user clicks or presses, or the registry says why not: the focus goes back to that control.
    const openerState = opener ? { sel: opener.sel, via: opener.via, trusted: opener.trusted, focusable: opener.focusable } : null;
    if (overlay) {
        const unitKey = `${surface.id}${stateId ? `~${stateId}` : ''}`;
        const reason = OPENERLESS[`${unitKey}@${viewport}`] ?? OPENERLESS[unitKey];
        const fault = !opener && !reason
            ? `${label}: no click or key of the open step reached a shown control outside the surface, so there is no opener to return the focus to. Make the step click the control that a user uses, or list the surface in helpers/surfaces/openerless.js with the reason.`
            : opener && reason ? `${label}: the open step reaches ${opener.sel}, so openerless.js must not list the surface (it says: ${reason}).` : null;
        if (fault) {
            return { observations, notes, judged, intended, fault, opener: openerState };
        }
    }

    // ---- escape: Esc closes the overlay and the focus goes back to the opener ----------------------------------------------------------------
    // It comes first, because what a keyboard user does next is open the surface again from the opener with Return, and the other checks run
    // on that instance: a menu that a click opens keeps the focus on its frame, and one that a key opens puts it on its first row.
    if (overlay) {
        step('escape');
        judged.escape = true;
        if (!await escapeFromSurface()) {
            gap('escape', 'no-close', rootDescription);
        } else {
            let where = 'no-opener';
            if (opener?.focusable) {
                // A click that a step made through the DOM does not focus the control, as a user's click does, so the focus return is judged for a trusted opener.
                where = opener.trusted ? await focusAfterClose() : 'not-judged';
                // A state that sits on top of its surface (a submenu, a picker over a dialog) pops one level with Esc, and the focus stays in the
                // surface below; its next Esc closes that, and the focus goes back to the opener. The opener is judged after the last level.
                if ((where === 'body' || where === 'elsewhere') && state?.root !== undefined && state.root !== surface.root) {
                    for (let count = 1; count < ESCAPE_PRESSES && await page.locator(surface.root).first().isVisible(); count++) {
                        await press('Escape');
                    }
                    where = await focusAfterClose();
                }
                if (where === 'body') {
                    gap('escape', 'focus-lost', opener);
                } else if (where === 'elsewhere') {
                    gap('escape', 'focus-elsewhere', opener);
                } else if (where === 'not-judged') {
                    note('escape: the open step clicked the opener through the DOM, which does not focus it as a click does, so "the focus goes back to the opener" is not judged');
                }
            }
            // A state is opened by its own steps on top of the surface, so only a surface is opened again from its opener.
            if (!stateId && !TYPE_AHEAD.test(surface.id) && opener?.focusable && where !== 'opener-gone') {
                // (A type-ahead list opens when its field is typed in, not when a key presses the field.)
                step('keyboard open');
                const result = await openFromOpener();
                if (!result.opened) {
                    // An opener that does not answer its key is a gap; one that answers and opens only the first step of the surface is not.
                    if (!result.responded) {
                        gap(opener.via === 'contextmenu' ? 'menu' : 'reach', opener.via === 'contextmenu' ? 'shift-f10' : 'no-keyboard-open', opener, { native: opener.native });
                    } else {
                        note('reach: the opener answers its key and opens the first step of the surface only, so the surface is judged as the step opened it');
                    }
                    await reopen();
                }
            } else {
                await reopen();
            }
        }
    }

    // ---- reach and ring: the focus goes into an overlay, and Tab, Shift+Tab and the arrow keys reach every control -----------------------------------
    {
        const initial = await ev(() => window.__kb.active());
        if (overlay && !TYPE_AHEAD.test(surface.id)) {
            judged.reach = true;
            if (initial.kind !== 'inside') {
                // A surface that sits on top of another (a submenu opened by hover) leaves the focus on the row of the surface below that opened it, and
                // one that holds no control at all has nothing to give the focus to (a status page, a display mode): neither is a focus that is lost.
                const inParent = state?.root !== undefined && state.root !== surface.root
                    && await ev(parent => Boolean(document.querySelector(parent)?.contains(document.activeElement)), surface.root);
                const nothingToFocus = surface.family !== 'dialog' && !/dialog/.test(rootDescription.sel)
                    && (await ev(() => window.__kb.collect())).length === 0;
                if (inParent) {
                    note('reach: the focus stays on the row of the surface below that opened this one, which is where it belongs');
                } else if (nothingToFocus) {
                    note('reach: the surface holds no control, so there is nothing to take the focus');
                } else {
                    gap('reach', 'no-initial-focus', rootDescription, { dialogRoot: /dialog/.test(rootDescription.sel) });
                }
            }
        }
        step('open, walk');
        // A type-ahead list is driven from its text field, whose own spec tests it; Esc and the focus return are the checks that apply to it.
        let candidates = TYPE_AHEAD.test(surface.id) ? [] : await ev(() => window.__kb.collect());
        const restCounts = new Map();
        await ev(ids => window.__kb.readRest(ids), candidates.filter(candidate => {
            restCounts.set(candidate.sel, (restCounts.get(candidate.sel) ?? 0) + 1);
            return restCounts.get(candidate.sel) <= RING_SAMPLES + 1;
        }).map(candidate => candidate.id));
        const viaArrows = new Set();

        /** From a stop, a chain of one arrow key: the controls that it lands on (an `aria-activedescendant` counts). */
        const arrowChain = async (key, anchorId) => {
            if (!await ev(id => window.__kb.focusId(id), anchorId)) {
                return { landed: [], closed: false };
            }
            const landed = new Set();
            await ev(() => window.__kb.holdSwipeKeys(true));
            try {
                for (let count = 0; count < ARROW_CHAIN; count++) {
                    await page.keyboard.press(key);
                    const state = await snap();
                    const descendant = await ev(() => window.__kb.activeDescendant());
                    const next = state.kind === 'inside' && state.id !== anchorId ? state.id : descendant;
                    if (next === null || next === undefined || landed.has(next)) {
                        break;
                    }
                    landed.add(next);
                }
            } catch (error) {
                // An arrow key that makes the page load another one (a carousel that reloads) has left the surface.
                if (!/Execution context was destroyed|Cannot read properties of undefined/.test(error.message)) {
                    throw error;
                }
                await page.waitForLoadState('load');
                return { landed: [...landed], closed: true };
            } finally {
                await ev(() => window.__kb.holdSwipeKeys(false)).catch(() => {});
            }
            return { landed: [...landed], closed: !await stillOpen() };
        };

        let forward = { stops: [], end: 'not-run' };
        let backward = { stops: [], end: 'not-run' };
        let walkStart;
        const ringSeen = new Map();
        /** Reads the ring of a stop unless three stops with its description were read: the first three of a kind stand for the rest. */
        const snap = async () => {
            const state = await ev(() => window.__kb.snapStop(false));
            if (state.kind !== 'inside') {
                return state;
            }
            const seen = ringSeen.get(state.d.sel) ?? 0;
            ringSeen.set(state.d.sel, seen + 1);
            return seen < RING_SAMPLES ? ev(() => window.__kb.snapStop(true)) : state;
        };
        const walk = async direction => {
            const key = direction === 'forward' ? 'Tab' : 'Shift+Tab';
            const stops = [];
            const seen = new Set();
            let end = 'limit';
            let bodyStops = 0;
            for (let count = 0; count < WALK_LIMIT; count++) {
                await page.keyboard.press(key);
                const state = await snap();
                if (state.kind === 'start' || state.kind === 'end') {
                    end = `sentinel-${state.kind}`;
                    break;
                }
                if (state.kind === 'body') {
                    // After the last control, the browser sometimes lets the focus rest on the page before it comes to the first one, and sometimes not:
                    // the walk goes on past one such stop, so that the stops it counts are the page's own.
                    bodyStops++;
                    if (bodyStops > 1) {
                        end = 'document-wrap';
                        break;
                    }
                    continue;
                }
                if (state.kind === 'outside') {
                    end = 'outside';
                    break;
                }
                if (stops.length && stops.at(-1) === state.id) {
                    end = 'stuck';
                    break;
                }
                if (seen.has(state.id)) {
                    end = 'wrapped';
                    break;
                }
                seen.add(state.id);
                stops.push(state.id);
            }
            return { stops, end };
        };

        /** Judges the ring of every stop that has not been judged: one ring, and a visible change against the unfocused control. */
        const ringJudged = new Set();
        async function judgeRings() {
            judged.ring = true;
            const rings = (await ev(() => window.__kb.ringReport())).filter(item => !ringJudged.has(item.id));
            rings.forEach(item => ringJudged.add(item.id));
            for (const ring of rings.filter(item => item.ringCount >= 2)) {
                gap('ring', 'two-rings', ring.d);
            }
            const restTarget = initial.kind === 'inside' ? initial.id : null;
            for (const ring of rings.filter(item => item.ringCount === 0 && item.unknown === 0).slice(0, PIXEL_SUSPECTS)) {
                if (!await act(() => ev(id => window.__kb.focusId(id), ring.id))) {
                    continue;
                }
                const box = await ev(id => window.__kb.rectOf(id), ring.id);
                if (!box || box.width < 1 || box.height < 1) {
                    continue;
                }
                const size = page.viewportSize();
                const x = Math.max(0, Math.floor(box.x - 6));
                const y = Math.max(0, Math.floor(box.y - 6));
                const clip = { x, y, width: Math.min(size.width - x, Math.ceil(box.width + 12)), height: Math.min(size.height - y, Math.ceil(box.height + 12)) };
                if (clip.width < 1 || clip.height < 1) {
                    continue;
                }
                const focused = await page.screenshot({ clip, animations: 'disabled', caret: 'hide' });
                const restOk = await act(() => ev(([rest, own]) => (rest !== null && rest !== own ? window.__kb.focusId(rest) : window.__kb.focusSentinel('end')), [restTarget, ring.id]));
                if (!restOk) {
                    await act(() => ev(() => document.activeElement?.blur?.()));
                }
                if (Buffer.compare(focused, await page.screenshot({ clip, animations: 'disabled', caret: 'hide' })) === 0) {
                    gap('ring', 'no-ring', ring.d);
                }
            }
        }

        /** Whether Escape and then Tab (Shift+Tab for `direction` -1) take the focus off a control that keeps Tab for itself, with the surface still open. */
        async function leavesByEscapeThenTab(id, direction) {
            if (!await ev(target => window.__kb.focusId(target), id)) {
                return false;
            }
            await press('Escape');
            if (!await stillOpen()) {
                return false;
            }
            await press(direction > 0 ? 'Tab' : 'Shift+Tab');
            const after = await ev(() => window.__kb.active());
            return !(after.kind === 'inside' && after.id === id) && after.kind !== 'body';
        }

        /**
         * The controls inside the messages of a transcript, which the transcript makes one Tab stop (`DESIGN.md`, Keyboard in a transcript): a
         * message's buttons are reached by Tab once the message has the focus (the loop of the focused item), and by the message's own menu
         * (the Menu key). One message of each kind of unreached control is focused and walked (the first three stops of a kind stand for the
         * rest in the ring check, and the messages of one kind have one loop); a control is reached when a loop reached a control of its
         * description, or the menu holds a row that stands for it. In the message that the walk came to, Tab walked the loop, so only its menu counts.
         * @param {Array<{ id: number, sel: string, name: string }>} unreached
         * @returns {Promise<Set<number>>} The ids of the controls that are reached through their message.
         */
        async function reachedThroughItems(unreached) {
            const reached = new Set();
            const pairs = await ev(ids => window.__kb.transcriptItemsOf(ids), unreached.map(candidate => candidate.id));
            const itemOf = new Map(pairs);
            if (itemOf.size === 0) {
                return reached;
            }
            // Ids and counters differ from one message to the next; the description and the name are what the messages share.
            const shapeOf = info => `${info.sel.replace(/#[\w-]+/g, '#*')}|${info.name}`;
            const covered = new Set();
            const menuLabels = new Set();
            const sampled = new Set();
            // The messages that hold the same kinds of unreached control are one kind of message: one of them is walked and asked for its menu, and
            // the current message (whose loop Tab walked) is a kind of its own.
            const kindsIn = new Map();
            for (const candidate of unreached) {
                const itemId = itemOf.get(candidate.id);
                if (itemId !== undefined) {
                    kindsIn.set(itemId, [...(kindsIn.get(itemId) ?? []), shapeOf(candidate)]);
                }
            }
            const seenKinds = new Set();
            for (const itemId of kindsIn.keys()) {
                const kind = `${stopSet.has(itemId)}\n${[...new Set(kindsIn.get(itemId))].sort().join('\n')}`;
                if (seenKinds.has(kind) || sampled.size >= ITEM_SAMPLES) {
                    continue;
                }
                seenKinds.add(kind);
                if (!await stillOpen() || !await ev(id => window.__kb.focusId(id), itemId)) {
                    break;
                }
                sampled.add(itemId);
                step(`transcript: Tab and the menu inside message ${sampled.size}`);
                const loop = [];
                // The message that the walk came to is the current one: Tab walked its loop, and only its menu is asked.
                for (let count = 0; !stopSet.has(itemId) && count < ITEM_LOOP; count++) {
                    await press('Tab');
                    const stop = await ev(id => window.__kb.focusWithin(id), itemId);
                    if (stop === null || loop.includes(stop)) {
                        break;
                    }
                    loop.push(stop);
                }
                for (const info of loop.length ? await ev(ids => window.__kb.stopsInfo(ids), loop) : []) {
                    covered.add(shapeOf(info));
                }
                if (await ev(id => window.__kb.focusId(id), itemId)) {
                    const before = await ev(() => window.__kb.overlays().map(overlay => overlay.id));
                    await press('ContextMenu');
                    if ((await ev(() => window.__kb.overlays())).some(overlay => !before.includes(overlay.id))) {
                        (await ev(() => window.__kb.menuLabels())).forEach(label => menuLabels.add(label));
                        await press('Escape');
                    }
                }
            }
            const inMenu = candidate => {
                const name = candidate.name.toLowerCase();
                return [...menuLabels].some(label => (name.length >= 3 && (label.startsWith(name) || name.startsWith(label))))
                    || MENU_STANDS_FOR.some(({ control, label }) => control.test(candidate.sel) && [...menuLabels].some(row => label.test(row)));
            };
            for (const candidate of unreached) {
                if (itemOf.has(candidate.id) && ((covered.has(shapeOf(candidate)) && !stopSet.has(itemOf.get(candidate.id))) || inMenu(candidate))) {
                    reached.add(candidate.id);
                }
            }
            return reached;
        }

        let arrowsClosed = false;
        if (TYPE_AHEAD.test(surface.id)) {
            walkStart = 'type-ahead';
        } else if (initial.kind === 'inside') {
            walkStart = 'initial-focus';
            const first = await ev(() => window.__kb.snapStop());
            // Arrow keys first: a menu closes when Tab leaves it, and its rows are reached by the arrow keys.
            const down = await arrowChain('ArrowDown', first.id);
            down.landed.forEach(id => viaArrows.add(id));
            if (surface.family === 'menu' && !TYPE_AHEAD.test(surface.id) && candidates.length >= 3 && down.landed.length === 0 && !down.closed) {
                gap('reach', 'no-arrow-keys', rootDescription);
            }
            if (!down.closed) {
                const right = await arrowChain('ArrowRight', first.id);
                right.landed.forEach(id => viaArrows.add(id));
                arrowsClosed = right.closed;
            } else {
                arrowsClosed = true;
            }
            if (!arrowsClosed && await stillOpen()) {
                // The rows that the arrow keys reached, before Tab (which closes a menu) is pressed.
                await judgeRings();
            }
            if (arrowsClosed) {
                note('reach: the surface closed during the arrow keys, so its Tab walk is not judged');
                walkStart = 'closed-on-focus-move';
            } else {
                await ev(id => window.__kb.focusId(id), first.id);
                const run = await walk('forward');
                forward = { stops: [first.id, ...run.stops.filter(id => id !== first.id)], end: run.end };
                if (run.end === 'limit') {
                    // Over the limit already: the surface is a gap, and the walk back would only repeat the stops.
                    backward = { stops: [first.id], end: 'skipped' };
                } else if (await stillOpen() && await ev(id => window.__kb.focusId(id), first.id)) {
                    const back = await walk('backward');
                    backward = { stops: [first.id, ...back.stops.filter(id => id !== first.id)], end: back.end };
                } else {
                    // A menu closes when Tab leaves it: what the arrow keys reached is what it offers.
                    backward = { stops: [first.id], end: 'closed' };
                }
            }
        } else {
            await ev(() => window.__kb.placeSentinels());
            if (!await ev(() => window.__kb.focusSentinel('start'))) {
                // A modal keeps the page behind it inert: walk from the body, as a user's first Tab does.
                walkStart = 'body';
                await ev(() => { window.__kb.removeSentinels(); document.activeElement?.blur?.(); });
                forward = await walk('forward');
                await ev(() => document.activeElement?.blur?.());
                backward = forward.end === 'limit' ? { stops: [], end: 'skipped' } : await walk('backward');
            } else if (await stillOpen()) {
                walkStart = 'sentinel';
                forward = await walk('forward');
                await ev(() => window.__kb.focusSentinel('end'));
                backward = forward.end === 'limit' ? { stops: [], end: 'skipped' } : await walk('backward');
            } else {
                walkStart = 'closed-on-focus-move';
                note('reach: the surface closed when the focus left the opener, so its stops are not walked');
            }
        }
        const closedByTab = walkStart === 'initial-focus' && backward.end === 'closed';
        const walked = walkStart !== 'type-ahead' && walkStart !== 'closed-on-focus-move' && (closedByTab || await stillOpen());
        const truncated = forward.end === 'limit' || backward.end === 'limit';
        const stopSet = new Set([...forward.stops, ...backward.stops]);
        /** Whether Tab is stuck on a control: the controls beyond it are unreached because of it, and their records say so. */
        let trapped = false;

        if (walked) {
            judged.reach = true;
            if (truncated) {
                gap('reach', 'too-many-stops', rootDescription);
            }
            // A trap: Tab stays on one control and controls lie beyond it, in the direction of the key. It is a gap unless the user has another way
            // out (Escape, then Tab: a field that takes Tab for its own text, `DESIGN.md` Keyboard), which is tried once the other probes are done.
            const stuckAt = [];
            /** Gaps that say they lie beyond a trap: they are written once it is known whether the trap stands (a way out by Escape ends it). */
            const afterTrap = [];
            // Each direction is judged by the stops it made: what the other direction reaches is the asymmetry, and the trap is the cause.
            // A modal dialog does not move the focus past its first or last control in a headless browser, so a walk that starts on the first control and
            // presses Shift+Tab stays on it; nothing lies before that control, so it is the end of the dialog and no trap. The candidates are in document
            // order, which is the Tab order of a surface without a positive tabindex.
            for (const [run, direction] of [[forward, 1], [backward, -1]]) {
                if (run.end === 'stuck') {
                    const own = new Set(run.stops);
                    const at = candidates.findIndex(candidate => candidate.id === run.stops.at(-1));
                    const beyond = at < 0 ? candidates : direction > 0 ? candidates.slice(at + 1) : candidates.slice(0, at);
                    if (beyond.some(candidate => !own.has(candidate.id) && candidate.tabIndex >= 0)) {
                        const [info] = await ev(id => window.__kb.stopsInfo([id]), run.stops.at(-1));
                        stuckAt.push({ info, direction });
                        trapped = true;
                    }
                }
            }

            // ---- ring: one ring on each stop ----------------------------------------------------------------------------------------------
            if (!closedByTab && await stillOpen()) {
                step(`walked ${forward.stops.length}/${backward.stops.length} stops (${forward.end}/${backward.end}), ring`);
                await judgeRings();
            }

            // ---- reach: the controls that Tab did not reach, and whether an arrow key reaches them ----------------------------------------------
            if (!truncated && !closedByTab && await stillOpen()) {
                step('arrow groups');
                // A page that draws a message again while the walk goes on (the last message of a chat) leaves the nodes of the first reading behind: what
                // is judged is what is on the page now, and a control that was drawn again is the new node, which the walk met if it is a stop.
                candidates = await ev(() => window.__kb.collect());
                const unreachedNow = () => candidates.filter(candidate => !stopSet.has(candidate.id) && !viaArrows.has(candidate.id));
                const groups = unreachedNow().length ? await ev(([reached, ids]) => window.__kb.arrowGroups(reached, ids), [[...stopSet], unreachedNow().map(candidate => candidate.id)]) : [];
                for (const group of groups.slice(0, 14)) {
                    if (group.anchor === null || !await stillOpen()) {
                        continue;
                    }
                    let reachedGroup = false;
                    for (const anchor of group.anchors) {
                        for (const key of ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft']) {
                            const overlaysBefore = await ev(() => window.__kb.overlays().map(overlay => overlay.id));
                            const chain = await arrowChain(key, anchor);
                            const reached = chain.landed.filter(id => group.members.includes(id));
                            if (reached.length) {
                                chain.landed.forEach(id => viaArrows.add(id));
                                const peers = await ev(([landed, members]) => window.__kb.rovingPeers(landed, members), [reached[0], group.members]);
                                peers.forEach(id => viaArrows.add(id));
                                // A grid of hundreds of cells outlasts the chain: a key that moved through the whole chain moves through the rest.
                                if (chain.landed.length >= ARROW_CHAIN - 1) {
                                    group.members.forEach(id => viaArrows.add(id));
                                }
                                reachedGroup = true;
                            }
                            const after = await ev(() => window.__kb.overlays().map(overlay => overlay.id));
                            if (after.some(id => !overlaysBefore.includes(id))) {
                                await press('Escape');
                            }
                            // A key that reached some of the group is not the end: the other direction reaches the members on its other side (the rows
                            // above the stop that the list's Tab walk came to). The keys stop when every member is reached or the surface closed.
                            if (chain.closed || (reachedGroup && group.members.every(id => viaArrows.has(id)))) {
                                break;
                            }
                        }
                        if ((reachedGroup && group.members.every(id => viaArrows.has(id))) || !await stillOpen()) {
                            break;
                        }
                    }
                }
                if (await stillOpen()) {
                    // The arrow keys can draw a message again (the last one): read the controls once more, so that the nodes that are judged are the ones on the page.
                    candidates = await ev(() => window.__kb.collect());
                    const radioReached = new Set(candidates.filter(candidate => candidate.radioGroup && stopSet.has(candidate.id)).map(candidate => candidate.radioGroup));
                    const classify = candidate => {
                        if (candidate.radioGroup && radioReached.has(candidate.radioGroup)) {
                            return 'native-radio-arrows';
                        }
                        if (candidate.inert) {
                            return 'inert-ancestor';
                        }
                        if (candidate.tabindexAttr !== null && candidate.tabIndex < 0) {
                            return 'tabindex=-1';
                        }
                        return candidate.tabIndex < 0 ? 'not-focusable' : 'focusable-but-not-reached';
                    };
                    const unreached = unreachedNow().map(candidate => ({ ...candidate, why: classify(candidate) })).filter(candidate => candidate.why !== 'native-radio-arrows' && candidate.why !== 'inert-ancestor');
                    const hidden = unreached.filter(candidate => candidate.why === 'tabindex=-1' || candidate.why === 'not-focusable').map(candidate => candidate.id);
                    const proxied = new Set(await ev(([ids, reached]) => window.__kb.proxied(ids, reached), [hidden, [...stopSet]]));
                    // A control inside a row that Tab or an arrow key reaches is reached through the row.
                    const insideRow = new Set(await ev(([ids, holder]) => window.__kb.insideAny(ids, holder), [unreached.filter(candidate => candidate.why === 'tabindex=-1').map(candidate => candidate.id), [...stopSet, ...viaArrows]]));
                    const throughItem = await reachedThroughItems(unreached.filter(item => !proxied.has(item.id) && !insideRow.has(item.id)));
                    for (const candidate of unreached.filter(item => !proxied.has(item.id) && !insideRow.has(item.id) && !throughItem.has(item.id))) {
                        afterTrap.push(['reach', 'unreached', candidate, { controlKind: candidate.kind, why: candidate.why, native: candidate.native, beyondTrap: trapped }]);
                    }
                    // Shift+Tab must reach what Tab reaches, and the other way round.
                    const only = (first, second) => first.stops.filter(id => !second.stops.includes(id));
                    const asymmetric = [...only(forward, backward), ...only(backward, forward)];
                    if (asymmetric.length && (walkStart === 'sentinel' || walkStart === 'body')) {
                        for (const info of await ev(ids => window.__kb.stopsInfo(ids), asymmetric)) {
                            afterTrap.push(['reach', 'asymmetric', info, { beyondTrap: trapped }]);
                        }
                    }
                } else {
                    note('reach: the surface closed during the arrow-key probe, so the unreached controls are not judged');
                }
            } else if (closedByTab) {
                // The arrow keys reached what a menu offers; Tab closed it, which is how a popover menu leaves.
                judged.reach = true;
            }
            // ---- trap: a control that keeps Tab for itself must let go with Escape and then Tab -----------------------------------------------
            let trapStands = false;
            for (const { info, direction } of stuckAt) {
                step(`trap: Escape and Tab from ${info.sel}`);
                if (await stillOpen() && await leavesByEscapeThenTab(info.id, direction)) {
                    note(`reach: Tab stays on ${info.sel}, and Escape then ${direction > 0 ? 'Tab' : 'Shift+Tab'} leaves it, so it is no trap`);
                } else {
                    gap('reach', 'trap', info);
                    trapStands = true;
                }
            }
            for (const [check, kind, control, hints] of afterTrap) {
                gap(check, kind, control, { ...hints, beyondTrap: Boolean(hints.beyondTrap) && trapStands });
            }
            await ev(() => window.__kb.removeSentinels()).catch(() => {});
        }
    }
    await ensureOpen();

    // ---- menu: the Menu key and Shift+F10 open what the secondary click opens -------------------------------------------------------------
    step('context menus');
    for (const target of await ev(() => window.__kb.ctxTargets())) {
        if (!await stillOpen()) {
            break;
        }
        const added = async action => {
            const before = await ev(() => window.__kb.overlays().map(overlay => overlay.id));
            await act(action);
            return (await ev(() => window.__kb.overlays())).filter(candidate => !before.includes(candidate.id));
        };
        const closeMenu = async opened => {
            if (opened.length) {
                await press('Escape');
            }
        };
        let rightClickOpens = false;
        if (!target.covered) {
            judged.menu = true;
            await ev(() => window.__kb.lastContext());
            await ev(([quiet, limit]) => window.__kb.mutationsQuiet(quiet, limit), [MUTATION_QUIET_MS, MUTATION_QUIET_LIMIT_MS]);
            const mutationsBefore = await ev(() => window.__kb.mutations());
            const opened = await added(() => page.mouse.click(target.point.x, target.point.y, { button: 'right' }));
            const event = await ev(() => window.__kb.lastContext());
            rightClickOpens = opened.length > 0;
            if (!rightClickOpens && event?.prevented && (await ev(() => window.__kb.mutations())) > mutationsBefore) {
                gap('menu', 'secondary-click-acts', target);
                await reopenAsUser();
                break;
            }
            await closeMenu(opened);
        }
        if (rightClickOpens && target.focusId !== null) {
            for (const [kind, key] of [['menu-key', 'ContextMenu'], ['shift-f10', 'Shift+F10']]) {
                await ev(id => window.__kb.focusId(id), target.focusId);
                const opened = await added(() => page.keyboard.press(key));
                if (!opened.length) {
                    gap('menu', kind, target);
                }
                await closeMenu(opened);
            }
        }
        // A row that holds no control that can take the focus cannot take the Menu key either: that is a gap of reach, which the walk records.
    }
    await ensureOpen();

    // ---- drag: Alt+Down or Alt+Up moves the row, or the row's menu holds Move Up or Move Down ---------------------------------------------------
    step('drag');
    // A list in selection mode or filtered by a search has its moves off (DESIGN.md, Reordering).
    // The targets are read again for each row: a list that is drawn again when a row moves leaves the nodes of the other targets behind.
    const dragCount = /selection|search/.test(stateId ?? '') ? 0 : (await ev(() => window.__kb.dragTargets())).length;
    for (let index = 0; index < dragCount; index++) {
        const item = (await ev(() => window.__kb.dragTargets()))[index];
        if (!item || item.siblings < 2) {
            continue;
        }
        judged.drag = true;
        let moved = false;
        if (item.focusId !== null) {
            for (const key of ['Alt+ArrowDown', 'Alt+ArrowUp']) {
                await ev(id => window.__kb.focusId(id), item.focusId);
                const before = await ev(id => window.__kb.orderOf(id), item.row.id);
                await press(key);
                if (before !== await ev(id => window.__kb.orderOf(id), item.row.id)) {
                    moved = true;
                    await press(key === 'Alt+ArrowDown' ? 'Alt+ArrowUp' : 'Alt+ArrowDown');
                    break;
                }
            }
        }
        if (!moved) {
            // The other route: Move Up and Move Down in the row's menu, which the menu key or its button opens.
            const trigger = await ev(id => window.__kb.rowMenuTrigger(id), item.row.id);
            if (trigger !== null && await ev(id => window.__kb.focusId(id), trigger)) {
                await press('Enter');
                moved = await ev(() => window.__kb.menuHasMove());
                await press('Escape');
            }
        }
        if (!moved) {
            gap('drag', 'no-keyboard-route', item.handle ?? item.row);
        }
    }
    await ensureOpen();

    // ---- activate: Return and Space activate a sample of the controls -----------------------------------------------------------------------------
    step('activate');
    {
        const samples = await ev(menuFamily => window.__kb.pickSamples(menuFamily), surface.family === 'menu');
        for (const sample of Object.values(samples).filter(Boolean)) {
            const keys = sample.link ? ['Enter'] : sample.toggle ? ['Space'] : ['Enter', 'Space'];
            for (const key of keys) {
                try {
                    if (!await ev(id => window.__kb.focusId(id), sample.id)) {
                        continue;
                    }
                    judged.activate = true;
                    await ev(id => window.__kb.beginMeasure(id), sample.id);
                    await press(key === 'Space' ? ' ' : 'Enter');
                    const measured = await ev(() => window.__kb.endMeasure());
                    if (!(measured.clicks > 0 || measured.stateChanged || measured.overlayDelta > 0 || measured.keyHandled)) {
                        gap('activate', key === 'Space' ? 'space' : 'enter', sample, { native: sample.native });
                    }
                    if (!measured.rootVisible) {
                        // The key left the surface; the samples of the new page are not the ones that were picked.
                        break;
                    }
                    // Put the surface back: an overlay that the key opened is closed, a toggle is toggled again.
                    if (measured.overlayDelta > 0) {
                        await press('Escape');
                    } else if (measured.stateChanged) {
                        await ev(id => window.__kb.focusId(id), sample.id);
                        await press(key === 'Space' ? ' ' : 'Enter');
                    }
                } catch (error) {
                    // The key made the page load another one (a reload, a Welcome page that goes on): it did activate the control.
                    if (!/Execution context was destroyed|Cannot read properties of undefined|navigat/.test(error.message)) {
                        throw error;
                    }
                    await page.waitForLoadState('load');
                    break;
                }
            }
            if (!await stillOpen()) {
                break;
            }
        }
    }

    step('done');
    return { observations, notes, judged, intended, opener: openerState };
}
