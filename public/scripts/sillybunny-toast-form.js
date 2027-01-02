/*
 * SillyBunny toast form: decides whether a message is shown as a toast or as an in-app notification, how long it stays,
 * and what a press on a toast does.
 * The decision reads the element that toastr built, so a message is judged as toastr rendered it, whatever
 * the caller passed in (string, markup, element, jQuery object or number).
 */

export const TOAST_FORM = 'toast';
export const NOTIFICATION_FORM = 'notification';
export const TOAST_FORM_CLASS = 'sb-form-toast';
export const NOTIFICATION_FORM_CLASS = 'sb-form-notification';
const DISMISS_LABEL = 'Dismiss';
/** The class of the hidden clone that the default measure lays out on one line. */
export const TOAST_MEASURE_CLASS = 'sb-toast-measure';
/** A toast is at most this wide in em, at its own font size, whatever the window. */
export const TOAST_MAX_WIDTH_EM = 34;

/** The container that holds the toasts. In-app notifications stay in toastr's own `#toast-container`. */
export const TOAST_OVERLAY_ID = 'sb-toast-overlay';
/** Upstream and extensions draw buttons as `div.menu_button` as often as `button`. The toast CSS lists the same selectors. */
export const BUTTON_SELECTOR = 'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"], .menu_button';
/** What the user types or picks in. The row of running work has the buttons of its message and no field. */
const FIELD_SELECTOR = 'input:not([type="hidden"], [type="button"], [type="submit"], [type="reset"]), select, textarea, [contenteditable]:not([contenteditable="false"])';
/** Each of these is one block of its own, with or without text. Buttons are matched before this list. */
const ONE_BLOCK_SELECTOR = 'img, picture, video, audio, canvas, table, select, textarea, progress, meter, hr, input:not([type="hidden"])';
/** Elements that end a line of text. Any other element, including one the browser does not know, is inline. */
const BLOCK_TAGS = new Set([
    'address', 'article', 'aside', 'blockquote', 'center', 'dd', 'details', 'dialog', 'dir', 'div', 'dl', 'dt',
    'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup',
    'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'ul',
]);
const NOT_DRAWN_TAGS = new Set(['script', 'style', 'template', 'noscript']);
/** What else starts a line when a message is read as text. */
const LINE_TAGS = new Set(['br', 'tr', 'td', 'th']);
/** Layout rounds a width to a fraction of a pixel, so a message that is exactly the limit stays a toast. */
const WIDTH_TOLERANCE_PX = 0.5;

/** toastr's own defaults, for a page where nothing sets `toastr.options`. */
const DEFAULT_TIME_OUT = 5000;
const DEFAULT_EXTENDED_TIME_OUT = 1000;
/** How long the banner of an in-app notification stays (GNOME Shell's `NOTIFICATION_TIMEOUT`). */
const NOTIFICATION_TIMEOUT = 4000;

let failureLogged = false;

/**
 * @typedef {object} ToastMeasure
 * @property {number} width The width of the message on one line, in the toast form, in px.
 * @property {number} em The font size of the toast, in px.
 */

/**
 * @typedef {object} ToastFormResult
 * @property {'toast'|'notification'} form
 * @property {string} reason The rule that decided: `critical`, `title`, `onclick`, `buttons`, `blocks`, `width`, `fits` or `error`.
 */

/**
 * @param {Node} element
 * @param {string} className A toastr class option; a caller may set several, separated by spaces.
 * @returns {Element|null} The direct child of the toast that carries every class.
 */
export function childWithClass(element, className) {
    const tokens = String(className).split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return null;
    }
    return [...element.children].find(child => tokens.every(token => child.classList.contains(token))) ?? null;
}

/**
 * Counts the buttons of a message. A button inside another button is part of it and counts once.
 * @param {Element} messageElement
 * @returns {number}
 */
export function countButtons(messageElement) {
    return [...messageElement.querySelectorAll(BUTTON_SELECTOR)].filter((button) => {
        const outer = button.parentElement?.closest(BUTTON_SELECTOR);
        return !outer || outer === messageElement || !messageElement.contains(outer);
    }).length;
}

/** The part of the message that toastr built from `message`, or null when the call had none. */
export function messageOf(element, options) {
    return childWithClass(element, options?.messageClass ?? 'toast-message');
}

/** Whether a button is the caller's, in the message or added to the card after the call, and not the Dismiss of the card. */
const isCallersButton = button => !button.closest('.toast-close-button');

/**
 * Whether the message offers something to do: a click action or a button. A link is part of the text.
 * @param {Element} element
 * @param {Record<string, any>} [options]
 */
function hasAction(element, options) {
    return typeof options?.onclick === 'function' || [...element.querySelectorAll(BUTTON_SELECTOR)].some(isCallersButton);
}

/**
 * A routine message confirms something and asks for nothing: an info or success message with no action that leaves by
 * itself. Its title does not make it a notification, and the notification centre does not keep it.
 * @param {string|undefined} type
 * @param {Element} element
 * @param {Record<string, any>} [options]
 */
export function isRoutine(type, element, options) {
    return (type === 'info' || type === 'success') && !(Number(options?.timeOut) <= 0) && !hasAction(element, options);
}

/** Set on a toast whose message holds a button, so that the CSS lays the button out without a `:has()` rule. */
export const TOAST_BUTTON_CLASS = 'sb-toast--button';
/** Set on the element that directly holds a button of a toast's message, when that element is not the message itself. */
export const TOAST_BUTTON_HOLDER_CLASS = 'sb-toast-button-holder';

/**
 * Marks where the buttons of a toast are, for the CSS that puts the one button at the end of the label. A `:has()` rule
 * that names `[role="button"]` makes the browser check its anchors at every write of a `role` attribute anywhere in the
 * page, and a Welcome slide, which writes `role` on its buttons, restyles the whole document once more because of it.
 * Markers that follow the content cost nothing outside the toast. toastr builds the message as a direct child of the toast.
 * @param {Element} toast
 */
export function markButtons(toast) {
    const message = [...toast.children].find(child => child.classList.contains('toast-message')) ?? null;
    const buttons = message ? [...message.querySelectorAll(BUTTON_SELECTOR)] : [];
    toast.classList.toggle(TOAST_BUTTON_CLASS, buttons.length > 0);
    const holders = new Set(buttons.map(button => button.parentElement).filter(parent => parent && parent !== message));
    for (const stale of toast.querySelectorAll(`.${TOAST_BUTTON_HOLDER_CLASS}`)) {
        if (!holders.has(stale)) {
            stale.classList.remove(TOAST_BUTTON_HOLDER_CLASS);
        }
    }
    for (const holder of holders) {
        holder.classList.add(TOAST_BUTTON_HOLDER_CLASS);
    }
}

/** @type {WeakMap<Element, MutationObserver>} */
const toastButtonObservers = new WeakMap();

/**
 * Stops watching a toast for dynamic button changes.
 * @param {Element | null | undefined} toast
 */
export function unwatchToastButtons(toast) {
    if (!toast) {
        return;
    }
    const observer = toastButtonObservers.get(toast);
    if (observer) {
        observer.disconnect();
        toastButtonObservers.delete(toast);
    }
}

/**
 * Marks the buttons of a toast again each time a caller changes its content after it shows, as a message that adds an
 * Undo button to a text that is already on screen does. Only the toast form needs it: an in-app notification keeps the
 * markup of its caller.
 * @param {Element} toast
 * @returns {() => void} Stops observing the toast.
 */
export function watchToastButtons(toast) {
    unwatchToastButtons(toast);
    if (typeof MutationObserver !== 'function') {
        return () => {};
    }
    const observer = new MutationObserver(() => {
        if (!toast.isConnected) {
            unwatchToastButtons(toast);
            return;
        }
        markButtons(toast);
        observer.takeRecords();
    });
    observer.observe(toast, { childList: true, subtree: true });
    toastButtonObservers.set(toast, observer);
    return () => unwatchToastButtons(toast);
}

/**
 * Adds the blocks that `parent` holds to `count`. A run of text and inline elements is one block, and a line
 * break or a block element ends it. A button is neither a block nor the end of a run.
 * @param {Element} parent
 * @param {boolean} insideInline True inside an inline element, where an `svg` is an icon in a line of text.
 * @param {{ blocks: number, inRun: boolean }} count
 */
function addBlocks(parent, insideInline, count) {
    for (const node of parent.childNodes) {
        if (node.nodeType === Node.TEXT_NODE) {
            if (node.textContent.trim() && !count.inRun) {
                count.blocks += 1;
                count.inRun = true;
            }
            continue;
        }
        // `instanceof Element` fails for a node that a caller built in another document, such as an iframe's.
        if (node.nodeType !== Node.ELEMENT_NODE || node.matches(BUTTON_SELECTOR)) {
            continue;
        }

        const name = node.localName;
        if (NOT_DRAWN_TAGS.has(name)) {
            continue;
        }
        if (name === 'br') {
            count.inRun = false;
        } else if (name === 'svg' && insideInline) {
            continue;
        } else if (name === 'svg' || node.matches(ONE_BLOCK_SELECTOR)) {
            count.blocks += 1;
            count.inRun = false;
        } else if (BLOCK_TAGS.has(name)) {
            count.inRun = false;
            addBlocks(node, false, count);
            count.inRun = false;
        } else {
            addBlocks(node, true, count);
        }
    }
}

/**
 * Counts the blocks of a message: lines of text and the elements that stand alone, such as an image or a table.
 * @param {Element} messageElement
 * @returns {number}
 */
export function countBlocks(messageElement) {
    const count = { blocks: 0, inRun: false };
    addBlocks(messageElement, false, count);
    return count.blocks;
}

/** A button, a field, and the words that belong to a field. @param {Element} node */
const isControl = node => node.matches(`${BUTTON_SELECTOR}, ${FIELD_SELECTOR}`) || (node.localName === 'label' && node.querySelector(FIELD_SELECTOR) !== null);

/**
 * What a part of a message says, as text: a line for each block, and for each line of a preformatted one. Its controls say what they do
 * and not what the message is, so they are left out.
 * @param {Element|null|undefined} part
 * @returns {string}
 */
export function textOf(part) {
    const lines = [''];
    const addFrom = (parent, isPreformatted) => {
        for (const node of parent.childNodes) {
            if (node.nodeType === Node.TEXT_NODE) {
                const [first, ...others] = isPreformatted ? node.nodeValue.split('\n') : [node.nodeValue];
                lines.push(lines.pop() + first, ...others);
            } else if (node.nodeType === Node.ELEMENT_NODE && !isControl(node) && !NOT_DRAWN_TAGS.has(node.localName)) {
                const endsLine = LINE_TAGS.has(node.localName) || BLOCK_TAGS.has(node.localName);
                if (endsLine) lines.push('');
                addFrom(node, isPreformatted || node.localName === 'pre');
                if (endsLine) lines.push('');
            }
        }
    };
    if (part) {
        addFrom(part, false);
    }
    return lines.map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/**
 * A clone that is added to the document runs the inline handlers of its elements and loads its images, which would
 * repeat what the message already did, such as a counter in an `onerror`. The elements stay, so the clone has the same
 * structure for the block and width rules.
 * @param {HTMLElement} clone
 */
function stripActiveContent(clone) {
    for (const node of [clone, ...clone.querySelectorAll('*')]) {
        for (const { name } of [...node.attributes]) {
            if (name.startsWith('on')) {
                node.removeAttribute(name);
            }
        }
    }
    for (const node of clone.querySelectorAll('img, source')) {
        node.removeAttribute('src');
        node.removeAttribute('srcset');
    }
}

/**
 * The width of the box of `element` in layout px. getBoundingClientRect() includes the transforms of the ancestors, and a
 * toast can be measured inside a surface that is scaled, such as a Popup while it opens, where a message of 560px
 * would read as 448px. The computed width is the used width of the layout. Where the layout gives none (jsdom), the
 * box is the answer.
 * @param {HTMLElement} element
 * @param {CSSStyleDeclaration} style The computed style of `element`.
 * @returns {number}
 */
function layoutWidth(element, style) {
    const width = parseFloat(style.width);
    if (!Number.isFinite(width)) {
        return element.getBoundingClientRect().width;
    }
    if (style.boxSizing !== 'content-box') {
        return width;
    }
    const sides = [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth];
    return width + sides.reduce((sum, side) => sum + (parseFloat(side) || 0), 0);
}

/**
 * Lays out a hidden clone of the toast on one line and reads its width, so the toast's own CSS applies to the
 * measurement. It never reads the window width: the same message must take the same form in every window.
 * @param {HTMLElement} element
 * @returns {ToastMeasure}
 */
export function measureOnOneLine(element) {
    const clone = /** @type {HTMLElement} */ (element.cloneNode(true));
    // A clone repeats ids and would start media or load frames a second time.
    clone.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    clone.querySelectorAll('audio, video, iframe, object, embed, script').forEach(node => node.remove());
    clone.removeAttribute('id');
    stripActiveContent(clone);
    // A toast that waits for its turn is hidden with an inline `display: none`, which would measure as zero, and an
    // inline transform from a running animation would change the width that is read.
    clone.removeAttribute('style');
    clone.classList.add(TOAST_FORM_CLASS, TOAST_MEASURE_CLASS);
    // The clone is laid out as a toast, and a toast puts its button in a row that measures differently from a block.
    markButtons(clone);
    (document.getElementById(TOAST_OVERLAY_ID) ?? document.body).append(clone);
    try {
        const style = getComputedStyle(clone);
        return { width: layoutWidth(clone, style), em: parseFloat(style.fontSize) };
    } finally {
        clone.remove();
    }
}

function logFailureOnce(error) {
    if (failureLogged) {
        return;
    }
    failureLogged = true;
    console.warn('SillyBunny: a toast could not be classified, so it is shown as an in-app notification.', error);
}

/**
 * Decides the form of a toast. The first rule that holds decides, in this order: a critical message, a title with text on
 * a message that is not routine, a click action, more than one button, more than one block of text, a one-line width over
 * `TOAST_MAX_WIDTH_EM`. It never throws: when it fails, the message becomes a notification, which shows every part of it.
 *
 * A toast has one label. A routine message with a title and a text that becomes a toast shows its text alone, so its
 * title gets the `hidden` attribute and stays in the element, where extensions read it.
 * @param {HTMLElement} element The element toastr returned.
 * @param {Record<string, any>} [options] The effective options of the call (`{ ...toastr.options, ...optionsOverride }`).
 * @param {{ type?: string, critical?: boolean, measure?: (element: HTMLElement) => ToastMeasure }} [call] The kind of the message, and what
 *     replaces the browser measurement.
 * @returns {ToastFormResult}
 */
export function classifyToast(element, options, { type, critical = false, measure = measureOnOneLine } = {}) {
    /** @type {HTMLElement|null} */
    let hiddenTitle = null;
    const notification = (reason) => {
        hiddenTitle?.removeAttribute('hidden');
        return { form: NOTIFICATION_FORM, reason };
    };
    if (critical) {
        return notification('critical');
    }
    try {
        const title = /** @type {HTMLElement|null} */ (childWithClass(element, options?.titleClass ?? 'toast-title'));
        const hasTitle = Boolean(title?.textContent.trim());
        if (hasTitle && !isRoutine(type, element, options)) {
            return notification('title');
        }
        if (typeof options?.onclick === 'function') {
            return notification('onclick');
        }

        const message = messageOf(element, options);
        if (message && countButtons(message) > 1) {
            return notification('buttons');
        }

        if (message && countBlocks(message) > 1) {
            return notification('blocks');
        }

        if (hasTitle && message?.textContent.trim()) {
            hiddenTitle = title;
            title.hidden = true;
        }
        const { width, em } = measure(element);
        // Without layout (no em) the comparison is false, so a toast that cannot be measured stays a toast.
        if (width > TOAST_MAX_WIDTH_EM * em + WIDTH_TOLERANCE_PX) {
            return notification('width');
        }
        return { form: TOAST_FORM, reason: 'fits' };
    } catch (error) {
        logFailureOnce(error);
        return notification('error');
    }
}

/** How long an answer of `isHiddenByClass()` holds, in ms: a burst asks once, and a stylesheet that comes later is read. */
const CLASS_READ_TIME = 1000;
/** @type {Map<string, { hides: boolean, readAt: number }>} */
const classReads = new Map();

/**
 * A class can hide a toast, as WI-Bulk-Mover's `toastClass = 'displayNone'` does to silence every toast during a bulk
 * move. Each read makes the browser resolve the style of what has changed in the page.
 */
export function isHiddenByClass(element) {
    const now = performance.now();
    const last = classReads.get(element.className);
    if (last && now - last.readAt < CLASS_READ_TIME) {
        return last.hides;
    }
    const hides = readHiddenByClass(element);
    if (classReads.size > 20) {
        classReads.clear();
    }
    classReads.set(element.className, { hides, readAt: now });
    return hides;
}

/** A toast made held has an inline `display: none`, so the inline value is taken off while the class is read. */
function readHiddenByClass(element) {
    const inline = element.style.getPropertyValue('display');
    const priority = element.style.getPropertyPriority('display');
    element.style.removeProperty('display');
    try {
        return getComputedStyle(element).display === 'none';
    } finally {
        if (inline) {
            element.style.setProperty('display', inline, priority);
        }
    }
}

/**
 * Every message has a close button (DESIGN: Toasts, Parts). toastr builds it from `closeHtml` and binds its click, which
 * also runs `onCloseClick`, so the button is made by toastr and only its markup is ours. The label is libadwaita's.
 * @param {(text: string) => string} translate
 * @returns {string}
 */
export function dismissButtonHtml(translate) {
    const label = translate(DISMISS_LABEL);
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.dataset.i18n = `[title]${DISMISS_LABEL};[aria-label]${DISMISS_LABEL}`;
    const glyph = document.createElement('i');
    glyph.className = 'fa-solid fa-xmark';
    glyph.setAttribute('aria-hidden', 'true');
    button.append(glyph);
    return button.outerHTML;
}

/**
 * The progress bar that toastr adds for the option `progressBar`. toastr runs it only while it shows a message that has a
 * timeout, and every message is made held.
 * @param {HTMLElement} element
 * @param {Record<string, any>} options
 * @returns {(duration: number|null, resumes?: boolean) => void} Runs the bar down over the duration, stops it where it is for
 *     null, or lets it run on from there.
 */
export function createProgressBar(element, { progressBar, progressClass = 'toast-progress' }) {
    const bar = progressBar ? childWithClass(element, progressClass) : null;
    if (typeof bar?.animate !== 'function') {
        return () => {};
    }
    /** @type {Animation|undefined} */
    let running;
    return (duration, resumes = false) => {
        if (duration === null) {
            running?.pause();
            return;
        }
        if (resumes && running) {
            running.play();
            return;
        }
        running?.cancel();
        running = bar.animate([{ width: '100%' }, { width: '0%' }], { duration, easing: 'linear', fill: 'forwards' });
    };
}

// Its time

function hasOwnValue(options, name) {
    return options != null && options[name] !== undefined;
}

/**
 * Running work: an info message whose call has a `timeOut` of 0, so that its caller ends it. A message that stays because it asks
 * something, or because it covers the page, says so with the option `stays`. One with a field asks something, whatever its call says.
 */
export function isWork(type, optionsOverride, element) {
    return type === 'info' && hasOwnValue(optionsOverride, 'timeOut') && !(Number(optionsOverride.timeOut) > 0) && !optionsOverride.stays
        && !element.querySelector(FIELD_SELECTOR);
}

/**
 * Who or what a message is about, by the ids that the app has: a page is one of `SHELL_TARGETS`, and an extension is its folder, such as
 * `vectors` or `third-party/Timelines`. A call says it with the option `from`. A message of an extension needs none, see `readCaller()`.
 * @typedef {{ avatar: string } | { group: string } | { persona: string } | { conversation: string, avatar?: string } | { page: string } | { extension: string }} MessageSource
 */

const EXTENSION_ADDRESS = /\/scripts\/extensions\/((?:third-party\/)?[^/\s]+)\//;

/**
 * Which extension calls, by the addresses in a stack that starts with the function that asks. Each one loads from its own folder, also in
 * the frontend build.
 * @param {string|undefined} stack
 * @returns {string|null|undefined} The folder of the extension, null for the rest of the app, and undefined when the browser does not say
 *     who calls: WebKit leaves out a caller whose call is the last thing that it does.
 */
export function readCaller(stack) {
    const callers = String(stack).split('\n').filter(line => /:\d+:\d+\)?$/.test(line)).slice(1);
    const [, folder] = EXTENSION_ADDRESS.exec(callers.join('\n')) ?? [];
    if (folder !== undefined) {
        return decodeURIComponent(folder);
    }
    return callers.length > 0 ? null : undefined;
}

/** An error or a warning that its call makes stay, with a `timeOut` of 0. A global `toastr.options.timeOut` is not the call's own. */
export function isCritical(type, optionsOverride) {
    return (type === 'error' || type === 'warning') && hasOwnValue(optionsOverride, 'timeOut') && !(Number(optionsOverride.timeOut) > 0);
}

/**
 * A toast keeps the timing of the call. A banner leaves after `NOTIFICATION_TIMEOUT` whatever its kind is, and follows a
 * pointer that leaves it as GNOME Shell's does. A time that the call sets itself replaces these, and a global
 * `toastr.options.timeOut` is not the call's own.
 * @returns {{ timeOut: number, extendedTimeOut: number|undefined, persistent: boolean }}
 */
export function timingOf(form, optionsOverride, effective) {
    if (form === TOAST_FORM) {
        const timeOut = Number(effective.timeOut ?? DEFAULT_TIME_OUT);
        return { timeOut, extendedTimeOut: Number(effective.extendedTimeOut ?? DEFAULT_EXTENDED_TIME_OUT), persistent: !(timeOut > 0) };
    }
    const timeOut = hasOwnValue(optionsOverride, 'timeOut') ? Number(optionsOverride.timeOut) : NOTIFICATION_TIMEOUT;
    const extendedTimeOut = hasOwnValue(optionsOverride, 'extendedTimeOut') ? Number(optionsOverride.extendedTimeOut) : undefined;
    return { timeOut, extendedTimeOut, persistent: !(timeOut > 0) };
}

// Its place among the others

/**
 * A toast with a button, such as an Undo, or one that asks for it with `priority: 'high'`. The buttons of this app's
 * toasts are in the markup of a message that is not escaped, as a string, a jQuery object or a node.
 */
export function isHighPriority(message, options) {
    if (options.priority === 'high') {
        return true;
    }
    const buttons = 'button, [role="button"]';
    const root = message?.jquery ? message[0] : message;
    if (typeof root === 'string') {
        return options.escapeHtml === false && /<button[\s>]|role=["']button["']/i.test(root);
    }
    return root instanceof Element && (root.matches(buttons) || root.querySelector(buttons) !== null);
}

// What its caller runs

/**
 * Runs a function that the caller of a message gave. An error in it is the caller's, so the page reports it as an uncaught
 * one, and the message goes on.
 * @param {() => void} run
 */
export function runForCaller(run) {
    try {
        run();
    } catch (error) {
        globalThis.reportError(error);
    }
}

// A press on it

/**
 * Runs `after` once a press on a button of the message is over, so that the handler of the caller runs first, on a button
 * that is still enabled. The capture phase sees the click whether or not that handler stops it.
 * @param {HTMLElement} element
 * @param {(button: Element|null) => void} after Gets null for a press that is not on a button of the caller.
 */
export function afterPress(element, after) {
    element.addEventListener('click', (event) => {
        const button = event.target instanceof Element ? event.target.closest(BUTTON_SELECTOR) : null;
        setTimeout(() => after(button !== null && isCallersButton(button) ? button : null), 0);
    }, true);
}

/**
 * Tapping a toast does nothing: its button and its close button are the only ways to act on it. toastr binds the tap
 * to dismiss when it creates the toast, before the form is known, and the app's listener adds the "Tap to close" hint
 * after that, so both are taken off once the toast is known to be a toast. The close button is the last part of a toast,
 * and toastr puts it first.
 *
 * A press on the button of a toast dismisses it, as libadwaita's `action_clicked_cb` does: the button runs its action
 * once, is disabled, and the toast goes. A toast that a caller made with `tapToDismiss: false` keeps its button and stays.
 * @param {any} $toast
 * @param {{ staysAfterAction: boolean, dismiss: () => void }} message
 */
export function makeInertToTaps($toast, { staysAfterAction, dismiss }) {
    const element = $toast[0];
    $toast.off('click');
    element.classList.remove('interactable');
    element.removeAttribute('title');
    const close = [...element.children].find(child => child.classList.contains('toast-close-button'));
    if (close) {
        element.append(close);
    }
    if (!staysAfterAction) {
        afterPress(element, (button) => {
            if (!button) {
                return;
            }
            button.setAttribute('aria-disabled', 'true');
            if (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) {
                button.disabled = true;
            }
            dismiss();
        });
    }
}
