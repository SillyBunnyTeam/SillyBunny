/**
 * The quick switcher: personas, characters and groups in one popover, or in a bottom sheet where the app's menus are sheets. The mode
 * of the chat names the views that it offers and hands in its Scenario Notes (`modes.js`).
 */

import { eventSource, event_types } from '../events.js';
import { t } from '../i18n.js';
import { closeActionMenu, openPopover } from '../sillybunny-action-menu.js';
import { whenStyled } from '../sillybunny-conversation/emoji/emoji-style-ready.js';
import { avoidsAutoTextFocus } from '../sillybunny-editor/touch-focus.js';
import { reportFailure } from '../sillybunny-request-errors.js';
import { createSegmentedControl } from '../sillybunny-segmented-control.js';
import { openItem, switcherViews } from './library.js';
import { createSwitcherList, icon } from './list.js';
import { getSwitcherMode } from './modes.js';

const REFRESH_EVENTS = [event_types.PERSONA_CHANGED, event_types.PERSONA_UPDATED, event_types.CHAT_CHANGED];

/** @type {{ close: () => void, reposition: () => void, readonly isOpen: boolean }|null} */
let popover = null;

export const isSwitcherOpen = () => Boolean(popover?.isOpen);

export function closeSwitcher({ restoreFocus = true } = {}) {
    if (isSwitcherOpen()) closeActionMenu({ restoreFocus });
}

/** @param {import('./model.js').SwitcherItem} item */
const describeOpenFailure = ({ kind, label }) => (kind === 'personas'
    ? t`Your persona could not be switched to “${label}”`
    : t`The chat with “${label}” could not be opened`);

function manageFolders(view) {
    return globalThis.SillyBunnyFolderManager?.open?.(view)
        ?? import('../sillybunny-folder-manager.js').then(module => module.openFolderManager(view));
}

function createFooter(onActivate) {
    const footer = document.createElement('button');
    footer.type = 'button';
    footer.className = 'sb-switcher__footer';
    const label = document.createElement('span');
    label.textContent = t`Manage Folders`;
    footer.append(icon('folder'), label);
    footer.addEventListener('click', onActivate);
    return footer;
}

/** A choice of the view with a pointer returns the focus to the search field; with the arrow keys the focus stays on the choice. */
function createViewControl(views, onChoose) {
    const names = switcherViews();
    let byPointer = false;
    const control = createSegmentedControl(t`View`, views.map(view => [view, names[view].label]), views[0], view => onChoose(view, byPointer));
    control.classList.add('sb-switcher__views');
    control.addEventListener('pointerdown', () => { byPointer = true; });
    control.addEventListener('keydown', () => { byPointer = false; });
    return control;
}

/**
 * @param {object} options
 * @param {HTMLElement} options.trigger The button that the switcher sits on.
 * @param {HTMLElement|null} options.returnFocusTo Where the focus returns, when that is not the trigger.
 * @param {'start'|'center'} options.alignment
 * @param {boolean} [options.trackTrigger=true] Whether `openPopover` mirrors open state onto `trigger`.
 * @param {string} options.title
 * @param {('personas'|'characters'|'groups')[]} options.views
 * @param {import('./list.js').ScenarioNotes} options.notes
 * @param {(item: import('./model.js').SwitcherItem) => Promise<unknown>|void} [options.pick] Replaces what a pick does.
 * @param {() => void} options.showChat Closes the pages over the chat before another chat opens.
 */
function openSwitcher({ trigger, returnFocusTo, alignment, trackTrigger = true, title, views, notes, pick = null, showChat }) {
    const content = document.createElement('div');
    content.className = 'sb-switcher';
    content.tabIndex = -1;
    const list = createSwitcherList({
        notes,
        onPick: item => {
            closeSwitcher();
            Promise.resolve(pick ? pick(item) : openItem(item, showChat)).catch(error => reportFailure(describeOpenFailure(item), error));
        },
        onLeave: () => closeSwitcher({ restoreFocus: false }),
        onResize: () => popover?.reposition(),
    });
    const { input } = list.search;
    const focusField = () => { if (!avoidsAutoTextFocus()) input.focus({ preventScroll: true }); };

    const head = document.createElement('div');
    head.className = 'sb-switcher__head';
    if (views.length > 1) {
        head.append(createViewControl(views, (view, byPointer) => {
            if (!input.value) content.style.removeProperty('--sb-switcher-held-size');
            list.show(view);
            if (byPointer) focusField();
        }));
    }
    head.append(list.search.element);
    content.append(head, list.list, list.status, createFooter(() => {
        closeSwitcher({ restoreFocus: false });
        Promise.resolve(manageFolders(list.view)).catch(error => reportFailure(t`Manage Folders could not be opened`, error));
    }));
    // A search that finds less does not move the rows away from under the pointer. This runs before the search does.
    head.addEventListener('input', event => {
        if (event.target !== input) return;
        if (!input.value) content.style.removeProperty('--sb-switcher-held-size');
        else if (!content.style.getPropertyValue('--sb-switcher-held-size')) content.style.setProperty('--sb-switcher-held-size', `${content.offsetHeight}px`);
    }, { capture: true });

    // On a touch device the switcher itself takes the focus, because the field would open the keyboard. A key says that there is a
    // hardware keyboard, so the field takes over. Also block ArrowLeft/ArrowRight from bubbling to the document chat-swipe listener.
    content.addEventListener('keydown', event => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') event.stopPropagation();
        if ((event.target !== content && event.target !== list.list) || ['Tab', 'Escape'].includes(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
        input.focus({ preventScroll: true });
        list.handleKeydown(event);
    });

    const refresh = () => list.refresh();
    list.show(views[0]);
    const opened = openPopover({
        trigger, content, title, alignment, returnFocusTo, trackTrigger,
        initialFocus: () => (avoidsAutoTextFocus() ? content : input),
        onClose: () => {
            if (popover === opened) popover = null;
            for (const type of REFRESH_EVENTS) eventSource.removeListener(type, refresh);
            list.destroy();
        },
    });
    if (!opened.isOpen) {
        list.destroy();
        popover = null;
        return;
    }
    popover = opened;
    for (const type of REFRESH_EVENTS) eventSource.on(type, refresh);
    // The rows have a place to scroll to only now.
    list.centerActive();
}

/** Whether the user sees the button and nothing covers it: the chat bar can be hidden, and a page can lie over the chat. */
function isReachable(button) {
    if (!(button instanceof HTMLElement) || !button.getClientRects().length || button.closest('[inert]')) return false;
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const top = document.elementFromPoint(x, y);
    if (top !== null && button.contains(top)) return true;
    // An active or exiting action sheet covers the viewport while mounted; openPopover replaces an active sheet and mounts above an exiting one.
    if (top?.closest?.('.sb-action-sheet-backdrop, .sb-action-sheet') && typeof document.elementsFromPoint === 'function') {
        const underneath = document.elementsFromPoint(x, y).find(node => !node.closest?.('.sb-action-sheet-backdrop, .sb-action-sheet'));
        return underneath !== undefined && button.contains(underneath);
    }
    return false;
}

function fallbackAnchor() {
    for (const id of ['sb-topbar-title', 'sb-topbar-primary', 'top-bar']) {
        const candidate = document.getElementById(id);
        if (candidate instanceof HTMLElement && candidate.getClientRects().length) return candidate;
    }
    return null;
}

/**
 * Opens the switcher of the chat mode that is open, on its own button. Where that button cannot be reached it opens under the title of
 * the top bar, which every page shows.
 * @param {object} options
 * @param {() => void} options.showChat
 * @param {HTMLElement|null} [options.returnFocusTo]
 * @param {() => boolean} [options.isCurrent] False once something else has closed the switcher that is being opened.
 */
export async function openModeSwitcher({ showChat, returnFocusTo = null, isCurrent = () => true }) {
    const priorFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    // WebKit applies a new stylesheet a frame or two after it has loaded, and the popover measures its content when it opens.
    const [{ trigger, ...mode }] = await Promise.all([getSwitcherMode(), whenStyled('sb-switcher', 'display', 'flex')]);
    if (!isCurrent()) return;
    const own = isReachable(trigger);
    const anchor = own ? trigger : fallbackAnchor();
    if (anchor) {
        openSwitcher({
            ...mode,
            trigger: anchor,
            alignment: own ? 'start' : 'center',
            trackTrigger: own,
            returnFocusTo: returnFocusTo ?? (own ? null : priorFocus),
            showChat,
        });
    }
}
