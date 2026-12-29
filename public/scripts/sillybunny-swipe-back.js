/**
 * Swipe back for touch devices: in the phone layout, a finger that moves to the right on a page that has a Back button
 * drags the page away from the one beneath it, as AdwNavigationView does.
 *
 * The finger moves a page through the property that the page's own slide animates, and on release that slide starts where
 * the finger let go. One animation does the whole way: a second one that adds up with it starts at another moment in
 * WebKit, and the page jumps. Going back presses the page's own Back button, so an editor asks about unsaved changes first.
 *
 * The boxes that scroll must leave a sideways touch to the page. `touch-action` in `sillybunny-mobile-shell.css` says so
 * for each of them, and on a box that is not in that list the browser takes the touch and nothing happens.
 */

import { createBackSwipe } from './sillybunny-editor/back-swipe.js';
import { LAYOUT_MOBILE_QUERY } from './sillybunny-editor/breakpoints.js';
import { prefersReducedMotion } from './sillybunny-motion.js';

const EASE_OUT_CUBIC = 'cubic-bezier(0.33, 1, 0.68, 1)';
/** How far a page gives way when Back shows another page in its place and nothing slides beneath it. */
const GIVE_WAY_RATIO = 0.25;
/** The frames that an editor may take to answer a press on Back before the page returns to its place. */
const LEAVE_FRAMES = 6;

const EDITOR_BACK = '.sb-prompt-back, .sb-wi-detail-back, .sb-persona-detail-back, .ica-agents-page-back, .sb-list-editor__back';
const TEXT_FIELD = 'textarea, select, [contenteditable="true"], [contenteditable=""], input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"])';
const DRAG_HANDLE = '.drag-handle, .sb-list-editor__drag-handle, .sb-prompt-grip, .fa-grip-vertical, .ui-sortable-handle, .ui-resizable-handle, [role="separator"]';

const isShown = element => Boolean(element) && element.getClientRects().length > 0 && !element.closest('[inert], [hidden]');

/**
 * @typedef {object} BackPage
 * @property {HTMLElement} back
 * @property {Element[]} areas Where a swipe on this page can start.
 * @property {(dx: number, progress: number) => [HTMLElement, Record<string, string>][]} hold The inline styles of a page
 *     that a finger holds `dx` px to the right.
 * @property {boolean} [ownSlide] The page slides by a CSS transition of the held property, which runs from the held value.
 * @property {() => boolean} [hasLeft] Whether the page began to leave. Only a page that a script moves has it.
 */

/** @returns {BackPage[]} The pages that can go back now, the innermost first. */
function findBackPages() {
    /** @type {BackPage[]} */
    const pages = [];
    const content = document.getElementById('sb-settings-content');
    const sidebar = document.getElementById('sb-settings-sidebar');
    if (isShown(content) && document.getElementById('sb-settings-page')?.classList.contains('sb-settings-page--content')) {
        for (const stack of content.querySelectorAll('.sb-subpage--open')) {
            const list = stack.querySelector(':scope > .sb-subpage-list');
            const detail = stack.querySelector(':scope > .sb-subpage-detail');
            const back = detail?.querySelector('.sb-subpage-back');
            if (!list || !isShown(back)) continue;
            const { opacity } = getComputedStyle(list);
            pages.push({
                back,
                areas: [detail],
                ownSlide: true,
                hold: (dx, progress) => [
                    [detail, { transform: `translateX(${dx}px)`, transition: 'none' }],
                    [list, { transform: `translateX(calc(${progress - 1} * var(--sb-subpage-shift)))`, opacity: `${Number(opacity) + (1 - Number(opacity)) * progress}`, transition: 'none' }],
                ],
            });
        }
        for (const editor of content.querySelectorAll('.sb-list-editor[data-collapsed="true"][data-open="true"]')) {
            const detail = editor.querySelector(':scope > .sb-list-editor__detail');
            const back = [...detail?.querySelectorAll(EDITOR_BACK) ?? []].find(isShown);
            if (!back) continue;
            pages.push({
                back,
                areas: [detail],
                // `navigate()` in list-shell.js starts its slide from this `translate`.
                hold: dx => [[detail, { translate: `${dx}px 0` }]],
                hasLeft: () => editor.dataset.open !== 'true' || detail.classList.contains('sb-list-editor__detail--travelling'),
            });
        }
        for (const id of ['sb_character_editor_back', 'sb_group_editor_back']) {
            const back = document.getElementById(id);
            const panel = back?.closest('#right-nav-panel');
            if (!panel || !isShown(back)) continue;
            pages.push({ back, areas: [panel], hold: dx => [[panel, { translate: `${dx * GIVE_WAY_RATIO}px 0` }]] });
        }
        const back = document.getElementById('sb-settings-back');
        if (sidebar && back) {
            pages.push({
                back,
                areas: [content],
                ownSlide: true,
                hold: dx => [
                    [content, { transform: `translateX(${dx}px)`, transition: 'none' }],
                    [sidebar, { transform: `translateX(calc(${dx}px - 100%))`, transition: 'none' }],
                ],
            });
        }
    }

    const chat = document.querySelector('#sheld[data-sb-conversation-mode="on"][data-sb-conversation-layout="pages"][data-sb-conversation-page="chat"]');
    const back = chat?.querySelector('.sb-conversation-header-back');
    if (isShown(back)) {
        const header = chat.querySelector('#sb_conversation_header');
        const stage = chat.querySelector('#sb_conversation_stage');
        const list = chat.querySelector('#sb_conversation_list');
        if (header && stage && list) {
            pages.push({
                back,
                areas: [header, stage],
                ownSlide: true,
                hold: dx => [
                    [header, { transform: `translateX(${dx}px)`, transition: 'none' }],
                    [stage, { transform: `translateX(${dx}px)`, transition: 'none' }],
                    [list, { transform: `translateX(calc(${dx}px - 100%))`, visibility: 'visible', transition: 'none' }],
                ],
            });
        }
    }
    return pages;
}

const scrollsSideways = element => element.scrollWidth > element.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(element).overflowX);

/** Whether a touch that starts on `target` already means something there. */
function belongsToTarget(target, page) {
    if (target.closest('input[type="range"]') || target.closest(DRAG_HANDLE)) return true;
    // A drag over a field that is not being edited selects nothing on a touch screen, and an editor is fields from edge to edge.
    const field = target.closest(TEXT_FIELD);
    if (field && (field === document.activeElement || field.scrollWidth > field.clientWidth + 1)) return true;
    const selection = document.getSelection();
    if (selection?.type === 'Range' && page.areas.some(area => area.contains(selection.anchorNode))) return true;
    for (let element = target; element && !page.areas.includes(element); element = element.parentElement) {
        if (scrollsSideways(element) || getComputedStyle(element).touchAction === 'none') return true;
    }
    return false;
}

function letGo(held) {
    for (const [element, styles] of held) {
        for (const property of Object.keys(styles)) element.style.removeProperty(property);
    }
}

/** Brings a page back that no transition of its own brings back. */
function returnToPlace(held) {
    const motion = { duration: 200, easing: EASE_OUT_CUBIC };
    for (const [element, { translate }] of held) element.animate([{ translate }, { translate: '0 0' }], motion);
    letGo(held);
}

let started = false;

/** Starts the gesture. Safe to call again. */
export function initSwipeBack() {
    if (started) return;
    started = true;

    const phone = window.matchMedia(LAYOUT_MOBILE_QUERY);
    /** @type {{ id: number, target: Element, page: BackPage | null, held: [HTMLElement, Record<string, string>][] } | null} */
    let drag = null;

    const swipe = createBackSwipe({
        getWidth: () => window.innerWidth,
        onLock() {
            const page = findBackPages().find(({ areas }) => areas.some(area => area.contains(drag.target)));
            if (!page || belongsToTarget(drag.target, page)) return false;
            drag.page = page;
            return true;
        },
        onMove(dx) {
            if (prefersReducedMotion()) return;
            drag.held = drag.page.hold(dx, Math.min(1, dx / window.innerWidth));
            for (const [element, styles] of drag.held) Object.assign(element.style, styles);
        },
        onRelease(goesBack) {
            const { page, held } = drag;
            const leaves = goesBack && page.back.isConnected;
            if (leaves) page.back.click();
            if (page.ownSlide) {
                letGo(held);
            } else if (leaves && page.hasLeft) {
                let frames = 0;
                const check = () => {
                    if (page.hasLeft()) return;
                    frames += 1;
                    if (frames < LEAVE_FRAMES) requestAnimationFrame(check);
                    else returnToPlace(held);
                };
                requestAnimationFrame(check);
            } else {
                returnToPlace(held);
            }
        },
    });

    const cancel = () => {
        swipe.cancel();
        drag = null;
    };
    const passive = { capture: true, passive: true };
    document.addEventListener('pointerdown', event => {
        // A second finger makes it something else.
        if (drag) {
            cancel();
            return;
        }
        if (!phone.matches || !event.isPrimary || (event.pointerType !== 'touch' && event.pointerType !== 'pen')) return;
        if (!(event.target instanceof Element)) return;
        // Every tap and every scroll starts here, so the page is read only when the finger has gone to the right.
        drag = { id: event.pointerId, target: event.target, page: null, held: [] };
        swipe.start(event.clientX, event.clientY, event.timeStamp);
    }, passive);
    document.addEventListener('pointermove', event => {
        if (event.pointerId === drag?.id) swipe.move(event.clientX, event.clientY, event.timeStamp);
    }, passive);
    document.addEventListener('pointerup', event => {
        if (event.pointerId !== drag?.id) return;
        swipe.end(event.clientX, event.timeStamp);
        drag = null;
    }, passive);
    document.addEventListener('pointercancel', event => {
        if (event.pointerId === drag?.id) cancel();
    }, passive);
    phone.addEventListener('change', cancel);
}
