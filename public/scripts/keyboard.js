/* All selectors that should act as interactables / keyboard buttons by default */
const interactableSelectors = [
    '.interactable', // Main interactable class for ALL interactable controls (can also be manually added in code, so that's why its listed here)
    '.custom_interactable', // Manually made interactable controls via code (see 'makeKeyboardInteractable()')
    '.menu_button', // General menu button in ST
    '.right_menu_button', // Button-likes in many menus
    '.drawer-icon', // Main "menu bar" icons
    // SillyBunny: a chevron inside its drawer header is decoration of the header, which is the control; the header takes the Tab stop instead.
    // A header that already names itself a button with `aria-expanded`, or that is a row (the Connections page binds Enter and Space itself), is left out, so Enter does not click it twice.
    // SillyBunny: the legacy Prompt Manager's drawer header sits in a group the prompt editor replaces and hides, so it takes no Tab stop.
    // SillyBunny: a kept extension drawer header holds interactive controls of its own, so it takes no outer Tab stop.
    '.inline-drawer-toggle:not(.ds-row, [aria-expanded], [data-sb-detail-header="controls"], #sb-openai-prompt-manager .inline-drawer-toggle)',
    '.inline-drawer-icon:not(:is(.inline-drawer-toggle, .inline-drawer-header) *)', // Buttons/icons inside the drawer menus
    '.paginationjs-pages li a', // Pagination buttons
    '.group_select, .character_select, .bogus_folder_select', // Cards to select char, group or folder in character list and other places
    '.swipe_picker_block', // Swipe picker entries in the swipe history popup
    '.avatar-container', // Persona list blocks
    '.tag .tag_remove', // Remove button in removable tags
    '.bg_example', // Background elements in the background menu
    '.bg_example .jg-button, .bg_example .mobile-only-menu-toggle', // The inline buttons on the backgrounds
    '#options a', // Option entries in the popup options menu
    // SillyBunny: the rows of the image-generation drop-down and of the Data Bank Add menu are bare list items and divs. They take a Tab stop
    // so that the arrow keys of `presentMenuAsSheet()` have rows to move between.
    '#sd_dropdown .list-group-item',
    '.actionButtonsModal > .actionButton',
    // SillyBunny: two controls that upstream marks with a click handler and no keyboard route: the abort button of the composer
    // (the send button beside it is `.interactable`) and the thumbnails of the character gallery.
    '#mes_stop',
    '.nGY2GThumbnail',
    // SillyBunny: the rows of the Quick Reply context menu are list items with a click handler.
    '.ctx-menu > .ctx-item',
    '.mes_buttons .mes_button', // Small inline buttons on the chat messages
    '.extraMesButtons>div:not(.mes_button)', // The extra/extension buttons inline on the chat messages
    '.swipe_left, .swipe_right', // Swipe buttons on the last message
    '.stscript_btn', // STscript buttons in the chat bar
    '.select2_choice_clickable+span.select2-container .select2-selection__choice__display', // select2 control elements if they are meant to be clickable
    '.avatar_load_preview', // Char display avatar selection
    '.bg_tabs_list .bg_tab_button', // Background tabs
    '.select_chat_block', // The blocks to select a past chat in the past chats menu
    '.select_chat_block .exportRawChatButton', // Export raw chat button in the past chats menu
    '.select_chat_block .exportChatButton', // Export chat button in the past chats menu
    '.select_chat_block .PastChat_cross', // Delete chat button in the past chats menu
    '.select_chat_block .renameChatButton', // The button to rename a past chat in the past chats menu
];

if (CSS.supports('selector(:has(*))')) {
    // Option entries in the extension menu popup that are coming from extensions
    // SillyBunny: an extension's `.extension_container` wrapper only holds its rows; it is not a row, so it takes no tab stop and no role.
    interactableSelectors.push('#extensionsMenu div:has(.extensionsMenuExtensionButton):not(.extension_container)');
}

/** Number of built-in selectors; anything pushed after this index came from registerInteractableType. */
const builtInSelectorCount = interactableSelectors.length;

// SillyBunny: streaming rewrites message prose many times a second. The app-chrome selectors above are anchored to the
// app's own markup and do not match inside prose, so prose matches only generic control selectors aligned with a11y.js
// (including `.interactable` code-copy buttons) plus any selector an extension registered. A node that enters prose is
// scanned only when it matches one of those controls or holds one, costing one `matches` and at most one `querySelector`
// per added node. A tag does not decide it because a model, regex script, or extension can inject a control anywhere.
const PROSE_SELECTOR = '.mes_text, .mes_reasoning';
const proseCoreSelectors = [
    '.interactable',
    '.custom_interactable',
    '.menu_button',
    '.right_menu_button',
    '.drawer-icon',
    '.inline-drawer-toggle:not(.ds-row, [aria-expanded], [data-sb-detail-header="controls"], #sb-openai-prompt-manager .inline-drawer-toggle)',
    '.swipe_left',
    '.swipe_right',
    '.character_select',
    '.mes_buttons .mes_button',
    '.stscript_btn',
];
let proseInteractableSelector = null;
let proseControlSelector = null;

function getProseInteractableSelector() {
    if (proseInteractableSelector === null) {
        proseInteractableSelector = [...proseCoreSelectors, ...interactableSelectors.slice(builtInSelectorCount)].join(', ');
    }
    return proseInteractableSelector;
}

/** The prose selector and the scroll reset container, which the prose scan also initializes. */
function getProseControlSelector() {
    proseControlSelector ??= `${getProseInteractableSelector()}, .scroll-reset-container`;
    return proseControlSelector;
}

export const INTERACTABLE_CONTROL_CLASS = 'interactable';
export const CUSTOM_INTERACTABLE_CONTROL_CLASS = 'custom_interactable';

export const NOT_FOCUSABLE_CONTROL_CLASS = 'not_focusable';
export const DISABLED_CONTROL_CLASS = 'disabled';

// SillyBunny: cache one combined selector and track classes that can change descendant interactability so class toggles do not rescan full subtrees.
let combinedInteractableSelector = null;
/** @type {Set<string> | null} */
let descendantAffectingClasses = null;
let anyClassAffectsDescendants = false;

/**
 * Reads the class name that starts at `start`, with CSS escapes resolved.
 * @param {string} text
 * @param {number} start
 * @returns {{ name: string, end: number }}
 */
function readClassName(text, start) {
    let name = '';
    let index = start;
    while (index < text.length) {
        const char = text[index];
        if (char === '\\') {
            const hex = /^[0-9a-fA-F]{1,6}\s?/.exec(text.slice(index + 1, index + 8));
            if (hex) {
                const codePoint = parseInt(hex[0], 16);
                const invalid = codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff);
                name += invalid ? '�' : String.fromCodePoint(codePoint);
                index += 1 + hex[0].length;
            } else if (index + 1 < text.length) {
                name += text[index + 1];
                index += 2;
            } else {
                break;
            }
        } else if (/[A-Za-z0-9_\-\u0080-￿]/.test(char)) {
            name += char;
            index++;
        } else {
            break;
        }
    }
    return { name, end: index };
}

/**
 * Collects the classes whose change on an element can change whether one of its descendants matches the selector list: the classes of every
 * compound selector before the last combinator, and every class inside the argument of a pseudo-class such as :not(), :is(), :where() or :has().
 * The argument can name other elements than the one that the compound selector matches, so its classes count wherever they stand.
 * @param {string} selectorList Selector list, as `querySelectorAll()` takes it
 * @param {Set<string>} classes Receives the class names
 * @returns {boolean} False when the text could not be read, so that the caller must treat every class as relevant
 */
function collectDescendantAffectingClasses(selectorList, classes) {
    /** @type {{ name: string, compound: number, nested: boolean }[]} */
    let found = [];
    let compound = 0;
    let hasContent = false;
    let boundaryPending = false;
    let parenDepth = 0;
    let inBracket = false;
    let quote = '';

    const endSelector = () => {
        for (const entry of found) {
            if (entry.nested || entry.compound < compound) {
                classes.add(entry.name);
            }
        }
        found = [];
        compound = 0;
        hasContent = false;
        boundaryPending = false;
    };

    for (let index = 0; index < selectorList.length; index++) {
        const char = selectorList[index];
        if (quote) {
            if (char === '\\') index++;
            else if (char === quote) quote = '';
            continue;
        }
        if (inBracket) {
            if (char === '\\') index++;
            else if (char === '"' || char === '\'') quote = char;
            else if (char === ']') inBracket = false;
            continue;
        }
        if (parenDepth === 0) {
            if (char === ',') {
                endSelector();
                continue;
            }
            if (/[\s>+~]/.test(char)) {
                boundaryPending = hasContent;
                continue;
            }
            if (boundaryPending) {
                compound++;
                boundaryPending = false;
            }
            hasContent = true;
        }
        if (char === '\\') {
            index++;
        } else if (char === '"' || char === '\'') {
            quote = char;
        } else if (char === '[') {
            inBracket = true;
        } else if (char === '(') {
            parenDepth++;
        } else if (char === ')') {
            parenDepth--;
            if (parenDepth < 0) return false;
        } else if (char === '.') {
            const { name, end } = readClassName(selectorList, index + 1);
            if (!name) return false;
            found.push({ name, compound, nested: parenDepth > 0 });
            index = end - 1;
        }
    }
    if (quote || inBracket || parenDepth !== 0) {
        return false;
    }
    endSelector();
    return true;
}

function rebuildSelectorCaches() {
    combinedInteractableSelector = interactableSelectors.join(', ');
    const classes = new Set([DISABLED_CONTROL_CLASS, NOT_FOCUSABLE_CONTROL_CLASS]);
    let readable = true;
    for (const selectorList of interactableSelectors) {
        readable = collectDescendantAffectingClasses(selectorList, classes) && readable;
    }
    descendantAffectingClasses = classes;
    // A selector that cannot be read may depend on any class. A rescan that was not needed costs a query; a skipped one leaves a control without a tab stop.
    anyClassAffectsDescendants = !readable;
}

function getCombinedInteractableSelector() {
    if (combinedInteractableSelector === null) {
        rebuildSelectorCaches();
    }
    return combinedInteractableSelector;
}

function classChangeAffectsDescendants(oldValue, element) {
    if (descendantAffectingClasses === null) {
        rebuildSelectorCaches();
    }
    if (anyClassAffectsDescendants) {
        return true;
    }
    const previous = new Set(String(oldValue ?? '').split(/\s+/).filter(Boolean));
    for (const name of descendantAffectingClasses) {
        if (previous.has(name) !== element.classList.contains(name)) {
            return true;
        }
    }
    return false;
}

// SillyBunny: match prose nodes against the shared control selector so candidate filtering stays aligned with proseCoreSelectors.
function isProseInteractiveCandidate(node) {
    return node.matches(getProseControlSelector());
}

/**
 * An observer that will check if any new interactables or scroll reset containers are added to the body
 * @type {MutationObserver}
 */
const observer = new MutationObserver(mutations => {
    // One batch can carry thousands of records for the same subtree (a page swap adds a node and then
    // toggles classes inside it). Rescanning each one repeats full-subtree queries, so collapse the
    // batch to its unique outermost elements first.
    const subtreeChanged = new Set();
    const selfOnlyChanged = new Set();
    for (const mutation of mutations) {
        const target = mutation.target;
        const inProse = target instanceof Element && target.closest(PROSE_SELECTOR) !== null;
        if (mutation.type === 'childList') {
            for (const node of mutation.addedNodes) {
                if (!(node instanceof Element)) continue;
                if (inProse) {
                    // SillyBunny: skip streaming text/span churn inside .mes_text/.mes_reasoning while still
                    // initializing interactive nodes (e.g. .code-copy.interactable), container widgets, and any
                    // element that holds one.
                    if (isProseInteractiveCandidate(node)
                        || (node.childElementCount > 0 && node.querySelector(getProseControlSelector()) !== null)) {
                        subtreeChanged.add(node);
                    }
                    continue;
                }
                if (node.matches(PROSE_SELECTOR) && node.childElementCount === 0) continue;
                subtreeChanged.add(node);
            }
        } else if (mutation.type === 'attributes' && mutation.attributeName === 'class' && target instanceof Element) {
            if (inProse
                && !isProseInteractiveCandidate(target)
                && !target.classList.contains(DISABLED_CONTROL_CLASS)
                && !target.classList.contains(NOT_FOCUSABLE_CONTROL_CLASS)) {
                continue;
            }
            // SillyBunny: only rescan descendants when a class affecting descendant focusability or selector ancestry changed.
            if (target.childElementCount > 0 && classChangeAffectsDescendants(mutation.oldValue, target)) {
                subtreeChanged.add(target);
            } else {
                selfOnlyChanged.add(target);
            }
        }
    }
    for (const node of subtreeChanged) {
        if (!node.isConnected) continue;
        let ancestor = node.parentElement;
        while (ancestor && !subtreeChanged.has(ancestor)) ancestor = ancestor.parentElement;
        if (!ancestor) handleNodeChange(node, true);
    }
    for (const node of selfOnlyChanged) {
        if (!node.isConnected || subtreeChanged.has(node)) continue;
        let ancestor = node.parentElement;
        while (ancestor && !subtreeChanged.has(ancestor)) ancestor = ancestor.parentElement;
        if (!ancestor) handleNodeChange(node, false);
    }
});

/**
 * Function to handle node changes (added or modified nodes)
 * @param {Element} node
 * @param {boolean} [scanDescendants=true]
 */
function handleNodeChange(node, scanDescendants = true) {
    if (node.nodeType === Node.ELEMENT_NODE && node instanceof Element) {
        if (node.closest(PROSE_SELECTOR)) {
            handleProseNodeChange(node, scanDescendants);
            return;
        }

        // Handle keyboard interactables
        if (isKeyboardInteractable(node)) {
            makeKeyboardInteractable(node);
        }
        // SillyBunny: skip descendant querySelectorAll when the element has no element children or only its own class changed.
        if (scanDescendants && node.childElementCount > 0) {
            initializeInteractables(node);
        }

        // Handle scroll reset containers
        if (node.classList.contains('scroll-reset-container')) {
            applyScrollResetBehavior(node);
        }
        if (scanDescendants && node.childElementCount > 0) {
            initializeScrollResetBehaviors(node);
        }
    }
}

/**
 * Cheap path for nodes inside message prose: avoids scanning leaf nodes and uses one combined query for subtrees.
 * A node whose own class changed, in a way that cannot change its descendants, is handled like a leaf.
 * @param {Element} node
 * @param {boolean} [scanDescendants=true]
 */
function handleProseNodeChange(node, scanDescendants = true) {
    if (node.childElementCount === 0 || !scanDescendants) {
        if (node.classList.contains('scroll-reset-container')) {
            applyScrollResetBehavior(node);
        }
        // SillyBunny: match leaf prose nodes against getProseInteractableSelector() so scroll-reset containers do not get keyboard-interactable wiring unless they also match an interactable selector.
        if (node.matches(getProseInteractableSelector())) {
            makeKeyboardInteractable(node);
        }
        return;
    }

    const selector = getProseInteractableSelector();
    const interactables = Array.from(node.querySelectorAll(selector));
    if (node.matches(selector)) interactables.unshift(node);
    if (interactables.length) makeKeyboardInteractable(...interactables);

    if (node.classList.contains('scroll-reset-container')) {
        applyScrollResetBehavior(node);
    }
    if (node.firstElementChild) initializeScrollResetBehaviors(node);
}

/**
 * Registers an interactable class (for example for an extension) and makes it keyboard interactable.
 * Optionally apply the 'not_focusable' and 'disabled' classes if needed.
 *
 * @param {string} interactableSelector - The CSS selector for the interactable (Supports class combinations, chained via dots like <c>tag.actionable</c>, and sub selectors)
 * @param {object} [options={}] - Optional settings for the interactable
 * @param {boolean} [options.disabledByDefault=false] - Whether interactables of this class should be disabled by default
 * @param {boolean} [options.notFocusableByDefault=false] - Whether interactables of this class should not be focusable by default
 */
export function registerInteractableType(interactableSelector, { disabledByDefault = false, notFocusableByDefault = false } = {}) {
    interactableSelectors.push(interactableSelector);
    combinedInteractableSelector = null;
    descendantAffectingClasses = null;
    proseInteractableSelector = null;
    proseControlSelector = null;

    const interactables = document.querySelectorAll(interactableSelector);

    if (disabledByDefault || notFocusableByDefault) {
        interactables.forEach(interactable => {
            if (disabledByDefault) interactable.classList.add(DISABLED_CONTROL_CLASS);
            if (notFocusableByDefault) interactable.classList.add(NOT_FOCUSABLE_CONTROL_CLASS);
        });
    }

    makeKeyboardInteractable(...interactables);
}

/**
 * Checks if the given control is a keyboard-enabled interactable.
 *
 * @param {Element} control - The control element to check
 * @returns {boolean} Returns true if the control is a keyboard interactable, false otherwise
 */
export function isKeyboardInteractable(control) {
    // SillyBunny: match once against the cached selector list instead of iterating 30 selectors per node.
    try {
        return control.matches(getCombinedInteractableSelector());
    } catch {
        return interactableSelectors.some(selector => control.matches(selector));
    }
}

/**
 * Makes all the given controls keyboard interactable and sets their state.
 * If the control doesn't have any of the classes, it will be set to a custom-enabled keyboard interactable.
 *
 * @param {Element[]} interactables - The controls to make interactable and set their state
 */
export function makeKeyboardInteractable(...interactables) {
    interactables.forEach(interactable => {
        // If this control doesn't have any of the classes, lets say the caller knows this and wants this to be a custom-enabled keyboard control.
        if (!isKeyboardInteractable(interactable)) {
            interactable.classList.add(CUSTOM_INTERACTABLE_CONTROL_CLASS);
        }

        // Just for CSS styling and future reference, every keyboard interactable control should have a common class
        if (!interactable.classList.contains(INTERACTABLE_CONTROL_CLASS)) {
            interactable.classList.add(INTERACTABLE_CONTROL_CLASS);
        }

        /**
         * Check if the element or any parent element has 'disabled' or 'not_focusable' class
         * @param {Element} el
         * @returns {boolean}
         */
        const hasDisabledOrNotFocusableAncestor = (el) => {
            while (el) {
                if (el.classList.contains(NOT_FOCUSABLE_CONTROL_CLASS) || el.classList.contains(DISABLED_CONTROL_CLASS)) {
                    return true;
                }
                el = el.parentElement;
            }
            return false;
        };

        // Set/remove the tabindex accordingly to the classes. Remembering if it had a custom value.
        if (!hasDisabledOrNotFocusableAncestor(interactable)) {
            if (!interactable.hasAttribute('tabindex')) {
                const tabIndex = interactable.getAttribute('data-original-tabindex') ?? '0';
                interactable.setAttribute('tabindex', tabIndex);
            }
        } else if (interactable.hasAttribute('tabindex')) {
            // SillyBunny: only stash a tabindex that exists. Controls are revisited on every rescan
            // (and twice per pass, as most match two selectors); stashing a missing one stored the
            // string "null", which re-enabling then restored as an invalid, unfocusable tabindex.
            interactable.setAttribute('data-original-tabindex', interactable.getAttribute('tabindex'));
            interactable.removeAttribute('tabindex');
        }
    });
}

/**
 * Initializes the focusability of controls on the given element or the document
 *
 * @param {Element|Document} [element=document] - The element on which to initialize the interactable state. Defaults to the document.
 */
function initializeInteractables(element = document) {
    const interactables = getAllInteractables(element);
    makeKeyboardInteractable(...interactables);
}

/**
 * Queries all interactables within the given element based on the given selectors and returns them as an array
 *
 * @param {Element|Document} element - The element within which to query the interactables
 * @returns {HTMLElement[]} An array containing all the interactables that match the given selectors
 */
function getAllInteractables(element) {
    // SillyBunny: run one deduplicated querySelectorAll instead of 30 separate subtree scans.
    try {
        return Array.from(element.querySelectorAll(getCombinedInteractableSelector()));
    } catch {
        return [].concat(...interactableSelectors.map(selector => Array.from(element.querySelectorAll(`${selector}`))));
    }
}

// SillyBunny: containers are found again on every rescan of an ancestor; bind each one only once.
const boundScrollResetContainers = new WeakSet();

/**
 * Function to apply scroll reset behavior to a container
 * @param {Element} container - The container
 */
const applyScrollResetBehavior = (container) => {
    if (boundScrollResetContainers.has(container)) {
        return;
    }
    boundScrollResetContainers.add(container);
    container.addEventListener('focusout', (e) => {
        setTimeout(() => {
            const focusedElement = document.activeElement;
            if (!container.contains(focusedElement)) {
                container.scrollTop = 0;
                container.scrollLeft = 0;
            }
        }, 0);
    });
};

/**
 * Initializes the scroll reset behavior on the given element or the document
 *
 * @param {Element|Document} [element=document] - The element on which to initialize the scroll reset behavior. Defaults to the document.
 */
function initializeScrollResetBehaviors(element = document) {
    const scrollResetContainers = element.querySelectorAll('.scroll-reset-container');
    scrollResetContainers.forEach(container => applyScrollResetBehavior(container));
}

/**
 * The keyboard interactable that holds `element`, or null when there is none or it is disabled.
 *
 * @param {HTMLElement} element - The focused element
 * @returns {HTMLElement|null}
 */
function findActivatableInteractable(element) {
    // Traverse up the DOM tree to find the actual interactable element
    let target = element;
    while (target && !isKeyboardInteractable(target)) {
        target = target.parentElement;
    }
    return target && !target.classList.contains(DISABLED_CONTROL_CLASS) ? target : null;
}

// SillyBunny: a native button, link or summary clicks itself on Enter, so the synthetic click skips them.
const NATIVE_ENTER_SELECTOR = 'button, summary, a[href], input:is([type="button"], [type="submit"], [type="reset"], [type="image"])';
// SillyBunny: a field that types: Space gives it a space and Enter a newline or a submit, so the layer leaves both keys to it.
const FIELD_SELECTOR = 'input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"], :is([contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]), :is([contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]) *';
// SillyBunny: Space belongs to the browser on every native control and in every field that types: a checkbox toggles, a field gets a space.
const SPACE_OWN_SELECTOR = `${NATIVE_ENTER_SELECTOR}, ${FIELD_SELECTOR}`;

/** SillyBunny: the interactable whose Space press waits for its release, as a native button clicks on release. */
let spacePress = null;

/**
 * Handles keydown events on the document to trigger click on Enter key press for interactables
 *
 * @param {KeyboardEvent} event - The keyboard event
 */
function handleGlobalKeyDown(event) {
    if (event.key === ' ') {
        // SillyBunny: Space activates what Enter activates. A key that a handler of the app took, a modifier, a native control and a field that types are left alone.
        spacePress = null;
        if (!(event.target instanceof HTMLElement) || event.defaultPrevented || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey)
            return;
        if (event.target.matches(SPACE_OWN_SELECTOR))
            return;
        const control = findActivatableInteractable(event.target);
        if (!control)
            return;
        // The page must not scroll while the key is down; a repeat of a held key keeps the same press.
        event.preventDefault();
        spacePress = { focused: event.target, control };
        return;
    }

    if (event.key === 'Enter') {
        if (!(event.target instanceof HTMLElement))
            return;

        // SillyBunny: a native button, link, summary or button-like input already clicks on Enter, so the
        // synthetic click below would run its handler twice, and the second click lands on whatever took focus
        // after the first. Checkbox and radio stay out of this list because Enter does not toggle them.
        if (event.target.matches(NATIVE_ENTER_SELECTOR))
            return;

        // Only count enter on this interactable if no modifier key is pressed
        if (event.altKey || event.ctrlKey || event.shiftKey)
            return;

        // Trigger click if a valid interactable is found and it's not disabled
        const target = findActivatableInteractable(event.target);
        if (target) {
            console.debug('Triggering click on keyboard-focused interactable control via Enter', target);
            target.click();
            // SillyBunny: the click can move the focus (Select and Bulk Edit start a mode that focuses its Cancel button), and the
            // default action of this Enter would then click the button that took the focus. A form control keeps its own Enter.
            if (!event.target.matches(FIELD_SELECTOR))
                event.preventDefault();
        }
    }
}

/**
 * SillyBunny: clicks the interactable when the Space key that pressed it is released on the same element.
 *
 * @param {KeyboardEvent} event - The keyboard event
 */
function handleGlobalKeyUp(event) {
    if (event.key !== ' ' || !spacePress)
        return;
    const { focused, control } = spacePress;
    spacePress = null;
    if (event.target === focused && control.isConnected && !control.classList.contains(DISABLED_CONTROL_CLASS)) {
        console.debug('Triggering click on keyboard-focused interactable control via Space', control);
        control.click();
    }
}

/**
 * Initializes several keyboard functionalities for ST
 */
export function initKeyboard() {
    // Start observing the body for added elements and attribute changes
    observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        attributeFilter: ['class'],
    });

    // Initialize already existing controls
    initializeInteractables();
    initializeScrollResetBehaviors();

    // Add a global keydown listener
    document.addEventListener('keydown', handleGlobalKeyDown);
    // SillyBunny: Space clicks on release.
    document.addEventListener('keyup', handleGlobalKeyUp);
}
