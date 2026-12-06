/**
 * Keyboard hints for fields that hold a secret or code: an API key, a URL, a regex or a JSON text. A phone keyboard
 * capitalises the first letter, offers suggestions and may learn what the user types, which corrupts a key or a URL
 * and stores it. The upstream markup has only `autocomplete="off"` on these fields, so the hints are set when a field
 * first takes the focus. One delegated listener covers fields that a page adds later.
 */

const PLAIN_KEYBOARD_ATTRIBUTES = Object.freeze({
    autocapitalize: 'none',
    autocorrect: 'off',
    spellcheck: 'false',
});

const PLAIN_KEYBOARD_INPUT_TYPES = new Set(['', 'text', 'url', 'password']);
const ALWAYS_PLAIN_INPUT_TYPES = new Set(['url', 'password']);

const SECRET_IDENTIFIER = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|token|password)(?:[_-]|$)/;
const ADDRESS_IDENTIFIER = /(?:^|[_-])(?:url|endpoint|reverse[_-]proxy)(?:[_-](?:text|field))?$/;
const CODE_IDENTIFIER = /[_-](?:json|regex)$/;

const boundDocuments = new WeakMap();

/**
 * Whether `element` is a text input that holds a secret, an address or code, and so wants a plain keyboard.
 * A textarea never matches, because it holds prose where autocorrect helps.
 * @param {unknown} element
 * @returns {boolean}
 */
export function wantsPlainKeyboard(element) {
    if (!element || typeof element !== 'object' || /** @type {Node} */ (element).nodeType !== 1) return false;
    const input = /** @type {HTMLElement} */ (element);
    if (String(input.tagName).toUpperCase() !== 'INPUT') return false;
    const type = (input.getAttribute('type') ?? '').trim().toLowerCase();
    if (!PLAIN_KEYBOARD_INPUT_TYPES.has(type)) return false;
    if (ALWAYS_PLAIN_INPUT_TYPES.has(type)) return true;
    if (input.classList.contains('masked-secret') || input.hasAttribute('data-server-history')) return true;
    return [input.id, input.getAttribute('name')]
        .map(identifier => String(identifier ?? '').toLowerCase())
        .some(identifier => SECRET_IDENTIFIER.test(identifier) || ADDRESS_IDENTIFIER.test(identifier) || CODE_IDENTIFIER.test(identifier));
}

/**
 * Sets the plain-keyboard attributes on a matching field. An attribute that the markup already sets stays as it is.
 * @param {unknown} element
 * @returns {boolean} Whether the element matched.
 */
export function applyKeyboardHints(element) {
    if (!wantsPlainKeyboard(element)) return false;
    const input = /** @type {HTMLElement} */ (element);
    for (const [name, value] of Object.entries(PLAIN_KEYBOARD_ATTRIBUTES)) {
        if (!input.hasAttribute(name)) input.setAttribute(name, value);
    }
    return true;
}

/**
 * Binds the delegated `focusin` listener once per document. The listener runs before the keyboard reads the field.
 * @param {Document} [doc]
 * @returns {() => void} Removes the listener.
 */
export function initKeyboardHints(doc = globalThis.document) {
    const existing = boundDocuments.get(doc);
    if (existing) return existing;
    const onFocusIn = event => { applyKeyboardHints(event.target); };
    doc.addEventListener('focusin', onFocusIn, true);
    const stop = () => {
        doc.removeEventListener('focusin', onFocusIn, true);
        boundDocuments.delete(doc);
    };
    boundDocuments.set(doc, stop);
    return stop;
}
