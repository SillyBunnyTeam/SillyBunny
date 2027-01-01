/*
 * SillyBunny: what is going on now, for the notification centre: the card of the open chat, and the card "In Progress" with a row for each
 * piece of running work. The two stand beside the notifications, or below them in a narrow window, and this module does not know where.
 *
 * A row is drawn from the live card that `notificationStore.works` has, which stays hidden: a press on a control of the row presses that of
 * the card. So every caller of toastr and every extension has the same row, whatever its message holds.
 */

import { t } from './i18n.js';
import { createSpinner } from './sillybunny-editor/status-page.js';
import { openShellTarget } from './sillybunny-home/shell-targets.js';
import { createPicture } from './sillybunny-notification-picture.js';
import { followOpenChat, readOpenChat, showOpenChat } from './sillybunny-open-chat.js';
import { BUTTON_SELECTOR } from './sillybunny-toast-form.js';
import { MESSAGE, readShare } from './sillybunny-toast-notification.js';

/** A sign for Stop alone. The app has it as a word, because a stop square needs Play and Pause beside it (DESIGN: Icons). */
const STOP_ICON = /\bfa-(?:circle-stop|stop-circle|stop)\b/;

/** @returns {HTMLElement} */
function element(tag, className, attributes = {}, children = []) {
    const node = document.createElement(tag);
    node.className = className;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
}

/** A part that a press does something with only at times is a button only then. @returns {HTMLElement} The element that stands there now. */
function turnInto(node, tag) {
    if (node.localName === tag) return node;
    const next = element(tag, node.className, tag === 'button' ? { type: 'button' } : {}, [...node.childNodes]);
    node.replaceWith(next);
    return next;
}

/** A write of the same text would draw the row again, and a screen reader would read it again. */
function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
}

function setAttribute(node, name, value) {
    if (node.getAttribute(name) !== value) node.setAttribute(name, value);
}

/** A text in one line. SillyTavern's texts end with three dots, and the app's with the one character. */
const tidy = text => text.replace(/\s+/g, ' ').trim().replace(/\.{3}$/, '…');

/**
 * @typedef {object} TaskControl
 * @property {string} name
 * @property {string} [icon] The classes of its sign, which stands in place of the name.
 * @property {HTMLElement} target
 */

/** @param {HTMLElement} card @param {boolean} canDismiss @returns {TaskControl[]} */
function readControls(card, canDismiss) {
    const buttons = /** @type {HTMLElement[]} */ ([...card.querySelectorAll(`:is(${BUTTON_SELECTOR}, a[href]):not(.toast-close-button)`)]);
    const controls = buttons.filter(button => !button.parentElement.closest(`${BUTTON_SELECTOR}, a[href]`)).map((target) => {
        const label = tidy(target.textContent);
        const icon = label ? '' : target.querySelector('i')?.className ?? (/\bfa-/.test(target.className) ? target.className : '');
        if (label || !icon || STOP_ICON.test(icon)) return { name: label || t`Stop`, target };
        return { name: target.title || target.getAttribute('aria-label') || t`Stop`, icon: [...icon.matchAll(/\bfa-[\w-]+/g)].join(' '), target };
    });
    const dismiss = /** @type {HTMLElement|null} */ (card.querySelector(':scope > .toast-close-button'));
    // The buttons of the message can belong to something else, so none of them stands for Dismiss.
    return canDismiss && dismiss ? [...controls, { name: dismiss.title, icon: 'fa-solid fa-xmark', target: dismiss }] : controls;
}

/** What a row says: the title and the first line of the message, or the message alone. */
function readTask(entry) {
    const { element: card, isMedia, canDismiss, options, hasNoToast } = entry;
    const title = tidy(card.querySelector(':scope > .toast-title')?.textContent ?? '');
    const message = /** @type {HTMLElement|undefined} */ (card.querySelector(':scope > .toast-message')?.cloneNode(true));
    message?.querySelectorAll(`${BUTTON_SELECTOR}, a[href]`).forEach(control => control.remove());
    const lines = [...(message?.querySelectorAll('div:not(:has(div))') ?? [])].map(line => tidy(line.textContent)).filter(Boolean);
    const text = lines[0] ?? tidy(message?.textContent ?? '');
    const share = isMedia ? null : readShare(card);
    return {
        title: title || text,
        text: title ? text : '',
        share,
        isBusy: !isMedia && share === null,
        controls: readControls(card, canDismiss),
        press: typeof options.onclick === 'function' ? () => (hasNoToast ? options.onclick() : card.click()) : null,
        closes: hasNoToast,
    };
}

/**
 * @param {object} parts
 * @param {ReturnType<typeof import('./sillybunny-toast-notification.js').createNotificationStore>} parts.store
 * @param {(how: { restoreFocus: boolean }) => void} parts.close Closes the centre.
 * @param {object} parts.motion What the centre does as the two cards change. `from` is the height of all of it before the change.
 * @param {() => number} parts.motion.height
 * @param {(rows: HTMLElement[], from: number) => void} parts.motion.arrive
 * @param {(rows: HTMLElement[], from: number, remove: () => void) => void} parts.motion.leave
 * @param {(from: number, rows: HTMLElement|null) => void} parts.motion.fold `rows` are the ones that close.
 * @param {() => void} parts.motion.changed
 */
export function createNotificationSide({ store, close, motion }) {
    // The open chat
    const chatName = element('div', 'sb-running-task__title');
    const persona = element('span', '', { dir: 'auto' });
    const connection = element('span', '', { dir: 'auto' });
    const chatText = element('div', 'sb-notification-chat__text', {}, [chatName, element('div', 'sb-notification-chat__state', {}, [persona, connection])]);
    const chatArrow = element('i', 'sb-notification-chat__arrow fa-solid fa-chevron-right', { 'aria-hidden': 'true' });
    /** A button while a page lies over the chat. */
    let chatMain = element('div', 'sb-notification-chat__main', {}, [chatText]);
    const connectButton = element('button', 'sb-running-task__button', { type: 'button' }, [t`Connect`]);
    const chat = element('div', 'sb-notification-side__card sb-notification-chat', { role: 'group' }, [chatMain, connectButton, chatArrow]);
    let drawnFrom = '';

    // The running work
    const count = element('span', 'sb-running-work__count');
    const sign = element('span', 'sb-running-work__sign');
    /** A button while the rows can fold. */
    let head = element('div', 'sb-running-work__head', {}, [
        element('span', '', {}, [t`In Progress`]), count, sign, element('i', 'fa-solid fa-chevron-up', { 'aria-hidden': 'true' }),
    ]);
    const heading = element('h2', 'sb-running-work__heading', { id: 'sb-running-work-heading' }, [head]);
    const rows = element('div', 'sb-running-work__rows', { role: 'list', 'aria-labelledby': heading.id });
    const idle = element('div', 'sb-running-work__idle', {}, [t`No Tasks`]);
    const work = element('div', 'sb-notification-side__card sb-running-work', {}, [heading, rows, idle]);
    const side = element('div', 'sb-notification-side', {}, [chat, work]);

    /** @type {Map<any, { row: HTMLElement, task: ReturnType<typeof readTask> }>} The row of each message of running work. */
    const drawn = new Map();
    let isStacked = false;
    let isUnfolded = false;
    let isActive = false;
    let frame = 0;
    let nextId = 0;

    function fillChat() {
        const open = readOpenChat();
        // Below the list each card costs an entry, so there it is only the way back.
        chat.hidden = open === null || (isStacked && !open.isCovered);
        if (!open) return;
        const { name, from, model, isCovered } = open;
        chatMain = turnInto(chatMain, isCovered ? 'button' : 'div');
        chat.classList.toggle('interactable', isCovered);
        if (drawnFrom !== JSON.stringify(from)) {
            drawnFrom = JSON.stringify(from);
            chatMain.querySelector('.sb-notification-picture')?.remove();
            chatMain.prepend(createPicture(from));
        }
        setText(chatName, name);
        chat.setAttribute('aria-label', name);
        setText(persona, t`As ${open.persona}`);
        const isWrong = open.connection !== 'online';
        // "anthropic/claude-sonnet-5.6": the maker says nothing that the name does not, and there is little room.
        setText(connection, isWrong ? { connecting: t`Connecting`, offline: t`Not connected` }[open.connection] : model.split('/').at(-1));
        connection.hidden = connection.textContent === '';
        // The end of a long name is cut.
        if (isWrong) connection.removeAttribute('title');
        else setAttribute(connection, 'title', model);
        connectButton.hidden = open.connection !== 'offline';
        chat.toggleAttribute('data-offline', open.connection === 'offline');
    }

    chat.addEventListener('click', ({ target }) => {
        if (chat.classList.contains('interactable') && !connectButton.contains(/** @type {Node} */ (target))) {
            close({ restoreFocus: true });
            showOpenChat();
        }
    });
    connectButton.addEventListener('click', () => {
        close({ restoreFocus: true });
        void openShellTarget('connections');
    });

    function createRow() {
        // `dir`: only one line shows, and in a right-to-left page it would cut the start of a left-to-right text.
        const title = element('div', 'sb-running-task__title', { id: `sb-running-task-${nextId += 1}` });
        const state = element('div', 'sb-running-task__state', {}, [element('span', '', { dir: 'auto' })]);
        const row = element('div', 'sb-running-task', { role: 'listitem', tabindex: '-1', 'aria-labelledby': title.id }, [
            element('div', 'sb-running-task__text', {}, [title, state]),
            element('div', 'sb-running-task__controls'),
        ]);
        row.addEventListener('click', ({ target }) => {
            const task = taskOf(row);
            if (!task?.press || (/** @type {Element} */ (target)).closest('.sb-running-task__controls')) return;
            // The press on a live card closes the centre itself.
            if (task.closes) close({ restoreFocus: true });
            task.press();
        });
        return row;
    }

    const taskOf = row => [...drawn.values()].find(known => known.row === row)?.task;

    /** The buttons keep their elements, because the focus and a press can be on one. */
    function fillControls(row, controls) {
        const host = row.querySelector('.sb-running-task__controls');
        controls.forEach(({ name, icon }, index) => {
            let button = /** @type {HTMLButtonElement|undefined} */ (host.children[index]);
            if (!button) {
                button = /** @type {HTMLButtonElement} */ (element('button', 'sb-running-task__button', { type: 'button', tabindex: String(row.tabIndex) }));
                button.addEventListener('click', () => taskOf(row)?.controls[index]?.target.click());
                host.append(button);
            }
            if (icon) {
                if (button.firstElementChild?.className !== icon) button.replaceChildren(element('i', icon, { 'aria-hidden': 'true' }));
                setAttribute(button, 'title', name);
                setAttribute(button, 'aria-label', name);
            } else {
                setText(button, name);
                button.removeAttribute('title');
                button.removeAttribute('aria-label');
            }
        });
        while (host.childElementCount > controls.length) host.lastElementChild.remove();
    }

    function fillRow(row, { title, text, share, isBusy, controls, press }) {
        const name = row.querySelector('.sb-running-task__title');
        const state = row.querySelector('.sb-running-task__state');
        setText(name, title);
        setText(state.lastElementChild, text);
        state.hidden = !text && !isBusy;
        const spinner = state.querySelector('.sb-spinner');
        if (isBusy && !spinner) state.prepend(createSpinner({ label: title }));
        else if (!isBusy) spinner?.remove();
        let bar = /** @type {HTMLElement|null} */ (row.querySelector('.sb-running-task__bar'));
        if (share === null) {
            bar?.remove();
        } else {
            if (!bar) {
                bar = element('div', 'sb-running-task__bar', { role: 'progressbar', 'aria-labelledby': name.id }, [element('span', '')]);
                name.after(bar);
            }
            const percent = String(Math.round(share * 100));
            if (bar.getAttribute('aria-valuenow') !== percent) {
                bar.setAttribute('aria-valuenow', percent);
                /** @type {HTMLElement} */ (bar.firstElementChild).style.scale = `${percent}% 1`;
            }
        }
        row.classList.toggle('interactable', press !== null);
        fillControls(row, controls);
    }

    /** One sign for several tasks: how far all of them are, or the spinner when one of them does not say. */
    function fillSign() {
        const shares = [...drawn.values()].map(({ task }) => task).filter(({ share, isBusy }) => isBusy || share !== null).map(({ share }) => share);
        const isKnown = shares.length > 0 && !shares.includes(null);
        const kind = isKnown ? 'ring' : shares.length > 0 ? 'spinner' : '';
        if (sign.dataset.kind !== kind) {
            sign.dataset.kind = kind;
            sign.replaceChildren(...(isKnown ? [element('span', 'sb-running-work__ring')] : kind ? [createSpinner({ label: t`In Progress` })] : []));
        }
        if (isKnown) sign.style.setProperty('--sb-work-share', `${Math.round(shares.reduce((sum, share) => sum + share, 0) / shares.length * 100)}%`);
    }

    /** What shows, from the rows that are there: below the list, two or more fold into the heading with their number. */
    function settle() {
        const canFold = isStacked && drawn.size > 1;
        if (!canFold) isUnfolded = false;
        const isIdle = rows.childElementCount === 0;
        head = turnInto(head, canFold ? 'button' : 'div');
        if (canFold) setAttribute(head, 'aria-expanded', String(isUnfolded));
        setText(count, canFold ? String(drawn.size) : '');
        if (canFold) fillSign();
        rows.hidden = isIdle || (canFold && !isUnfolded);
        idle.hidden = !isIdle;
        // Below the list nothing stands for "nothing runs".
        work.hidden = isStacked && isIdle;
        side.hidden = chat.hidden && work.hidden;
    }

    heading.addEventListener('click', ({ target }) => {
        if (head.localName !== 'button' || !head.contains(/** @type {Node} */ (target))) return;
        const from = motion.height();
        isUnfolded = !isUnfolded;
        settle();
        motion.changed();
        motion.fold(from, isUnfolded ? null : rows);
    });

    /** Reads everything again and changes only what differs. */
    function refresh({ animate = true } = {}) {
        frame = 0;
        const from = motion.height();
        const wasFolded = rows.hidden;
        fillChat();
        // The work that started first is first, so nothing moves as more of it starts.
        const works = store.works.filter(({ state }) => state === MESSAGE.RUNNING).reverse();
        const gone = [...drawn].filter(([entry]) => !works.includes(entry));
        gone.forEach(([entry]) => drawn.delete(entry));
        const arrived = [];
        for (const entry of works) {
            const row = drawn.get(entry)?.row ?? createRow();
            const task = readTask(entry);
            if (!drawn.has(entry)) {
                rows.append(row);
                arrived.push(row);
            }
            drawn.set(entry, { row, task });
            fillRow(row, task);
        }
        const leaving = gone.map(([, { row }]) => row);
        const remove = () => {
            leaving.forEach(row => row.remove());
            settle();
        };
        if (!animate || leaving.length === 0) {
            remove();
            motion.changed();
        }
        if (!animate) return;
        if (leaving.length > 0) motion.leave(leaving, from, remove);
        else if (!wasFolded && rows.hidden) motion.fold(from, rows);
        else if (arrived.length > 0 || wasFolded !== rows.hidden || from !== motion.height()) motion.arrive(rows.hidden ? [] : arrived, from);
    }

    function requestRefresh() {
        if (isActive) frame ||= requestAnimationFrame(() => refresh());
    }

    // A caller changes its card at any time.
    new MutationObserver(requestRefresh).observe(store.workshop, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['data-sb-progress', 'title', 'class', 'hidden'] });
    store.subscribe(requestRefresh);
    followOpenChat(requestRefresh);

    return {
        element: side,
        chat,
        work,
        rows,
        /** The heading, or its button while the rows can fold. */
        get head() {
            return head;
        },
        /** The parts that the keyboard walks through, in their order. */
        get items() {
            const hasStop = !chat.hidden && [chatMain, connectButton].some(node => node.localName === 'button' && !node.hidden);
            return [...(hasStop ? [chat] : []), ...(rows.hidden ? [] : [...rows.children])];
        },
        get count() {
            return drawn.size;
        },
        /** @param {boolean} value The cards stand below the list. */
        setStacked(value) {
            isStacked = value;
            if (isActive) refresh({ animate: false });
        },
        start() {
            isActive = true;
            isUnfolded = false;
            refresh({ animate: false });
        },
        stop() {
            isActive = false;
            cancelAnimationFrame(frame);
            frame = 0;
        },
    };
}
